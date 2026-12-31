import { computed, ref } from 'vue'

// Shared with GET/POST/PATCH/DELETE bodies by CalendarSettings' own CRUD
// actions - exported so this stays the single source of truth for the path.
import { CALENDAR_API_URL } from '../lib/apiWorkers'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { createSharedLoad } from '../lib/sharedLoad'
import { normalizeWorkingHours } from '../features/calendar/workingHours'
import { calendarOwnerSession, registerCalendarReset } from './calendarOwner'

export const CALENDARS_ENDPOINT = `${CALENDAR_API_URL}/calendars`
/** @internal */
export const CALENDAR_EVENTS_ENDPOINT = `${CALENDAR_API_URL}/calendar-events`
// Google Calendar connection management (Settings → Calendars); the Worker
// lists the chosen Google calendars in /calendars and merges their events
// into /calendar-events, so the rest of the app reads them like any other.
export const GOOGLE_CALENDAR_ENDPOINT = `${CALENDAR_API_URL}/google-calendar`

export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

// The events window every consumer requests. The browser's zone goes along so
// Google Calendar events arrive as wall-clock times in it, the way stored rows
// (zone-less text) already read.
export function calendarEventsUrl(from, to) {
  return `${CALENDAR_EVENTS_ENDPOINT}?from=${from}&to=${to}&timeZone=${encodeURIComponent(browserTimeZone())}`
}

// The calendar a new event starts in: the one chosen in Settings when it is
// still somewhere an event can be filed, else Personal, else the first
// writable calendar.
export function newEventCalendarId(preferredId, writableCalendars) {
  if (preferredId && writableCalendars.some((item) => item.id === preferredId)) return preferredId
  return writableCalendars.find((item) => item.name === 'Personal')?.id ?? writableCalendars[0]?.id
}

// Google calendars and their events carry `google:`-prefixed ids.
export const isGoogleCalendarId = (id) => String(id ?? '').startsWith('google:')

// Module-level (not created per useCalendars() call) so CalendarView and
// CalendarSettings share one list: renaming or creating a calendar in
// Settings is visible in the already-mounted Calendar view's sidebar/color
// map immediately, instead of only after a remount re-fetches it.
const calendars = ref([])
// The calendar new events open in, chosen in Settings and kept by the Worker
// in the person's prefs. Null until loaded or when nothing is chosen; the
// Worker only reports it while it still names a writable calendar.
const defaultCalendarId = ref(null)
// Bumped by every accepted save so a list load that began before it cannot
// put the older choice back when its response lands later.
let defaultRevision = 0
const workingHours = ref(normalizeWorkingHours(null))
let workingHoursRevision = 0

// Module-level like `calendars` above: CalendarView and DocumentCalendarSidebar
// both call loadCalendars() on mount (often within moments of each other, e.g.
// navigating from Documents straight to Calendar), and without this guard each
// call fired its own GET /calendars. Mutations
// (create/rename/delete/sync) already write straight into `calendars.value`
// rather than refetching, so treating a successful load as good until an
// explicit force is the same "loaded once, refresh on demand" idiom the inbox
// store uses for isInboxStateLoaded.
let loaded = false
// One in-flight GET shared by every caller. A forced load that arrives while
// another is in flight may want a change that load predates, so sharedLoad
// chains one fresh fetch after it, shared by every forced caller meanwhile.
const calendarLoads = createSharedLoad()
const LOADS = {}
const generation = ref(0)

export { calendarOwnerSession }

export const calendarSession = () => generation.value
export const isCalendarSessionCurrent = (session) => session === generation.value

// Cookie's own calendars, which Settings creates, renames and deletes.
const localCalendars = computed(() =>
  calendars.value.filter((calendar) => !calendar.subscriptionUrl && calendar.source !== 'google'),
)
const subscribedCalendars = computed(() =>
  calendars.value.filter((calendar) => calendar.subscriptionUrl),
)
const googleCalendars = computed(() =>
  calendars.value.filter((calendar) => calendar.source === 'google'),
)
// Where an event can be filed: Cookie's own calendars plus Google calendars
// the account can write to. Subscriptions and read-only Google calendars
// open their events read-only.
const writableCalendars = computed(() =>
  calendars.value.filter((calendar) => !calendar.subscriptionUrl && !calendar.readOnly),
)

// @param {(init?: HeadersInit) => Promise<HeadersInit>} authHeaders
// @param {(message: string, kind?: string) => void} notify
export function useCalendars(authHeaders, notify) {
  function loadCalendars({ force = false } = {}) {
    if (loaded && !force) return Promise.resolve(true)
    return calendarLoads(LOADS, fetchCalendars, { force })
  }

  async function fetchCalendars() {
    const session = generation.value
    const revision = defaultRevision
    const hoursRevision = workingHoursRevision
    try {
      const headers = await authHeaders()
      if (session !== generation.value) return false
      // The zone is what the Worker refreshes stale subscribed feeds in.
      const url = `${CALENDARS_ENDPOINT}?timeZone=${encodeURIComponent(browserTimeZone())}`
      const body = await jsonRequest(url, { ...UNTRACKED, headers })
      if (session !== generation.value) return false
      if (!Array.isArray(body.calendars)) throw new Error('Invalid calendars response')
      calendars.value = body.calendars ?? []
      if (revision === defaultRevision) {
        defaultCalendarId.value = body.defaultCalendarId ? String(body.defaultCalendarId) : null
      }
      if (hoursRevision === workingHoursRevision && body.workingHours !== undefined) {
        workingHours.value = normalizeWorkingHours(body.workingHours)
      }
      loaded = true
      return true
    } catch (error) {
      if (session !== generation.value) return false
      console.error('Failed to load calendars:', error)
      notify('Failed to load calendars.', 'error')
      return false
    }
  }

  // Pulls a subscribed calendar's feed now. Updates the shared row with the
  // outcome and returns it, leaving any UI state to the caller.
  async function syncCalendar(id) {
    const session = generation.value
    const headers = await authHeaders({ 'Content-Type': 'application/json' })
    if (session !== generation.value) return { ok: false, errorMessage: 'Account changed' }
    let ok = true
    // A failed sync still reports what went wrong in its body.
    const body = await jsonRequest(CALENDARS_ENDPOINT, {
      ...UNTRACKED,
      method: 'POST',
      headers,
      body: { action: 'sync', id, timeZone: browserTimeZone() },
    }).catch((error) => {
      if (!error.status) throw error
      ok = false
      return error.body ?? {}
    })
    if (session !== generation.value) return { ok: false, errorMessage: 'Account changed' }
    const errorMessage = body.subscriptionError || body.error || null
    const index = calendars.value.findIndex((item) => item.id === id)
    if (index !== -1) {
      calendars.value[index] = {
        ...calendars.value[index],
        subscriptionSyncedAt:
          body.subscriptionSyncedAt ?? calendars.value[index].subscriptionSyncedAt,
        subscriptionError: errorMessage,
      }
    }
    return { ok, errorMessage }
  }

  // Saves (or, with null, clears) the calendar new events go to. Resolves to
  // whether the Worker accepted it; the shared ref only changes on success.
  async function setDefaultCalendar(id) {
    const session = generation.value
    const headers = await authHeaders({ 'Content-Type': 'application/json' })
    if (session !== generation.value) return false
    const body = await jsonRequest(CALENDARS_ENDPOINT, {
      ...UNTRACKED,
      method: 'PATCH',
      headers,
      body: { defaultCalendarId: id ?? null },
    }).catch((error) => {
      if (!error.status) throw error
    })
    if (session !== generation.value || !body) return false
    defaultRevision += 1
    defaultCalendarId.value = body.defaultCalendarId ? String(body.defaultCalendarId) : null
    return true
  }

  // Saves working days and hours (or null to reset to Mon–Fri 09:00–17:00).
  async function setWorkingHours(next) {
    const session = generation.value
    const headers = await authHeaders({ 'Content-Type': 'application/json' })
    if (session !== generation.value) return false
    const body = await jsonRequest(CALENDARS_ENDPOINT, {
      ...UNTRACKED,
      method: 'PATCH',
      headers,
      body: { workingHours: next ?? null },
    }).catch((error) => {
      if (!error.status) throw error
    })
    if (session !== generation.value || !body) return false
    workingHoursRevision += 1
    workingHours.value = normalizeWorkingHours(body.workingHours)
    return true
  }

  return {
    calendars,
    defaultCalendarId,
    workingHours,
    localCalendars,
    writableCalendars,
    subscribedCalendars,
    googleCalendars,
    loadCalendars,
    setDefaultCalendar,
    setWorkingHours,
    syncCalendar,
  }
}

function resetCalendarsState() {
  generation.value += 1
  calendars.value = []
  defaultCalendarId.value = null
  defaultRevision += 1
  workingHours.value = normalizeWorkingHours(null)
  workingHoursRevision += 1
  loaded = false
  calendarLoads.reset(LOADS)
}
registerCalendarReset(resetCalendarsState)

// Test-only: this module's state is a real singleton (by design — see the
// comments above), so specs that mount multiple calendar-touching
// components/views against a per-test fake backend need a way to clear the
// "already loaded" flag between tests, or a later test's mount would reuse
// an earlier test's cached list instead of hitting its own fake backend.
/** @internal */
export function resetCalendarsStateForTests() {
  resetCalendarsState()
}
