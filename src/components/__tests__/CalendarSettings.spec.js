import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CalendarSettings from '../CalendarSettings.vue'
import { useInboxStore } from '../../stores/inbox'
import { useToastStore } from '../../stores/toasts'
import { resetCalendarsStateForTests } from '../../composables/useCalendars'
import { NAVIGATE_TO } from '../../lib/externalNavigation'
import {
  clearGoogleAuthorization,
  pendingGoogleAuthorization,
  rememberGoogleAuthorization,
} from '../../features/calendar/googleCalendarAuth'
import { fixtureSubscriptionUrl } from '../../../scripts/localApi/fixtures/calendars.js'

import { CALENDAR_API_URL } from '../../lib/apiWorkers'

// jsdom cannot navigate; the Google consent trip is observed through the
// injected navigation seam.
const navigateTo = vi.fn()
enableAutoUnmount(afterEach)

const ENDPOINT = `${CALENDAR_API_URL}/calendars`
const GOOGLE_ENDPOINT = `${CALENDAR_API_URL}/google-calendar`
const clone = (value) => JSON.parse(JSON.stringify(value))
const googleCalls = (method) =>
  vi
    .mocked(fetch)
    .mock.calls.filter(
      ([url, options]) => url === GOOGLE_ENDPOINT && (options?.method || 'GET') === method,
    )

const GOOGLE_CALENDARS = [
  {
    id: 'me@example.com',
    name: 'me@example.com',
    color: '#9fe1e7',
    primary: true,
    readOnly: false,
  },
  {
    id: 'team@group.calendar.google.com',
    name: 'Team',
    color: '#f6bf26',
    primary: false,
    readOnly: true,
  },
]

// `google` shapes GET /google-calendar: `false` for an unconfigured deployment,
// otherwise the connection state the fixture starts in.
function mockCalendarApi({
  google = { connected: false },
  defaultCalendarId = null,
  workingHours = { days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00' },
} = {}) {
  let calendars = [
    { id: 'work', name: 'Work', color: '#4f7c6b' },
    { id: 'birthdays', name: 'Birthdays', color: '#d8953b' },
  ]
  let defaultCalendar = defaultCalendarId
  let savedWorkingHours = clone(workingHours)
  let nextId = 1
  const connection = google
    ? { connected: false, email: null, needsReauth: false, selected: [], colors: {}, ...google }
    : null
  const googleStatus = () => ({
    configured: true,
    connected: connection.connected,
    email: connection.email,
    needsReauth: connection.needsReauth,
    calendars: GOOGLE_CALENDARS.map((calendar) => ({
      ...calendar,
      color: connection.colors[calendar.id] ?? calendar.color,
      googleColor: calendar.color,
      selected: connection.selected.includes(calendar.id),
    })),
  })

  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, options = {}) => {
      const method = options.method || 'GET'
      const body = options.body ? JSON.parse(options.body) : {}
      if (url === `${CALENDAR_API_URL}/calendar-feeds`) {
        return { ok: true, json: async () => ({ feeds: [] }) }
      }
      if (url === GOOGLE_ENDPOINT) {
        if (!connection)
          return { ok: true, json: async () => ({ configured: false, connected: false }) }
        if (method === 'GET') {
          return {
            ok: true,
            json: async () =>
              connection.connected ? googleStatus() : { configured: true, connected: false },
          }
        }
        if (method === 'POST' && body.action === 'authorize') {
          return {
            ok: true,
            json: async () => ({
              url: 'https://accounts.google.com/o/oauth2/v2/auth?state=s1',
              verifier: 'v'.repeat(43),
            }),
          }
        }
        if (method === 'POST' && body.action === 'complete') {
          connection.connected = true
          return { ok: true, json: async () => ({ connected: true }) }
        }
        if (method === 'PATCH' && 'calendarId' in body) {
          if (body.color === null) delete connection.colors[body.calendarId]
          else connection.colors[body.calendarId] = body.color
          const { id, color, googleColor } = googleStatus().calendars.find(
            (calendar) => calendar.id === body.calendarId,
          )
          return { ok: true, json: async () => ({ calendar: { id, color, googleColor } }) }
        }
        if (method === 'PATCH') {
          connection.selected = body.calendarIds
          return { ok: true, json: async () => ({ calendars: googleStatus().calendars }) }
        }
        if (method === 'DELETE') {
          connection.connected = false
          connection.selected = []
          return { ok: true, json: async () => ({ ok: true }) }
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`)
      }
      if (String(url).split('?')[0] !== ENDPOINT)
        throw new Error(`Unexpected fetch: ${method} ${url}`)

      if (method === 'GET') {
        return {
          ok: true,
          json: async () =>
            clone({
              calendars,
              defaultCalendarId: defaultCalendar,
              workingHours: savedWorkingHours,
            }),
        }
      }
      if (method === 'PATCH' && 'workingHours' in body) {
        savedWorkingHours = clone(body.workingHours)
        return { ok: true, json: async () => ({ workingHours: clone(savedWorkingHours) }) }
      }
      if (method === 'PATCH' && 'defaultCalendarId' in body) {
        const id = body.defaultCalendarId
        if (id !== null && !calendars.some((calendar) => calendar.id === id)) {
          return { ok: false, status: 404, json: async () => ({ error: 'not writable' }) }
        }
        defaultCalendar = id
        return { ok: true, json: async () => ({ defaultCalendarId: id }) }
      }
      if (method === 'POST' && body.action === 'sync') {
        const calendar = calendars.find((item) => item.id === body.id)
        calendar.subscriptionSyncedAt = '2026-08-13T11:00:00.000Z'
        calendar.subscriptionError = null
        return {
          ok: true,
          json: async () => ({
            ok: true,
            subscriptionSyncedAt: calendar.subscriptionSyncedAt,
            subscriptionError: null,
          }),
        }
      }
      if (method === 'POST') {
        if (calendars.some((calendar) => calendar.name === body.name)) {
          return { ok: false, status: 409, json: async () => ({ error: 'duplicate' }) }
        }
        const subscriptionUrl = fixtureSubscriptionUrl(body.subscriptionUrl)
        if (body.subscriptionUrl && !subscriptionUrl) {
          return { ok: false, status: 400, json: async () => ({ error: 'bad url' }) }
        }
        const calendar = { id: `generated-${nextId++}`, ...body }
        if (calendar.subscriptionUrl) {
          calendar.subscriptionUrl = subscriptionUrl
          calendar.subscriptionSyncedAt = '2026-08-13T10:00:00.000Z'
          calendar.subscriptionError = null
        }
        calendars = [...calendars, calendar]
        return { ok: true, json: async () => clone({ calendar }) }
      }
      if (method === 'PATCH') {
        const index = calendars.findIndex((calendar) => calendar.id === body.id)
        calendars[index] = { ...calendars[index], name: body.name, color: body.color }
        const { id, name, color } = calendars[index]
        return { ok: true, json: async () => clone({ calendar: { id, name, color } }) }
      }
      if (method === 'DELETE') {
        if (body.id === 'work') {
          return {
            ok: false,
            status: 409,
            json: async () => ({ error: 'This calendar has 2 events. Delete or move them first.' }),
          }
        }
        calendars = calendars.filter((calendar) => calendar.id !== body.id)
        return { ok: true, json: async () => ({ ok: true }) }
      }

      throw new Error(`Unexpected fetch: ${method} ${url}`)
    }),
  )
}

async function mountManager() {
  const wrapper = mount(CalendarSettings, { global: { provide: { [NAVIGATE_TO]: navigateTo } } })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  clearGoogleAuthorization()
  setActivePinia(createPinia())
  const store = useInboxStore()
  vi.spyOn(store, 'authHeaders').mockResolvedValue({})
  vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})
  mockCalendarApi()
  resetCalendarsStateForTests()
})

describe('CalendarSettings', () => {
  it('rejects a callback opened in a browser that did not start linking', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/settings/:section?', component: CalendarSettings }],
    })
    await router.push(`/settings/calendar#google_completion=${'c'.repeat(43)}`)
    await router.isReady()
    const wrapper = mount(CalendarSettings, { global: { plugins: [router] } })
    await flushPromises()
    expect(wrapper.text()).toContain('Start Google sign-in again in this browser.')
    expect(googleCalls('POST')).toHaveLength(0)
    expect(router.currentRoute.value.hash).toBe('')
  })

  it('finishes with the saved browser proof and clears the callback fragment', async () => {
    rememberGoogleAuthorization('v'.repeat(43))
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/settings/:section?', component: CalendarSettings }],
    })
    await router.push(`/settings/calendar#google_completion=${'c'.repeat(43)}`)
    await router.isReady()
    mount(CalendarSettings, { global: { plugins: [router] } })
    await flushPromises()
    expect(JSON.parse(googleCalls('POST')[0][1].body)).toEqual({
      action: 'complete',
      completion: 'c'.repeat(43),
      verifier: 'v'.repeat(43),
    })
    expect(router.currentRoute.value.hash).toBe('')
    expect(useToastStore().notify).toHaveBeenCalledWith(
      expect.stringContaining('Google Calendar connected'),
      'info',
    )
  })

  it('says every calendar is showing when the Worker switched them all on', async () => {
    rememberGoogleAuthorization('v'.repeat(43))
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/settings/:section?', component: CalendarSettings }],
    })
    await router.push(`/settings/calendar#google_completion=${'c'.repeat(43)}`)
    await router.isReady()
    const baseFetch = fetch.getMockImplementation()
    fetch.mockImplementation((url, options = {}) =>
      url === GOOGLE_ENDPOINT && options.method === 'POST'
        ? Promise.resolve({
            ok: true,
            json: async () => ({ connected: true, selectedAll: true }),
          })
        : baseFetch(url, options),
    )
    mount(CalendarSettings, { global: { plugins: [router] } })
    await flushPromises()

    expect(useToastStore().notify).toHaveBeenCalledWith(
      expect.stringContaining('Every calendar on the account is showing'),
      'info',
    )
  })

  it.each([502, 503])('retries the saved completion after a %s gateway failure', async (status) => {
    rememberGoogleAuthorization('v'.repeat(43))
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/settings/:section?', component: CalendarSettings }],
    })
    await router.push(`/settings/calendar#google_completion=${'c'.repeat(43)}`)
    await router.isReady()
    const baseFetch = fetch.getMockImplementation()
    let failCompletion = true
    fetch.mockImplementation((url, options = {}) => {
      if (url === GOOGLE_ENDPOINT && options.method === 'POST' && failCompletion) {
        failCompletion = false
        return Promise.resolve({ ok: false, status })
      }
      return baseFetch(url, options)
    })
    const wrapper = mount(CalendarSettings, { global: { plugins: [router] } })
    await flushPromises()
    expect(wrapper.text()).toContain('Google Calendar could not be connected.')
    expect(router.currentRoute.value.hash).toBe('')
    expect(pendingGoogleAuthorization()).toMatchObject({
      completion: 'c'.repeat(43),
      verifier: 'v'.repeat(43),
    })
    wrapper.unmount()

    mount(CalendarSettings, { global: { plugins: [router] } })
    await flushPromises()
    expect(googleCalls('POST')).toHaveLength(2)
    expect(googleCalls('POST')[1][1].body).toBe(googleCalls('POST')[0][1].body)
    expect(useToastStore().notify).toHaveBeenCalledWith(
      expect.stringContaining('Google Calendar connected'),
      'info',
    )
    expect(pendingGoogleAuthorization()).toBeNull()
  })

  it('lists calendars and creates calendars and subscriptions', async () => {
    const wrapper = await mountManager()

    expect(wrapper.get('#your-calendars-heading').text()).toBe('Your calendars')
    expect(wrapper.text()).toContain('Work')
    expect(wrapper.text()).toContain('No calendar subscriptions yet.')

    const addCalendar = wrapper
      .findAll('button')
      .find((button) => button.text().includes('Add calendar'))
    await addCalendar.trigger('click')
    await wrapper.get('input[aria-label="New calendar name"]').setValue('Trips')
    await wrapper.get('.calendar-settings-create').trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('Trips')

    const addSubscription = wrapper
      .findAll('button')
      .find((button) => button.text().includes('Add subscription'))
    await addSubscription.trigger('click')
    await wrapper.get('input[aria-label="New calendar name"]').setValue('Team Feed')
    await wrapper
      .get('input[aria-label="Calendar subscription URL"]')
      .setValue('https://example.com/team.ics')
    await wrapper.get('.calendar-settings-create').trigger('submit')
    await flushPromises()

    expect(wrapper.text()).toContain('Team Feed')
    expect(wrapper.text()).toContain('https://example.com/team.ics')
    const createCall = vi
      .mocked(fetch)
      .mock.calls.find(
        ([, options]) =>
          options?.method === 'POST' &&
          JSON.parse(options.body).subscriptionUrl === 'https://example.com/team.ics',
      )
    expect(createCall).toBeTruthy()
    expect(JSON.parse(createCall[1].body).timeZone).toBe(
      Intl.DateTimeFormat().resolvedOptions().timeZone,
    )

    await wrapper.get('button[aria-label="Sync Team Feed"]').trigger('click')
    await flushPromises()
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(
          ([, options]) => options?.method === 'POST' && JSON.parse(options.body).action === 'sync',
        ),
    ).toBe(true)
  })

  it('explains a subscription link the backend rejects and keeps the form open', async () => {
    const wrapper = await mountManager()
    const addSubscription = wrapper
      .findAll('button')
      .find((button) => button.text().includes('Add subscription'))
    await addSubscription.trigger('click')
    await wrapper.get('input[aria-label="New calendar name"]').setValue('Fixtures')
    await wrapper
      .get('input[aria-label="Calendar subscription URL"]')
      .setValue('http://p176-caldav.icloud.com/published/2/example')
    await wrapper.get('form.calendar-settings-create').trigger('submit')
    await flushPromises()

    expect(wrapper.get('form.calendar-settings-create [role="alert"]').text()).toBe(
      'That link was not accepted. Use a public https:// or webcal:// calendar feed from a supported provider.',
    )
    expect(wrapper.find('form.calendar-settings-create').exists()).toBe(true)

    await wrapper
      .get('input[aria-label="Calendar subscription URL"]')
      .setValue('webcal://p176-caldav.icloud.com/published/2/example')
    await wrapper.get('form.calendar-settings-create').trigger('submit')
    await flushPromises()
    expect(wrapper.find('form.calendar-settings-create').exists()).toBe(false)
    expect(wrapper.text()).toContain('https://p176-caldav.icloud.com/published/2/example')
    wrapper.unmount()
  })

  it('renames calendars and requires confirmation before deleting', async () => {
    const wrapper = await mountManager()

    await wrapper.get('button[aria-label="Edit Birthdays"]').trigger('click')
    await wrapper.get('input[aria-label="Rename Birthdays"]').setValue('Important dates')
    await wrapper.get('.calendar-settings-edit').trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('Important dates')

    await wrapper.get('button[aria-label="Edit Important dates"]').trigger('click')
    await wrapper.get('button[aria-label="Delete Important dates"]').trigger('click')
    expect(wrapper.find('input[aria-label="Rename Important dates"]').exists()).toBe(true)
    await wrapper.get('button[aria-label="Confirm delete Important dates"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('Important dates')
  })

  it('changes a calendar’s colour from the palette', async () => {
    const wrapper = await mountManager()

    await wrapper.get('button[aria-label="Edit Work"]').trigger('click')
    await wrapper.get('input[type="radio"][aria-label="Red"]').setValue(true)
    await wrapper.get('.calendar-settings-edit').trigger('submit')
    await flushPromises()

    const patch = fetch.mock.calls.find(([, init]) => init?.method === 'PATCH')
    expect(JSON.parse(patch[1].body)).toMatchObject({ name: 'Work', color: '#e5484d' })
    const row = wrapper
      .findAll('.calendar-settings-row')
      .find((item) => item.text().includes('Work'))
    expect(row.get('.calendar-settings-color').attributes('style')).toMatch(
      /rgb\(229, 72, 77\)|#e5484d/,
    )
  })

  it('keeps a calendar with events and shows the backend error', async () => {
    const wrapper = await mountManager()

    await wrapper.get('button[aria-label="Edit Work"]').trigger('click')
    await wrapper.get('button[aria-label="Delete Work"]').trigger('click')
    await wrapper.get('button[aria-label="Confirm delete Work"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toContain('has 2 events')
    expect(wrapper.find('input[aria-label="Rename Work"]').exists()).toBe(true)
    expect(useToastStore().notify).toHaveBeenCalledWith(
      expect.stringContaining('has 2 events'),
      'error',
    )
  })
})

describe('CalendarSettings default calendar', () => {
  it('offers the calendars that accept events and saves the choice', async () => {
    mockCalendarApi({ defaultCalendarId: 'work' })
    resetCalendarsStateForTests()
    const wrapper = await mountManager()
    const select = wrapper.get('select[aria-label="Default calendar"]')
    expect(select.findAll('option').map((option) => option.text())).toEqual([
      'Choose automatically',
      'Work',
      'Birthdays',
    ])
    expect(select.element.value).toBe('work')

    await select.setValue('birthdays')
    await flushPromises()
    expect(fetch).toHaveBeenCalledWith(
      ENDPOINT,
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ defaultCalendarId: 'birthdays' }),
      }),
    )
    expect(select.element.value).toBe('birthdays')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)

    await select.setValue('')
    await flushPromises()
    expect(fetch).toHaveBeenLastCalledWith(
      ENDPOINT,
      expect.objectContaining({ body: JSON.stringify({ defaultCalendarId: null }) }),
    )
    wrapper.unmount()
  })

  it('reports a refused save and keeps the stored choice', async () => {
    const wrapper = await mountManager()
    const select = wrapper.get('select[aria-label="Default calendar"]')
    // Deleting a calendar elsewhere races the choice here: the backend says no.
    select.element.appendChild(Object.assign(document.createElement('option'), { value: 'gone' }))
    await select.setValue('gone')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('The default calendar could not be saved.')
    expect(select.element.value).toBe('')
    wrapper.unmount()
  })
})

describe('CalendarSettings Google Calendar', () => {
  it('offers to connect and sends the browser to the consent URL the Worker issues', async () => {
    const wrapper = await mountManager()

    expect(wrapper.get('#google-calendar-heading').text()).toBe('Google Calendar')
    expect(wrapper.text()).toContain('No Google account connected.')
    const connect = wrapper
      .findAll('button')
      .find((button) => button.text() === 'Connect Google Calendar')
    await connect.trigger('click')
    await flushPromises()

    const [, options] = googleCalls('POST')[0]
    expect(JSON.parse(options.body)).toEqual({
      action: 'authorize',
      returnTo: `${window.location.origin}/settings/calendar`,
    })
    expect(navigateTo).toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/v2/auth?state=s1')
    // Still "busy": the page is leaving.
    expect(connect.attributes('disabled')).toBeDefined()
  })

  it('explains when the deployment has no Google integration', async () => {
    mockCalendarApi({ google: false })
    const wrapper = await mountManager()
    expect(wrapper.text()).toContain('Google Calendar is not set up on this Cookie deployment.')
    expect(
      wrapper.findAll('button').some((button) => button.text() === 'Connect Google Calendar'),
    ).toBe(false)
  })

  it("lists the connected account's calendars and saves which ones to show", async () => {
    mockCalendarApi({
      google: { connected: true, email: 'me@example.com', selected: ['me@example.com'] },
    })
    const wrapper = await mountManager()

    expect(wrapper.text()).toContain('me@example.com')
    const personal = wrapper.get('input[aria-label="Show me@example.com in Cookie"]')
    const team = wrapper.get('input[aria-label="Show Team in Cookie"]')
    expect(personal.element.checked).toBe(true)
    expect(team.element.checked).toBe(false)
    expect(wrapper.text()).toContain('Primary · Editable')
    expect(wrapper.text()).toContain('Read-only')

    const calendarGetsBefore = vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).split('?')[0] === ENDPOINT).length
    await team.setValue(true)
    await flushPromises()

    expect(JSON.parse(googleCalls('PATCH')[0][1].body)).toEqual({
      calendarIds: ['me@example.com', 'team@group.calendar.google.com'],
    })
    expect(wrapper.get('input[aria-label="Show Team in Cookie"]').element.checked).toBe(true)
    // The shared calendar list is refreshed so the Calendar sidebar follows.
    expect(
      vi.mocked(fetch).mock.calls.filter(([url]) => String(url).split('?')[0] === ENDPOINT).length,
    ).toBe(calendarGetsBefore + 1)

    await wrapper.get('input[aria-label="Show me@example.com in Cookie"]').setValue(false)
    await flushPromises()
    expect(JSON.parse(googleCalls('PATCH')[1][1].body)).toEqual({
      calendarIds: ['team@group.calendar.google.com'],
    })
  })

  it('changes the colour a shown Google calendar has in Cookie, and goes back to the Google one', async () => {
    mockCalendarApi({
      google: { connected: true, email: 'me@example.com', selected: ['me@example.com'] },
    })
    const wrapper = await mountManager()
    const calendarGets = () =>
      vi
        .mocked(fetch)
        .mock.calls.filter(
          ([url, options]) => String(url).split('?')[0] === ENDPOINT && !options?.method,
        ).length
    const getsBefore = calendarGets()

    // Only a calendar that shows in Cookie has a colour to change.
    expect(wrapper.find('button[aria-label="Change colour of Team"]').exists()).toBe(false)
    const open = wrapper.get('button[aria-label="Change colour of me@example.com"]')
    expect(wrapper.find('.calendar-settings-google-row fieldset').exists()).toBe(false)
    await open.trigger('click')
    const row = () => wrapper.findAll('.calendar-settings-google-row')[0]
    expect(row().find('button.calendar-settings-google-color-reset').exists()).toBe(false)

    await row().get('input[aria-label="Violet"]').setValue(true)
    await flushPromises()
    expect(JSON.parse(googleCalls('PATCH')[0][1].body)).toEqual({
      calendarId: 'me@example.com',
      color: '#8b5cf6',
    })
    expect(row().get('.calendar-settings-color').attributes('style')).toContain('rgb(139, 92, 246)')
    expect(row().get('input[aria-label="Violet"]').element.checked).toBe(true)
    // The shared calendar list is reloaded so the Calendar sidebar follows.
    expect(calendarGets()).toBe(getsBefore + 1)

    const custom = row().get('input[type="color"]')
    custom.element.value = '#123456'
    await custom.trigger('change')
    await flushPromises()
    expect(JSON.parse(googleCalls('PATCH')[1][1].body).color).toBe('#123456')

    await row().get('button.calendar-settings-google-color-reset').trigger('click')
    await flushPromises()
    expect(JSON.parse(googleCalls('PATCH')[2][1].body)).toEqual({
      calendarId: 'me@example.com',
      color: null,
    })

    // Picking the colour Google has clears the override too.
    await row().get('input[aria-label="Violet"]').setValue(true)
    await flushPromises()
    const google = row().get('input[type="color"]')
    google.element.value = '#9fe1e7'
    await google.trigger('change')
    await flushPromises()
    expect(JSON.parse(googleCalls('PATCH')[4][1].body).color).toBeNull()
    expect(row().find('button.calendar-settings-google-color-reset').exists()).toBe(false)

    await wrapper.get('button[aria-label="Change colour of me@example.com"]').trigger('click')
    expect(wrapper.find('.calendar-settings-google-row fieldset').exists()).toBe(false)
  })

  it('keeps the colour and says so when the Worker refuses a new one', async () => {
    mockCalendarApi({
      google: { connected: true, email: 'me@example.com', selected: ['me@example.com'] },
    })
    const wrapper = await mountManager()
    const original = globalThis.fetch
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, options = {}) =>
        url === GOOGLE_ENDPOINT && options.method === 'PATCH'
          ? { ok: false, status: 500, json: async () => ({ error: 'nope' }) }
          : original(url, options),
      ),
    )

    await wrapper.get('button[aria-label="Change colour of me@example.com"]').trigger('click')
    await wrapper.get('.calendar-settings-google-row input[aria-label="Violet"]').setValue(true)
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toContain('The colour could not be saved.')
    const row = wrapper.findAll('.calendar-settings-google-row')[0]
    expect(row.get('.calendar-settings-color').attributes('style')).toContain('rgb(159, 225, 231)')
    expect(row.get('input[aria-label="Violet"]').element.checked).toBe(false)
  })

  it('says so when the selection saved but the shared calendar list could not be refreshed', async () => {
    mockCalendarApi({ google: { connected: true, email: 'me@example.com', selected: [] } })
    const wrapper = await mountManager()
    const original = globalThis.fetch
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, options = {}) =>
        String(url).split('?')[0] === ENDPOINT && !options.method
          ? { ok: false, status: 503, json: async () => ({ error: 'down' }) }
          : original(url, options),
      ),
    )

    await wrapper.get('input[aria-label="Show Team in Cookie"]').setValue(true)
    await flushPromises()

    expect(wrapper.get('input[aria-label="Show Team in Cookie"]').element.checked).toBe(true)
    expect(wrapper.get('[role="alert"]').text()).toContain(
      'Saved, but the calendar list could not be refreshed',
    )
  })

  it('reverts a tick the Worker refused and shows the problem', async () => {
    mockCalendarApi({ google: { connected: true, email: 'me@example.com', selected: [] } })
    const wrapper = await mountManager()
    const original = globalThis.fetch
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, options = {}) =>
        url === GOOGLE_ENDPOINT && options.method === 'PATCH'
          ? {
              ok: false,
              status: 502,
              json: async () => ({ error: 'Google Calendar request failed' }),
            }
          : original(url, options),
      ),
    )

    await wrapper.get('input[aria-label="Show Team in Cookie"]').setValue(true)
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toContain('could not be saved')
    expect(wrapper.get('input[aria-label="Show Team in Cookie"]').element.checked).toBe(false)
  })

  it('offers to reconnect an expired grant and locks the selection meanwhile', async () => {
    mockCalendarApi({
      google: {
        connected: true,
        email: 'me@example.com',
        needsReauth: true,
        selected: ['me@example.com'],
      },
    })
    const wrapper = await mountManager()

    expect(wrapper.text()).toContain('Access has expired')
    expect(
      wrapper.get('input[aria-label="Show Team in Cookie"]').attributes('disabled'),
    ).toBeDefined()
    const reconnect = wrapper.findAll('button').find((button) => button.text() === 'Reconnect')
    await reconnect.trigger('click')
    await flushPromises()
    expect(navigateTo).toHaveBeenCalled()
  })

  it('disconnects only after confirmation', async () => {
    mockCalendarApi({ google: { connected: true, email: 'me@example.com', selected: [] } })
    const wrapper = await mountManager()

    const disconnect = wrapper.findAll('button').find((button) => button.text() === 'Disconnect')
    await disconnect.trigger('click')
    expect(googleCalls('DELETE')).toHaveLength(0)
    const keep = wrapper.findAll('button').find((button) => button.text() === 'Keep')
    await keep.trigger('click')
    expect(wrapper.findAll('button').some((button) => button.text() === 'Confirm disconnect')).toBe(
      false,
    )

    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Disconnect')
      .trigger('click')
    const confirm = wrapper
      .findAll('button')
      .find((button) => button.text() === 'Confirm disconnect')
    await confirm.trigger('click')
    await flushPromises()

    expect(googleCalls('DELETE')).toHaveLength(1)
    expect(wrapper.text()).toContain('No Google account connected.')
  })

  it('reports the outcome Google sent back and clears it from the URL', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/settings/:section?', name: 'settings', component: CalendarSettings }],
    })
    await router.push('/settings/calendar?google=error&reason=denied&tab=x')
    await router.isReady()
    const wrapper = mount(CalendarSettings, {
      global: { plugins: [router], provide: { [NAVIGATE_TO]: navigateTo } },
    })
    await flushPromises()

    expect(useToastStore().notify).toHaveBeenCalledWith('Google sign-in was cancelled.', 'error')
    expect(router.currentRoute.value.query).toEqual({ tab: 'x' })
    wrapper.unmount()

    await router.push('/settings/calendar?google=connected')
    const connected = mount(CalendarSettings, {
      global: { plugins: [router], provide: { [NAVIGATE_TO]: navigateTo } },
    })
    await flushPromises()
    expect(useToastStore().notify).toHaveBeenCalledWith(
      expect.stringContaining('Google Calendar connected'),
      'info',
    )
    expect(router.currentRoute.value.query).toEqual({})
    connected.unmount()
  })

  it('loads, validates, and saves working days and hours', async () => {
    mockCalendarApi({ workingHours: { days: [1, 2, 3, 4], start: '08:30', end: '16:30' } })
    const wrapper = await mountManager()

    expect(wrapper.text()).toContain('Mon–Thu, 08:30–16:30')
    expect(wrapper.get('button[aria-label="Friday"]').attributes('aria-pressed')).toBe('false')
    expect(wrapper.get('button[aria-label="Monday"]').attributes('aria-pressed')).toBe('true')

    await wrapper.get('button[aria-label="Friday"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Mon–Fri, 08:30–16:30')

    const times = wrapper.findAll('.working-hours-times input[type="time"]')
    await times[0].setValue('18:00')
    await times[0].trigger('change')
    expect(wrapper.get('.calendar-settings-error').text()).toBe(
      'End time must be after start time.',
    )

    await times[0].setValue('08:00')
    await times[0].trigger('change')
    await flushPromises()
    expect(wrapper.text()).toContain('Mon–Fri, 08:00–16:30')
  })
})
