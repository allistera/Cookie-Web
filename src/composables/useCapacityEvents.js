import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { calendarEventsUrl, calendarSession, isCalendarSessionCurrent } from './useCalendars'
import { addDays } from '../lib/taskSchedule'
import { useInboxStore } from '../stores/inbox'
import { normalizeCalendarEvent } from '../utils/calendarDates'
import { eventDaySegments } from '../utils/calendarEventSegments'

// The calendar's events for the week Daily Capacity weighs (DailyCapacity.vue),
// by day, and the time of day. Shared by every capacity line on the page, so
// Upcoming's seven days make one request between them.

const REFRESH_MS = 5 * 60_000
const STALE_AFTER_MS = 60_000

const eventsByDay = ref(new Map())
const nowMinutes = ref(minutesNow())
let users = 0
let loadedFrom = null
let loadedAt = 0
let request = 0
let timer

function minutesNow() {
  const now = new Date()
  return now.getHours() * 60 + now.getMinutes()
}

// A failure leaves the last events in place, or none: the line then weighs
// tasks against the working day alone, which is still worth showing.
async function load(today) {
  const seq = ++request
  const session = calendarSession()
  try {
    const headers = await useInboxStore().authHeaders()
    // From a week before: an event that began earlier can run into this week.
    const response = await fetch(calendarEventsUrl(addDays(today, -7), addDays(today, 6)), {
      headers,
    })
    if (!response.ok) throw new Error(`GET calendar-events responded ${response.status}`)
    const body = await response.json()
    if (seq !== request || !isCalendarSessionCurrent(session)) return
    const byDay = new Map()
    for (const piece of (Array.isArray(body.events) ? body.events : [])
      .map(normalizeCalendarEvent)
      .flatMap(eventDaySegments)) {
      if (!byDay.has(piece.date)) byDay.set(piece.date, [])
      byDay.get(piece.date).push(piece)
    }
    eventsByDay.value = byDay
    loadedFrom = today
    loadedAt = Date.now()
  } catch (error) {
    console.error('Failed to load calendar events for Daily Capacity:', error)
  }
}

/** @param {import('vue').Ref<string>} today the local date, as the Tasks app holds it */
export function useCapacityEvents(today) {
  function refresh(maxAgeMs) {
    nowMinutes.value = minutesNow()
    if (loadedFrom !== today.value || Date.now() - loadedAt >= maxAgeMs) load(today.value)
  }
  const onReturn = () => {
    if (!document.hidden) refresh(STALE_AFTER_MS)
  }
  onMounted(() => {
    users += 1
    refresh(STALE_AFTER_MS)
    if (users === 1) timer = setInterval(() => refresh(REFRESH_MS), 60_000)
    document.addEventListener('visibilitychange', onReturn)
  })
  onBeforeUnmount(() => {
    users -= 1
    if (!users) clearInterval(timer)
    document.removeEventListener('visibilitychange', onReturn)
  })
  watch(today, () => refresh(STALE_AFTER_MS))
  watch(calendarSession, () => {
    eventsByDay.value = new Map()
    loadedFrom = null
  })
  return { eventsByDay, nowMinutes }
}

/** Tests start from a clean slate. @internal */
export function resetCapacityEventsForTests() {
  eventsByDay.value = new Map()
  nowMinutes.value = minutesNow()
  loadedFrom = null
  loadedAt = 0
  request += 1
}
