import { getActivePinia } from 'pinia'
import { ref } from 'vue'
import { registerCalendarReset } from '../composables/calendarOwner'
import {
  calendarEventsUrl,
  calendarSession,
  isCalendarSessionCurrent,
} from '../composables/useCalendars'
import { jsonRequest, UNTRACKED } from './jsonRequest'

const MAX_CACHE_ENTRIES = 12
const DEFAULT_MAX_AGE_MS = 30_000

const fallbackBucket = { entries: [], inFlight: [] }
/** @type {WeakMap<object, {entries: Array<any>, inFlight: Array<any>}>} */
const buckets = new WeakMap()

function currentBucket() {
  const pinia = getActivePinia()
  if (!pinia) return fallbackBucket
  let bucket = buckets.get(pinia)
  if (!bucket) {
    bucket = { entries: [], inFlight: [] }
    buckets.set(pinia, bucket)
  }
  return bucket
}

const covers = (entry, from, to) => entry.from <= from && entry.to >= to

function recordEntry(bucket, session, from, to, body) {
  if (!isCalendarSessionCurrent(session)) return
  const next = {
    session,
    from,
    to,
    fetchedAt: Date.now(),
    events: Array.isArray(body?.events) ? body.events : [],
    googleError: body?.googleError ?? null,
    truncated: Boolean(body?.truncated),
  }
  bucket.entries = [
    next,
    ...bucket.entries.filter(
      (item) => !(item.session === session && item.from === from && item.to === to),
    ),
  ].slice(0, MAX_CACHE_ENTRIES)
}

/**
 * Seeds the shared range cache from an existing `/calendar-events` response
 * (e.g. CalendarView's padded window load) so sidebar rails and capacity bars
 * reuse it without duplicate fetches.
 */
export function seedCalendarEventsCache(from, to, body, session = calendarSession()) {
  if (!from || !to || !Array.isArray(body?.events)) return
  recordEntry(currentBucket(), session, from, to, body)
}

export const calendarEventsRevision = ref(0)

/**
 * Drops cached `/calendar-events` ranges (called on account switch and after
 * local event mutations so rails reflect changes immediately).
 */
export function invalidateCalendarEventsCache({ silent = false } = {}) {
  const bucket = currentBucket()
  bucket.entries = []
  bucket.inFlight = []
  if (!silent) calendarEventsRevision.value += 1
}

/**
 * Fetches `/calendar-events?from=...&to=...`, reusing any fresh cached or
 * in-flight response for the current account that already covers `[from, to]`.
 */
export async function fetchCalendarEventsRange(
  from,
  to,
  { headers, maxAgeMs = DEFAULT_MAX_AGE_MS, force = false } = {},
) {
  const bucket = currentBucket()
  const session = calendarSession()
  if (!force) {
    const now = Date.now()
    const cached = bucket.entries.find(
      (item) =>
        item.session === session && covers(item, from, to) && now - item.fetchedAt < maxAgeMs,
    )
    if (cached) {
      return {
        events: cached.events,
        googleError: cached.googleError,
        truncated: cached.truncated,
      }
    }
    const pending = bucket.inFlight.find(
      (item) => item.session === session && covers(item, from, to),
    )
    if (pending) return pending.promise
  }

  const request = (async () => {
    const body = await jsonRequest(calendarEventsUrl(from, to), {
      ...UNTRACKED,
      headers,
    })
    if (Array.isArray(body?.events)) {
      recordEntry(bucket, session, from, to, body)
    }
    return body
  })()

  const tracked = { session, from, to, promise: request }
  bucket.inFlight.push(tracked)
  try {
    return await request
  } finally {
    bucket.inFlight = bucket.inFlight.filter((item) => item !== tracked)
  }
}

registerCalendarReset(() => invalidateCalendarEventsCache({ silent: true }))
