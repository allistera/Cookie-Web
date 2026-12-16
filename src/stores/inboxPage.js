import { mapEmailRow } from './mailboxModel'
import {
  adjustUnreadCount,
  dropPendingRemovals,
  latestUnreadAction,
  pendingStarUpdates,
  pendingUnreadUpdates,
} from './messageUpdates'

// A partial refresh supplies a new mailbox total but no flags for retained
// rows. Recheck pages with queued or overlapping reads once per cursor,
// so a change already included in the new total doesn't get counted twice.
const rowCursors = new WeakMap()

export async function reconcileRefresh(store, page, queued, fetchSeq, superseded) {
  if (!page.nextCursor || !Number.isFinite(page.unreadCount)) return { page }
  const ids = new Set(
    queued
      .filter(({ payload }) => payload.is_unread !== undefined)
      .map(({ payload }) => payload.id),
  )
  const firstPage = new Set(page.emails.map((row) => row.id))
  const cursors = new Set()
  for (const row of store.traditionalEmails) {
    if (firstPage.has(row.id)) continue
    // The outbox snapshot predates edits that completed during this fetch.
    if (latestUnreadAction.get(row.id)?.settledSeq > fetchSeq) ids.add(row.id)
    if (ids.has(row.id)) cursors.add(rowCursors.get(row) ?? page.nextCursor)
  }
  if (!cursors.size) return { page }
  // A failed lookup must not discard the fresh first page. Only correct
  // its total for flags we could verify on this refresh.
  const pages = await Promise.allSettled(
    [...cursors].map((before) => store.fetchEmailPage({ before })),
  )
  const retainedReads = new Map()
  let recheckTotal = false
  for (const result of pages) {
    if (result.status !== 'fulfilled') continue
    for (const email of result.value.emails) {
      if (!ids.has(email.id)) continue
      retainedReads.set(email.id, email.is_unread)
      const latest = latestUnreadAction.get(email.id)
      if (latest?.settledSeq > fetchSeq && latest.unread === email.is_unread) recheckTotal = true
    }
  }
  // The later page can already reflect an edit that the first page's
  // count predates. Read the total again once in that case, falling back
  // to the optimistic count if the request fails.
  if (recheckTotal && !superseded()) {
    const fresh = await store.fetchEmailPage().catch(() => null)
    return { page: fresh ?? { ...page, unreadCount: undefined }, retainedReads }
  }
  return { page, retainedReads }
}

export function applyInboxPage(
  store,
  page,
  queued,
  fetchSeq,
  mode,
  { before, retainedReads } = {},
) {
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

  // Keep the optimistic badge while a read is in flight or if a later
  // page changed after we chose which cursors to recheck.
  const rows = store.traditionalEmails
  const unverifiedRead =
    refresh &&
    rows.some(
      (row, i) =>
        i >= incoming.length &&
        latestUnreadAction.get(row.id)?.settledSeq > fetchSeq &&
        !retainedReads?.has(row.id),
    )
  const resetCount =
    !append &&
    (!refresh || (Number.isFinite(unreadCount) && !pendingUnreadUpdates.size && !unverifiedRead))
  if (resetCount) {
    store.unreadInboxCount = Number.isFinite(unreadCount)
      ? unreadCount
      : incoming.filter((row) => row.unread).length
  }
  const reads = new Map(queued.map(({ payload }) => [payload.id, payload.is_unread]))
  for (let i = start; i < rows.length; i++) {
    const row = rows[i]
    // Refreshed rows lead the merged list, followed by any retained pages.
    if (append) rowCursors.set(row, before)
    else if (i < incoming.length) rowCursors.delete(row)

    const latest = latestUnreadAction.get(row.id)
    const queuedRead = reads.get(row.id)
    // An action overlapping the request is newer than either snapshot.
    const action = latest?.settledSeq > fetchSeq ? latest : { unread: queuedRead }
    if (action.unread === undefined) continue
    const original = append
      ? row.unread
      : i < incoming.length
        ? incoming[i].unread
        : retainedReads?.get(row.id)
    row.unread = action.unread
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
