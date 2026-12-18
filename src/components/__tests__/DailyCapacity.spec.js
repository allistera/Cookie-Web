import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setAuth0Client } from '../../auth0-client'
import { resetCapacityEventsForTests } from '../../composables/useCapacityEvents'
import DailyCapacity from '../DailyCapacity.vue'

const TODAY = '2026-12-18'
const TOMORROW = '2026-12-19'
const event = (date, start, duration, extra = {}) => ({
  id: `${date}-${start}`,
  date,
  start,
  duration,
  ...extra,
})

describe('DailyCapacity', () => {
  let events
  beforeEach(() => {
    setActivePinia(createPinia())
    setAuth0Client({ getAccessTokenSilently: async () => 'token' })
    resetCapacityEventsForTests()
    events = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ events })),
    )
    // Mid-morning, so "what is left of today" is a known amount.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 18, 11, 0))
  })
  afterEach(() => {
    setAuth0Client(null)
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const show = async (props) => {
    const wrapper = mount(DailyCapacity, { props: { today: TODAY, ...props } })
    await flushPromises()
    return wrapper
  }
  const line = (wrapper) => wrapper.get('[data-testid="daily-capacity"]')

  it('weighs a coming day against its meetings', async () => {
    events = [event(TOMORROW, '10:00', 60), event(TODAY, '09:00', 480)]
    const wrapper = await show({
      date: TOMORROW,
      tasks: [{ durationMinutes: 120 }, { durationMinutes: 45 }],
    })
    expect(line(wrapper).text()).toBe('2h 45m of tasks · 7h free')
    expect(line(wrapper).classes()).not.toContain('over')
    // The week is asked for once, from a week back for events still running.
    expect(fetch).toHaveBeenCalledOnce()
    expect(fetch.mock.calls[0][0]).toContain('from=2026-12-11&to=2026-12-24')
  })

  it('counts only the rest of today and warns when the tasks do not fit', async () => {
    events = [event(TODAY, '13:00', 120)]
    const wrapper = await show({
      date: TODAY,
      tasks: [{ durationMinutes: 240 }, { durationMinutes: null }, { durationMinutes: 60 }],
    })
    expect(line(wrapper).text()).toBe('Overcommitted: 5h 30m of tasks · 4h free · 1h 30m over')
    expect(line(wrapper).classes()).toContain('over')
    expect(line(wrapper).attributes('title')).toContain('1 task has no estimate')
  })

  it('counts the part of an event that runs on from the day before', async () => {
    events = [event('2026-12-18', '22:00', 12 * 60)]
    const wrapper = await show({ date: TOMORROW, tasks: [{ durationMinutes: 60 }] })
    expect(line(wrapper).text()).toBe('1h of tasks · 7h free')
  })

  it('still weighs the tasks against the working day when the calendar cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    fetch.mockResolvedValue(new Response(null, { status: 500 }))
    const wrapper = await show({ date: TOMORROW, tasks: [{ durationMinutes: 600 }] })
    expect(line(wrapper).text()).toBe('Overcommitted: 10h of tasks · 8h free · 2h over')
  })

  it('says nothing about a day with no tasks', async () => {
    const wrapper = await show({ date: TOMORROW, tasks: [] })
    expect(wrapper.find('[data-testid="daily-capacity"]').exists()).toBe(false)
  })

  it('shares one request between the days on a page', async () => {
    await show({ date: TODAY, tasks: [{ durationMinutes: 30 }] })
    await show({ date: TOMORROW, tasks: [{ durationMinutes: 30 }] })
    expect(fetch).toHaveBeenCalledOnce()
  })
})
