// Fetches for the `[[` link autocomplete: keyword search for documents, emails
// and tasks, uploaded file names, and calendar events matched in the browser.
import { authHeaders } from '../../lib/authHeaders'
import { jsonRequest, UNTRACKED } from '../../lib/jsonRequest'
import { SEARCH_API_URL, TASKS_API_URL } from '../../lib/apiWorkers'
import { addDays, toIso } from '../tasks/taskSchedule'
import { CALENDARS_ENDPOINT, calendarEventsUrl } from '../../composables/useCalendars'
import { MAX_SUGGESTIONS, mergeSuggestions } from './linkAutocomplete'

const LINK_SUGGEST_DEBOUNCE_MS = 150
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
      const [{ events }, { calendars }] = await Promise.all([
        jsonRequest(url, { ...UNTRACKED, headers }),
        jsonRequest(CALENDARS_ENDPOINT, { ...UNTRACKED, headers }),
      ])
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
      const { results } = await jsonRequest(`${SEARCH_API_URL}/search?${params}`, {
        ...UNTRACKED,
        headers: await authHeaders(),
        signal,
      })
      return Array.isArray(results) ? results : []
    } catch (error) {
      if (isAbort(error)) throw error
      // An HTTP failure quietly offers no suggestions, as before.
      if (!error.status) console.error('Link suggestion search failed:', error)
      return []
    }
  }

  // Uploaded files have a separate, owner-scoped name search. A failed
  // file lookup should not take the other groups out of the picker.
  async function searchFiles(query, signal) {
    try {
      const { files } = await jsonRequest(`${TASKS_API_URL}/files`, {
        ...UNTRACKED,
        headers: await authHeaders(),
        params: { q: query },
        signal,
      })
      return Array.isArray(files) ? files : []
    } catch (error) {
      if (isAbort(error)) throw error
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
          const [rows, events, files] = await Promise.all([
            search(text, ownController.signal),
            loadEvents(),
            searchFiles(text, ownController.signal),
          ])
          resolve(
            current()
              ? mergeSuggestions({
                  search: rows,
                  events,
                  files,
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
