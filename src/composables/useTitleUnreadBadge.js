import { watch, onScopeDispose } from 'vue'

// Gmail-style tab badge: while the tab is hidden, prefixes the document title
// with the number of unread emails that arrived since the tab was last
// visible — "(2) Cookie AI Inbox - Workspace Intelligence" — and restores the
// plain title when the user returns. The count is a delta against the unread
// count snapshotted when the tab went hidden, so messages read on another
// device while away shrink the badge instead of leaving it stale.
export function useTitleUnreadBadge(store) {
  const baseTitle = document.title
  // Unread count at the moment the tab went hidden; null while visible.
  let hiddenBaseline = document.hidden ? store.visibleUnreadCount : null

  function render() {
    const newCount =
      hiddenBaseline === null ? 0 : Math.max(0, store.visibleUnreadCount - hiddenBaseline)
    document.title = newCount > 0 ? `(${newCount}) ${baseTitle}` : baseTitle
  }

  function onVisibilityChange() {
    hiddenBaseline = document.hidden ? store.visibleUnreadCount : null
    render()
  }

  document.addEventListener('visibilitychange', onVisibilityChange)

  // A pause in another tab changes which messages are counted. Start a
  // fresh baseline so switching back to all mail cannot look like an arrival.
  // Reset again when a paused tab first loads its Important inbox rows.
  watch(() => store.inboxPause && store.isInboxLoaded, onVisibilityChange)
  watch(() => store.visibleUnreadCount, render)

  onScopeDispose(() => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    document.title = baseTitle
  })
}
