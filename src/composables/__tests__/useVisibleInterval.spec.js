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
})
