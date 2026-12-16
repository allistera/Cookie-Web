import { mapEmailRow } from './mailboxModel'
import {
  adjustUnreadCount,
  dropPendingRemovals,
  latestUnreadAction,
  pendingStarUpdates,
  pendingUnreadUpdates,
} from './messageUpdates'

// A partial refresh replaces the whole badge but keeps older rows. Retain
// their server flags so we can account for queued changes exactly once.
const serverUnread = new WeakMap()

export function applyInboxPage(store, page, queued, fetchSeq, mode) {
  const { emails, nextCursor, unreadCount } = page
  const incoming = dropPendingRemovals(emails.map(mapEmailRow), fetchSeq)
  const existing = store.traditionalEmails
  const append = mode === 'append'
  const refresh = mode === 'refresh'
  const start = append ? existing.length : 0
  if (append) {
    // New mail can shift a row from an earlier page past the cursor.
    const loadedIds = new Set(existing.map((email) => email.id))
    existing.push(...incoming.filter((email) => !loadedIds.has(email.id)))
  } else if (refresh) {
    store.traditionalEmails = mergeInboxPage(
      existing,
      incoming,
      pendingStarUpdates,
      pendingUnreadUpdates,
      {
        complete: !nextCursor,
        keepId: store.openEmailId,
      },
    )
  } else {
    store.traditionalEmails = incoming
  }
  if (!refresh || !nextCursor || existing.length <= incoming.length) {
    store.emailsCursor = nextCursor ?? null
    store.hasMoreEmails = Boolean(nextCursor)
  }

  // A refresh keeps the optimistic badge while any read is in flight.
  const resetCount =
    !append && (!refresh || (Number.isFinite(unreadCount) && !pendingUnreadUpdates.size))
  if (resetCount) {
    store.unreadInboxCount = Number.isFinite(unreadCount)
      ? unreadCount
      : incoming.filter((row) => row.unread).length
  }
  const reads = new Map(queued.map(({ payload }) => [payload.id, payload.is_unread]))
  const rows = store.traditionalEmails
  for (let i = start; i < rows.length; i++) {
    const row = rows[i]
    // Refreshed rows lead the merged list, followed by any retained pages.
    if (append) serverUnread.set(row, row.unread)
    else if (i < incoming.length) serverUnread.set(row, incoming[i].unread)

    const latest = latestUnreadAction.get(row.id)
    const queuedRead = reads.get(row.id)
    // An action overlapping the request is newer than either snapshot.
    const action = latest?.settledSeq > fetchSeq ? latest : { unread: queuedRead }
    if (action.unread === undefined) continue
    row.unread = action.unread
    const original = serverUnread.get(row)
    if (original === undefined || original === action.unread) continue
    if (resetCount || (append && queuedRead !== undefined && !action.delta)) {
      adjustUnreadCount(store, action)
    }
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
