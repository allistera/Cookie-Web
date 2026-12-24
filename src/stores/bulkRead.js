import { allEmailLists } from './mailboxModel'
import { adjustUnreadCount, isInboxRow, pendingReadActions } from './messageUpdates'

// Outside the store so only the inbox view's chunk carries it, not the entry.

// The most ids the messages Worker accepts in one PATCH.
const MAX_PATCH_IDS = 100

// matchingEmailCopies for many emails in one pass over the lists.
function matchingCopiesById(store, emails) {
  const copies = new Map(emails.map((email) => [email.id, new Set([email])]))
  for (const list of allEmailLists(store)) {
    for (const item of list) copies.get(item.id)?.add(item)
  }
  return copies
}

// setUnread(email, false) for many emails, in batch requests. Every batch
// starts at once, so all of them are protected from a refresh from the
// outset, and each one that fails reverts only its own emails. Resolves
// true when every batch was accepted.
export async function markRead(store, emails) {
  const generation = store.composeGeneration
  const unread = emails.filter((email) => email.unread)
  if (!unread.length) return true
  const copies = matchingCopiesById(store, unread)
  const loadedIds = new Set(store.traditionalEmails.map((item) => item.id))
  const batches = []
  for (let i = 0; i < unread.length; i += MAX_PATCH_IDS) {
    batches.push(unread.slice(i, i + MAX_PATCH_IDS))
  }
  const results = await Promise.all(
    batches.map(async (batch) => {
      const request = store.sendMessagesPatchSerialized(
        batch.map((email) => email.id),
        { is_unread: false },
      )
      // The call above has registered each email's read action already.
      const actions = batch.map(
        (email) => pendingReadActions.get(email.id) ?? { unread: false, delta: 0 },
      )
      batch.forEach((email, index) => {
        for (const copy of copies.get(email.id)) copy.unread = false
        if (loadedIds.has(email.id) && isInboxRow(store, email))
          adjustUnreadCount(store, actions[index])
      })
      try {
        await request
        return true
      } catch (error) {
        if (generation !== store.composeGeneration) return false
        console.error('Failed to mark messages as read:', error)
        // The failed request has dropped its own actions, so one still
        // pending is a later toggle, which has moved past this one.
        const reverted = batch.filter((email) => !pendingReadActions.has(email.id))
        const current = matchingCopiesById(store, reverted)
        batch.forEach((email, index) => {
          if (!current.has(email.id)) return
          for (const copy of current.get(email.id)) copy.unread = true
          store.unreadInboxCount = Math.max(0, store.unreadInboxCount - actions[index].delta)
        })
        return false
      }
    }),
  )
  const succeeded = results.every(Boolean)
  if (!succeeded && generation === store.composeGeneration)
    store.notify('Failed to mark messages as read.', 'error')
  return succeeded
}
