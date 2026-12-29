import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useInboxStore } from '../../stores/inbox'
import { resetTodayCalendarEventsForTests, useTodayCalendarEvents } from '../useTodayCalendarEvents'

const Consumer = { setup: () => useTodayCalendarEvents(), template: '<div />' }

describe('useTodayCalendarEvents', () => {
  let wrappers
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.spyOn(useInboxStore(), 'authHeaders').mockResolvedValue({})
    wrappers = []
  })
  afterEach(() => {
    wrappers.forEach((wrapper) => wrapper.unmount())
    resetTodayCalendarEventsForTests()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })
  const mountConsumer = async () => {
    wrappers.push(mount(Consumer))
    await flushPromises()
  }

  it('shares a recent refresh with a later consumer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ events: [] })),
    )
    await mountConsumer()
    await mountConsumer()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('keeps an empty day visible on refresh but waits for the next day’s calendar', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 6, 14, 23, 59))
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ events: [] })),
    )
    await mountConsumer()
    const calendar = wrappers[0].vm
    const sameDay = calendar.refresh()
    expect(calendar.loading).toBe(false)
    await sameDay

    vi.setSystemTime(new Date(2026, 6, 15, 0, 1))
    const newDay = calendar.refresh()
    expect(calendar.loading).toBe(true)
    await newDay
    expect(calendar.loading).toBe(false)
  })

  it('retries for a later consumer when the recent refresh failed', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({}, { status: 500 }))
        .mockImplementation(async () => Response.json({ events: [] })),
    )
    await mountConsumer()
    await mountConsumer()
    expect(fetch).toHaveBeenCalledTimes(2)
    await mountConsumer()
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})
