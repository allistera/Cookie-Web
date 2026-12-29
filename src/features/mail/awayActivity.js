import { browserTimeZone } from '../../composables/useCalendars'
import { MESSAGES_API_URL } from '../../lib/apiWorkers'
import { jsonRequest, UNTRACKED } from '../../lib/jsonRequest'
import { addDays } from '../tasks/taskSchedule'
import { timelineUrl } from '../timeline/timelineItems'
import { loadListedEmails, MAX_LISTED_EMAILS } from './assistantChat'
import { confirmedResolution, resolutionCandidate } from './awayBriefing'

const kinds = [
  'mail_received',
  'mail_sent',
  'task_created',
  'task_completed',
  'task_reopened',
  'task_deleted',
]

export async function awayActivity(range, headers, signal) {
  const options = { ...UNTRACKED, headers, signal }
  const items = []
  const emails = []
  let partial = false
  const timeZone = browserTimeZone()
  // Timeline takes an exclusive upper bound and up to 31 local days per read.
  const end = addDays(range.to, 1)
  for (let from = range.from; from < end;) {
    signal.throwIfAborted()
    const limit = addDays(from, 31)
    const to = limit < end ? limit : end
    const page = await jsonRequest(timelineUrl({ from, to, timeZone, kinds }), options)
    items.push(...page.items)
    partial ||= Boolean(page.truncated)
    from = to
  }
  items.sort((a, b) => b.at.localeCompare(a.at))
  const ids = items.filter((row) => row.kind.startsWith('mail_') && row.ref).map((row) => row.ref)
  for (let i = 0; i < ids.length; i += MAX_LISTED_EMAILS) {
    signal.throwIfAborted()
    const batch = ids.slice(i, i + MAX_LISTED_EMAILS)
    const rows = await loadListedEmails(batch, headers, signal).catch(() => [])
    if (rows.length !== batch.length) partial = true
    emails.push(...rows)
  }

  // Read saved summaries and check the actual thread before saying a
  // conversation was resolved without the user. Never mark messages read.
  const details = emails.filter(
    (row) => row.has_ai_summary || (!row.is_sent && resolutionCandidate(row)),
  )
  for (let i = 0; i < details.length; i += 4) {
    signal.throwIfAborted()
    await Promise.all(
      details.slice(i, i + 4).map(async (mail) => {
        try {
          const detail = await jsonRequest(MESSAGES_API_URL + '/messages', {
            ...options,
            params: { id: mail.id, calendar: 'deferred' },
          })
          if (detail.thread_latest_message_id === mail.id) mail.summary = detail.thread_summary
          if (
            !mail.is_sent &&
            resolutionCandidate(mail) &&
            confirmedResolution(mail, detail, range.from)
          ) {
            mail.resolvedThread = detail.thread.map((row) => row.id)
          }
        } catch {
          partial = true
        }
      }),
    )
  }
  return { items, emails, partial }
}
