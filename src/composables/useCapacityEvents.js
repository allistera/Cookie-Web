import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { calendarSession, isCalendarSessionCurrent } from './useCalendars'
import { localToday } from '../lib/localDate'
import { addDays } from '../features/tasks/taskSchedule'
import { useInboxStore } from '../stores/inbox'
import { fetchCalendarEventsRange, invalidateCalendarEventsCache } from '../lib/calendarEventsCache'
import { normalizeCalendarEvent } from '../utils/calendarDates'
import { timelineSegments } from '../features/calendar/travelTime'

// The calendar's events for the week Daily Capacity weighs (DailyCapacity.vue),
// by day, and the time of day. Everything is held here, not in the lines that
// read it: Upcoming's seven lines make one request between them, and one clock
// and one listener serve them all, whichever line came or went first.

const REFRESH_MS = 5 * 60_000
const STALE_AFTER_MS = 60_000

const eventsByDay = ref(new Map())
const nowMinutes = ref(minutesNow())
// False until the calendar has answered once (or failed to): until then there
// is no free time to state. `isPartial` says some events may be missing.
const isLoaded = ref(false)
const isPartial = ref(false)
let users = 0
let loadedFor = null
let loadedAt = 0
let loading = null
let request = 0
let timer

function minutesNow() {
  const now = new Date()
  return now.getHours() * 60 + now.getMinutes()
}

function load(today) {
  if (loading?.today === today) return loading.done
  const seq = ++request
  const session = calendarSession()
  const done = (async () => {
    let byDay = null
    let partial = true
    try {
      const headers = await useInboxStore().authHeaders()
      // Include ongoing events and the next day’s early departures.
      const body = await fetchCalendarEventsRange(addDays(today, -7), addDays(today, 7), {
        headers,
        maxAgeMs: STALE_AFTER_MS,
      })
      byDay = new Map()
      for (const piece of (Array.isArray(body.events) ? body.events : [])
        .map(normalizeCalendarEvent)
        .flatMap(timelineSegments)) {
        if (!byDay.has(piece.date)) byDay.set(piece.date, [])
        byDay.get(piece.date).push(piece)
      }
      // Google's part failing, or too many events to send, still answers.
      partial = Boolean(body.googleError || body.truncated)
    } catch (error) {
      console.error('Failed to load calendar events for Daily Capacity:', error)
    }
    if (seq !== request || !isCalendarSessionCurrent(session)) return
    // A failure keeps the events already held, and waits as long as a
    // success before asking again.
    if (byDay) eventsByDay.value = byDay
    isPartial.value = partial
    isLoaded.value = true
    loadedFor = today
    loadedAt = Date.now()
  })()
  loading = { today, done }
  done.finally(() => {
    if (loading?.done === done) loading = null
  })
  return done
}

function refresh(maxAgeMs) {
  nowMinutes.value = minutesNow()
  const today = localToday()
  if (loadedFor !== today || Date.now() - loadedAt >= maxAgeMs) load(today)
}

// A hidden tab asks for nothing; coming back to it catches up.
const onTick = () => {
  if (!document.hidden) refresh(REFRESH_MS)
}
const onReturn = () => {
  if (!document.hidden) refresh(STALE_AFTER_MS)
}

function forget() {
  request += 1
  loading = null
  eventsByDay.value = new Map()
  isLoaded.value = false
  isPartial.value = false
  loadedFor = null
  loadedAt = 0
}

// Another account's calendar is not this one's: start again, at once if a
// line is showing.
watch(calendarSession, () => {
  forget()
  if (users) refresh(STALE_AFTER_MS)
})

/** @param {import('vue').Ref<string>} today the local date, which moves at midnight */
export function useCapacityEvents(today) {
  onMounted(() => {
    users += 1
    if (users === 1) {
      timer = setInterval(onTick, 60_000)
      document.addEventListener('visibilitychange', onReturn)
    }
    refresh(STALE_AFTER_MS)
  })
  onBeforeUnmount(() => {
    users -= 1
    if (users) return
    clearInterval(timer)
    document.removeEventListener('visibilitychange', onReturn)
  })
  // Midnight: the week moves on a day. Every line sees it; one request is made.
  watch(today, () => refresh(STALE_AFTER_MS))
  return { eventsByDay, nowMinutes, isLoaded, isPartial }
}

/** Tests start from a clean slate. @internal */
export function resetCapacityEventsForTests() {
  forget()
  invalidateCalendarEventsCache()
  nowMinutes.value = minutesNow()
}
