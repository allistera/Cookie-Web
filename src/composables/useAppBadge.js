import { watch, onScopeDispose } from 'vue'
import { clearAppBadge, setAppBadge, setDesktopLatestMail } from '../lib/appBadge'

// The newest unread mail in the loaded inbox, or null. Search results fill
// the same list, so there is no telling while a search is showing.
function newestUnread(store) {
  if (store.activeSearchQuery) return null
  const emails = store.inboxPause ? store.importantInboxEmails : store.traditionalEmails
  let newest = null
  for (const email of emails) {
    if (!email.unread || email.isSent) continue
    if (!newest || Date.parse(email.sentAt) > Date.parse(newest.sentAt)) newest = email
  }
  return newest
}

// Badges the installed app's icon with the total unread inbox count —
// distinct from useTitleUnreadBadge's tab-title badge, which only counts
// mail that arrived while the tab was hidden. The Dock/taskbar icon has no
// such "while backgrounded" concept, so it always reflects the live count.
//
// Cookie Desktop turns a rising count into a notification, so each count is
// preceded by the newest unread mail for it to show.
export function useAppBadge(
  store,
  { set = setAppBadge, clear = clearAppBadge, setLatestMail = setDesktopLatestMail } = {},
) {
  let hasReported = false
  watch(
    [
      () => store.isInboxStateLoaded || store.isInboxLoaded,
      () => store.visibleUnreadCount,
      () => newestUnread(store)?.id,
    ],
    ([ready, count]) => {
      // Wait for real mailbox state before reporting 0 so Cookie Desktop keeps
      // its initial baseline as null and never fires a bogus startup notification.
      if (!ready) {
        if (hasReported) {
          hasReported = false
          setLatestMail(null)
          clear()
        }
        return
      }
      hasReported = true
      setLatestMail(newestUnread(store))
      set(count)
    },
    { immediate: true },
  )

  onScopeDispose(() => clear())
}
