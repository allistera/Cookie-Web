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
  // What is on the page, without the explanation read out after it.
  const shown = (wrapper) => line(wrapper).text().split('. Free time')[0]

  it('weighs a coming day against its meetings', async () => {
    events = [event(TOMORROW, '10:00', 60), event(TODAY, '09:00', 480)]
    const wrapper = await show({
      date: TOMORROW,
      tasks: [{ durationMinutes: 120 }, { durationMinutes: 45 }],
    })
    expect(shown(wrapper)).toBe('2h 45m of tasks · 7h free')
    expect(line(wrapper).classes()).not.toContain('over')
    // The week is asked for once, from a week back for events still running.
    expect(fetch).toHaveBeenCalledOnce()
    expect(fetch.mock.calls[0][0]).toContain('from=2026-12-11&to=2026-12-25')
  })

  it('reserves preparation and both journeys without counting overlapping time twice', async () => {
    events = [
      event(TOMORROW, '11:00', 60, {
        prepMinutes: 15,
        travelBeforeMinutes: 30,
        travelAfterMinutes: 15,
      }),
      event(TOMORROW, '10:30', 15),
    ]
    const wrapper = await show({ date: TOMORROW, tasks: [{ durationMinutes: 45 }] })
    expect(shown(wrapper)).toContain('6h free')
  })

  it('counts only the rest of today and warns when the tasks do not fit', async () => {
    events = [event(TODAY, '13:00', 120)]
    const wrapper = await show({
      date: TODAY,
      tasks: [{ durationMinutes: 240 }, { durationMinutes: null }, { durationMinutes: 60 }],
    })
    expect(shown(wrapper)).toBe('Overcommitted: 5h 30m of tasks · 4h free · 1h 30m over')
    expect(line(wrapper).classes()).toContain('over')
    expect(line(wrapper).attributes('title')).toContain('1 task has no estimate')
  })

  it('counts the part of an event that runs on from the day before', async () => {
    events = [event('2026-12-18', '22:00', 12 * 60)]
    const wrapper = await show({ date: TOMORROW, tasks: [{ durationMinutes: 60 }] })
    expect(shown(wrapper)).toBe('1h of tasks · 7h free')
  })

  it('still weighs the tasks against the working day when the calendar cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    fetch.mockResolvedValue(new Response(null, { status: 500 }))
    const wrapper = await show({ date: TOMORROW, tasks: [{ durationMinutes: 600 }] })
    expect(shown(wrapper)).toBe('Overcommitted: 10h of tasks · 8h free · 2h over')
  })

  it('states only the tasks until the calendar has answered', async () => {
    let answer
    fetch.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    const wrapper = await show({ date: TOMORROW, tasks: [{ durationMinutes: 600 }] })
    expect(line(wrapper).text()).toBe('10h of tasks')
    expect(line(wrapper).classes()).not.toContain('over')
    answer(Response.json({ events: [] }))
    await flushPromises()
    expect(shown(wrapper)).toBe('Overcommitted: 10h of tasks · 8h free · 2h over')
  })

  it('calls the tasks a least amount while more of the list is to be loaded', async () => {
    const wrapper = await show({ date: TOMORROW, tasks: [{ durationMinutes: 60 }], more: true })
    expect(shown(wrapper)).toBe('At least 1h of tasks · 8h free')
    expect(line(wrapper).attributes('title')).toContain('loaded so far')
  })

  it('says when some of the calendar is missing', async () => {
    fetch.mockResolvedValue(Response.json({ events: [], googleError: 'Google is unavailable' }))
    const wrapper = await show({ date: TOMORROW, tasks: [{ durationMinutes: 60 }] })
    expect(line(wrapper).attributes('title')).toContain('could not be loaded')
  })

  it('makes one request for a whole week of lines', async () => {
    const week = [0, 1, 2, 3, 4, 5, 6].map((offset) =>
      mount(DailyCapacity, {
        props: { today: TODAY, date: `2026-12-${18 + offset}`, tasks: [{ durationMinutes: 30 }] },
      }),
    )
    await flushPromises()
    expect(fetch).toHaveBeenCalledOnce()
    expect(shown(week[6])).toBe('30m of tasks · 8h free')
  })

  it('moves the week on at midnight, once, even after the first line has gone', async () => {
    const first = await show({ date: TODAY, tasks: [{ durationMinutes: 30 }] })
    const second = await show({ date: TOMORROW, tasks: [{ durationMinutes: 30 }] })
    const third = await show({ date: '2026-12-20', tasks: [{ durationMinutes: 30 }] })
    first.unmount()
    vi.setSystemTime(new Date(2026, 11, 19, 0, 1))
    await second.setProps({ today: TOMORROW })
    await third.setProps({ today: TOMORROW })
    await flushPromises()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch.mock.calls[1][0]).toContain('from=2026-12-12&to=2026-12-26')
  })

  it('does not ask again within the minute after a failure', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    fetch.mockRejectedValue(new Error('offline'))
    await show({ date: TODAY, tasks: [{ durationMinutes: 30 }] })
    await show({ date: TOMORROW, tasks: [{ durationMinutes: 30 }] })
    expect(fetch).toHaveBeenCalledOnce()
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
