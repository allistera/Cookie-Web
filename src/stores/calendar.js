import { defineStore, getActivePinia } from 'pinia'
import { ref } from 'vue'

import { registerCalendarReset } from '../composables/calendarOwner'
import {
  browserTimeZone,
  calendarEventsUrl,
  calendarSession,
  isCalendarSessionCurrent,
  isGoogleCalendarId,
} from '../composables/useCalendars'
import { CALENDAR_API_URL } from '../lib/apiWorkers'
import {
  relinkEmailCalendarEvent,
  rememberEmailCalendarEvent,
} from '../features/calendar/emailCalendarEvents'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { invalidateCalendarEventsCache, seedCalendarEventsCache } from '../lib/calendarEventsCache'
import { addDays } from '../utils/calendarTime'
import { dateKey, normalizeCalendarEvent } from '../utils/calendarDates'
import { useInboxStore } from './inbox'
import { useToastStore } from './toasts'

const EVENTS_URL = `${CALENDAR_API_URL}/calendar-events`

// Only surfaced within a bounded lookahead: a double-booking three months out
// is easy to fix before it matters, so it isn't worth an actionable warning
// today the way one happening this week or next is.
export const CONFLICT_WINDOW_DAYS = 30

// Events are fetched in a padded window around the visible date rather than
// the user's whole history — the API windows non-recurring rows by event_date
// and clips recurring expansion to from/to. loadedEventRange remembers what
// the last successful fetch covered; navigation refetches only once the view
// needs dates outside it, so week-to-week browsing stays free.
const EVENT_RANGE_VIEW_DAYS = 45
const EVENT_RANGE_PAD_DAYS = 60
const MAX_REFERENCE_BRIDGE_MS = 180 * 86_400_000

// The visible grid needs at most ±45 days around the selected date (a month
// grid spans six weeks); when browsing near today, also include the conflict
// window and the auto-scheduled week anchored on the reference date ("today")
// without bridging years into a single oversized request.
export function requiredEventRange(selectedDate, referenceDate) {
  const viewBounds = [
    addDays(selectedDate, -EVENT_RANGE_VIEW_DAYS),
    addDays(selectedDate, EVENT_RANGE_VIEW_DAYS),
  ]
  if (Math.abs(selectedDate.getTime() - referenceDate.getTime()) <= MAX_REFERENCE_BRIDGE_MS) {
    viewBounds.push(addDays(referenceDate, -7), addDays(referenceDate, CONFLICT_WINDOW_DAYS + 1))
  }
  const bounds = viewBounds.map((date) => date.getTime())
  return { from: new Date(Math.min(...bounds)), to: new Date(Math.max(...bounds)) }
}

// The window actually requested for a required range: padded either side.
export const paddedEventWindow = (required) => ({
  from: dateKey(addDays(required.from, -EVENT_RANGE_PAD_DAYS)),
  to: dateKey(addDays(required.to, EVENT_RANGE_PAD_DAYS)),
})

const jsonHeaders = () => useInboxStore().authHeaders({ 'Content-Type': 'application/json' })

// Cookie Calendar's events: the loaded window and every write to it. The
// view (CalendarView) owns what is shown and the dialog; this owns the
// event rows and the requests that read and change them. A setup store,
// loaded with the Calendar view's chunk.
export const useCalendarStore = defineStore('calendar', () => {
  const events = ref([])
  const eventsTruncated = ref(false)
  const loadedEventRange = ref(null)
  const eventsLoadedAt = ref(0)
  // Google's events failing to load leaves the stored ones intact, so the
  // response succeeds and carries the problem as `googleError`. Each
  // distinct message is shown once, not again on every refetch while it
  // persists.
  const lastGoogleError = ref(null)
  let eventsRequestSeq = 0
  // Bumped by reset(): work begun before it (for a view since unmounted, or
  // another account) must not land afterwards.
  let generation = 0

  const begin = () => ({ generation, session: calendarSession() })
  const live = (op) => op.generation === generation && isCalendarSessionCurrent(op.session)

  function reportGoogleError(message) {
    const next = message ? String(message) : null
    if (next && next !== lastGoogleError.value) useToastStore().notify(next, 'error')
    lastGoogleError.value = next
  }

  // Resolves true once the window's events are in, false when the load
  // failed or a newer one (or a reset) superseded it.
  async function loadEvents({ from, to }) {
    const seq = ++eventsRequestSeq
    const op = begin()
    const current = () => seq === eventsRequestSeq && live(op)
    try {
      const headers = await useInboxStore().authHeaders()
      if (!current()) return false
      const {
        events: rows,
        googleError,
        truncated,
      } = await jsonRequest(calendarEventsUrl(from, to), { ...UNTRACKED, headers })
      // A rapid navigation may have started a newer load for a different
      // window; dropping the stale response keeps events/loadedEventRange
      // describing the same fetch.
      if (!current()) return false
      events.value = rows.map(normalizeCalendarEvent)
      eventsTruncated.value = Boolean(truncated)
      loadedEventRange.value = { from, to }
      eventsLoadedAt.value = Date.now()
      seedCalendarEventsCache(from, to, { events: rows, googleError, truncated }, op.session)
      reportGoogleError(googleError)
      return true
    } catch (error) {
      if (!current()) return false
      console.error('Failed to load calendar events:', error)
      useToastStore().notify('Failed to load calendar events.', 'error')
      return false
    }
  }

  // Nothing loaded yet (first load failed or is still in flight) always
  // needs a load.
  function coversRange(required) {
    const loaded = loadedEventRange.value
    return Boolean(
      loaded && dateKey(required.from) >= loaded.from && dateKey(required.to) <= loaded.to,
    )
  }

  // The writes below resolve false (or undefined) when a reset superseded
  // them, and throw what the request threw.

  // Has the AI read the text, then files the draft it made in `calendar`.
  async function createEventFromText(text, calendar) {
    const op = begin()
    const headers = await jsonHeaders()
    if (!live(op)) return false
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    const { draft } = await jsonRequest(EVENTS_URL, {
      ...UNTRACKED,
      method: 'POST',
      headers,
      body: { action: 'interpret', text, timeZone },
    })
    if (!live(op)) return false
    // Same rules as a save from the form: a Google-bound event takes no
    // repeat rule from here, and the zone tells Google what wall-clock time
    // the draft means.
    const fields = { ...draft, calendar, tone: 'accepted', timeZone }
    if (isGoogleCalendarId(calendar)) {
      fields.repeat = 'none'
      fields.repeatUntil = null
      fields.repeatDays = null
      delete fields.repeatInterval
      delete fields.repeatMonthly
    }
    await jsonRequest(EVENTS_URL, {
      ...UNTRACKED,
      method: 'POST',
      headers,
      body: fields,
      responseType: 'none',
    }).catch((error) => {
      // Only the interpret step's 429 means too many AI requests; a refused
      // create gets the generic message.
      if (!error.status) throw error
      throw new Error(`POST /calendar-events responded ${error.status}`, { cause: error })
    })
    return live(op)
  }

  // Files a new event and resolves to it (null when the answer names none, or
  // the account changed meanwhile). One made from an email is linked back to
  // it, so the reader shows it as added instead of offering it again.
  async function createEvent(fields, { sourceMessageId = null } = {}) {
    const op = begin()
    const headers = await jsonHeaders()
    if (!live(op)) return null
    const response = await jsonRequest(EVENTS_URL, {
      ...UNTRACKED,
      method: 'POST',
      headers,
      body: { ...fields, tone: 'accepted' },
      responseType: 'response',
    })
    if (!live(op)) return null
    const { event: created } = await response.json().catch(() => ({}))
    if (!live(op) || !created?.id) return null
    if (sourceMessageId) {
      rememberEmailCalendarEvent(sourceMessageId, {
        id: created.id,
        date: created.date ?? fields.date,
      })
    }
    invalidateCalendarEventsCache()
    return created
  }

  // Saves an edit to the event (or series) `id`. Resolves 'applied' when the
  // server's row replaced the loaded one, 'reload' when the window has to be
  // read again.
  async function updateEvent(id, fields) {
    const op = begin()
    const headers = await jsonHeaders()
    if (!live(op)) return undefined
    const existing = events.value.find((event) => event.id === id || event.seriesId === id)
    const response = await jsonRequest(EVENTS_URL, {
      ...UNTRACKED,
      method: 'PATCH',
      headers,
      body: { id, ...fields, tone: existing?.tone ?? null },
      responseType: 'response',
    })
    if (!live(op)) return undefined
    invalidateCalendarEventsCache()
    if (existing?.recurrenceRule && existing.id === id) return 'reload'
    // An event made from an email stays that email's after it moves.
    relinkEmailCalendarEvent(id, fields.date)
    // Non-recurring edits can be applied in place from the server's returned
    // row, avoiding a full ±210-day reload. Recurring series need
    // re-expansion, and so does a Google event: an all-day one spanning
    // several days comes back as one row per day.
    if (fields.repeat !== 'none' || isGoogleCalendarId(fields.calendar) || existing?.recurrenceRule)
      return 'reload'
    const { event: updated } = await response.json()
    if (!live(op)) return undefined
    const normalized = normalizeCalendarEvent({ ...updated, seriesId: updated.id })
    events.value = events.value.map((event) =>
      (event.seriesId ?? event.id) === id ? normalized : event,
    )
    return 'applied'
  }

  async function deleteEvent(id) {
    const op = begin()
    const headers = await jsonHeaders()
    if (!live(op)) return false
    await jsonRequest(EVENTS_URL, {
      ...UNTRACKED,
      method: 'DELETE',
      headers,
      body: { id },
      responseType: 'none',
    })
    invalidateCalendarEventsCache()
    return live(op)
  }

  // Moves a single occurrence or event to a new start the same day. It sits
  // there at once and goes back if the save fails.
  async function moveEvent(event, start) {
    const op = begin()
    const place = (value) => {
      events.value = events.value.map((row) =>
        row.id === event.id ? { ...row, start: value } : row,
      )
    }
    place(start)
    try {
      const headers = await jsonHeaders()
      if (!live(op)) return
      const { event: saved } = await jsonRequest(EVENTS_URL, {
        ...UNTRACKED,
        method: 'PATCH',
        headers,
        body: {
          id: event.recurrenceRule ? event.id : (event.seriesId ?? event.id),
          title: event.title,
          date: event.date,
          start,
          duration: event.duration,
          prepMinutes: event.prepMinutes,
          travelBeforeMinutes: event.travelBeforeMinutes,
          travelAfterMinutes: event.travelAfterMinutes,
          location: event.location ?? null,
          description: event.description ?? null,
          calendar: event.calendar,
          repeat: 'none',
          repeatUntil: null,
          repeatDays: null,
          tone: event.tone ?? null,
          timeZone: browserTimeZone(),
        },
      })
      if (!live(op)) return
      invalidateCalendarEventsCache()
      const normalized = normalizeCalendarEvent({ ...saved, seriesId: saved.id })
      events.value = events.value.map((row) => (row.id === event.id ? normalized : row))
    } catch (error) {
      if (live(op)) place(event.start)
      throw error
    }
  }

  // Forgets the loaded events and drops every request still in flight. The
  // view calls it as it unmounts; the account boundary calls it below, so a
  // signed-in account never sees the last one's events.
  function reset() {
    generation += 1
    eventsRequestSeq += 1
    events.value = []
    eventsTruncated.value = false
    loadedEventRange.value = null
    eventsLoadedAt.value = 0
    lastGoogleError.value = null
    invalidateCalendarEventsCache()
  }

  return {
    events,
    eventsTruncated,
    loadedEventRange,
    eventsLoadedAt,
    lastGoogleError,
    loadEvents,
    coversRange,
    createEventFromText,
    createEvent,
    updateEvent,
    deleteEvent,
    moveEvent,
    reset,
  }
})

// The calendar's account boundary (setCalendarsOwner), as the inbox store's
// resetForAccount clears the app bus.
registerCalendarReset(() => {
  const pinia = getActivePinia()
  if (pinia) useCalendarStore(pinia).reset()
})
