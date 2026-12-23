import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setCalendarsOwner } from '../../composables/calendarOwner'
import { browserTimeZone } from '../../composables/useCalendars'
import { CALENDAR_API_URL } from '../../lib/apiWorkers'
import {
  rememberEmailCalendarEvent,
  rememberedEmailCalendarEvent,
} from '../../features/calendar/emailCalendarEvents'
import { paddedEventWindow, requiredEventRange, useCalendarStore } from '../calendar'
import { useInboxStore } from '../inbox'
import { useToastStore } from '../toasts'

const EVENTS_URL = `${CALENDAR_API_URL}/calendar-events`
const WINDOW = { from: '2026-05-01', to: '2026-10-01' }
const STANDUP = {
  id: 'standup',
  title: 'Standup',
  date: '2026-07-24',
  start: '09:00',
  duration: 30,
  calendar: 'work',
  tone: 'accepted',
}

const ok = (payload) => ({ ok: true, status: 200, json: async () => payload })
const refused = (status, payload = {}) => ({ ok: false, status, json: async () => payload })

let store
let notify

function stubFetch(handler) {
  vi.stubGlobal('fetch', vi.fn(handler))
}

const requests = () =>
  fetch.mock.calls.map(([url, options = {}]) => ({
    url,
    method: options.method ?? 'GET',
    body: options.body ? JSON.parse(options.body) : undefined,
  }))

// A response that waits until the test lets it go.
function deferred() {
  let release
  const promise = new Promise((resolve) => {
    release = resolve
  })
  return { promise, release }
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.spyOn(useInboxStore(), 'authHeaders').mockResolvedValue({})
  notify = vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  store = useCalendarStore()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('calendar store event window', () => {
  it('pads the range the view needs and bridges to today only when it is near', () => {
    const today = new Date(2026, 6, 24)
    expect(paddedEventWindow(requiredEventRange(today, today))).toEqual({
      from: '2026-04-10',
      to: '2026-11-06',
    })
    // Two months on, the window still reaches back over today's week.
    const near = requiredEventRange(new Date(2026, 8, 30), today)
    expect(paddedEventWindow(near)).toEqual({ from: '2026-05-18', to: '2027-01-13' })
    // Years away, the window is the view's own rather than one reaching back.
    const far = requiredEventRange(new Date(2030, 0, 15), today)
    expect(paddedEventWindow(far)).toEqual({ from: '2029-10-02', to: '2030-04-30' })
  })

  it('loads a window of events in the browser time zone and remembers what it covers', async () => {
    stubFetch(async () => ok({ events: [STANDUP], truncated: true }))

    expect(store.coversRange({ from: new Date(2026, 6, 1), to: new Date(2026, 7, 1) })).toBe(false)
    expect(await store.loadEvents(WINDOW)).toBe(true)

    expect(fetch.mock.calls[0][0]).toBe(
      `${EVENTS_URL}?from=2026-05-01&to=2026-10-01&timeZone=${encodeURIComponent(browserTimeZone())}`,
    )
    expect(store.events.map((event) => event.title)).toEqual(['Standup'])
    expect(store.eventsTruncated).toBe(true)
    expect(store.loadedEventRange).toEqual(WINDOW)
    expect(store.coversRange({ from: new Date(2026, 6, 1), to: new Date(2026, 7, 1) })).toBe(true)
    expect(store.coversRange({ from: new Date(2026, 3, 1), to: new Date(2026, 7, 1) })).toBe(false)
  })

  it('drops a response a newer load has superseded', async () => {
    const first = deferred()
    stubFetch(() => first.promise)
    const older = store.loadEvents(WINDOW)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    stubFetch(async () => ok({ events: [{ ...STANDUP, title: 'Newer' }] }))
    expect(await store.loadEvents({ from: '2026-06-01', to: '2026-11-01' })).toBe(true)

    first.release(ok({ events: [{ ...STANDUP, title: 'Older' }] }))
    expect(await older).toBe(false)
    expect(store.events.map((event) => event.title)).toEqual(['Newer'])
    expect(store.loadedEventRange).toEqual({ from: '2026-06-01', to: '2026-11-01' })
  })

  it('says a load failed, but not for a load a reset dropped', async () => {
    stubFetch(async () => refused(500))
    expect(await store.loadEvents(WINDOW)).toBe(false)
    expect(notify).toHaveBeenCalledWith('Failed to load calendar events.', 'error')

    notify.mockClear()
    const pending = deferred()
    stubFetch(() => pending.promise)
    const load = store.loadEvents(WINDOW)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    store.reset()
    pending.release(refused(500))
    expect(await load).toBe(false)
    expect(notify).not.toHaveBeenCalled()
  })

  it('mentions a Google loading problem once while it lasts, and again once it returns', async () => {
    stubFetch(async () => ok({ events: [], googleError: 'Google is unreachable' }))
    await store.loadEvents(WINDOW)
    await store.loadEvents(WINDOW)
    expect(notify).toHaveBeenCalledTimes(1)
    expect(store.lastGoogleError).toBe('Google is unreachable')

    stubFetch(async () => ok({ events: [] }))
    await store.loadEvents(WINDOW)
    expect(store.lastGoogleError).toBe(null)
    stubFetch(async () => ok({ events: [], googleError: 'Google is unreachable' }))
    await store.loadEvents(WINDOW)
    expect(notify).toHaveBeenCalledTimes(2)
  })

  it("forgets the last account's events when the signed-in account changes", async () => {
    stubFetch(async () => ok({ events: [STANDUP] }))
    await store.loadEvents(WINDOW)
    setCalendarsOwner('auth0|someone-else')
    expect(store.events).toEqual([])
    expect(store.loadedEventRange).toBe(null)
    setCalendarsOwner(null)
  })
})

describe('calendar store writes', () => {
  async function loaded(events = [STANDUP]) {
    stubFetch(async () => ok({ events }))
    await store.loadEvents(WINDOW)
  }

  it('applies a single event edit in place, keeping its tone', async () => {
    await loaded()
    stubFetch(async (url, options) =>
      ok({ event: { ...STANDUP, ...JSON.parse(options.body), id: 'standup' } }),
    )
    const fields = { ...STANDUP, title: 'Daily standup', repeat: 'none' }
    delete fields.id
    delete fields.tone

    expect(await store.updateEvent('standup', fields)).toBe('applied')
    expect(requests()).toEqual([
      { url: EVENTS_URL, method: 'PATCH', body: { id: 'standup', ...fields, tone: 'accepted' } },
    ])
    expect(store.events.map((event) => event.title)).toEqual(['Daily standup'])
  })

  it('asks for a reload after editing a series or a Google event', async () => {
    await loaded([{ ...STANDUP, recurrenceRule: 'FREQ=DAILY' }])
    stubFetch(async () => ok({ event: STANDUP }))
    expect(await store.updateEvent('standup', { ...STANDUP, repeat: 'none' })).toBe('reload')
    expect(
      await store.updateEvent('g', { ...STANDUP, calendar: 'google:me', repeat: 'none' }),
    ).toBe('reload')
  })

  it('links an event made from an email back to it', async () => {
    stubFetch(async () => ok({ event: { id: 'made', date: '2026-07-25' } }))
    expect(
      await store.createEvent({ title: 'Lunch', date: '2026-07-25' }, { sourceMessageId: 'm1' }),
    ).toEqual({ id: 'made', date: '2026-07-25' })
    expect(requests()[0].body).toEqual({ title: 'Lunch', date: '2026-07-25', tone: 'accepted' })
    expect(rememberedEmailCalendarEvent('m1')).toMatchObject({ id: 'made', date: '2026-07-25' })
  })

  it('resolves to the event it filed, or null when the answer names none', async () => {
    stubFetch(async () => ok({ event: { id: 'e1', date: '2026-07-25' } }))
    expect(await store.createEvent({ title: 'Lunch', date: '2026-07-25' })).toMatchObject({
      id: 'e1',
    })
    stubFetch(async () => ok({}))
    expect(await store.createEvent({ title: 'Lunch', date: '2026-07-25' })).toBeNull()
  })

  it('moves an email link with the event it points at', async () => {
    rememberEmailCalendarEvent('m1', { id: 'standup', date: '2026-07-24' })
    await loaded()
    stubFetch(async () => ok({ event: STANDUP }))
    await store.updateEvent('standup', { ...STANDUP, date: '2026-07-28', repeat: 'daily' })
    expect(rememberedEmailCalendarEvent('m1')).toMatchObject({ date: '2026-07-28' })
  })

  it('files an event drafted from text, without a repeat rule on a Google calendar', async () => {
    const draft = { title: 'Dinner', date: '2026-07-25', start: '19:00', repeat: 'weekly' }
    stubFetch(async (url, options) =>
      JSON.parse(options.body).action === 'interpret' ? ok({ draft }) : ok({}),
    )
    expect(await store.createEventFromText('Dinner Saturday at 7', 'google:me')).toBe(true)
    const [interpret, create] = requests()
    expect(interpret.body).toMatchObject({ action: 'interpret', text: 'Dinner Saturday at 7' })
    expect(create.body).toEqual({
      ...draft,
      calendar: 'google:me',
      tone: 'accepted',
      timeZone: interpret.body.timeZone,
      repeat: 'none',
      repeatUntil: null,
      repeatDays: null,
    })
  })

  it("keeps the AI's 429 but makes a refused create a plain failure", async () => {
    stubFetch(async () => refused(429))
    await expect(store.createEventFromText('Lunch', 'work')).rejects.toMatchObject({ status: 429 })

    stubFetch(async (url, options) =>
      JSON.parse(options.body).action === 'interpret' ? ok({ draft: {} }) : refused(429),
    )
    const error = await store.createEventFromText('Lunch', 'work').catch((caught) => caught)
    expect(error.status).toBeUndefined()
    expect(error.message).toBe('POST /calendar-events responded 429')
  })

  it('deletes an event', async () => {
    stubFetch(async () => ok({ ok: true }))
    expect(await store.deleteEvent('standup')).toBe(true)
    expect(requests()).toEqual([{ url: EVENTS_URL, method: 'DELETE', body: { id: 'standup' } }])
  })

  it('moves an event at once and puts it back when the save fails', async () => {
    await loaded()
    const pending = deferred()
    stubFetch(() => pending.promise)
    const move = store.moveEvent(store.events[0], '11:00')
    expect(store.events[0].start).toBe('11:00')

    pending.release(refused(500))
    await expect(move).rejects.toMatchObject({ status: 500 })
    expect(store.events[0].start).toBe('09:00')
    expect(requests()[0].body).toMatchObject({ id: 'standup', start: '11:00', repeat: 'none' })
  })

  it('leaves the rows of a reset alone when a write lands after it', async () => {
    await loaded()
    const pending = deferred()
    stubFetch(() => pending.promise)
    const move = store.moveEvent(store.events[0], '11:00')
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    store.reset()
    pending.release(ok({ event: { ...STANDUP, start: '11:00' } }))
    await move
    expect(store.events).toEqual([])
  })
})
