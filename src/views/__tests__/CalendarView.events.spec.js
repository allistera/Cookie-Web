import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import CalendarView from '../CalendarView.vue'
import { useInboxStore } from '../../stores/inbox'
import { useAppBusStore } from '../../stores/appBus'
import { useToastStore } from '../../stores/toasts'
import { resetCalendarsStateForTests } from '../../composables/useCalendars'
import {
  rememberEmailCalendarEvent,
  rememberedEmailCalendarEvent,
} from '../../features/calendar/emailCalendarEvents'
import { browserTimeZone } from '../../composables/useCalendars'
import { createMemoryHistory, createRouter } from 'vue-router'
import {
  TASKS_ENDPOINT,
  EVENTS_ENDPOINT,
  CALENDARS_ENDPOINT,
  isEventsEndpoint,
  mockCalendarApi,
  mockRect,
  mockDayLane,
  mountCalendar,
  setupCalendarViewTests,
  waitForEl,
} from './calendarViewFixtures'

// The event dialog, and events made, moved and edited on the grids.
setupCalendarViewTests()

describe('CalendarView events', () => {
  it('starts a new event in the calendar chosen in Settings, else Personal', async () => {
    mockCalendarApi({ defaultCalendarId: 'focus' })
    resetCalendarsStateForTests()
    let wrapper = await mountCalendar()
    await wrapper.get('.calendar-sidebar-create').trigger('click')
    await (await waitForEl(wrapper, '.new-event-advanced')).trigger('click')
    expect(wrapper.get('select[aria-label="Event calendar"]').element.value).toBe('focus')
    wrapper.unmount()

    // Nothing chosen (or a choice the Worker no longer reports): Personal.
    mockCalendarApi()
    resetCalendarsStateForTests()
    wrapper = await mountCalendar()
    await wrapper.get('.calendar-sidebar-create').trigger('click')
    await (await waitForEl(wrapper, '.new-event-advanced')).trigger('click')
    expect(wrapper.get('select[aria-label="Event calendar"]').element.value).toBe('personal')
    wrapper.unmount()
  })

  it('opens the New event dialog with the AI text box focused and offers Advanced entry', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })

    await wrapper.get('.calendar-sidebar-create').trigger('click')

    const aiInput = await waitForEl(wrapper, '.new-event-ai-input')
    expect(aiInput.attributes('placeholder')).toBe('Dinner with Sam tomorrow at 7pm for two hours')
    expect(aiInput.element).toBe(document.activeElement)
    expect(wrapper.find('.new-event-title-input').exists()).toBe(false)
    expect(wrapper.find('input[placeholder="Add location"]').exists()).toBe(false)

    expect(wrapper.get('.new-event-create').text()).toBe('Create Event')
    const create = wrapper.get('.new-event-create')
    expect(create.attributes('disabled')).toBeDefined()

    await wrapper.get('.new-event-advanced').trigger('click')
    const title = wrapper.get('.new-event-title-input')
    expect(title.element).toBe(document.activeElement)
    expect(wrapper.find('input[placeholder="Add location"]').exists()).toBe(true)

    await title.setValue('Lunch with Mia')
    expect(wrapper.get('.new-event-create').attributes('disabled')).toBeUndefined()
    await wrapper.get('.new-event-create').trigger('click')
    await flushPromises()

    expect(wrapper.find('.new-event-dialog').exists()).toBe(false)
    expect(wrapper.text()).toContain('Lunch with Mia')
    wrapper.unmount()
  })

  it('creates an event from natural language through the AI interpreter', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })

    await wrapper.get('.calendar-sidebar-create').trigger('click')
    await (
      await waitForEl(wrapper, '.new-event-ai-input')
    ).setValue('Dinner with Sam tomorrow at 7pm for two hours')
    await wrapper.get('.new-event-create').trigger('click')
    await flushPromises()

    const postBodies = vi
      .mocked(fetch)
      .mock.calls.filter(([url, options]) => url === EVENTS_ENDPOINT && options?.method === 'POST')
      .map(([, options]) => JSON.parse(options.body))
    expect(postBodies).toContainEqual({
      action: 'interpret',
      text: 'Dinner with Sam tomorrow at 7pm for two hours',
      timeZone: expect.any(String),
    })
    expect(postBodies).toContainEqual(
      expect.objectContaining({
        title: 'Dinner with Sam',
        date: '2026-07-25',
        start: '19:00',
        duration: 120,
        calendar: 'personal',
      }),
    )
    expect(wrapper.find('.new-event-dialog').exists()).toBe(false)
    await wrapper.findAll('.calendar-navigation button')[1].trigger('click')
    expect(wrapper.text()).toContain('Dinner with Sam')
    wrapper.unmount()
  })

  it('sends an AI-drafted event to a Google default without a repeat rule', async () => {
    mockCalendarApi({ google: true, defaultCalendarId: 'google:me@example.com' })
    resetCalendarsStateForTests()
    const wrapper = await mountCalendar({ attachTo: document.body })

    await wrapper.get('.calendar-sidebar-create').trigger('click')
    await (
      await waitForEl(wrapper, '.new-event-ai-input')
    ).setValue('Dinner with Sam every Saturday at 7pm')
    await wrapper.get('.new-event-create').trigger('click')
    await flushPromises()

    const created = vi
      .mocked(fetch)
      .mock.calls.filter(([url, options]) => url === EVENTS_ENDPOINT && options?.method === 'POST')
      .map(([, options]) => JSON.parse(options.body))
      .find((body) => body.action !== 'interpret')
    expect(created).toEqual(
      expect.objectContaining({
        calendar: 'google:me@example.com',
        repeat: 'none',
        repeatUntil: null,
        repeatDays: null,
        timeZone: expect.any(String),
      }),
    )
    expect(wrapper.find('.new-event-dialog').exists()).toBe(false)
    wrapper.unmount()
  })

  it('ignores a second Create click fired before the first request resolves', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })

    await wrapper.get('.calendar-sidebar-create').trigger('click')
    await (await waitForEl(wrapper, '.new-event-advanced')).trigger('click')
    await wrapper.get('.new-event-title-input').setValue('Lunch with Mia')

    const create = wrapper.get('.new-event-create')
    // Both dispatches run synchronously before either handler's first await
    // yields, so the second call must observe the in-flight guard.
    create.trigger('click')
    create.trigger('click')
    await flushPromises()

    const postCalls = fetch.mock.calls.filter(
      ([url, options]) => url === EVENTS_ENDPOINT && options?.method === 'POST',
    )
    expect(postCalls).toHaveLength(1)
    wrapper.unmount()
  })

  async function startOperationWithPendingLink(action, succeeds) {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/calendar', component: { template: '<div />' } },
        { path: '/settings/:section?', name: 'settings', component: { template: '<div />' } },
      ],
    })
    await router.push('/calendar?date=2026-07-24&event=standup')
    const wrapper = await mountCalendar({ global: { plugins: [router] } })
    await (await waitForEl(wrapper, '.new-event-title-input')).setValue('My unsaved standup edits')

    const api = fetch.getMockImplementation()
    let finishRequest
    const pending = new Promise((resolve) => {
      finishRequest = resolve
    })
    const method = action === 'save' ? 'PATCH' : 'DELETE'
    fetch.mockImplementation(async (url, options = {}) => {
      if (url === EVENTS_ENDPOINT && options.method === method) {
        await pending
        if (!succeeds) return { ok: false, status: 500 }
      }
      return api(url, options)
    })
    await wrapper
      .get(action === 'save' ? '.new-event-create' : '.new-event-delete')
      .trigger('click')
    await flushPromises()
    await router.push('/calendar?date=2026-07-25&event=design')
    await flushPromises()
    expect(wrapper.get('.new-event-title-input').element.value).toBe('My unsaved standup edits')

    return { wrapper, router, finishRequest }
  }

  it.each(['save', 'delete'])(
    'opens the pending link after a successful %s closes its dialog',
    async (action) => {
      const { wrapper, finishRequest } = await startOperationWithPendingLink(action, true)
      finishRequest()
      await flushPromises()
      expect(wrapper.get('.new-event-title-input').element.value).toBe('Design review')
      wrapper.unmount()
    },
  )

  it.each(['save', 'delete'])(
    'preserves failed %s edits until dismissal, then opens the latest link',
    async (action) => {
      const { wrapper, router, finishRequest } = await startOperationWithPendingLink(action, false)
      finishRequest()
      await flushPromises()
      expect(wrapper.get('.new-event-title-input').element.value).toBe('My unsaved standup edits')
      expect(useToastStore().notify).toHaveBeenCalledWith(`Failed to ${action} event.`, 'error')
      // Further navigation must keep the failed form and remember only the latest link.
      await router.push('/calendar?date=2026-07-24&event=coffee')
      await flushPromises()
      expect(wrapper.get('.new-event-title-input').element.value).toBe('My unsaved standup edits')
      await wrapper.get('.new-event-cancel').trigger('click')
      await flushPromises()
      expect(wrapper.get('.new-event-title-input').element.value).toBe('Coffee with Sam')
      wrapper.unmount()
    },
  )

  it.each(['save', 'delete'])(
    'preserves failed %s edits when navigation commits in the same watcher batch',
    async (action) => {
      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/calendar', component: { template: '<div />' } },
          { path: '/settings/:section?', name: 'settings', component: { template: '<div />' } },
        ],
      })
      await router.push('/calendar?date=2026-07-24&event=standup')
      const wrapper = await mountCalendar({ global: { plugins: [router] } })
      await (await waitForEl(wrapper, '.new-event-title-input')).setValue('Keep these edits')
      const api = fetch.getMockImplementation()
      const method = action === 'save' ? 'PATCH' : 'DELETE'
      fetch.mockImplementation((url, options = {}) =>
        url === EVENTS_ENDPOINT && options.method === method
          ? Promise.resolve({ ok: false, status: 500 })
          : api(url, options),
      )
      useToastStore().notify.mockImplementationOnce(() => {
        // Commit navigation in the failure continuation, before its finally
        // clears eventSaving. Both changes reach Vue's default watchers in
        // one batch; router.push would introduce extra promise turns here.
        router.currentRoute.value = router.resolve('/calendar?date=2026-07-25&event=design')
      })
      await wrapper
        .get(action === 'save' ? '.new-event-create' : '.new-event-delete')
        .trigger('click')
      await flushPromises()
      expect(useToastStore().notify).toHaveBeenCalledWith(`Failed to ${action} event.`, 'error')
      expect(router.currentRoute.value.query.event).toBe('design')
      expect(wrapper.get('.new-event-title-input').element.value).toBe('Keep these edits')
      await wrapper.get('.new-event-cancel').trigger('click')
      await flushPromises()
      expect(wrapper.get('.new-event-title-input').element.value).toBe('Design review')
      wrapper.unmount()
    },
  )

  it('keeps the edit dialog open while a save is in flight so it cannot become a create', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })
    const store = useInboxStore()

    const standup = wrapper.findAll('.day-event').find((event) => event.text().includes('Standup'))
    await standup.trigger('click')
    await (await waitForEl(wrapper, '.new-event-title-input')).setValue('Daily Standup')

    let releaseHeaders
    store.authHeaders.mockImplementationOnce(
      () => new Promise((resolve) => (releaseHeaders = () => resolve({}))),
    )
    await wrapper.get('.new-event-create').trigger('click')

    // Every dismissal path is ignored while the save is pending.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await wrapper.get('.new-event-overlay').trigger('mousedown')
    await wrapper.get('.new-event-cancel').trigger('click')
    expect(wrapper.find('.new-event-dialog').exists()).toBe(true)

    releaseHeaders()
    await flushPromises()

    const writes = vi
      .mocked(fetch)
      .mock.calls.filter(
        ([url, options]) => url === EVENTS_ENDPOINT && ['POST', 'PATCH'].includes(options?.method),
      )
    expect(writes).toHaveLength(1)
    expect(writes[0][1].method).toBe('PATCH')
    expect(JSON.parse(writes[0][1].body).id).toBe('standup')
    expect(wrapper.find('.new-event-dialog').exists()).toBe(false)
    wrapper.unmount()
  })

  it('fills the real end of an event past midnight and reads its length from the end date', async () => {
    mockCalendarApi({
      extraEvents: [
        {
          id: 'late-show',
          title: 'Late show',
          date: '2026-07-24',
          start: '22:00',
          duration: 180,
          calendar: 'personal',
        },
        {
          id: 'conference',
          title: 'Conference',
          date: '2026-07-24',
          start: '09:00',
          duration: 2 * 1440 + 480,
          calendar: 'work',
        },
      ],
    })
    const wrapper = await mountCalendar({ attachTo: document.body })
    const patches = () =>
      vi
        .mocked(fetch)
        .mock.calls.filter(
          ([url, options]) => url === EVENTS_ENDPOINT && options?.method === 'PATCH',
        )
        .map(([, options]) => JSON.parse(options.body))
    async function edit(title, { nextTitle = title, end, endDate } = {}) {
      const chip = wrapper.findAll('.day-event').find((event) => event.text().includes(title))
      await chip.trigger('click')
      await (await waitForEl(wrapper, '.new-event-title-input')).setValue(nextTitle)
      if (endDate) await wrapper.findAll('input[type="date"]')[1].setValue(endDate)
      if (end) await wrapper.findAll('input[type="time"]')[1].setValue(end)
      await wrapper.get('.new-event-create').trigger('click')
      await flushPromises()
      return patches().at(-1)
    }

    const late = wrapper.findAll('.day-event').find((event) => event.text().includes('Late show'))
    await late.trigger('click')
    await waitForEl(wrapper, '.new-event-dialog')
    expect(wrapper.findAll('input[type="date"]').map((input) => input.element.value)).toEqual([
      '2026-07-24',
      '2026-07-25',
    ])
    expect(wrapper.findAll('input[type="time"]').map((input) => input.element.value)).toEqual([
      '22:00',
      '01:00',
    ])
    await wrapper.get('.new-event-cancel').trigger('click')

    expect(await edit('Late show', { nextTitle: 'Late show (encore)' })).toMatchObject({
      id: 'late-show',
      date: '2026-07-24',
      start: '22:00',
      duration: 180,
    })
    // Only the end time changes: the event still ends the next day.
    expect(await edit('Late show', { end: '02:30' })).toMatchObject({
      id: 'late-show',
      duration: 270,
    })
    expect(await edit('Conference', { nextTitle: 'Summit' })).toMatchObject({
      id: 'conference',
      start: '09:00',
      duration: 2 * 1440 + 480,
    })
    expect(await edit('Summit', { endDate: '2026-07-24', end: '17:00' })).toMatchObject({
      id: 'conference',
      duration: 480,
    })
    wrapper.unmount()
  })

  it('keeps a multi-day all-day event whole when only its title is edited', async () => {
    mockCalendarApi({
      extraEvents: [
        {
          id: 'trip',
          title: 'Trip',
          date: '2026-07-24',
          start: '00:00',
          duration: 3 * 1440,
          allDay: true,
          calendar: 'personal',
        },
      ],
    })
    const wrapper = await mountCalendar({ attachTo: document.body })
    const chip = wrapper.findAll('.all-day-event').find((el) => el.text().includes('Trip'))
    await chip.trigger('click')
    await waitForEl(wrapper, '.new-event-dialog')
    expect(wrapper.findAll('input[type="date"]')[1].element.value).toBe('2026-07-26')
    await wrapper.get('.new-event-title-input').setValue('Road trip')
    await wrapper.get('.new-event-create').trigger('click')
    await flushPromises()
    const patch = vi
      .mocked(fetch)
      .mock.calls.filter(([url, options]) => url === EVENTS_ENDPOINT && options?.method === 'PATCH')
      .map(([, options]) => JSON.parse(options.body))
      .at(-1)
    expect(patch).toMatchObject({ id: 'trip', allDay: true, duration: 3 * 1440 })
    wrapper.unmount()
  })

  it('creates an overnight event, moving the end date with the start date', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })
    await wrapper.get('.calendar-sidebar-create').trigger('click')
    await (await waitForEl(wrapper, '.new-event-advanced')).trigger('click')
    await wrapper.get('.new-event-title-input').setValue('Night flight')
    const dates = () => wrapper.findAll('input[type="date"]')
    const times = () => wrapper.findAll('input[type="time"]')
    expect(dates()[1].element.value).toBe(dates()[0].element.value)
    await dates()[0].setValue('2026-07-27')
    expect(dates()[1].element.value).toBe('2026-07-27')
    await dates()[1].setValue('2026-07-28')
    await dates()[0].setValue('2026-07-26')
    expect(dates()[1].element.value).toBe('2026-07-27')
    await times()[0].setValue('23:00')
    await times()[1].setValue('06:30')
    await wrapper.get('.new-event-create').trigger('click')
    await flushPromises()
    const post = vi
      .mocked(fetch)
      .mock.calls.find(([url, options]) => url === EVENTS_ENDPOINT && options?.method === 'POST')
    expect(JSON.parse(post[1].body)).toMatchObject({
      title: 'Night flight',
      date: '2026-07-26',
      start: '23:00',
      duration: 450,
    })
    wrapper.unmount()
  })

  it('refuses an end before the start', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })
    const standup = wrapper.findAll('.day-event').find((event) => event.text().includes('Standup'))
    await standup.trigger('click')
    await waitForEl(wrapper, '.new-event-dialog')
    await wrapper.findAll('input[type="date"]')[1].setValue('2026-07-23')
    await wrapper.get('.new-event-create').trigger('click')
    await flushPromises()
    expect(useToastStore().notify).toHaveBeenCalledWith('Choose an end after the start.', 'error')
    const writes = vi
      .mocked(fetch)
      .mock.calls.filter(
        ([url, options]) => url === EVENTS_ENDPOINT && ['POST', 'PATCH'].includes(options?.method),
      )
    expect(writes).toHaveLength(0)
    expect(wrapper.find('.new-event-dialog').exists()).toBe(true)
    wrapper.unmount()
  })

  it('holds a palette New event request until an in-flight save has closed its dialog', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })
    const store = useInboxStore()

    const standup = wrapper.findAll('.day-event').find((event) => event.text().includes('Standup'))
    await standup.trigger('click')
    await (await waitForEl(wrapper, '.new-event-title-input')).setValue('Daily Standup')

    let releaseHeaders
    store.authHeaders.mockImplementationOnce(
      () => new Promise((resolve) => (releaseHeaders = () => resolve({}))),
    )
    await wrapper.get('.new-event-create').trigger('click')

    // The command palette's "Create Event" fires mid-save.
    useAppBusStore().calendarNewEventPending = true
    useAppBusStore().calendarNewEventRequestId++
    await flushPromises()
    expect(wrapper.get('.new-event-title-input').element.value).toBe('Daily Standup')
    expect(useAppBusStore().calendarNewEventPending).toBe(true)

    releaseHeaders()
    await flushPromises()

    const writes = vi
      .mocked(fetch)
      .mock.calls.filter(
        ([url, options]) => url === EVENTS_ENDPOINT && ['POST', 'PATCH'].includes(options?.method),
      )
    expect(writes).toHaveLength(1)
    expect(writes[0][1].method).toBe('PATCH')
    expect(useAppBusStore().calendarNewEventPending).toBe(false)
    // A fresh New event draft is open, not the edited event and not closed.
    expect(wrapper.find('.new-event-dialog').exists()).toBe(true)
    expect(wrapper.find('.new-event-ai-input').exists()).toBe(true)
    expect(wrapper.find('.new-event-delete').exists()).toBe(false)
    wrapper.unmount()
  })

  it('remembers which email a saved Mail suggestion came from', async () => {
    useAppBusStore().requestCalendarNewEvent({
      title: 'Guided tour',
      description: 'From Campus Tours: Meet at the Visitor Center.',
      location: '',
      date: '2026-07-28',
      start: '10:00',
      end: '11:00',
      sourceMessageId: 'msg-tour',
    })
    const wrapper = await mountCalendar({ attachTo: document.body })

    expect((await waitForEl(wrapper, '.new-event-title-input')).element.value).toBe('Guided tour')
    // Edits in the dialog do not break the link: it is keyed by the saved id.
    await wrapper.get('.new-event-title-input').setValue('Campus visit')
    await wrapper.get('.new-event-create').trigger('click')
    await flushPromises()

    const post = vi
      .mocked(fetch)
      .mock.calls.find(([url, options]) => url === EVENTS_ENDPOINT && options?.method === 'POST')
    expect(JSON.parse(post[1].body)).not.toHaveProperty('sourceMessageId')
    expect(rememberedEmailCalendarEvent('msg-tour')).toEqual({
      id: 'generated-1',
      date: '2026-07-28',
    })
    expect(wrapper.find('.new-event-dialog').exists()).toBe(false)

    // A plain New event afterwards is not attributed to that email.
    await wrapper.get('.calendar-sidebar-create').trigger('click')
    await wrapper.get('.new-event-advanced').trigger('click')
    await wrapper.get('.new-event-title-input').setValue('Unrelated')
    await wrapper.get('.new-event-create').trigger('click')
    await flushPromises()
    expect(rememberedEmailCalendarEvent('msg-tour')).toEqual({
      id: 'generated-1',
      date: '2026-07-28',
    })
    wrapper.unmount()
  })

  it('moves an email link along with the event it points at', async () => {
    rememberEmailCalendarEvent('msg-standup', { id: 'standup', date: '2026-07-24' })
    rememberEmailCalendarEvent('msg-design', { id: 'design', date: '2026-07-25' })
    const wrapper = await mountCalendar({ attachTo: document.body })

    const standup = wrapper.findAll('.day-event').find((event) => event.text().includes('Standup'))
    await standup.trigger('click')
    await (await waitForEl(wrapper, 'input[type="date"]')).setValue('2026-07-27')
    await wrapper.get('.new-event-create').trigger('click')
    await flushPromises()

    expect(wrapper.find('.new-event-dialog').exists()).toBe(false)
    expect(rememberedEmailCalendarEvent('msg-standup')).toEqual({
      id: 'standup',
      date: '2026-07-27',
    })
    expect(rememberedEmailCalendarEvent('msg-design')).toEqual({ id: 'design', date: '2026-07-25' })
    wrapper.unmount()
  })

  it('keeps a pending New event request when the view unmounts before its first load', async () => {
    useAppBusStore().calendarNewEventPending = true

    const wrapper = mount(CalendarView)
    wrapper.unmount()
    await flushPromises()

    expect(useAppBusStore().calendarNewEventPending).toBe(true)
  })

  it('traps Tab inside the event dialog and restores focus to its opener on close', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })

    const opener = wrapper.get('.calendar-sidebar-create')
    opener.element.focus()
    await opener.trigger('click')
    await flushPromises()

    const dialog = await waitForEl(wrapper, '.new-event-dialog')
    const focusable = dialog
      .findAll('input, select, textarea, button')
      .filter((element) => !element.element.disabled)
    focusable.at(-1).element.focus()
    await dialog.trigger('keydown', { key: 'Tab' })
    expect(document.activeElement).toBe(focusable[0].element)

    await dialog.trigger('keydown', { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(focusable.at(-1).element)

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(wrapper.find('.new-event-dialog').exists()).toBe(false)
    expect(document.activeElement).toBe(opener.element)
    wrapper.unmount()
  })

  it('creates an event by dragging on the day timeline, prefilling date, start, and end', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })
    const lane = wrapper.get('.day-event-lane')
    mockDayLane(lane.element)

    // The lane runs 100px an hour, left to right, with 8 AM at clientX 0:
    // clientX 100 -> 9:00, clientX 200 -> 10:00.
    await lane.trigger('mousedown', { clientX: 100, button: 0 })
    await lane.trigger('mousemove', { clientX: 200, button: 0 })
    const preview = wrapper.get('.day-event.drag-preview').element.style
    expect(Number.parseFloat(preview.left)).toBeCloseTo((9 / 24) * 100, 3)
    expect(Number.parseFloat(preview.width)).toBeCloseTo((1 / 24) * 100, 3)
    await lane.trigger('mouseup', { clientX: 200, button: 0 })

    await waitForEl(wrapper, '.new-event-dialog')
    expect(wrapper.find('.new-event-datetime').exists()).toBe(true)
    const timeInputs = wrapper.findAll('input[type="time"]')
    expect(wrapper.get('input[type="date"]').element.value).toBe('2026-07-24')
    expect(timeInputs[0].element.value).toBe('09:00')
    expect(timeInputs[1].element.value).toBe('10:00')

    await wrapper.get('.new-event-title-input').setValue('Dentist appointment')
    await wrapper.get('.new-event-create').trigger('click')
    await flushPromises()

    expect(wrapper.find('.new-event-dialog').exists()).toBe(false)
    expect(wrapper.text()).toContain('Dentist appointment')
    wrapper.unmount()
  })

  it('creates an event by dragging on a week-view day column, prefilling that day', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })
    await wrapper.get('.calendar-view-tabs button:nth-child(2)').trigger('click')
    await waitForEl(wrapper, '.week-day-column')

    const column = wrapper.findAll('.week-day-column')[2]
    mockRect(column.element)

    // WEEK_HOUR_HEIGHT is 72px/hour starting at 8 AM: clientY 72 -> 9:00, clientY 144 -> 10:00.
    await column.trigger('mousedown', { clientY: 72, button: 0 })
    await column.trigger('mousemove', { clientY: 144, button: 0 })
    await column.trigger('mouseup', { clientY: 144, button: 0 })

    expect((await waitForEl(wrapper, 'input[type="date"]')).element.value).toBe('2026-07-22')
    const timeInputs = wrapper.findAll('input[type="time"]')
    expect(timeInputs[0].element.value).toBe('09:00')
    expect(timeInputs[1].element.value).toBe('10:00')
    wrapper.unmount()
  })

  it('defaults to a 30-minute slot when the timeline is clicked without dragging', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })
    const lane = wrapper.get('.day-event-lane')
    mockDayLane(lane.element)

    await lane.trigger('mousedown', { clientX: 300, button: 0 })
    await lane.trigger('mouseup', { clientX: 300, button: 0 })

    await waitForEl(wrapper, '.new-event-dialog')
    const timeInputs = wrapper.findAll('input[type="time"]')
    expect(timeInputs[0].element.value).toBe('11:00')
    expect(timeInputs[1].element.value).toBe('11:30')
    wrapper.unmount()
  })

  it('follows a drag across the day lane when the lane is swiped under the pointer', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })
    const lane = wrapper.get('.day-event-lane')
    mockDayLane(lane.element)

    await lane.trigger('mousedown', { clientX: 100, button: 0 })
    // Swiped two hours on: the pointer has not moved, but it is over 11:00.
    mockRect(lane.element, { left: -1000, width: 2400 })
    await lane.trigger('mousemove', { clientX: 100, button: 0 })
    await lane.trigger('mouseup', { clientX: 100, button: 0 })

    await waitForEl(wrapper, '.new-event-dialog')
    const timeInputs = wrapper.findAll('input[type="time"]')
    expect(timeInputs[0].element.value).toBe('09:00')
    expect(timeInputs[1].element.value).toBe('11:00')
    wrapper.unmount()
  })

  it('stops an event dragged out to the end of the day a minute short of midnight', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })
    const lane = wrapper.get('.day-event-lane')
    mockDayLane(lane.element)

    await lane.trigger('mousedown', { clientX: 1400, button: 0 })
    await lane.trigger('mousemove', { clientX: 5000, button: 0 })
    await lane.trigger('mouseup', { clientX: 5000, button: 0 })

    await waitForEl(wrapper, '.new-event-dialog')
    const timeInputs = wrapper.findAll('input[type="time"]')
    expect(timeInputs[0].element.value).toBe('22:00')
    expect(timeInputs[1].element.value).toBe('23:59')
    wrapper.unmount()
  })

  it('opens the day strip on the working hours and keeps its place between days', async () => {
    const lanes = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(2400)
    try {
      const wrapper = await mountCalendar({ attachTo: document.body })
      const timeline = wrapper.get('.day-timeline').element
      // 8 AM is a third of the way along the 2400px lane.
      expect(timeline.scrollLeft).toBe(800)

      timeline.scrollLeft = 1500
      await wrapper.get('[aria-label="Next period"]').trigger('click')
      await flushPromises()
      expect(wrapper.get('.day-timeline').element.scrollLeft).toBe(1500)

      // Leaving the day view and coming back starts it at the working hours.
      await wrapper.get('.calendar-view-tabs button:nth-child(2)').trigger('click')
      await wrapper.get('.calendar-view-tabs button:nth-child(1)').trigger('click')
      await flushPromises()
      expect(wrapper.get('.day-timeline').element.scrollLeft).toBe(800)
      wrapper.unmount()
    } finally {
      lanes.mockRestore()
    }
  })

  const dayChip = (wrapper, title) =>
    wrapper
      .findAll('.day-event:not(.drag-preview)')
      .find((chip) => chip.get('strong').text() === title)
  const eventWrites = () =>
    fetch.mock.calls
      .filter(([url, options]) => url === EVENTS_ENDPOINT && options?.method === 'PATCH')
      .map(([, options]) => JSON.parse(options.body))
  // Mouse moves and the release are heard on the window, wherever they land.
  async function dragChip(chip, from, to) {
    await chip.trigger('mousedown', { clientX: from, button: 0 })
    await chip.trigger('mousemove', { clientX: to, button: 0 })
  }

  it('moves an event to the time it is dragged to on the day timeline', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })
    mockDayLane(wrapper.get('.day-event-lane').element)

    // The lane runs 100px an hour: 200px to the
    // right is two hours later, so the 9:00 Standup lands on 11:00.
    await dragChip(dayChip(wrapper, 'Standup'), 120, 320)
    expect(dayChip(wrapper, 'Standup').classes()).toContain('moving')
    const preview = wrapper.get('.day-event.move-preview')
    expect(preview.get('.day-event-time').text()).toBe('11:00 AM – 11:30 AM')
    expect(Number.parseFloat(preview.element.style.left)).toBeCloseTo((11 / 24) * 100, 3)
    expect(Number.parseFloat(preview.element.style.width)).toBeCloseTo((0.5 / 24) * 100, 3)

    await dayChip(wrapper, 'Standup').trigger('mouseup', { clientX: 320, button: 0 })
    // The click that ends the drag does not open the event.
    await dayChip(wrapper, 'Standup').trigger('click')
    await flushPromises()

    expect(wrapper.find('.new-event-dialog').exists()).toBe(false)
    expect(wrapper.find('.day-event.move-preview').exists()).toBe(false)
    expect(eventWrites()).toEqual([
      {
        id: 'standup',
        title: 'Standup',
        date: '2026-07-24',
        start: '11:00',
        duration: 30,
        location: null,
        description: null,
        calendar: 'work',
        repeat: 'none',
        repeatUntil: null,
        repeatDays: null,
        tone: null,
        timeZone: browserTimeZone(),
      },
    ])
    const moved = dayChip(wrapper, 'Standup')
    expect(moved.classes()).not.toContain('moving')
    expect(moved.get('.day-event-time').text()).toBe('11:00 AM – 11:30 AM')

    // Once the drag is over, a click opens the event as before.
    await new Promise((resolve) => setTimeout(resolve))
    await moved.trigger('click')
    await waitForEl(wrapper, '.new-event-dialog')
    expect(wrapper.find('.new-event-dialog').exists()).toBe(true)
    wrapper.unmount()
  })

  it('keeps a dragged event inside the day', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })
    mockDayLane(wrapper.get('.day-event-lane').element)

    await dragChip(dayChip(wrapper, 'Standup'), 120, 5000)
    expect(wrapper.get('.day-event.move-preview .day-event-time').text()).toBe(
      '11:30 PM – 12:00 AM',
    )
    await dayChip(wrapper, 'Standup').trigger('mousemove', { clientX: -5000, button: 0 })
    expect(wrapper.get('.day-event.move-preview .day-event-time').text()).toBe(
      '12:00 AM – 12:30 AM',
    )
    await dayChip(wrapper, 'Standup').trigger('mouseup', { clientX: -5000, button: 0 })
    await flushPromises()

    expect(eventWrites().map(({ start }) => start)).toEqual(['00:00'])
    wrapper.unmount()
  })

  it('opens an event that is pressed without being dragged, and saves nothing', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })
    mockDayLane(wrapper.get('.day-event-lane').element)

    const standup = dayChip(wrapper, 'Standup')
    await dragChip(standup, 120, 122)
    expect(wrapper.find('.day-event.move-preview').exists()).toBe(false)
    await standup.trigger('mouseup', { clientX: 122, button: 0 })
    await standup.trigger('click')
    await flushPromises()

    await waitForEl(wrapper, '.new-event-dialog')
    expect(wrapper.find('.new-event-dialog').exists()).toBe(true)
    expect(eventWrites()).toEqual([])
    wrapper.unmount()
  })

  it('puts a dragged event back at its time when the save fails', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })
    mockDayLane(wrapper.get('.day-event-lane').element)
    const respond = fetch.getMockImplementation()
    fetch.mockImplementation(async (url, options = {}) =>
      options.method === 'PATCH' ? { ok: false, status: 500 } : respond(url, options),
    )

    await dragChip(dayChip(wrapper, 'Standup'), 120, 320)
    await dayChip(wrapper, 'Standup').trigger('mouseup', { clientX: 320, button: 0 })
    await flushPromises()

    expect(dayChip(wrapper, 'Standup').get('.day-event-time').text()).toBe('9:00 AM – 9:30 AM')
    expect(useToastStore().notify).toHaveBeenCalledWith('Failed to move the event.', 'error')
    wrapper.unmount()
  })

  it('moves a timed task along the day timeline by changing its due time', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })
    mockDayLane(wrapper.get('.day-event-lane').element)

    // An hour and a half earlier: 150px to the left of where it was pressed.
    await dragChip(dayChip(wrapper, 'Call the bank'), 800, 650)
    await dayChip(wrapper, 'Call the bank').trigger('mouseup', { clientX: 650, button: 0 })
    await flushPromises()

    const writes = fetch.mock.calls
      .filter(([url, options]) => url === TASKS_ENDPOINT && options?.method === 'PATCH')
      .map(([, options]) => JSON.parse(options.body))
    expect(writes).toEqual([{ id: 'task-2', dueTime: '13:30', timeZone: browserTimeZone() }])
    expect(eventWrites()).toEqual([])
    expect(dayChip(wrapper, 'Call the bank').get('.day-event-time').text()).toBe(
      '1:30 PM – 3:00 PM',
    )
    wrapper.unmount()
  })

  it('drags just the selected occurrence and keeps its own date', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })
    mockDayLane(wrapper.get('.day-event-lane').element)
    await dragChip(dayChip(wrapper, 'Recurring review'), 900, 700)
    expect(wrapper.find('.day-event.move-preview').exists()).toBe(true)
    await dayChip(wrapper, 'Recurring review').trigger('mouseup', { clientX: 700, button: 0 })
    await flushPromises()
    expect(eventWrites()).toMatchObject([
      { id: 'recurring-review:2026-07-24', date: '2026-07-24', start: '14:00', repeat: 'none' },
    ])
    wrapper.unmount()
  })

  it('defaults to editing one occurrence without sending the series repeat', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })
    await dayChip(wrapper, 'Recurring review').trigger('click')
    expect((await waitForEl(wrapper, '[aria-label="Edit scope"]')).element.value).toBe('occurrence')
    expect(wrapper.find('[aria-label="Event repeats"]').exists()).toBe(false)
    await wrapper.get('input[type="date"]').setValue('2026-07-25')
    await wrapper.get('.new-event-title-input').setValue('Moved review')
    await wrapper.get('.new-event-create').trigger('click')
    await flushPromises()
    expect(eventWrites()).toMatchObject([
      {
        id: 'recurring-review:2026-07-24',
        date: '2026-07-25',
        title: 'Moved review',
        repeat: 'none',
      },
    ])
    wrapper.unmount()
  })

  it('repeats monthly on the last Friday', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })
    await dayChip(wrapper, 'Standup').trigger('click')
    await (await waitForEl(wrapper, '[aria-label="Event repeats"]')).setValue('monthly')
    await wrapper.get('[aria-label="Monthly pattern"]').setValue('-1')
    await wrapper.get('[aria-label="Monthly weekday"]').setValue('FR')
    await wrapper.get('.new-event-create').trigger('click')
    await flushPromises()
    expect(eventWrites()).toMatchObject([{ repeat: 'monthly', repeatMonthly: '-1FR' }])
    wrapper.unmount()
  })

  it('clicking an event opens it prefilled and saves edits', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })

    const standup = wrapper.findAll('.day-event').find((event) => event.text().includes('Standup'))
    await standup.trigger('click')

    expect((await waitForEl(wrapper, '.new-event-title-input')).element.value).toBe('Standup')
    expect(wrapper.get('input[type="date"]').element.value).toBe('2026-07-24')
    const timeInputs = wrapper.findAll('input[type="time"]')
    expect(timeInputs[0].element.value).toBe('09:00')
    expect(timeInputs[1].element.value).toBe('09:30')
    const calendarSelect = wrapper.get('select[aria-label="Event calendar"]')
    expect(calendarSelect.element.value).toBe('work')
    expect(wrapper.get('.new-event-create').text()).toBe('Save Event')

    await wrapper.get('.new-event-title-input').setValue('Daily Standup')
    await calendarSelect.setValue('personal')
    await wrapper.get('.new-event-create').trigger('click')
    await flushPromises()

    expect(wrapper.find('.new-event-dialog').exists()).toBe(false)
    const dayEventTitles = wrapper.findAll('.day-event strong').map((el) => el.text())
    expect(dayEventTitles).toContain('Daily Standup')
    expect(dayEventTitles).not.toContain('Standup')
    const updateCall = vi
      .mocked(fetch)
      .mock.calls.find(([url, options]) => url === EVENTS_ENDPOINT && options?.method === 'PATCH')
    expect(JSON.parse(updateCall[1].body).calendar).toBe('personal')
    wrapper.unmount()
  })

  it('reloads occurrences when a series repeat is cleared', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })
    const occurrence = wrapper
      .findAll('.day-event')
      .find((event) => event.text().includes('Recurring review'))
    await occurrence.trigger('click')
    await (await waitForEl(wrapper, '[aria-label="Edit scope"]')).setValue('series')
    await wrapper.get('select[aria-label="Event repeats"]').setValue('none')
    const before = fetch.mock.calls.filter(
      ([url, options]) =>
        isEventsEndpoint(String(url)) && (!options?.method || options.method === 'GET'),
    ).length
    await wrapper.get('.new-event-create').trigger('click')
    await flushPromises()
    expect(
      fetch.mock.calls.filter(
        ([url, options]) =>
          isEventsEndpoint(String(url)) && (!options?.method || options.method === 'GET'),
      ).length,
    ).toBeGreaterThan(before)
    wrapper.unmount()
  })

  it('shows a persistent notice when the calendar response is truncated', async () => {
    const real = fetch.getMockImplementation()
    fetch.mockImplementation(async (url, options) => {
      const response = await real(url, options)
      if (isEventsEndpoint(String(url)) && !options?.method)
        return { ...response, json: async () => ({ ...(await response.json()), truncated: true }) }
      return response
    })
    const wrapper = await mountCalendar()
    expect(wrapper.get('[role="status"]').text()).toContain('Some events could not be shown')
    wrapper.unmount()
  })

  it('ignores errors from a superseded calendar window', async () => {
    const real = fetch.getMockImplementation()
    let rejectFirst
    let calls = 0
    fetch.mockImplementation(async (url, options) => {
      if (isEventsEndpoint(String(url)) && !options?.method && ++calls === 1)
        return new Promise((_resolve, reject) => {
          rejectFirst = reject
        })
      return real(url, options)
    })
    const notify = vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})
    const wrapper = mount(CalendarView)
    await flushPromises()
    await wrapper.get('.calendar-view-tabs button:nth-child(3)').trigger('click')
    for (let i = 0; i < 6; i++) await wrapper.get('[aria-label="Next period"]').trigger('click')
    await flushPromises()
    rejectFirst(new Error('old window failed'))
    await flushPromises()
    expect(notify).not.toHaveBeenCalledWith('Failed to load calendar events.', 'error')
    wrapper.unmount()
  })

  it('edits a recurring occurrence using the series master date', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })

    const occurrence = wrapper
      .findAll('.day-event')
      .find((event) => event.text().includes('Recurring review'))
    await occurrence.trigger('click')
    await (await waitForEl(wrapper, '[aria-label="Edit scope"]')).setValue('series')

    expect(wrapper.get('input[type="date"]').element.value).toBe('2026-07-10')
    await wrapper.get('.new-event-title-input').setValue('Recurring review updated')
    await wrapper.get('.new-event-create').trigger('click')
    await flushPromises()

    const updateCall = vi
      .mocked(fetch)
      .mock.calls.find(([url, options]) => url === EVENTS_ENDPOINT && options?.method === 'PATCH')
    expect(JSON.parse(updateCall[1].body)).toMatchObject({
      id: 'recurring-review',
      repeat: 'weekly',
      repeatInterval: 2,
      date: '2026-07-10',
      title: 'Recurring review updated',
    })
    wrapper.unmount()
  })

  it('deletes an event from the edit dialog', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })

    const standup = wrapper.findAll('.day-event').find((event) => event.text().includes('Standup'))
    await standup.trigger('click')

    expect((await waitForEl(wrapper, '.new-event-delete')).exists).toBeTruthy()
    await wrapper.get('.new-event-delete').trigger('click')
    await flushPromises()

    expect(wrapper.find('.new-event-dialog').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Standup')
    wrapper.unmount()
  })

  it('does not show a Delete button when creating a new event', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })

    await wrapper.get('.calendar-sidebar-create').trigger('click')
    await (await waitForEl(wrapper, '.new-event-advanced')).trigger('click')

    expect(wrapper.find('.new-event-delete').exists()).toBe(false)
    expect(wrapper.get('.new-event-create').text()).toBe('Create Event')
    wrapper.unmount()
  })

  it('persists created, edited, and deleted events through the backend across a remount', async () => {
    const wrapper = await mountCalendar({ attachTo: document.body })
    await wrapper.get('.calendar-sidebar-create').trigger('click')
    await (await waitForEl(wrapper, '.new-event-advanced')).trigger('click')
    await wrapper.get('.new-event-title-input').setValue('Board game night')
    await wrapper.get('.new-event-create').trigger('click')
    await flushPromises()
    wrapper.unmount()

    // A fresh mount re-fetches from the backend (the same mocked API session),
    // simulating a page reload after the create above.
    const reloaded = await mountCalendar({ attachTo: document.body })
    expect(reloaded.text()).toContain('Board game night')
    expect(reloaded.text()).toContain('Standup')

    const standup = reloaded
      .findAll('.day-event')
      .find((event) => event.get('strong').text() === 'Standup')
    await standup.trigger('click')
    await (await waitForEl(reloaded, '.new-event-delete')).trigger('click')
    await flushPromises()
    reloaded.unmount()

    const afterDelete = await mountCalendar({ attachTo: document.body })
    expect(afterDelete.text()).not.toContain('Standup')
    expect(afterDelete.text()).toContain('Board game night')
    afterDelete.unmount()
  })

  it('opens a subscribed-calendar event read-only, without Save or Delete', async () => {
    await fetch(CALENDARS_ENDPOINT, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Team Feed',
        color: '#3b82f6',
        subscriptionUrl: 'https://example.com/team.ics',
      }),
    })
    const wrapper = await mountCalendar({ attachTo: document.body })

    const sections = wrapper.findAll('.calendar-sidebar-section')
    expect(sections.map((section) => section.get('.calendar-sidebar-label').text())).toEqual([
      'Calendars',
      'Subscribed calendars',
      'Tasks',
    ])
    expect(sections[1].text()).toContain('Team Feed')

    const synced = wrapper
      .findAll('.day-event')
      .find((event) => event.text().includes('Imported standup'))
    await synced.trigger('click')

    expect(
      (await waitForEl(wrapper, '.new-event-title-input')).attributes('disabled'),
    ).toBeDefined()
    expect(wrapper.find('.new-event-delete').exists()).toBe(false)
    expect(wrapper.find('.new-event-create').exists()).toBe(false)
    expect(wrapper.text()).toContain('Synced from an external calendar')
    wrapper.unmount()
  })

  it('creates meeting notes linked both ways from an existing event', async () => {
    const { useDocumentsStore } = await import('../../stores/documents')
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/calendar', component: CalendarView },
        { path: '/documents/:id', component: { template: '<div />' } },
        { path: '/settings/:section?', name: 'settings', component: { template: '<div />' } },
      ],
    })
    await router.push('/calendar')
    await router.isReady()
    const createdDoc = { id: '11111111-1111-4111-8111-111111111111', title: 'Standup' }
    const wrapper = await mountCalendar({
      attachTo: document.body,
      global: { plugins: [router] },
    })
    const documentsStore = useDocumentsStore()
    const createSpy = vi.spyOn(documentsStore, 'createDocument').mockResolvedValue(createdDoc)
    const patchSpy = vi.spyOn(documentsStore, 'request').mockResolvedValue({})
    const pushSpy = vi.spyOn(router, 'push')

    const eventEl = wrapper.findAll('.day-event').find((event) => event.text().includes('Standup'))
    await eventEl.trigger('click')

    const notesBtn = await waitForEl(wrapper, '.new-event-notes-btn')
    await notesBtn.trigger('click')
    await flushPromises()
    await vi.dynamicImportSettled()
    await flushPromises()

    expect(createSpy).toHaveBeenCalledWith({
      title: expect.stringContaining('Standup — '),
    })
    expect(patchSpy).toHaveBeenCalledWith(
      'PATCH',
      expect.objectContaining({
        body: expect.objectContaining({
          id: createdDoc.id,
          blocks: expect.arrayContaining([
            expect.objectContaining({
              type: 'paragraph',
              data: expect.objectContaining({
                text: expect.stringContaining('/calendar?date='),
              }),
            }),
          ]),
        }),
      }),
    )
    expect(pushSpy).toHaveBeenCalledWith(`/documents/${createdDoc.id}`)
    wrapper.unmount()
  })
})
