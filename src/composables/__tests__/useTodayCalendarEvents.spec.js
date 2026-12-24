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
