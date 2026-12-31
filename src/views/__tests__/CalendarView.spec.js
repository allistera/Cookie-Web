import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import CalendarView from '../CalendarView.vue'
import { useToastStore } from '../../stores/toasts'
import { resetCalendarsStateForTests } from '../../composables/useCalendars'
import { browserTimeZone } from '../../composables/useCalendars'
import { createMemoryHistory, createRouter } from 'vue-router'
import {
  SEED_EVENTS,
  clone,
  SEED_CALENDARS,
  EVENTS_ENDPOINT,
  CALENDARS_ENDPOINT,
  isEventsEndpoint,
  mockCalendarApi,
  mountCalendar,
  setupCalendarViewTests,
  waitForEl,
} from './calendarViewFixtures'

setupCalendarViewTests()

describe('CalendarView', () => {
  it('opens a linked event after loading and follows a different occurrence without remounting', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/calendar', component: { template: '<div />' } },
        { path: '/settings/:section?', name: 'settings', component: { template: '<div />' } },
      ],
    })
    await router.push('/calendar?date=2026-07-25&event=design')
    const wrapper = await mountCalendar({ global: { plugins: [router] } })
    expect(wrapper.get('.day-calendar > h2').text()).toContain('25')
    expect((await waitForEl(wrapper, '.new-event-title-input')).element.value).toBe('Design review')
    expect(wrapper.get('input[type="date"]').element.value).toBe('2026-07-25')
    await router.push('/calendar?date=2026-07-24&event=recurring-review:2026-07-24')
    await flushPromises()
    expect(wrapper.get('.new-event-title-input').element.value).toBe('Recurring review')
    expect(wrapper.get('.day-calendar > h2').text()).toContain('24')
    wrapper.unmount()
  })
  it('ignores a missing event or an invalid linked date', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/calendar', component: { template: '<div />' } },
        { path: '/settings/:section?', name: 'settings', component: { template: '<div />' } },
      ],
    })
    await router.push('/calendar?date=2026-02-31&event=design')
    const wrapper = await mountCalendar({ global: { plugins: [router] } })
    expect(wrapper.find('.new-event-dialog').exists()).toBe(false)
    await router.push('/calendar?date=2026-07-24&event=missing')
    await flushPromises()
    expect(wrapper.find('.new-event-dialog').exists()).toBe(false)
    wrapper.unmount()
  })
  it('shows the calendar sidebar and filters events by calendar', async () => {
    const wrapper = await mountCalendar()
    const calendarButtons = wrapper.findAll('.calendar-list-item')

    expect(calendarButtons).toHaveLength(6)
    expect(calendarButtons.map((button) => button.get('.nav-text').text())).toEqual([
      'Work',
      'Personal',
      'Focus time',
      'Birthdays',
      'Holidays',
      'Tasks',
    ])
    expect(wrapper.findAll('.calendar-sidebar-label').map((label) => label.text())).toEqual([
      'Calendars',
      'Tasks',
    ])
    expect(wrapper.get('.calendar-manage-link').text()).toContain('Manage calendars')
    expect(wrapper.find('.calendar-add-btn').exists()).toBe(false)
    expect(wrapper.find('.day-event').text()).toContain('Standup')

    await calendarButtons[0].trigger('click')
    expect(calendarButtons[0].attributes('aria-pressed')).toBe('false')
    expect(wrapper.find('.day-event').exists()).toBe(true)
    expect(wrapper.find('.day-event').text()).toContain('Coffee with Sam')
    expect(wrapper.text()).not.toContain('Standup')

    await calendarButtons[0].trigger('click')
    expect(wrapper.text()).toContain('Standup')
  })

  it('colors an event chip to match its owning calendar', async () => {
    const wrapper = await mountCalendar()

    // Standup is on the Work calendar (#4f7c6b) with the default tone, so it
    // should pick up the calendar's color rather than a fixed neutral.
    const standup = wrapper.find('.day-event')
    expect(standup.text()).toContain('Standup')
    expect(standup.element.style.getPropertyValue('--event-color')).toBe('#4f7c6b')

    await wrapper.get('.calendar-view-tabs button:nth-child(3)').trigger('click')
    await waitForEl(wrapper, '.month-event')
    const designReview = wrapper
      .findAll('.month-event')
      .find((event) => event.text().includes('Design review'))
    expect(designReview.element.style.getPropertyValue('--event-color')).toBe('#4f7c6b')
  })

  it('switches between the supplied Day, Week, and Month calendar states', async () => {
    const wrapper = await mountCalendar()

    expect(wrapper.get('h1').text()).toBe('Friday, July 24, 2026')
    expect(wrapper.find('.day-calendar').exists()).toBe(true)
    expect(wrapper.find('.calendar-insights').exists()).toBe(true)

    await wrapper.get('.calendar-view-tabs button:nth-child(2)').trigger('click')
    await waitForEl(wrapper, '.week-calendar')
    expect(wrapper.get('h1').text()).toBe('Jul 20 – 26, 2026')
    expect(wrapper.find('.week-calendar').exists()).toBe(true)
    expect(wrapper.find('.calendar-insights').exists()).toBe(false)

    await wrapper.get('.calendar-view-tabs button:nth-child(3)').trigger('click')
    await waitForEl(wrapper, '.month-calendar')
    expect(wrapper.get('h1').text()).toBe('July 2026')
    expect(wrapper.find('.month-calendar').exists()).toBe(true)
    expect(wrapper.findAll('.month-day')).toHaveLength(35)
    expect(wrapper.find('.calendar-insights').exists()).toBe(true)
  })

  it.each(['Thursday, July 9, 2026', 'Saturday, August 1, 2026'])(
    'opens day view for %s from the month grid',
    async (date) => {
      const wrapper = await mountCalendar()
      await wrapper.get('.calendar-view-tabs button:nth-child(3)').trigger('click')
      await (await waitForEl(wrapper, `button[aria-label="View ${date}"]`)).trigger('click')

      expect(wrapper.get('h1').text()).toBe(date)
      expect(wrapper.find('.day-calendar').exists()).toBe(true)
    },
  )

  it('fetches a window around the visible date and refetches when navigation leaves it', async () => {
    const wrapper = await mountCalendar()
    const fetchMock = globalThis.fetch
    const eventGets = () =>
      fetchMock.mock.calls.filter(
        ([url, options]) =>
          String(url).startsWith(`${EVENTS_ENDPOINT}?from=`) &&
          !(options?.method && options.method !== 'GET'),
      )

    // The initial load is already windowed instead of fetching everything.
    expect(eventGets()).toHaveLength(1)
    const initialUrl = eventGets()[0][0]
    expect(initialUrl).toMatch(/from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}/)

    // A one-week hop stays inside the loaded window — no new request.
    await wrapper.get('[aria-label="Next period"]').trigger('click')
    await flushPromises()
    expect(eventGets()).toHaveLength(1)

    // Jumping months ahead leaves the window and refetches a later one.
    await wrapper.get('.calendar-view-tabs button:nth-child(3)').trigger('click')
    for (let i = 0; i < 6; i += 1) {
      await wrapper.get('[aria-label="Next period"]').trigger('click')
    }
    await flushPromises()
    const requests = eventGets()
    expect(requests.length).toBeGreaterThan(1)
    const lastTo = new URLSearchParams(requests.at(-1)[0].split('?')[1]).get('to')
    const initialTo = new URLSearchParams(initialUrl.split('?')[1]).get('to')
    expect(lastTo > initialTo).toBe(true)
  })

  it('retries the event load on navigation after the first load fails', async () => {
    const fetchMock = globalThis.fetch
    const realFetch = fetchMock.getMockImplementation()
    let failNext = true
    fetchMock.mockImplementation(async (url, options) => {
      if (isEventsEndpoint(String(url)) && !options?.method && failNext) {
        failNext = false
        return { ok: false, status: 500, json: async () => ({}) }
      }
      return realFetch(url, options)
    })
    const wrapper = await mountCalendar()
    expect(wrapper.text()).not.toContain('Standup')

    // Even a hop inside the would-be window refetches, since nothing loaded.
    await wrapper.get('[aria-label="Next period"]').trigger('click')
    await wrapper.get('[aria-label="Previous period"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Standup')
  })

  it('fetches the new window when navigation jumps away during the first load', async () => {
    const fetchMock = globalThis.fetch
    const realFetch = fetchMock.getMockImplementation()
    const eventUrls = []
    let releaseFirst
    const firstHeld = new Promise((resolve) => (releaseFirst = resolve))
    fetchMock.mockImplementation(async (url, options) => {
      if (isEventsEndpoint(String(url)) && !options?.method) {
        eventUrls.push(String(url))
        if (eventUrls.length === 1) await firstHeld
      }
      return realFetch(url, options)
    })
    const wrapper = mount(CalendarView)
    await wrapper.get('.calendar-view-tabs button:nth-child(3)').trigger('click')
    for (let i = 0; i < 6; i += 1) {
      await wrapper.get('[aria-label="Next period"]').trigger('click')
    }
    releaseFirst()
    await flushPromises()
    const lastTo = new URLSearchParams(eventUrls.at(-1).split('?')[1]).get('to')
    // January 2027 plus the 45+60 day pad, well past the first window.
    expect(lastTo > '2027-03-01').toBe(true)
  })

  it('positions the current-time line from the real clock in Day and Week views', async () => {
    // Fake only Date so flushPromises (which relies on real setTimeout) still works.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 6, 24, 10, 30))
    try {
      const wrapper = await mountCalendar()

      // 10:30 AM is 10.5 hours into the day view's 24, which run left to
      // right.
      const dayLine = wrapper.get('.day-current-time')
      expect(Number.parseFloat(dayLine.element.style.left)).toBeCloseTo((10.5 / 24) * 100, 3)
      expect(dayLine.attributes('aria-label')).toBe('Current time 10:30 AM')

      await wrapper.get('.calendar-view-tabs button:nth-child(2)').trigger('click')
      const weekLine = await waitForEl(wrapper, '.week-current-time')
      expect(weekLine.element.style.top).toBe('180px')
      // Today (Friday) is the fifth column of the Monday-first week; jsdom
      // serializes calc(4 * (100% / 7)) down to a percentage.
      expect(weekLine.element.style.left).toBe('calc(57.1429%)')
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps the current-time line on the day strip outside the week grid's hours", async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 6, 24, 6, 0))
    try {
      const wrapper = await mountCalendar()
      // 6 AM is a quarter of the way along the day strip.
      expect(wrapper.get('.day-current-time').element.style.left).toBe('25%')

      await wrapper.get('.calendar-view-tabs button:nth-child(2)').trigger('click')
      await waitForEl(wrapper, '.week-calendar')
      expect(wrapper.find('.week-current-time').exists()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('renders a legacy 24-hour event as a banner chip in Day view, not a positioned block', async () => {
    const wrapper = await mountCalendar()

    const banner = wrapper.get('.all-day-row')
    expect(banner.text()).toContain('Company Holiday')
    expect(wrapper.findAll('.day-event').map((el) => el.text())).not.toContain('Company Holiday')
  })

  it('renders an all-day event in the week view banner under its own day column, not the hourly grid', async () => {
    const wrapper = await mountCalendar()
    await wrapper.get('.calendar-view-tabs button:nth-child(2)').trigger('click')

    const banner = await waitForEl(wrapper, '.week-all-day-row')
    expect(banner.text()).toContain('Company Holiday')
    expect(wrapper.findAll('.week-event').map((el) => el.text())).not.toContain('Company Holiday')
  })

  it('opens an all-day event from its banner chip', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })

    await wrapper.get('.all-day-event').trigger('click')

    expect((await waitForEl(wrapper, '.new-event-title-input')).element.value).toBe(
      'Company Holiday',
    )
    wrapper.unmount()
  })

  it('navigates by the active view period and returns to the reference date', async () => {
    const wrapper = await mountCalendar()
    const next = wrapper.get('button[aria-label="Next period"]')

    await next.trigger('click')
    expect(wrapper.get('h1').text()).toBe('Saturday, July 25, 2026')
    await wrapper.get('.today-button').trigger('click')
    expect(wrapper.get('h1').text()).toBe('Friday, July 24, 2026')

    await wrapper.get('.calendar-view-tabs button:nth-child(2)').trigger('click')
    await next.trigger('click')
    expect(wrapper.get('h1').text()).toBe('Jul 27 – Aug 2, 2026')

    await wrapper.get('.calendar-view-tabs button:nth-child(3)').trigger('click')
    await next.trigger('click')
    expect(wrapper.get('h1').text()).toBe('August 2026')
  })

  it('moves "today" forward when the clock passes midnight', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(new Date(2026, 6, 24, 23, 59))
    try {
      const wrapper = await mountCalendar()
      await wrapper.get('.calendar-view-tabs button:nth-child(3)').trigger('click')
      expect((await waitForEl(wrapper, '.month-date.today')).text()).toBe('24')

      vi.setSystemTime(new Date(2026, 6, 25, 0, 0))
      vi.advanceTimersByTime(60_000)
      await flushPromises()
      expect(wrapper.get('.month-date.today').text()).toBe('25')

      await wrapper.get('.calendar-view-tabs button:nth-child(1)').trigger('click')
      await wrapper.get('.today-button').trigger('click')
      expect(wrapper.get('h1').text()).toBe('Saturday, July 25, 2026')
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens the day of the conflict from the insight card and keeps the card', async () => {
    const wrapper = await mountCalendar()
    await wrapper.get('.calendar-view-tabs button:nth-child(3)').trigger('click')
    expect(wrapper.get('h1').text()).toBe('July 2026')

    await wrapper.get('.calendar-insight-card .btn-primary').trigger('click')
    expect(wrapper.get('h1').text()).toBe('Saturday, July 25, 2026')
    expect(wrapper.find('.day-calendar').exists()).toBe(true)
    expect(wrapper.text()).toContain('Scheduling conflict')
  })

  it('hides the conflict card only once the overlap is gone', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })
    await wrapper.get('.calendar-insight-card .btn-primary').trigger('click')
    expect(wrapper.text()).toContain('Scheduling conflict')

    const clientCall = wrapper
      .findAll('.day-event')
      .find((event) => event.text().includes('Client call'))
    await clientCall.trigger('click')
    await (await waitForEl(wrapper, '.new-event-delete')).trigger('click')
    await flushPromises()

    expect(wrapper.text()).not.toContain('Scheduling conflict')
    expect(wrapper.text()).toContain('Auto-scheduled')
    wrapper.unmount()
  })

  it('dismisses the conflict from the insight card and keeps it dismissed', async () => {
    const wrapper = await mountCalendar()
    expect(wrapper.text()).toContain('Scheduling conflict')

    await wrapper.get('.calendar-insight-card .btn-secondary').trigger('click')
    expect(wrapper.text()).not.toContain('Scheduling conflict')
    wrapper.unmount()

    // Remembered in the browser, so it stays hidden the next time.
    const reopened = await mountCalendar()
    expect(reopened.text()).not.toContain('Scheduling conflict')
    reopened.unmount()
  })

  it('moves on to the next conflict when one is dismissed', async () => {
    stubEventsOnly([
      ...SEED_EVENTS,
      {
        id: 'retro',
        title: 'Retro',
        date: '2026-07-27',
        start: '10:00',
        duration: 60,
        calendar: 'work',
      },
      {
        id: 'dentist',
        title: 'Dentist',
        date: '2026-07-27',
        start: '10:30',
        duration: 60,
        calendar: 'work',
      },
    ])
    const wrapper = await mountCalendar()
    expect(wrapper.text()).toContain('"Client call — Meridian" overlaps "Design review"')

    await wrapper.get('.calendar-insight-card .btn-secondary').trigger('click')
    expect(wrapper.text()).toContain('"Dentist" overlaps "Retro" by 30 min on Mon.')
    wrapper.unmount()
  })

  it('reports a real auto-scheduled count for this week, and hides the card when there are none', async () => {
    const wrapper = await mountCalendar()
    expect(wrapper.text()).toContain('Cookie booked 2 events this week around your availability.')

    // Rebuild the API with no auto-scheduled events: the card must hide
    // entirely rather than show fabricated/zeroed copy.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, options = {}) => {
        const method = options.method || 'GET'
        if (isEventsEndpoint(url) && method === 'GET') {
          return {
            ok: true,
            json: async () =>
              clone({
                events: SEED_EVENTS.map(({ autoScheduled: _autoScheduled, ...event }) => event),
              }),
          }
        }
        if (String(url).split('?')[0] === CALENDARS_ENDPOINT && method === 'GET') {
          return { ok: true, json: async () => clone({ calendars: SEED_CALENDARS }) }
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`)
      }),
    )
    const bare = await mountCalendar()
    expect(bare.find('.auto-scheduled-card').exists()).toBe(false)
  })

  function stubEventsOnly(events) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, options = {}) => {
        const method = options.method || 'GET'
        if (isEventsEndpoint(url) && method === 'GET') {
          return { ok: true, json: async () => clone({ events }) }
        }
        if (String(url).split('?')[0] === CALENDARS_ENDPOINT && method === 'GET') {
          return { ok: true, json: async () => clone({ calendars: SEED_CALENDARS }) }
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`)
      }),
    )
  }

  it('reports a conflict even when only the journey overlaps another meeting', async () => {
    const common = { calendar: 'work', date: '2026-07-24', duration: 30 }
    stubEventsOnly([
      { ...common, id: 'call', title: 'Call', start: '10:00' },
      { ...common, id: 'visit', title: 'Visit', start: '11:00', travelBeforeMinutes: 40 },
    ])
    const wrapper = await mountCalendar()
    expect(wrapper.text()).toContain('"Visit" overlaps "Call" by 10 min on Fri.')
    expect(wrapper.get('.day-event.travel-buffer').text()).toContain('Travel there')
    wrapper.unmount()
  })

  it('includes a conflict spilling into today when both busy intervals start yesterday', async () => {
    stubEventsOnly([
      {
        id: 'late',
        title: 'Late shift',
        calendar: 'work',
        date: '2026-07-23',
        start: '23:30',
        duration: 45,
      },
      {
        id: 'visit',
        title: 'Visit',
        calendar: 'work',
        date: '2026-07-24',
        start: '00:30',
        duration: 30,
        travelBeforeMinutes: 45,
      },
    ])
    const wrapper = await mountCalendar()
    expect(wrapper.text()).toContain('by 15 min on Fri.')
    wrapper.unmount()
  })

  it('keeps the full final day of the conflict window', async () => {
    const common = { calendar: 'work', date: '2026-08-23', duration: 30 }
    stubEventsOnly([
      { ...common, id: 'call', title: 'Call', start: '18:00' },
      { ...common, id: 'visit', title: 'Visit', start: '19:00', prepMinutes: 45 },
    ])
    const wrapper = await mountCalendar()
    expect(wrapper.text()).toContain('by 15 min on Sun.')
    wrapper.unmount()
  })

  it('shows the scheduling conflict card with a real detected overlap', async () => {
    const wrapper = await mountCalendar()

    expect(wrapper.text()).toContain(
      '"Client call — Meridian" overlaps "Design review" by 30 min on Sat.',
    )
  })

  it('hides the scheduling conflict card when no events overlap', async () => {
    stubEventsOnly(
      SEED_EVENTS.filter((event) => event.id !== 'design' && event.id !== 'client-call'),
    )
    const wrapper = await mountCalendar()

    expect(wrapper.text()).not.toContain('Scheduling conflict')
  })

  it('ignores an overlap more than 30 days out', async () => {
    stubEventsOnly([
      {
        id: 'far-a',
        title: 'Far A',
        date: '2026-09-10',
        start: '11:00',
        duration: 60,
        calendar: 'work',
      },
      {
        id: 'far-b',
        title: 'Far B',
        date: '2026-09-10',
        start: '11:30',
        duration: 60,
        calendar: 'work',
      },
    ])
    const wrapper = await mountCalendar()

    expect(wrapper.text()).not.toContain('Scheduling conflict')
  })

  it('ignores an all-day event overlapping a timed one', async () => {
    stubEventsOnly([
      {
        id: 'holiday-2',
        title: 'Company Holiday',
        date: '2026-07-25',
        start: '00:00',
        duration: 1440,
        allDay: true,
        calendar: 'holidays',
      },
      {
        id: 'meeting',
        title: 'Team meeting',
        date: '2026-07-25',
        start: '10:00',
        duration: 30,
        calendar: 'work',
      },
    ])
    const wrapper = await mountCalendar()

    expect(wrapper.text()).not.toContain('Scheduling conflict')
  })
})

describe('CalendarView with Google Calendar', () => {
  const googleMount = async (options = {}) => {
    mockCalendarApi({ google: true, ...options })
    resetCalendarsStateForTests()
    return mountCalendar({ attachTo: document.body })
  }

  it('lists the chosen Google calendars in their own section and shows their events', async () => {
    const wrapper = await googleMount()

    const sections = wrapper.findAll('.calendar-sidebar-section')
    expect(sections.map((section) => section.get('.calendar-sidebar-label').text())).toEqual([
      'Calendars',
      'Google Calendar',
      'Tasks',
    ])
    expect(sections[1].text()).toContain('me@example.com')
    expect(sections[1].text()).toContain('Team')
    expect(sections[0].text()).not.toContain('Team')

    const titles = () => wrapper.findAll('.day-event strong').map((el) => el.text())
    expect(titles()).toContain('Dentist')
    expect(wrapper.text()).toContain('Team offsite')
    const dentist = wrapper.findAll('.day-event').find((event) => event.text().includes('Dentist'))
    expect(dentist.attributes('style')).toContain('#9fe1e7')

    await sections[1].get('button').trigger('click')
    expect(titles()).not.toContain('Dentist')
    wrapper.unmount()
  })

  it('requests events in the browser time zone', async () => {
    const wrapper = await googleMount()
    const eventGet = vi
      .mocked(fetch)
      .mock.calls.find(
        ([url, options]) => String(url).startsWith(`${EVENTS_ENDPOINT}?`) && !options?.method,
      )
    expect(new URLSearchParams(String(eventGet[0]).split('?')[1]).get('timeZone')).toBe(
      browserTimeZone(),
    )
    wrapper.unmount()
  })

  it('edits a Google event without repeat controls, within Google calendars, and reloads afterwards', async () => {
    const wrapper = await googleMount()

    const dentist = wrapper.findAll('.day-event').find((event) => event.text().includes('Dentist'))
    await dentist.trigger('click')
    await waitForEl(wrapper, '.new-event-dialog')

    expect(wrapper.text()).toContain('One occurrence of a repeating Google Calendar event.')
    const link = wrapper.get('.new-event-google-note a')
    expect(link.attributes('href')).toBe('https://calendar.google.com/calendar/event?eid=dentist')
    expect(link.attributes('target')).toBe('_blank')
    expect(wrapper.find('select[aria-label="Event repeats"]').exists()).toBe(false)
    const options = wrapper
      .findAll('select[aria-label="Event calendar"] option')
      .map((option) => option.attributes('value'))
    expect(options).toEqual(['google:me@example.com'])
    expect(wrapper.get('.new-event-delete').text()).toBe('Delete')

    const getsBefore = vi
      .mocked(fetch)
      .mock.calls.filter(
        ([url, o]) => String(url).startsWith(`${EVENTS_ENDPOINT}?`) && !o?.method,
      ).length
    await wrapper.get('.new-event-title-input').setValue('Dentist check-up')
    await wrapper.get('.new-event-create').trigger('click')
    await flushPromises()

    const patch = vi
      .mocked(fetch)
      .mock.calls.find(([url, o]) => url === EVENTS_ENDPOINT && o?.method === 'PATCH')
    const body = JSON.parse(patch[1].body)
    expect(body).toMatchObject({
      id: 'google:me@example.com:dentist',
      title: 'Dentist check-up',
      calendar: 'google:me@example.com',
      repeat: 'none',
      repeatUntil: null,
      repeatDays: null,
      timeZone: browserTimeZone(),
    })
    expect(wrapper.find('.new-event-dialog').exists()).toBe(false)
    expect(
      vi
        .mocked(fetch)
        .mock.calls.filter(
          ([url, o]) => String(url).startsWith(`${EVENTS_ENDPOINT}?`) && !o?.method,
        ).length,
    ).toBe(getsBefore + 1)
    expect(wrapper.findAll('.day-event strong').map((el) => el.text())).toContain(
      'Dentist check-up',
    )
    wrapper.unmount()
  })

  it('opens an event on a read-only Google calendar without Save or Delete', async () => {
    const wrapper = await googleMount()

    const offsite = wrapper
      .findAll('.all-day-event')
      .find((el) => el.text().includes('Team offsite'))
    await offsite.trigger('click')

    expect(
      (await waitForEl(wrapper, '.new-event-title-input')).attributes('disabled'),
    ).toBeDefined()
    expect(wrapper.text()).toContain('This Google calendar is read-only in Cookie.')
    expect(wrapper.text()).toContain('Google Calendar event.')
    expect(wrapper.find('.new-event-delete').exists()).toBe(false)
    expect(wrapper.find('.new-event-create').exists()).toBe(false)
    wrapper.unmount()
  })

  it('files a new event on a Google calendar without a repeat rule', async () => {
    const wrapper = await googleMount()

    await wrapper.get('.calendar-sidebar-create').trigger('click')
    await (await waitForEl(wrapper, '.new-event-advanced')).trigger('click')
    const select = wrapper.get('select[aria-label="Event calendar"]')
    expect(select.findAll('option').map((option) => option.attributes('value'))).toEqual([
      'work',
      'personal',
      'focus',
      'birthdays',
      'holidays',
      'google:me@example.com',
    ])
    expect(wrapper.find('select[aria-label="Event repeats"]').exists()).toBe(true)
    await wrapper.get('select[aria-label="Event repeats"]').setValue('weekly')
    await select.setValue('google:me@example.com')
    expect(wrapper.find('select[aria-label="Event repeats"]').exists()).toBe(false)
    expect(wrapper.text()).toContain(
      'Repeats for Google Calendar events are set in Google Calendar.',
    )

    await wrapper.get('.new-event-title-input').setValue('Coffee')
    await wrapper.get('.new-event-create').trigger('click')
    await flushPromises()

    const post = vi
      .mocked(fetch)
      .mock.calls.find(([url, o]) => url === EVENTS_ENDPOINT && o?.method === 'POST')
    expect(JSON.parse(post[1].body)).toMatchObject({
      title: 'Coffee',
      calendar: 'google:me@example.com',
      repeat: 'none',
      repeatDays: null,
      timeZone: browserTimeZone(),
    })
    expect(wrapper.find('.new-event-dialog').exists()).toBe(false)
    wrapper.unmount()
  })

  it('refetches Google events when the tab comes back after a minute away', async () => {
    const wrapper = await googleMount()
    const eventGets = () =>
      vi
        .mocked(fetch)
        .mock.calls.filter(
          ([url, o]) => String(url).startsWith(`${EVENTS_ENDPOINT}?`) && !o?.method,
        ).length
    const before = eventGets()
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')

    // Too soon: the window just loaded.
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(eventGets()).toBe(before)

    vi.setSystemTime(new Date(2026, 6, 24, 10, 32))
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(eventGets()).toBe(before + 1)

    visibility.mockRestore()
    wrapper.unmount()
  })

  it('refreshes Google events every few minutes while the tab is visible, sooner after a Google error', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(new Date(2026, 6, 24, 10, 30))
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    try {
      const wrapper = await googleMount()
      const eventGets = () =>
        vi
          .mocked(fetch)
          .mock.calls.filter(
            ([url, o]) => String(url).startsWith(`${EVENTS_ENDPOINT}?`) && !o?.method,
          ).length
      const before = eventGets()

      // Advancing the interval also advances the fake clock by the minute.
      vi.setSystemTime(new Date(2026, 6, 24, 10, 33))
      vi.advanceTimersByTime(60_000)
      await flushPromises()
      expect(eventGets()).toBe(before)

      vi.setSystemTime(new Date(2026, 6, 24, 10, 35))
      vi.advanceTimersByTime(60_000)
      await flushPromises()
      expect(eventGets()).toBe(before + 1)
      wrapper.unmount()

      const failing = await googleMount({
        googleError: 'Google Calendar events could not be loaded.',
      })
      const failingBefore = eventGets()
      vi.setSystemTime(new Date(2026, 6, 24, 10, 37))
      vi.advanceTimersByTime(60_000)
      await flushPromises()
      expect(eventGets()).toBe(failingBefore + 1)
      failing.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves a window of stored events alone when the tab comes back', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })
    const before = vi.mocked(fetch).mock.calls.length
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    vi.setSystemTime(new Date(2026, 6, 24, 10, 35))
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(vi.mocked(fetch).mock.calls.length).toBe(before)
    wrapper.unmount()
  })

  it('mentions a Google loading problem once while the stored events still show', async () => {
    const wrapper = await googleMount({
      googleError: 'Google Calendar events could not be loaded.',
    })

    expect(wrapper.findAll('.day-event strong').map((el) => el.text())).toContain('Standup')
    expect(useToastStore().notify).toHaveBeenCalledWith(
      'Google Calendar events could not be loaded.',
      'error',
    )
    const before = vi.mocked(useToastStore().notify).mock.calls.length

    // Leaving the loaded window refetches; the same message is not repeated.
    await wrapper.get('.calendar-view-tabs button:nth-child(3)').trigger('click')
    for (let i = 0; i < 6; i += 1) {
      await wrapper.get('[aria-label="Next period"]').trigger('click')
    }
    await flushPromises()
    expect(vi.mocked(useToastStore().notify).mock.calls.length).toBe(before)
    wrapper.unmount()
  })
})
