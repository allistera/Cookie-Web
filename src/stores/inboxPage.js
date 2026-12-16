import { writeOfflineCache } from '../lib/offlineCache'
import { pendingOutboxEntries } from '../lib/outbox'
import { MESSAGE_PATCH, mapEmailRow } from './mailboxModel'
import {
  adjustUnreadCount,
  dropPendingRemovals,
  inboxFetchSeq,
  latestReadChange,
  pendingStarUpdates,
  pendingUnreadUpdates,
} from './messageUpdates'

// A partial refresh supplies a new mailbox total but no flags for retained
// rows. Recheck pages with queued or overlapping reads once per cursor,
// so a change already included in the new total doesn't get counted twice.
const rowCursors = new WeakMap()

async function checkRetainedReads(store, { page, queued, fetchSeq }) {
  if (!page.nextCursor || !Number.isFinite(page.unreadCount)) return {}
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
    if (latestReadChange(row.id)?.settledSeq > fetchSeq) ids.add(row.id)
    if (ids.has(row.id)) cursors.add(rowCursors.get(row) ?? page.nextCursor)
  }
  if (!cursors.size) return {}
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
      const latest = latestReadChange(email.id)
      if (latest?.settledSeq > fetchSeq && latest.unread === email.is_unread) recheckTotal = true
    }
  }
  return { retainedReads, recheckTotal }
}

// A later page may already reflect a read that the first page's total
// predates. Retry the whole snapshot once, pairing the new total with
// fresh row flags, outbox entries and the new request's starting sequence.
export async function reconcileRefresh(store, snapshot, superseded) {
  const first = await checkRetainedReads(store, snapshot)
  if (!first.recheckTotal || superseded()) return { ...snapshot, ...first }

  const fetchSeq = inboxFetchSeq()
  const [page, queued] = await Promise.all([
    store.fetchEmailPage().catch(() => null),
    pendingOutboxEntries(MESSAGE_PATCH),
  ])
  if (!page || superseded()) return { ...snapshot, ...first }
  const retry = { page, queued, fetchSeq }
  return { ...retry, ...(await checkRetainedReads(store, retry)) }
}

export function applyInboxPage(
  store,
  mode,
  { page, queued, fetchSeq, before, owner, retainedReads, recheckTotal },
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

  // Keep the optimistic badge while reads are in flight or if the retry
  // still raced an edit. The next refresh can take a stable total.
  const rows = store.traditionalEmails
  const unverifiedRead =
    refresh &&
    rows.some(
      (row, i) =>
        i >= incoming.length &&
        latestReadChange(row.id)?.settledSeq > fetchSeq &&
        !retainedReads?.has(row.id),
    )
  const resetCount =
    !append &&
    (!refresh ||
      (Number.isFinite(unreadCount) &&
        !pendingUnreadUpdates.size &&
        !unverifiedRead &&
        !recheckTotal))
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

    const latest = latestReadChange(row.id)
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
  if (!append) {
    store.applyFolderCounts(page)
    if (page.userId) store.userId = page.userId
    store.isInboxStateLoaded = true
    if (!refresh) store.isInboxLoaded = true
    writeOfflineCache('inbox:page', page, owner)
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
