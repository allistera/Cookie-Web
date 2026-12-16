import { watch, onScopeDispose } from 'vue'
import { clearAppBadge, setAppBadge, setDesktopLatestMail } from '../lib/appBadge'

// The newest unread mail in the loaded inbox, or null. Search results fill
// the same list, so there is no telling while a search is showing. Mail held
// by a paused inbox is left out, as it is from the count.
function newestUnread(store) {
  if (store.activeSearchQuery) return null
  const held = new Set(store.heldEmails)
  let newest = null
  for (const email of store.traditionalEmails) {
    if (!email.unread || email.isSent || held.has(email)) continue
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
  watch(
    [() => store.visibleUnreadCount, () => newestUnread(store)?.id],
    ([count]) => {
      setLatestMail(newestUnread(store))
      set(count)
    },
    { immediate: true },
  )

  onScopeDispose(() => clear())
}
