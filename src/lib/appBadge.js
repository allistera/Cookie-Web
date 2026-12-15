// Web Badging API: badges the app icon (macOS Dock, Windows taskbar, Android
// home screen) once Cookie is installed as a PWA. A no-op in an ordinary
// browser tab, where there is no icon to badge.
function resolveNavigator(nav) {
  return nav ?? globalThis.navigator ?? null
}

/** @internal */
export function appBadgeSupported(nav = resolveNavigator()) {
  return Boolean(nav && 'setAppBadge' in nav && 'clearAppBadge' in nav)
}

export function setAppBadge(count, nav = resolveNavigator()) {
  if (!appBadgeSupported(nav)) return
  const safeCount = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0
  const request = safeCount > 0 ? nav.setAppBadge(safeCount) : nav.clearAppBadge()
  request?.catch?.((error) => console.error('Failed to update app badge:', error))
}

export function clearAppBadge(nav = resolveNavigator()) {
  if (!appBadgeSupported(nav)) return
  nav.clearAppBadge()?.catch?.((error) => console.error('Failed to clear app badge:', error))
}

// Cookie Desktop notifies about new mail itself, from the badge count. Told
// the newest unread mail before each count, it can say which mail arrived
// instead of only how many. A no-op anywhere else.
export function setDesktopLatestMail(mail, desktop = globalThis.__cookieDesktop) {
  desktop?.setLatestMail?.(
    mail ? { id: String(mail.id), subject: mail.subject ?? '', preview: mail.preview ?? '' } : null,
  )
}
