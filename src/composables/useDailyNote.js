import { onBeforeUnmount, reactive, watch } from 'vue'
import { useDocumentsStore } from '../stores/documents'
import { useInboxStore } from '../stores/inbox'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { addDays } from '../features/tasks/taskSchedule'
import { normalizeCalendarEvent } from '../utils/calendarDates'
import { eventDaySegments } from '../utils/calendarEventSegments'
import { calendarEventsUrl, calendarSession } from './useCalendars'

// Keep each source independent. A failed mailbox request shouldn't hide
// the agenda or prevent writing, and a late response belongs to its own day.
export function useDailySection(day, read) {
  const section = reactive({ rows: [], truncated: false, loading: false, failed: false, refresh })
  let generation = 0

  async function refresh() {
    const key = day.value
    const session = calendarSession()
    const seq = ++generation
    const current = () => seq === generation && day.value === key && calendarSession() === session
    section.failed = false
    section.loading = Boolean(key)
    if (!key) return
    try {
      const result = await read(key, current)
      if (!current()) return
      section.rows = result.rows
      section.truncated = Boolean(result.truncated)
    } catch {
      if (current()) section.failed = true
    } finally {
      if (current()) section.loading = false
    }
  }

  watch(
    [day, calendarSession],
    () => {
      section.rows = []
      section.truncated = false
      refresh()
    },
    { immediate: true },
  )
  onBeforeUnmount(() => generation++)
  return section
}

// The journal and the docked calendar use the same event request, even
// when the app-wide rail temporarily replaces the docked calendar.
export const dailyEventsKey = Symbol('dailyEvents')

export function useDailyNoteEvents(day) {
  const inbox = useInboxStore()
  const documents = useDocumentsStore()
  const events = useDailySection(day, async (key, current) => {
    const headers = await inbox.authHeaders()
    if (!current()) return
    // Include continuations of events that began on an earlier day.
    const body = await jsonRequest(calendarEventsUrl(addDays(key, -7), key), {
      ...UNTRACKED,
      headers,
    })
    return {
      rows: (body.events ?? [])
        .map(normalizeCalendarEvent)
        .flatMap(eventDaySegments)
        .filter((event) => event.date === key)
        .sort(
          (a, b) =>
            Number(b.allDay) - Number(a.allDay) ||
            String(a.start ?? '').localeCompare(b.start ?? ''),
        ),
      truncated: body.truncated,
    }
  })
  // Typed schedule lines create or change calendar events when saved.
  watch(
    () => documents.saveState,
    (state) => {
      if (state === 'saved' && day.value) events.refresh()
    },
  )
  return events
}
