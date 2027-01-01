import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useInboxStore } from '../stores/inbox'
import {
  calendarEventsRevision,
  fetchCalendarEventsRange,
  invalidateCalendarEventsCache,
} from '../lib/calendarEventsCache'
import { addDays } from '../features/tasks/taskSchedule'
import { dateKey, normalizeCalendarEvent } from '../utils/calendarDates'
import { eventDaySegments } from '../utils/calendarEventSegments'
import { calendarSession, isCalendarSessionCurrent } from './useCalendars'

// Today's calendar events: the next-event chip beside the inbox tabs and the
// "Today's Events" card in AI Today both read them, so the fetch and its
// refresh schedule live here once rather than in each.
//
// Module-level like useCalendars' list: the first mounted consumer starts the
// polling, further consumers share it, and the last one to unmount stops it.
// Mail reading must not depend on the calendar being reachable, so a failed
// refresh simply empties the list and the hint disappears.
const REFRESH_INTERVAL_MS = 300_000
const TICK_MS = 15_000

const now = ref(new Date())
const events = ref([])
let loadedDay = null
let consumers = 0
let request = 0
let timer
let lastRefresh = 0
const failed = ref(false)
const loading = ref(true)
const incomplete = ref(false)
// The refresh under way, so a consumer mounting while another already
// started one (the chip and the inbox list mount together) shares it
// instead of fetching the same day twice.
let inFlight = null

const todayKey = computed(() => dateKey(now.value))

// Today's events only, including the part of one that started on an earlier
// day and runs into today, all-day ones first, then by start time.
const todayEvents = computed(() => {
  const today = todayKey.value
  return events.value
    .map(normalizeCalendarEvent)
    .flatMap(eventDaySegments)
    .filter((event) => event.date === today)
    .sort(
      (left, right) =>
        Number(right.allDay) - Number(left.allDay) ||
        String(left.start).localeCompare(String(right.start)) ||
        String(left.title).localeCompare(String(right.title)),
    )
})

function clearDay() {
  events.value = []
  loadedDay = null
  loading.value = true
  incomplete.value = false
  failed.value = false
}

// A different account must never see the previous one's events, even for
// the moment before its own refresh lands.
watch(calendarSession, () => {
  clearDay()
  if (consumers) void refresh()
})

watch(calendarEventsRevision, () => {
  if (consumers) void refresh({ force: true })
})

function refresh({ force = false } = {}) {
  const pending = fetchToday({ force })
  inFlight = pending
  void pending.finally(() => {
    if (inFlight === pending) inFlight = null
  })
  return pending
}

async function fetchToday({ force = false } = {}) {
  now.value = new Date()
  const today = dateKey(now.value)
  const seq = ++request
  const session = calendarSession()
  lastRefresh = now.value.getTime()
  // An empty calendar is still a valid result for the rest of this day.
  loading.value = loadedDay !== today
  const store = useInboxStore()
  try {
    const headers = await store.authHeaders()
    if (!consumers || seq !== request || !isCalendarSessionCurrent(session)) return
    // From a week before, as the calendar rail asks: an event that runs past
    // midnight, or over several days, leaves its remainder on today.
    const body = await fetchCalendarEventsRange(addDays(today, -7), today, {
      headers,
      maxAgeMs: FOCUS_STALE_MS,
      force,
    })
    if (!consumers || seq !== request || !isCalendarSessionCurrent(session)) return
    if (!Array.isArray(body?.events)) throw new Error('Invalid calendar response')
    events.value = body.events
    loadedDay = today
    incomplete.value = Boolean(body.googleError || body.truncated)
    failed.value = false
  } catch {
    if (consumers && seq === request && isCalendarSessionCurrent(session)) {
      events.value = []
      failed.value = true
    }
  } finally {
    if (seq === request) loading.value = false
  }
}

function tick() {
  if (document.visibilityState === 'hidden') return
  const previousDay = dateKey(now.value)
  now.value = new Date()
  if (
    previousDay !== dateKey(now.value) ||
    now.value.getTime() - lastRefresh >= REFRESH_INTERVAL_MS
  )
    void refresh()
}

const FOCUS_STALE_MS = 30_000

// A consumer mounting soon after a refresh reuses it, unless it failed.
function refreshIfStale() {
  if (!inFlight && (failed.value || Date.now() - lastRefresh >= FOCUS_STALE_MS)) void refresh()
}

// Coming back to the tab fires both visibilitychange and focus; share the
// staleness window so quick alt-tabs don't refetch the 8-day window every time.
function onFocus() {
  refreshIfStale()
}

function onVisibilityChange() {
  if (document.visibilityState === 'visible') refreshIfStale()
}

function start() {
  void refresh()
  timer = setInterval(tick, TICK_MS)
  window.addEventListener('focus', onFocus)
  document.addEventListener('visibilitychange', onVisibilityChange)
}

function stop() {
  clearInterval(timer)
  window.removeEventListener('focus', onFocus)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  request += 1
  clearDay()
}

export function useTodayCalendarEvents() {
  onMounted(() => {
    consumers += 1
    if (consumers === 1) start()
    else refreshIfStale()
  })
  onUnmounted(() => {
    consumers -= 1
    if (consumers === 0) stop()
  })
  return { now, todayEvents, loading, failed, incomplete, refresh }
}

// Test-only, like useCalendars' reset: the list is a real singleton, and a
// spec that leaves a consumer mounted would otherwise hand its events to the
// next test.
/** @internal */
export function resetTodayCalendarEventsForTests() {
  request += 1
  now.value = new Date()
  clearDay()
  invalidateCalendarEventsCache({ silent: true })
}
