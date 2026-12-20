// Fetches for the `[[` link autocomplete: keyword search for documents, emails
// and tasks, plus one window of calendar events matched in the browser.
import { authHeaders } from './authHeaders'
import { SEARCH_API_URL } from './apiWorkers'
import { addDays, toIso } from './taskSchedule'
import { CALENDARS_ENDPOINT, calendarEventsUrl } from '../composables/useCalendars'
import { MAX_SUGGESTIONS, mergeSuggestions } from './linkAutocomplete'

export const LINK_SUGGEST_DEBOUNCE_MS = 150
const EVENT_WINDOW_DAYS = 90

const isAbort = (error) => error?.name === 'AbortError'

// One suggester per open editor. query() resolves to the suggestions for that
// query, or to null when a newer query (or dispose()) superseded it, so a slow
// response for `[[me` can never land after `[[mee`'s.
// cancel() drops the pending query without starting another.
export function createLinkSuggester({ excludeDocumentId = null, projectName } = {}) {
  let seq = 0
  let timer = null
  let settleWaiting = null
  let controller = null
  let disposed = false
  let eventsLoad = null

  // Today −90 … +90 days, fetched on first use and kept for the suggester's
  // life. A failure is retried on the next query instead of sticking.
  // Events of subscribed calendars are left out: every sync re-creates their
  // rows with new ids, so a link to one would soon read as deleted.
  function loadEvents() {
    eventsLoad ??= (async () => {
      const today = toIso(new Date())
      const url = calendarEventsUrl(
        addDays(today, -EVENT_WINDOW_DAYS),
        addDays(today, EVENT_WINDOW_DAYS),
      )
      const headers = await authHeaders()
      const [eventsResponse, calendarsResponse] = await Promise.all([
        fetch(url, { headers }),
        fetch(CALENDARS_ENDPOINT, { headers }),
      ])
      if (!eventsResponse.ok) {
        throw new Error(`GET /calendar-events responded ${eventsResponse.status}`)
      }
      if (!calendarsResponse.ok)
        throw new Error(`GET /calendars responded ${calendarsResponse.status}`)
      const { events } = await eventsResponse.json()
      const { calendars } = await calendarsResponse.json()
      const subscribed = new Set(
        (Array.isArray(calendars) ? calendars : [])
          .filter((calendar) => calendar?.subscriptionUrl)
          .map((calendar) => String(calendar.id)),
      )
      return (Array.isArray(events) ? events : []).filter(
        (event) => !subscribed.has(String(event?.calendar)),
      )
    })().catch((error) => {
      console.error('Loading events for link suggestions failed:', error)
      eventsLoad = null
      return []
    })
    return eventsLoad
  }

  async function search(query, signal) {
    const params = new URLSearchParams({
      q: query,
      scope: 'all',
      mode: 'keyword',
      limit: String(MAX_SUGGESTIONS),
    })
    try {
      const response = await fetch(`${SEARCH_API_URL}/search?${params}`, {
        headers: await authHeaders(),
        signal,
      })
      if (!response.ok) return []
      const { results } = await response.json()
      return Array.isArray(results) ? results : []
    } catch (error) {
      if (isAbort(error)) throw error
      console.error('Link suggestion search failed:', error)
      return []
    }
  }

  function supersede() {
    seq += 1
    clearTimeout(timer)
    timer = null
    settleWaiting?.(null)
    settleWaiting = null
    controller?.abort()
    controller = null
  }

  function query(text) {
    supersede()
    if (disposed) return Promise.resolve(null)
    const mine = seq
    const current = () => mine === seq && !disposed
    return new Promise((resolve) => {
      settleWaiting = resolve
      timer = setTimeout(async () => {
        settleWaiting = null
        const ownController = new AbortController()
        controller = ownController
        try {
          const [rows, events] = await Promise.all([
            search(text, ownController.signal),
            loadEvents(),
          ])
          resolve(
            current()
              ? mergeSuggestions({
                  search: rows,
                  events,
                  query: text,
                  excludeDocumentId,
                  projectName,
                })
              : null,
          )
        } catch {
          resolve(null)
        } finally {
          if (controller === ownController) controller = null
        }
      }, LINK_SUGGEST_DEBOUNCE_MS)
    })
  }

  function dispose() {
    disposed = true
    supersede()
  }

  return { query, cancel: supersede, dispose }
}
