// Inbox tab ids. Important and Other are fixed; other categories get their own.
// Category ids are stable across renames and cannot collide with fixed tabs.
export const PRIORITY_TAB = 'priority'
export const OTHER_TAB = 'other'
export const inboxTabForCategory = (id) => `category:${id}`
export const isImportantCategory = (category) =>
  category?.name?.trim().toLowerCase() === 'important'

// Outbox kind for message flag changes (star, read, done, snooze) made while
// the messages Worker was unreachable. The payload is the PATCH body itself:
// { id, ...changes }, so later changes to the same message coalesce over
// earlier ones.
export const MESSAGE_PATCH = 'message-patch'

// Lays queued message changes over the raw rows of a cached list page, so a
// star or Done made offline survives a reload that hydrates from the cache.
// On an inbox page (inboxPage), rows a queued change archived or snoozed
// into the future leave the list the way the live inbox drops them; the
// folders that list Done and Snoozed mail keep them.
export function applyQueuedMessageChanges(
  rows,
  entries,
  { inboxPage = false, folder = null, now = Date.now() } = {},
) {
  if (!entries.length) return rows
  const changes = new Map(entries.map(({ payload }) => [payload.id, payload]))
  const FIELDS = ['is_starred', 'is_unread', 'is_archived', 'scheduled_for', 'is_deleted']
  return rows
    .map((row) => {
      const change = changes.get(row.id)
      if (!change) return row
      const next = { ...row }
      for (const field of FIELDS) if (change[field] !== undefined) next[field] = change[field]
      if (change.is_spam !== undefined) {
        next.spam_verdict = change.is_spam ? 'spam' : 'not_spam'
      }
      return next
    })
    .filter((row) => {
      if (!changes.has(row.id)) return true
      if (row.is_deleted) return false
      if (inboxPage) {
        if (row.is_archived || row.spam_verdict === 'spam') return false
        return !row.scheduled_for || new Date(row.scheduled_for).getTime() <= now
      }
      if (folder === 'starred') return Boolean(row.is_starred)
      if (folder === 'spam') return row.spam_verdict === 'spam' && !row.is_archived
      if (folder === 'snoozed') {
        return (
          row.spam_verdict !== 'spam' &&
          !row.is_archived &&
          Boolean(row.scheduled_for) &&
          new Date(row.scheduled_for).getTime() > now
        )
      }
      if (folder === 'done') return Boolean(row.is_archived)
      return true
    })
}

// Hoisted formatter instances: toLocale* constructs a formatter internally on
// every call, and formatEmailDate runs once per row on every inbox load and
// realtime refresh.
const EMAIL_TIME_FMT = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })
const EMAIL_DAY_FMT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })

// "3:54 pm" for today, "5 Jul" for anything older — Notion Mail style.
export function formatEmailDate(isoString) {
  const sentAt = new Date(isoString)
  if (Number.isNaN(sentAt.getTime())) return ''
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  if (sentAt >= startOfToday) {
    return EMAIL_TIME_FMT.format(sentAt).toLowerCase().replace(/\s/g, ' ')
  }
  return EMAIL_DAY_FMT.format(sentAt)
}

// The recipients column is a {to, cc, bcc} object of {name, address} entries.
// Keep the To and Cc lists (Bcc is never shared back out) so the reader can
// address a reply-all without another round trip.
function mapRecipientList(entries) {
  return (Array.isArray(entries) ? entries : [])
    .map((entry) => ({ name: entry?.name || null, address: String(entry?.address ?? '').trim() }))
    .filter((entry) => entry.address)
}

// Maps a GET /emails (or /search) row to the shape the views render. Exported
// for the combined /search results page (stores/search.js's mail rows come
// from the same backend row shape) so it doesn't duplicate this mapping.
export function mapEmailRow(message) {
  const firstRecipient = message.recipients?.to?.[0] ?? null
  return {
    id: message.id,
    sender: message.from_name || message.from_address,
    address: message.from_address,
    screeningStatus: message.screening_status ?? 'allowed',
    // Outbound rows render "To: <recipient>" instead of the sender.
    isSent: Boolean(message.is_sent),
    to: firstRecipient ? firstRecipient.name || firstRecipient.address : null,
    recipients: {
      to: mapRecipientList(message.recipients?.to),
      cc: mapRecipientList(message.recipients?.cc),
    },
    subject: message.subject,
    snippet: message.snippet,
    // The line under the subject in the list: the classifier's preview of
    // what the subject leaves out, or the start of the body for mail that
    // has none (sent mail, and mail received before previews were written).
    preview: String(message.ai_preview ?? '').trim() || String(message.snippet ?? '').trim(),
    body: message.body_text,
    sentAt: message.sent_at,
    date: formatEmailDate(message.sent_at),
    unread: message.is_unread,
    starred: message.is_starred,
    scheduledFor: message.scheduled_for ?? null,
    followUpAt: message.follow_up_at ?? null,
    readAt: null,
    readCount: 0,
    // Whether the message has an HTML body (cheap boolean from the list
    // endpoint). Lets the reader show a spinner during the on-demand body fetch
    // instead of flashing the plain-text fallback before the iframe swaps in.
    hasHtml: Boolean(message.has_html),
    // List endpoints expose only fresh thread-summary presence, never its text.
    hasAiSummary: Boolean(message.has_ai_summary),
    hasAttachments: Boolean(message.has_attachments),
    // The AI classifier's verdict, or the user's own report (see setSpam).
    // Drives the reader's Report spam / Not spam toggle wherever the row is
    // listed (Starred, labels and search include spam; the inbox does not).
    isSpam: message.spam_verdict === 'spam',
    // The ingest classifier's low/normal/high rating, reduced to the one
    // question the inbox asks: does this belong in the Important tab?
    isPriority: message.priority === 'high',
    // Starred, label and search lists span Done, and the Spam and Snoozed
    // folders exclude it, so count adjustments need to know.
    isArchived: Boolean(message.is_archived),
    labels: message.labels || [],
    category: message.category ?? null,
  }
}

function allEmailLists(store) {
  return [
    store.traditionalEmails,
    store.starredEmails,
    store.labelEmails,
    store.sentEmails,
    store.spamEmails,
    store.screeningEmails,
    store.blockedEmails,
    store.snoozedEmails,
    store.doneEmails,
  ]
}

function matchingEmailCopies(store, email) {
  const seen = new Set()
  const matches = []
  if (email) {
    seen.add(email)
    matches.push(email)
  }
  for (const list of allEmailLists(store)) {
    for (const item of list) {
      if (item.id === email.id && !seen.has(item)) {
        seen.add(item)
        matches.push(item)
      }
    }
  }
  return matches
}

// Every cached copy of an email (the open reader can hold a different object
// than the list rows), so an importance change moves it between inbox tabs
// everywhere at once.
function setImportanceFields(store, email, isPriority, category) {
  for (const row of matchingEmailCopies(store, email)) {
    row.isPriority = isPriority
    row.category = category
  }
}

// mapEmailRow builds labels, recipients and category afresh for every row, so
// a refresh that returns identical data would still hand each existing row
// three new object references. Vue treats that as a change and re-renders
// every visible EmailRow on every Realtime ping. Compare those fields by
// value and leave the existing reference in place when nothing moved.
function deepEqual(a, b) {
  if (Object.is(a, b)) return true
  if (a == null || b == null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false
    }
    return true
  }
  if (
    Object.prototype.toString.call(a) !== '[object Object]' ||
    Object.prototype.toString.call(b) !== '[object Object]'
  ) {
    return false
  }
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  for (const key of keysA) {
    if (!Object.hasOwn(b, key) || !deepEqual(a[key], b[key])) return false
  }
  return true
}

const COMPOSITE_FIELDS = new Set(['labels', 'recipients', 'category'])

function assignChangedFields(target, row) {
  for (const key of Object.keys(row)) {
    const next = row[key]
    if (COMPOSITE_FIELDS.has(key)) {
      if (deepEqual(target[key], next)) continue
    } else if (Object.is(target[key], next)) continue
    target[key] = next
  }
}

// incoming is a fresh copy of the newest rows. A held row it no longer lists
// is gone (Done, spam or snoozed elsewhere) when it sat among rows the page
// did return, or when the page is the whole inbox (`complete`); rows past the
// last one the page returned belong to later pages and are kept. `keepId`
// (the open email) survives a partial page too: openEmailFromSearch puts an
// older row at the top, out of page order, and dropping it would close the
// reader.
export function mergeInboxPage(
  existing,
  incoming,
  pendingStarIds,
  pendingUnreadIds,
  { complete = false, keepId = null } = {},
) {
  const previousById = new Map(existing.map((email) => [email.id, email]))
  const incomingIds = new Set(incoming.map((email) => email.id))
  const page = incoming.map((row) => {
    const previous = previousById.get(row.id)
    if (!previous) return row
    const keepStarred = pendingStarIds?.has(previous.id)
    const keepUnread = pendingUnreadIds?.has(previous.id)
    const starred = previous.starred
    const unread = previous.unread
    assignChangedFields(previous, row)
    if (keepStarred) previous.starred = starred
    if (keepUnread) previous.unread = unread
    return previous
  })
  let windowEnd = complete ? existing.length - 1 : -1
  existing.forEach((email, index) => {
    if (incomingIds.has(email.id)) windowEnd = Math.max(windowEnd, index)
  })
  return page.concat(
    existing.filter(
      (email, index) =>
        !incomingIds.has(email.id) && (index > windowEnd || (!complete && email.id === keepId)),
    ),
  )
}

export { setImportanceFields, matchingEmailCopies }
