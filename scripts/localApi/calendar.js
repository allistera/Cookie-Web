import { randomBytes, randomUUID } from 'node:crypto'
import { URL } from 'node:url'
import { fixtureSubscriptionUrl } from './fixtures/calendars.js'
import { json } from './http.js'

export const ensureCalendarEvents = async (state) => {
  if (!state.calendarEvents) {
    const { fixtureCalendarEvents } = await import('./fixtures/calendarEvents.js')
    state.calendarEvents = fixtureCalendarEvents()
  }
  return state
}
export function createCalendarHandlers(fixtureMailboxState) {
  // Subscription sync makes a real outbound ICS fetch in production; the
  // fixture stubs it out with one fake synced event, replacing whatever that
  // calendar already held, so the UI can be exercised offline and
  // deterministically.
  const stubSubscriptionSync = async (state, calendar) => {
    const { fixtureSubscribedEvent } = await import('./fixtures/calendarEvents.js')
    await ensureCalendarEvents(state)
    state.calendarEvents = [
      ...state.calendarEvents.filter((event) => event.calendar !== calendar.id),
      fixtureSubscribedEvent(calendar.id),
    ]
    calendar.subscriptionSyncedAt = new Date().toISOString()
    calendar.subscriptionError = null
  }
  // cookie-web-calendar fixtures: the real /calendar-events and /calendars
  // handlers live in Cookie-Worker now; these answer from the shared
  // per-session fixture state, expanding recurrence via ./recurrence.js
  // (the kept copy of the Worker's expansion logic).
  const handleCalendarEvents = async (req, res) => {
    const resource = new URL(req.url, 'http://localhost').searchParams.get('resource')
    if (resource === 'calendars') {
      await handleCalendars(req, res)
      return
    }
    {
      const { expandEventsPage, parseRangeParams, buildRecurrenceRule } =
        await import('./recurrence.js')
      const state = await ensureCalendarEvents(fixtureMailboxState(req, res))
      const google = await ensureGoogleCalendar(state)
      res.setHeader('Content-Type', 'application/json')
      if (req.method === 'GET') {
        // Like the Worker, the selected Google calendars' events ride along
        // with the stored ones, windowed by from/to when given.
        const params = new URL(req.url, 'http://localhost').searchParams
        const from = params.get('from')
        const to = params.get('to')
        const googleRows = google.connected
          ? google.events.filter(
              (event) =>
                google.selected.includes(event.googleCalendarId) &&
                (!from || !to || (event.date >= from && event.date <= to)),
            )
          : []
        const { range, error } = parseRangeParams(params)
        if (error) return json(res, { error: 'Invalid calendar range' }, 400)
        // A stored event is a database row on the Worker, so each one has
        // every column, null or false where the fixture leaves it out.
        const stored = state.calendarEvents
          .filter(
            (event) => event.recurrenceRule || (event.date >= range.from && event.date <= range.to),
          )
          .map((event) => ({
            description: null,
            location: null,
            tone: null,
            recurrenceRule: null,
            allDay: false,
            autoScheduled: false,
            ...event,
          }))
        const page = expandEventsPage(stored, new Date(), range)
        res.end(
          JSON.stringify({ events: [...page.events, ...googleRows], truncated: page.truncated }),
        )
        return
      }
      let raw = ''
      for await (const chunk of req) raw += chunk
      const body = JSON.parse(raw || '{}')
      if (String(body.calendar ?? body.id ?? '').startsWith('google:')) {
        await handleGoogleEventWrite(req, res, google, body)
        return
      }
      if (req.method === 'POST' && body.action === 'interpret') {
        res.end(
          JSON.stringify({
            draft: {
              title: 'Dinner with Sam',
              description: null,
              location: null,
              date: '2026-07-25',
              start: '19:00',
              duration: 120,
              repeat: 'none',
              repeatUntil: null,
              repeatDays: null,
            },
            model: 'fixture',
          }),
        )
        return
      }
      // Mirrors api/calendar-events.js: the wire format sends
      // repeat/repeatUntil/repeatDays, the stored/expanded shape uses recurrenceRule.
      const { repeat, repeatUntil, repeatDays, repeatInterval, repeatMonthly, ...rest } = body
      const slot = body.id?.match(/^([^:]+):(\d{4}-\d{2}-\d{2})$/)
      if (slot && (req.method === 'PATCH' || req.method === 'DELETE')) {
        const [, id, date] = slot
        const master = state.calendarEvents.find((item) => item.id === id)
        if (
          !master ||
          expandEventsPage([master], new Date(), { from: date, to: date }).events[0]?.id !== body.id
        ) {
          res.statusCode = 409
          res.end(JSON.stringify({ error: 'This occurrence no longer exists.' }))
          return
        }
        master.excludedDates = [...(master.excludedDates ?? []), date]
        if (req.method === 'DELETE') {
          res.end(JSON.stringify({ ok: true }))
          return
        }
        const event = { ...rest, id: `stub-event-${randomUUID()}`, recurrenceRule: null }
        state.calendarEvents.push(event)
        res.end(JSON.stringify({ event }))
        return
      }
      if (req.method === 'POST') {
        const event = {
          id: `stub-event-${randomUUID()}`,
          ...rest,
          recurrenceRule: buildRecurrenceRule(
            repeat ?? 'none',
            repeatUntil,
            repeatDays,
            repeatInterval,
            repeatMonthly,
          ),
        }
        state.calendarEvents.push(event)
        res.statusCode = 201
        res.end(JSON.stringify({ event }))
        return
      }
      if (req.method === 'PATCH') {
        const index = state.calendarEvents.findIndex((event) => event.id === body.id)
        if (index === -1) {
          res.statusCode = 404
          res.end(JSON.stringify({ error: 'Event not found' }))
          return
        }
        state.calendarEvents[index] = {
          ...state.calendarEvents[index],
          ...rest,
          recurrenceRule: buildRecurrenceRule(
            repeat ?? 'none',
            repeatUntil,
            repeatDays,
            repeatInterval,
            repeatMonthly,
          ),
        }
        if (repeat === 'none') state.calendarEvents[index].excludedDates = []
        res.end(JSON.stringify({ event: state.calendarEvents[index] }))
        return
      }
      if (req.method === 'DELETE') {
        const before = state.calendarEvents.length
        state.calendarEvents = state.calendarEvents.filter((event) => event.id !== body.id)
        if (state.calendarEvents.length === before) {
          res.statusCode = 404
          res.end(JSON.stringify({ error: 'Event not found' }))
          return
        }
        res.end(JSON.stringify({ ok: true }))
        return
      }
      res.statusCode = 405
      res.end(JSON.stringify({ error: 'Method not allowed' }))
    }
  }
  const handleCalendars = async (req, res) => {
    {
      const state = fixtureMailboxState(req, res)
      if (!state.calendars) {
        const { fixtureCalendars } = await import('./fixtures/calendars.js')
        state.calendars = fixtureCalendars()
      }
      res.setHeader('Content-Type', 'application/json')
      // Like the Worker, the saved default is only reported while it still
      // names a calendar an event can be filed in.
      const writableCalendarIds = async () => {
        const google = await ensureGoogleCalendar(state)
        return [...state.calendars, ...googleCalendarEntries(google)]
          .filter((calendar) => !calendar.subscriptionUrl && !calendar.readOnly)
          .map((calendar) => calendar.id)
      }
      if (req.method === 'GET') {
        const google = await ensureGoogleCalendar(state)
        const writable = await writableCalendarIds()
        res.end(
          JSON.stringify({
            calendars: [...state.calendars, ...googleCalendarEntries(google)],
            defaultCalendarId: writable.includes(state.defaultCalendarId)
              ? state.defaultCalendarId
              : null,
            workingHours: state.workingHours ?? {
              days: [1, 2, 3, 4, 5],
              start: '09:00',
              end: '17:00',
            },
          }),
        )
        return
      }
      let raw = ''
      for await (const chunk of req) raw += chunk
      const body = JSON.parse(raw || '{}')
      if (req.method === 'PATCH' && 'workingHours' in body) {
        const defaultHours = { days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00' }
        if (body.workingHours === null) {
          state.workingHours = { ...defaultHours, days: [...defaultHours.days] }
          res.end(JSON.stringify({ workingHours: state.workingHours }))
          return
        }
        const candidate = body.workingHours
        const validTime = /^([01]\d|2[0-3]):[0-5]\d$/
        const days = Array.isArray(candidate?.days)
          ? [...new Set(candidate.days)].sort((a, b) => a - b)
          : []
        if (
          !days.length ||
          days.some((d) => !Number.isInteger(d) || d < 1 || d > 7) ||
          !validTime.test(String(candidate?.start ?? '')) ||
          !validTime.test(String(candidate?.end ?? '')) ||
          candidate.start >= candidate.end
        ) {
          res.statusCode = 400
          res.end(
            JSON.stringify({
              error: 'workingHours must include non-empty days (1–7) and start < end (HH:MM)',
            }),
          )
          return
        }
        state.workingHours = { days, start: candidate.start, end: candidate.end }
        res.end(JSON.stringify({ workingHours: state.workingHours }))
        return
      }
      if (req.method === 'PATCH' && 'defaultCalendarId' in body) {
        if (body.defaultCalendarId === null) {
          state.defaultCalendarId = null
          res.end(JSON.stringify({ defaultCalendarId: null }))
          return
        }
        const id = String(body.defaultCalendarId ?? '')
        if (!(await writableCalendarIds()).includes(id)) {
          res.statusCode = 404
          res.end(JSON.stringify({ error: 'Calendar not found or not writable' }))
          return
        }
        state.defaultCalendarId = id
        res.end(JSON.stringify({ defaultCalendarId: id }))
        return
      }
      if (req.method === 'POST' && body.action === 'sync') {
        const calendar = state.calendars.find((item) => item.id === body.id)
        if (!calendar?.subscriptionUrl) {
          res.statusCode = 404
          res.end(JSON.stringify({ error: 'Subscribed calendar not found' }))
          return
        }
        await stubSubscriptionSync(state, calendar)
        res.end(
          JSON.stringify({
            ok: true,
            subscriptionSyncedAt: calendar.subscriptionSyncedAt,
            subscriptionError: null,
          }),
        )
        return
      }
      if (req.method === 'POST') {
        const subscriptionUrl = body.subscriptionUrl
          ? fixtureSubscriptionUrl(body.subscriptionUrl)
          : null
        if (body.subscriptionUrl && !subscriptionUrl) {
          res.statusCode = 400
          res.end(
            JSON.stringify({ error: 'A valid https:// or webcal:// calendar URL is required' }),
          )
          return
        }
        if (state.calendars.some((calendar) => calendar.name === body.name)) {
          res.statusCode = 409
          res.end(JSON.stringify({ error: 'A calendar with that name already exists' }))
          return
        }
        const calendar = { id: `stub-calendar-${randomUUID()}`, name: body.name, color: body.color }
        if (body.subscriptionUrl) {
          calendar.subscriptionUrl = subscriptionUrl
          await stubSubscriptionSync(state, calendar)
        }
        state.calendars.push(calendar)
        res.statusCode = 201
        res.end(JSON.stringify({ calendar }))
        return
      }
      if (req.method === 'PATCH') {
        const index = state.calendars.findIndex((calendar) => calendar.id === body.id)
        if (index === -1) {
          res.statusCode = 404
          res.end(JSON.stringify({ error: 'Calendar not found' }))
          return
        }
        if (
          state.calendars.some((calendar) => calendar.id !== body.id && calendar.name === body.name)
        ) {
          res.statusCode = 409
          res.end(JSON.stringify({ error: 'A calendar with that name already exists' }))
          return
        }
        state.calendars[index] = {
          ...state.calendars[index],
          name: body.name ?? state.calendars[index].name,
          color: body.color ?? state.calendars[index].color,
        }
        res.end(JSON.stringify({ calendar: state.calendars[index] }))
        return
      }
      if (req.method === 'DELETE') {
        const target = state.calendars.find((calendar) => calendar.id === body.id)
        if (!target) {
          res.statusCode = 404
          res.end(JSON.stringify({ error: 'Calendar not found' }))
          return
        }
        await ensureCalendarEvents(state)
        const eventCount = state.calendarEvents.filter((event) => event.calendar === body.id).length
        if (eventCount > 0 && !target.subscriptionUrl) {
          res.statusCode = 409
          res.end(
            JSON.stringify({
              error: `This calendar has ${eventCount} event${eventCount === 1 ? '' : 's'}. Delete or move them first.`,
            }),
          )
          return
        }
        state.calendarEvents = state.calendarEvents.filter((event) => event.calendar !== body.id)
        state.calendars = state.calendars.filter((calendar) => calendar.id !== body.id)
        res.end(JSON.stringify({ ok: true }))
        return
      }
      res.statusCode = 405
      res.end(JSON.stringify({ error: 'Method not allowed' }))
    }
  }
  // --- Google Calendar fixtures ---------------------------------------------
  //
  // Stands in for cookie-web-calendar's /google-calendar routes and its live
  // Google reads. Google is never contacted: "Connect Google Calendar" is sent
  // to this server's own callback, which stages a fresh handle. The SPA must
  // complete the transaction with the verifier it saved before navigation.
  const ensureGoogleCalendar = async (state) => {
    if (!state.googleCalendar) {
      const { FIXTURE_GOOGLE_EMAIL, fixtureGoogleCalendars, fixtureGoogleEvents } =
        await import('./fixtures/googleCalendar.js')
      state.googleCalendar = {
        connected: false,
        email: null,
        fixtureEmail: FIXTURE_GOOGLE_EMAIL,
        returnTo: null,
        selected: [],
        calendars: fixtureGoogleCalendars(),
        events: fixtureGoogleEvents(),
      }
    }
    return state.googleCalendar
  }
  const googleCalendarEntries = (google) =>
    google.connected
      ? google.calendars
          .filter((calendar) => google.selected.includes(calendar.id))
          .map((calendar) => ({
            id: `google:${calendar.id}`,
            name: calendar.name,
            color: calendar.customColor ?? calendar.color,
            source: 'google',
            googleCalendarId: calendar.id,
            readOnly: calendar.readOnly,
          }))
      : []
  const googleStatus = (google) => ({
    configured: true,
    connected: google.connected,
    email: google.email,
    needsReauth: false,
    calendars: google.calendars.map(({ customColor, ...calendar }) => ({
      ...calendar,
      color: customColor ?? calendar.color,
      googleColor: calendar.color,
      selected: google.selected.includes(calendar.id),
    })),
  })
  const handleGoogleEventWrite = async (req, res, google, body) => {
    const { googleEventRow } = await import('./fixtures/googleCalendar.js')
    const writable = (calendarKey) => {
      const calendar = google.calendars.find((item) => `google:${item.id}` === calendarKey)
      if (!google.connected || !calendar || !google.selected.includes(calendar.id)) {
        res.statusCode = 404
        res.end(JSON.stringify({ error: 'Calendar not found' }))
        return null
      }
      if (calendar.readOnly) {
        res.statusCode = 403
        res.end(JSON.stringify({ error: 'This Google calendar is read-only.' }))
        return null
      }
      return calendar
    }
    const {
      repeat,
      repeatUntil: _repeatUntil,
      repeatDays: _repeatDays,
      timeZone: _timeZone,
      tone: _tone,
      ...fields
    } = body
    if (repeat && repeat !== 'none') {
      res.statusCode = 400
      res.end(
        JSON.stringify({
          error: 'Repeating Google Calendar events can only be created in Google Calendar.',
        }),
      )
      return
    }
    if (req.method === 'POST') {
      const calendar = writable(body.calendar)
      if (!calendar) return
      const event = googleEventRow(calendar.id, `stub-${randomUUID()}`, fields)
      google.events.push(event)
      res.statusCode = 201
      res.end(JSON.stringify({ event }))
      return
    }
    const index = google.events.findIndex((event) => event.id === body.id)
    if (index === -1) {
      res.statusCode = 404
      res.end(JSON.stringify({ error: 'Google Calendar event not found' }))
      return
    }
    if (!writable(google.events[index].calendar)) return
    if (req.method === 'PATCH') {
      const calendar = writable(body.calendar)
      if (!calendar) return
      google.events[index] = {
        ...google.events[index],
        ...fields,
        googleCalendarId: calendar.id,
      }
      res.end(JSON.stringify({ event: google.events[index] }))
      return
    }
    if (req.method === 'DELETE') {
      google.events.splice(index, 1)
      res.end(JSON.stringify({ ok: true }))
      return
    }
    res.statusCode = 405
    res.end(JSON.stringify({ error: 'Method not allowed' }))
  }
  const handleGoogleCalendar = async (req, res) => {
    const state = fixtureMailboxState(req, res)
    const google = await ensureGoogleCalendar(state)
    const url = new URL(req.url, 'http://localhost')
    if (url.pathname === '/google-calendar/callback') {
      if (!google.pending || google.pending.state !== url.searchParams.get('state')) {
        res.statusCode = 400
        res.end('Google sign-in expired')
        return
      }
      google.pending.completion = randomBytes(32).toString('base64url')
      const back = new URL(google.returnTo || '/settings/calendar', `http://${req.headers.host}`)
      back.hash = `google_completion=${google.pending.completion}`
      res.statusCode = 302
      res.setHeader('Location', back.toString())
      res.end()
      return
    }
    res.setHeader('Content-Type', 'application/json')
    if (req.method === 'GET') {
      res.end(
        JSON.stringify(
          google.connected ? googleStatus(google) : { configured: true, connected: false },
        ),
      )
      return
    }
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw || '{}')
    if (req.method === 'POST' && body.action === 'authorize') {
      google.returnTo = body.returnTo
      google.pending = {
        state: randomBytes(32).toString('base64url'),
        verifier: randomBytes(32).toString('base64url'),
      }
      res.end(
        JSON.stringify({
          url: `http://${req.headers.host}/__e2e__/calendar-api/google-calendar/callback?state=${google.pending.state}`,
          verifier: google.pending.verifier,
        }),
      )
      return
    }
    if (req.method === 'POST' && body.action === 'complete') {
      if (
        !google.pending?.completion ||
        body.completion !== google.pending.completion ||
        body.verifier !== google.pending.verifier
      ) {
        res.statusCode = 400
        res.end(JSON.stringify({ error: 'Google sign-in could not be verified' }))
        return
      }
      google.pending = null
      google.connected = true
      google.email = google.fixtureEmail
      // Mirrors finishGoogleAuthorization: a connection with nothing chosen
      // starts with every calendar on the account showing.
      const selectedAll = google.selected.length === 0
      if (selectedAll) google.selected = google.calendars.map((calendar) => calendar.id)
      res.end(JSON.stringify({ connected: true, selectedAll }))
      return
    }
    if (req.method === 'PATCH' && 'calendarId' in body) {
      // Mirrors updateGoogleCalendarColor: a colour of Cookie's own for a
      // shown calendar, or null for the one it has in Google.
      const calendar = google.calendars.find(
        (item) => item.id === body.calendarId && google.selected.includes(item.id),
      )
      const valid = body.color === null || /^#[0-9a-f]{6}$/i.test(String(body.color))
      if (!calendar || !valid) {
        res.statusCode = calendar ? 400 : 404
        res.end(JSON.stringify({ error: 'Calendar colour could not be saved' }))
        return
      }
      const color = body.color === null ? null : String(body.color).toLowerCase()
      if (color && color !== calendar.color) calendar.customColor = color
      else delete calendar.customColor
      res.end(
        JSON.stringify({
          calendar: {
            id: calendar.id,
            color: calendar.customColor ?? calendar.color,
            googleColor: calendar.color,
          },
        }),
      )
      return
    }
    if (req.method === 'PATCH') {
      const ids = Array.isArray(body.calendarIds) ? body.calendarIds : []
      google.selected = google.calendars
        .map((calendar) => calendar.id)
        .filter((id) => ids.includes(id))
      // Like the Worker, a colour only lasts while its calendar is shown.
      for (const calendar of google.calendars) {
        if (!google.selected.includes(calendar.id)) delete calendar.customColor
      }
      res.end(JSON.stringify({ calendars: googleStatus(google).calendars }))
      return
    }
    if (req.method === 'DELETE') {
      google.connected = false
      google.email = null
      google.selected = []
      for (const calendar of google.calendars) delete calendar.customColor
      res.end(JSON.stringify({ ok: true }))
      return
    }
    res.statusCode = 405
    res.end(JSON.stringify({ error: 'Method not allowed' }))
  }
  const handleCalendarFeeds = async (req, res) => {
    const state = fixtureMailboxState(req, res)
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Cache-Control', 'no-store')
    if (req.method === 'GET') {
      res.end(
        JSON.stringify({ feeds: [...state.calendarFeeds].map((calendarId) => ({ calendarId })) }),
      )
      return
    }
    let raw = ''
    for await (const chunk of req) raw += chunk
    const { calendarId } = JSON.parse(raw || '{}')
    if (req.method === 'DELETE') {
      state.calendarFeeds.delete(calendarId)
      res.end(JSON.stringify({ ok: true }))
      return
    }
    const calendar = state.calendars?.find(
      (item) => item.id === calendarId && !item.subscriptionUrl,
    )
    if (req.method !== 'POST' || !calendar) {
      res.statusCode = 404
      res.end(JSON.stringify({ error: 'Calendar not found' }))
      return
    }
    state.calendarFeeds.add(calendarId)
    res.statusCode = 201
    res.end(
      JSON.stringify({ calendarId, token: `${randomUUID()}${randomUUID()}`.replaceAll('-', '') }),
    )
  }
  // Worker-origin dispatcher for cookie-web-calendar (e2e/workerFixtures.js
  // routes calendar-api.infinitywave.online back here).
  const handleWorkerCalendarApi = (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    if (url.pathname === '/calendar-events') return handleCalendarEvents(req, res)
    if (url.pathname === '/calendars') return handleCalendars(req, res)
    if (url.pathname === '/calendar-feeds') return handleCalendarFeeds(req, res)
    if (url.pathname.startsWith('/google-calendar')) return handleGoogleCalendar(req, res)
    res.statusCode = 404
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error: 'Not Found' }))
  }

  return { handleCalendarEvents, handleWorkerCalendarApi }
}
