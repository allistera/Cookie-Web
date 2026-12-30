import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useVisibleInterval } from '../useVisibleInterval'

describe('useVisibleInterval', () => {
  let visibility
  beforeEach(() => {
    vi.useFakeTimers()
    visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('skips hidden ticks, catches up on return and stops on unmount', () => {
    const tick = vi.fn()
    const wrapper = mount({ setup: () => useVisibleInterval(tick, 1000), template: '<div />' })
    vi.advanceTimersByTime(1000)
    expect(tick).toHaveBeenCalledTimes(1)

    visibility.mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(5000)
    expect(tick).toHaveBeenCalledTimes(1)

    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(tick).toHaveBeenCalledTimes(2)

    wrapper.unmount()
    document.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(5000)
    expect(tick).toHaveBeenCalledTimes(2)
  })

  it('respects minVisibleGapMs on rapid visibility returns and pauses when Desktop window is hidden', () => {
    let desktopVisible = true
    let notifyDesktop = null
    globalThis.__cookieDesktop = {
      isWindowVisible: () => desktopVisible,
      onWindowVisibilityChange: (cb) => {
        notifyDesktop = cb
        return () => {
          notifyDesktop = null
        }
      },
    }
    try {
      const tick = vi.fn()
      const wrapper = mount({
        setup: () => useVisibleInterval(tick, 300_000, { minVisibleGapMs: 60_000 }),
        template: '<div />',
      })

      // Rapid alt-tab after 5s does not fire a redundant refresh.
      vi.advanceTimersByTime(5_000)
      visibility.mockReturnValue('hidden')
      document.dispatchEvent(new Event('visibilitychange'))
      visibility.mockReturnValue('visible')
      document.dispatchEvent(new Event('visibilitychange'))
      expect(tick).toHaveBeenCalledTimes(0)

      // Returning after 65s refreshes once.
      vi.advanceTimersByTime(60_000)
      document.dispatchEvent(new Event('visibilitychange'))
      expect(tick).toHaveBeenCalledTimes(1)

      // Hidden Desktop window skips interval ticks until shown again.
      desktopVisible = false
      vi.advanceTimersByTime(600_000)
      expect(tick).toHaveBeenCalledTimes(1)

      desktopVisible = true
      notifyDesktop?.(true)
      expect(tick).toHaveBeenCalledTimes(2)
      wrapper.unmount()
      expect(notifyDesktop).toBeNull()
    } finally {
      delete globalThis.__cookieDesktop
    }
  })
})
