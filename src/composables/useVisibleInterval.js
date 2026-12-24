import { onBeforeUnmount } from 'vue'

// Runs `tick` every `ms` while the tab is visible, and at once when the user
// comes back to it, so a clock that skipped its hidden ticks is never stale.
export function useVisibleInterval(tick, ms) {
  const run = () => {
    if (document.visibilityState === 'visible') tick()
  }
  const timer = setInterval(run, ms)
  document.addEventListener('visibilitychange', run)
  onBeforeUnmount(() => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', run)
  })
}
