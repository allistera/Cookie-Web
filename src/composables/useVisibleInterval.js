import { onBeforeUnmount } from 'vue'

function isWindowVisible() {
  if (document.visibilityState !== 'visible') return false
  const desktop = globalThis.__cookieDesktop
  if (desktop?.isWindowVisible && !desktop.isWindowVisible()) return false
  return true
}

// Runs `tick` every `ms` while the tab (and Desktop window, when running in
// Cookie Desktop) is visible, and when the user returns to it if at least
// `minVisibleGapMs` has elapsed since the last run.
export function useVisibleInterval(tick, ms, { minVisibleGapMs = 0 } = {}) {
  let lastRunAt = Date.now()
  const run = (fromVisibility = false) => {
    if (!isWindowVisible()) return
    const now = Date.now()
    if (fromVisibility && minVisibleGapMs > 0 && now - lastRunAt < minVisibleGapMs) return
    lastRunAt = now
    tick()
  }
  const onInterval = () => run(false)
  const onVisible = () => run(true)
  const timer = setInterval(onInterval, ms)
  document.addEventListener('visibilitychange', onVisible)
  const stopDesktopVisibility = globalThis.__cookieDesktop?.onWindowVisibilityChange?.(
    (visible) => {
      if (visible) onVisible()
    },
  )
  onBeforeUnmount(() => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', onVisible)
    stopDesktopVisibility?.()
  })
}
