import { addDays, dateFromIso, toIso } from '../tasks/taskSchedule'
import { isSomeday } from '../tasks/taskSomeday'
import { dueLabel, todayRows } from './today'

const leave =
  /\b(?:annual leave|on leave|out of (?:the )?office|ooo|pto|vacation|on holiday|time off)\b/i

// Plan has already split multi-day events into their local calendar days.
export function recentAbsence(pieces, settings, today) {
  const dates = [
    ...new Set(
      pieces
        .filter((row) => row.allDay && !row.taskId && row.date <= today && leave.test(row.title))
        .map((row) => row.date),
    ),
  ]
    .sort()
    .reverse()
  let last = dates.length ? { from: dates[0], to: dates[0], source: 'calendar' } : null
  for (const day of dates.slice(1)) {
    if (addDays(day, 1) !== last.from) break
    last.from = day
  }
  const { startDate, endDate } = settings
  if (
    dateFromIso(startDate) &&
    dateFromIso(endDate) &&
    startDate <= today &&
    startDate <= endDate
  ) {
    const to = endDate > today ? today : endDate
    if (!last || to > last.to) last = { from: startDate, to, source: 'out of office' }
  }
  return last
}

export function sinceDay(preset, today) {
  const days = preset === 'friday' ? (dateFromIso(today).getDay() + 2) % 7 || 7 : 1
  return { from: addDays(today, -days), to: today }
}

export function dateSpan({ from, to }, today) {
  const format = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: from.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric',
  })
  const end = format.format(dateFromIso(to))
  if (from === to) return end
  const start =
    from.slice(0, 7) === to.slice(0, 7)
      ? dateFromIso(from).getDate()
      : format.format(dateFromIso(from))
  return start + ' to ' + end
}

// Extract the actual sentence. Questions, proposed changes and negated
// decisions must not be presented as something that has happened.
const decision =
  /\b(?:we (?:have )?(?:decided|agreed|approved|chose)|it was (?:agreed|decided)|has been approved|decision taken|final decision|approved(?=:))\b/i
const changed =
  /\b(?:cancelled|canceled|rescheduled|postponed|has moved|moved (?:from|to)|updated invitation)\b/i
const meeting =
  /\b(?:invite|invitation|meeting|call|appointment|standup|stand-up|sync|catch-up|review|workshop|interview|conference)\b/i
const deadline =
  /\b(?:deadline|due (?:on|by|tomorrow|today|next|\d{1,2})|(?:respond|submit|reply|send|pay|complete) by)\b/i
const request =
  /\b(?:(?:can|could|would) you (?:please )?|please (?:review|reply|respond|confirm|send|sign|approve|submit))\b/i
const settled =
  /\b(?:has been resolved|is (?:now )?(?:resolved|sorted|fixed)|we(?:'ve| have) (?:resolved|sorted|fixed)|no (?:further )?action (?:is )?(?:needed|required)|all sorted|problem solved|resolved(?=:))\b/i

function extract(text, pattern) {
  return text
    ?.replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .find(
      (line) =>
        pattern.test(line) &&
        !/\?|\b(?:not|never|if|unless|might|could|hasn't|haven't|wasn't)\b/i.test(line),
    )
    ?.trim()
}

export function resolutionCandidate(mail) {
  return extract(mail.snippet, settled) || extract(mail.subject, settled)
}

export function confirmedResolution(mail, detail, from) {
  // The reader returns at most 50 messages. A longer thread may hide a reply.
  return (
    detail.thread_latest_message_id === mail.id &&
    detail.thread?.length > 1 &&
    detail.thread.length < 50 &&
    !detail.thread.some(
      (row) => row.is_sent && (!row.sent_at || toIso(new Date(row.sent_at)) >= from),
    )
  )
}

const mailLink = (id) => ({ path: '/mail/inbox', query: { open: id, linked: '1' } })
const taskRoute = (task) => ({
  name: 'tasks',
  query: { project: task.projectId ?? 'inbox', task: task.id },
})

function meetingChange(mail) {
  const text = extract(mail.subject, changed) || extract(mail.snippet, changed)
  if (
    !text ||
    (!meeting.test(mail.subject + ' ' + mail.snippet) &&
      !/^(?:cancelled|canceled|rescheduled|updated invitation):/i.test(mail.subject))
  )
    return null
  return text
}

export function awayBriefing({ range, today, activity, tasks, commitments, gathered, pieces }) {
  const { from, to } = range
  const within = (day) => day >= from && day <= to
  const during = (at) => at && within(toIso(new Date(at)))
  const { items, emails } = activity
  const sources = new Set(items.filter((row) => row.kind.startsWith('mail_')).map((row) => row.ref))
  const decisions = [],
    changes = [],
    deadlines = [],
    resolved = []
  const requests = []
  const open = new Set(commitments.map((row) => row.message.id))
  const done = new Set()
  const listed = new Set()
  // A later resolution closes earlier requests in the same conversation,
  // unless a specific commitment is still open on one of its messages.
  for (const mail of emails) {
    if (
      !sources.has(mail.id) ||
      !mail.resolvedThread ||
      mail.resolvedThread.some((id) => open.has(id))
    )
      continue
    for (const id of mail.resolvedThread) done.add(id)
    resolved.push({
      key: mail.id,
      to: mailLink(mail.id),
      title: mail.subject || 'No subject',
      detail: resolutionCandidate(mail),
    })
  }
  for (const mail of emails) {
    if (!sources.has(mail.id)) continue
    const entry = {
      key: mail.id,
      to: mailLink(mail.id),
      detail: mail.from_name || mail.from_address || mail.subject,
    }
    const change = meetingChange(mail)
    if (change) {
      const event = pieces.find(
        (item) =>
          !item.taskId &&
          !item.bufferFor &&
          item.title &&
          change.toLowerCase().includes(item.title.toLowerCase()),
      )
      changes.push({
        ...entry,
        title: change,
        detail: mail.snippet || entry.detail,
        plan:
          event && !/cancel+ed/i.test(change)
            ? {
                name: 'calendar',
                query: { date: event.date, event: (event.segmentOf ?? event).id },
              }
            : null,
      })
    }
    const agreed =
      extract(mail.summary, decision) ||
      extract(mail.snippet, decision) ||
      extract(mail.subject, decision)
    if (agreed) decisions.push({ ...entry, title: agreed })
    const due = extract(mail.snippet, deadline) || extract(mail.subject, deadline)
    if (
      !mail.is_sent &&
      !mail.is_archived &&
      !mail.scheduled_for &&
      !change &&
      !done.has(mail.id) &&
      (due || request.test(mail.snippet))
    ) {
      requests.push({
        ...entry,
        messageId: mail.id,
        title: mail.subject || 'No subject',
        detail: mail.snippet,
      })
    }
    if (due && !change && !done.has(mail.id)) {
      deadlines.push({ ...entry, title: due })
      listed.add(mail.id)
    }
  }

  const rows = todayRows(
    gathered.tasks.filter((row) => row.message_id),
    commitments,
    gathered.digest,
  )
  const attention = []
  for (const row of rows) {
    if (!sources.has(row.messageId) || done.has(row.messageId)) continue
    const link = mailLink(row.messageId)
    const detail = [row.due && dueLabel(row.due, today) + '.', row.summary]
      .filter(Boolean)
      .join(' ')
    attention.push({ ...row, detail, to: link })
    if (row.due && !listed.has(row.messageId)) {
      deadlines.push({ key: row.key, title: row.title, detail: dueLabel(row.due, today), to: link })
      listed.add(row.messageId)
    }
  }
  const covered = new Set(attention.map((row) => row.messageId))
  attention.push(...requests.filter((row) => !covered.has(row.messageId)))
  const activityByTask = new Map()
  const completed = []
  for (const row of items) {
    if (!row.kind.startsWith('task_') || (row.ref && activityByTask.has(row.ref))) continue
    if (row.ref) activityByTask.set(row.ref, row)
    if (row.kind === 'task_completed') completed.push(row)
  }
  const outstanding = []
  for (const task of tasks) {
    if (task.completedAt || task.kind === 'divider') continue
    const due = isSomeday(task.dueDate) ? null : task.dueDate
    if (!due) continue
    const added = during(task.createdAt) || activityByTask.get(task.id)?.kind === 'task_created'
    if (!added && !within(due) && activityByTask.get(task.id)?.kind !== 'task_reopened') continue
    const entry = {
      key: 'task:' + task.id,
      title: task.content,
      task,
      due,
      to: taskRoute(task),
      detail: [due && dueLabel(due, today), task.dueTime].filter(Boolean).join(' · '),
    }
    outstanding.push(entry)
    if (added && due) deadlines.push(entry)
    if (!task.parentId) attention.push(entry)
  }
  attention.sort((a, b) => (a.due || 'z').localeCompare(b.due || 'z'))
  return { decisions, attention, changes, deadlines, completed, outstanding, resolved }
}
