import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setAuth0Client } from '../../auth0-client'
import { resetCalendarsStateForTests } from '../../composables/useCalendars'
import { resetCapacityEventsForTests } from '../../composables/useCapacityEvents'
import DailyCapacity from '../DailyCapacity.vue'

// 2026-12-18 is Friday, 2026-12-19 is Saturday, 2026-12-21 is Monday.
const TODAY = '2026-12-18'
const SATURDAY = '2026-12-19'
const MONDAY = '2026-12-21'
const event = (date, start, duration, extra = {}) => ({
  id: `${date}-${start}`,
  date,
  start,
  duration,
  ...extra,
})

describe('DailyCapacity', () => {
  enableAutoUnmount(afterEach)
  let events
  let workingHours
  let eventsResponse
  const eventCalls = () =>
    vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/calendar-events'))

  beforeEach(() => {
    setActivePinia(createPinia())
    setAuth0Client({ getAccessTokenSilently: async () => 'token' })
    resetCalendarsStateForTests()
    resetCapacityEventsForTests()
    events = []
    workingHours = { days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00' }
    eventsResponse = () => Promise.resolve(Response.json({ events }))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        if (String(url).includes('/calendars')) {
          return Response.json({ calendars: [], defaultCalendarId: null, workingHours })
        }
        return eventsResponse()
      }),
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
  const shown = (wrapper) => line(wrapper).text().split('. ')[0]

  it('weighs a coming working day against its meetings', async () => {
    events = [event(MONDAY, '10:00', 60), event(TODAY, '09:00', 480)]
    const wrapper = await show({
      date: MONDAY,
      tasks: [{ durationMinutes: 120 }, { durationMinutes: 45 }],
    })
    expect(shown(wrapper)).toBe('2h 45m of tasks · 7h free')
    expect(line(wrapper).classes()).not.toContain('over')
    // The week is asked for once, from a week back for events still running.
    expect(eventCalls()).toHaveLength(1)
    expect(eventCalls()[0][0]).toContain('from=2026-12-11&to=2026-12-25')
  })

  it('uses configured working hours and labels non-working days', async () => {
    workingHours = { days: [1, 2, 3, 4, 5], start: '08:00', end: '14:00' }
    events = [event(MONDAY, '10:00', 60)]
    const monday = await show({ date: MONDAY, tasks: [{ durationMinutes: 120 }] })
    expect(shown(monday)).toBe('2h of tasks · 5h free')
    expect(line(monday).attributes('title')).toContain('Free time is 8:00 to 14:00')

    const saturday = await show({ date: SATURDAY, tasks: [{ durationMinutes: 60 }] })
    expect(shown(saturday)).toBe('1h of tasks · Not a working day')
    expect(line(saturday).classes()).not.toContain('over')
    expect(line(saturday).attributes('title')).toContain('Saturday is outside your working days.')
  })

  it('reserves preparation and both journeys without counting overlapping time twice', async () => {
    events = [
      event(MONDAY, '11:00', 60, {
        prepMinutes: 15,
        travelBeforeMinutes: 30,
        travelAfterMinutes: 15,
      }),
      event(MONDAY, '10:30', 15),
    ]
    const wrapper = await show({ date: MONDAY, tasks: [{ durationMinutes: 45 }] })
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
    events = [event('2026-12-20', '22:00', 12 * 60)]
    const wrapper = await show({ date: MONDAY, tasks: [{ durationMinutes: 60 }] })
    expect(shown(wrapper)).toBe('1h of tasks · 7h free')
  })

  it('still weighs the tasks against the working day when the calendar cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    eventsResponse = () => Promise.resolve(new Response(null, { status: 500 }))
    const wrapper = await show({ date: MONDAY, tasks: [{ durationMinutes: 600 }] })
    expect(shown(wrapper)).toBe('Overcommitted: 10h of tasks · 8h free · 2h over')
  })

  it('states only the tasks until the calendar has answered', async () => {
    let answer
    eventsResponse = () => new Promise((resolve) => (answer = resolve))
    const wrapper = await show({ date: MONDAY, tasks: [{ durationMinutes: 600 }] })
    expect(line(wrapper).text()).toBe('10h of tasks')
    expect(line(wrapper).classes()).not.toContain('over')
    answer(Response.json({ events: [] }))
    await flushPromises()
    expect(shown(wrapper)).toBe('Overcommitted: 10h of tasks · 8h free · 2h over')
  })

  it('calls the tasks a least amount while more of the list is to be loaded', async () => {
    const wrapper = await show({ date: MONDAY, tasks: [{ durationMinutes: 60 }], more: true })
    expect(shown(wrapper)).toBe('At least 1h of tasks · 8h free')
    expect(line(wrapper).attributes('title')).toContain('loaded so far')
  })

  it('says when some of the calendar is missing', async () => {
    eventsResponse = () =>
      Promise.resolve(Response.json({ events: [], googleError: 'Google is unavailable' }))
    const wrapper = await show({ date: MONDAY, tasks: [{ durationMinutes: 60 }] })
    expect(line(wrapper).attributes('title')).toContain('could not be loaded')
  })

  it('makes one request for a whole week of lines', async () => {
    const week = [0, 1, 2, 3, 4, 5, 6].map((offset) =>
      mount(DailyCapacity, {
        props: { today: TODAY, date: `2026-12-${18 + offset}`, tasks: [{ durationMinutes: 30 }] },
      }),
    )
    await flushPromises()
    expect(eventCalls()).toHaveLength(1)
    expect(shown(week[6])).toBe('30m of tasks · 8h free')
  })

  it('moves the week on at midnight, once, even after the first line has gone', async () => {
    const first = await show({ date: TODAY, tasks: [{ durationMinutes: 30 }] })
    const second = await show({ date: SATURDAY, tasks: [{ durationMinutes: 30 }] })
    const third = await show({ date: '2026-12-20', tasks: [{ durationMinutes: 30 }] })
    first.unmount()
    vi.setSystemTime(new Date(2026, 11, 19, 0, 1))
    await second.setProps({ today: SATURDAY })
    await third.setProps({ today: SATURDAY })
    await flushPromises()
    expect(eventCalls()).toHaveLength(2)
    expect(eventCalls()[1][0]).toContain('from=2026-12-12&to=2026-12-26')
  })

  it('does not ask again within the minute after a failure', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    eventsResponse = () => Promise.reject(new Error('offline'))
    await show({ date: TODAY, tasks: [{ durationMinutes: 30 }] })
    await show({ date: MONDAY, tasks: [{ durationMinutes: 30 }] })
    expect(eventCalls()).toHaveLength(1)
  })

  it('says nothing about a day with no tasks', async () => {
    const wrapper = await show({ date: MONDAY, tasks: [] })
    expect(wrapper.find('[data-testid="daily-capacity"]').exists()).toBe(false)
  })

  it('shares one request between the days on a page', async () => {
    await show({ date: TODAY, tasks: [{ durationMinutes: 30 }] })
    await show({ date: MONDAY, tasks: [{ durationMinutes: 30 }] })
    expect(eventCalls()).toHaveLength(1)
  })
})
