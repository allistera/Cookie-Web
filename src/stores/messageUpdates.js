import { useToastStore } from './toasts'

// Serializes toggleStar/setUnread's PATCH requests per message id so two
// rapid toggles reach the server in click order instead of racing - without
// this, a network reordering could leave the server holding the *first*
// click's value even though the UI (and the user's actual intent) reflects
// the second. Each map holds the tail of that message's update chain.
const pendingStarUpdates = new Map()
const pendingUnreadUpdates = new Map()
const pendingLabelUpdates = new Map()
const latestStarAction = new Map()
const pendingReadActions = new Map()
const settledReads = new Map()

// Keep the most recent successful write independent of the optimistic
// action. If that action fails, an older fetch still needs the success.
export function latestReadChange(id) {
  return pendingReadActions.get(id) ?? settledReads.get(id)
}

// A page requested before a write settled can still carry the previous
// state. Reads and removals share the sequence captured by inboxFetchSeq.
let inboxChangeSeq = 0

// A write can finish in IndexedDB. Until sent or discarded, the outbox
// supplies that change to later page loads, including across reloads.
export function finishReadChange(id, action) {
  action.settledSeq = ++inboxChangeSeq
  settledReads.set(id, action)
  if (pendingReadActions.get(id) === action) pendingReadActions.delete(id)
}

// Record only the change actually applied to the badge. A detached message
// can join a mailbox later without having changed its count.
export function adjustUnreadCount(store, action) {
  const before = store.unreadInboxCount
  store.unreadInboxCount = Math.max(0, before + (action.unread ? 1 : -1))
  action.delta = store.unreadInboxCount - before
}

// Inbox rows removed optimistically (Done, Report spam, Snooze) whose PATCH
// may not have landed when an inbox page was requested. Such a page still
// lists the row, and mergeInboxPage would put it straight back (it adds any
// incoming id it does not hold), so the row would linger until a reload.
// Each removal is logged here and dropped from every page whose fetch began
// before the server confirmed it; see dropPendingRemovals.
const inboxRemovals = new Map() // id -> { settledSeq: number | null }

// @param {string} id
// @param {Promise<unknown>} persistence resolves false (or rejects) when the
//   change did not land, in which case the row belongs in the list again.
function trackInboxRemoval(id, persistence) {
  const entry = { settledSeq: null }
  inboxRemovals.set(id, entry)
  persistence.then(
    (ok) => {
      if (inboxRemovals.get(id) !== entry) return
      if (ok === false) inboxRemovals.delete(id)
      else entry.settledSeq = ++inboxChangeSeq
    },
    () => {
      if (inboxRemovals.get(id) === entry) inboxRemovals.delete(id)
    },
  )
}

// Restored rows (undo, failure) belong in the list again.
function untrackInboxRemoval(id) {
  inboxRemovals.delete(id)
}

function inboxFetchSeq() {
  return inboxChangeSeq
}

/**
 * Filters a fetched inbox page against removals the fetch could not have
 * seen: any still pending, and any confirmed after the fetch began. A row
 * whose removal settled before the fetch started is the server's word again
 * (it may have been un-archived elsewhere), so it is kept and the log entry
 * cleared. Entries settled before the fetch that the page no longer lists are
 * confirmed gone and cleared too, keeping the log bounded.
 */
function dropPendingRemovals(rows, fetchSeq) {
  const kept = rows.filter((row) => {
    const entry = inboxRemovals.get(row.id)
    if (!entry) return true
    return entry.settledSeq !== null && entry.settledSeq <= fetchSeq
  })
  for (const [id, entry] of inboxRemovals) {
    if (entry.settledSeq !== null && entry.settledSeq <= fetchSeq) inboxRemovals.delete(id)
  }
  return kept
}
// Spam verdict PATCHes, serialized per message like stars and read state,
// and the latest setSpam action per message so a failed earlier request
// knows not to roll back a newer choice (the verdict value alone can't tell:
// spam → not spam → spam ends on the same value it started from).
const pendingSpamUpdates = new Map()
const latestSpamAction = new Map()

// @param {Map<string, Promise<unknown>>} pending
// @param {string} id
// @param {() => Promise<unknown>} run
function serializePerMessage(pending, id, run) {
  const chained = (pending.get(id) ?? Promise.resolve()).catch(() => {}).then(run)
  pending.set(id, chained)
  // The caller handles chained's own rejection; this bookkeeping branch must
  // not surface it a second time as an unhandled rejection.
  chained
    .finally(() => {
      if (pending.get(id) === chained) pending.delete(id)
    })
    .catch(() => {})
  return chained
}

// Every folder loader maps rows into its own objects, so the same message in
// Starred, a label, search results and the inbox is a different object in
// each list. Membership is therefore by id, and each list's own copy is
// what gets put back on Undo.
//
// Lists are named by state key and read again when they are changed: a refresh
// replaces the array, and putting a row back in the old one shows nothing.
function captureListPositions(store, email, keys) {
  return keys.map((key) => {
    const list = store[key]
    const index = list.findIndex((item) => item.id === email.id)
    return {
      key,
      contents: listContents(store, key),
      index,
      item: index > -1 ? list[index] : null,
      nextId: index > -1 ? list[index + 1]?.id : undefined,
    }
  })
}

// What a list that can be switched to other mail is showing.
function listContents(store, key) {
  if (key === 'traditionalEmails') return store.activeSearchQuery
  if (key === 'labelEmails') return store.labelFolderName
  if (key === 'doneEmails') return store.donePageIndex
  return null
}

function removeFromList(list, id) {
  const index = list.findIndex((item) => item.id === id)
  if (index > -1) list.splice(index, 1)
}

function removeFromCapturedLists(store, email, positions) {
  for (const { key } of positions) removeFromList(store[key], email.id)
}

function restoreCapturedLists(store, email, positions) {
  for (const { key, contents, index, item, nextId } of positions) {
    const list = store[key]
    if (index === -1 || contents !== listContents(store, key)) continue
    if (list.some((candidate) => candidate.id === email.id)) continue
    // Mail that arrived meanwhile moves the row it was above.
    const next = nextId === undefined ? -1 : list.findIndex(({ id }) => id === nextId)
    list.splice(next > -1 ? next : Math.min(index, list.length), 0, item ?? email)
  }
}

// Whether a due time still keeps a message in the Snoozed folder.
function isSnoozedAt(scheduledFor) {
  return Boolean(scheduledFor) && new Date(scheduledFor) > new Date()
}

// Whether a row held in traditionalEmails is an inbox row, for the unread
// badge. That list is the inbox except during a search, when it holds results
// from every folder; a result is one only if the inbox itself would list it
// (the server's received-inbox rule: not Done, sent, spam or snoozed).
export function isInboxRow(store, email) {
  if (!store.activeSearchQuery) return true
  return !email.isArchived && !email.isSent && !email.isSpam && !isSnoozedAt(email.scheduledFor)
}

function isWithheld(email) {
  return ['held', 'blocked'].includes(email?.screeningStatus)
}

function syncFolderMembership(list, email, belongs) {
  const index = list.findIndex((item) => item.id === email.id)
  if (belongs) {
    if (index === -1) list.unshift(email)
  } else if (index > -1) {
    list.splice(index, 1)
  }
}

// `persist` lets an action route its PATCHes through a per-message queue
// (see serializePerMessage) so rapid opposite actions reach the server in
// click order; it defaults to a plain updateMessage.
// `isCurrent` says whether the email still reflects this action when its
// request fails; a later action on the same message (rapid toggles) has
// already moved the state on, and rolling back would overwrite that choice.
function reversibleMessageUpdate(
  store,
  {
    email,
    apply,
    restore,
    changes,
    undoChanges,
    message,
    errorMessage,
    shouldNotify,
    persist,
    isCurrent = () => true,
  },
) {
  const generation = store.composeGeneration
  const currentAccount = () => generation === store.composeGeneration
  const send = persist ?? ((next) => store.updateMessage(email.id, next))
  // Resolved now, while the calling action has this store's Pinia active.
  const toasts = useToastStore()
  let undoRequested = false
  let toastId = null
  apply()

  const persistence = send(changes)
    .then(() => currentAccount())
    .catch((error) => {
      if (!currentAccount()) return false
      console.error(errorMessage, error)
      if (!undoRequested && isCurrent()) {
        restore()
        if (toastId !== null) toasts.dismissToast(toastId)
        store.notify(errorMessage, 'error')
      }
      return false
    })

  const undo = async () => {
    if (undoRequested || !currentAccount()) return
    undoRequested = true
    restore()
    if (!(await persistence) || !currentAccount()) return

    try {
      await send(undoChanges)
    } catch (error) {
      if (!currentAccount()) return
      console.error('Failed to undo email action:', error)
      if (isCurrent()) apply()
      store.notify('Failed to undo email action.', 'error')
    }
  }

  if (shouldNotify) {
    toastId = store.notify(message, 'info', { label: 'Undo', run: undo })
  }

  return { persistence, undo }
}

export function resetMessageUpdates() {
  pendingStarUpdates.clear()
  pendingUnreadUpdates.clear()
  pendingLabelUpdates.clear()
  pendingSpamUpdates.clear()
  latestStarAction.clear()
  pendingReadActions.clear()
  settledReads.clear()
  latestSpamAction.clear()
  inboxRemovals.clear()
}

export {
  dropPendingRemovals,
  inboxFetchSeq,
  pendingStarUpdates,
  pendingUnreadUpdates,
  serializePerMessage,
  pendingLabelUpdates,
  isWithheld,
  syncFolderMembership,
  latestStarAction,
  isSnoozedAt,
  untrackInboxRemoval,
  reversibleMessageUpdate,
  trackInboxRemoval,
  captureListPositions,
  removeFromList,
  removeFromCapturedLists,
  restoreCapturedLists,
  latestSpamAction,
  pendingSpamUpdates,
  pendingReadActions,
}
