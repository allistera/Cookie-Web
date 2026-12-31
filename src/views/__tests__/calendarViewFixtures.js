// Fixtures and the fake Workers shared by the CalendarView specs.
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, vi } from 'vitest'
import CalendarView from '../CalendarView.vue'
import { useInboxStore } from '../../stores/inbox'
import { useToastStore } from '../../stores/toasts'
import { useProjectsStore } from '../../stores/projects'
import { useTaskItemsStore } from '../../stores/taskItems'
import { resetCalendarsStateForTests } from '../../composables/useCalendars'
import { CALENDAR_API_URL, TASKS_API_URL } from '../../lib/apiWorkers'
import { addDays } from '../../features/tasks/taskSchedule'

export const SEED_EVENTS = [
  {
    id: 'team-sync',
    title: 'Team sync',
    date: '2026-07-20',
    start: '09:00',
    duration: 30,
    calendar: 'work',
    autoScheduled: true,
  },
  {
    id: 'priya',
    title: '1:1 with Priya',
    date: '2026-07-21',
    start: '10:00',
    duration: 30,
    calendar: 'work',
    autoScheduled: true,
  },
  {
    id: 'focus',
    title: 'Focus — Q3 planning',
    date: '2026-07-22',
    start: '13:00',
    duration: 120,
    tone: 'dark',
    calendar: 'focus',
  },
  // Dated within the next 30 days ("today" is 2026-07-24) so the real
  // conflict detector in CalendarView.vue actually finds this overlap.
  {
    id: 'design',
    title: 'Design review',
    date: '2026-07-25',
    start: '11:00',
    duration: 60,
    calendar: 'work',
  },
  {
    id: 'client-call',
    title: 'Client call — Meridian',
    date: '2026-07-25',
    start: '11:30',
    duration: 60,
    tone: 'conflict',
    calendar: 'work',
  },
  {
    id: 'standup',
    title: 'Standup',
    date: '2026-07-24',
    start: '09:00',
    duration: 30,
    calendar: 'work',
  },
  {
    id: 'recurring-review:2026-07-24',
    seriesId: 'recurring-review',
    seriesDate: '2026-07-10',
    date: '2026-07-24',
    title: 'Recurring review',
    start: '16:00',
    duration: 30,
    calendar: 'work',
    recurrenceRule: 'WEEKLY;INTERVAL=2',
  },
  {
    id: 'coffee',
    title: 'Coffee with Sam',
    date: '2026-07-24',
    start: '14:30',
    duration: 30,
    tone: 'accepted',
    calendar: 'personal',
  },
  {
    id: 'holiday',
    title: 'Company Holiday',
    date: '2026-07-24',
    start: '00:00',
    duration: 1440,
    // Legacy rows may not include allDay even though their timing identifies
    // them as whole-day events.
    calendar: 'holidays',
  },
]

// A real fetch response always round-trips through JSON, so the object a
// caller receives is never reference-equal to anything the "server" holds.
// Skipping that clone here would let Vue's reactive-proxy `set` trap see
// "the same object" and silently skip the update (a mock-only artifact,
// not a real bug — see the git history for how this was diagnosed).
export const clone = (value) => JSON.parse(JSON.stringify(value))

export const SEED_CALENDARS = [
  { id: 'work', name: 'Work', color: '#4f7c6b' },
  { id: 'personal', name: 'Personal', color: '#2db985' },
  { id: 'focus', name: 'Focus time', color: '#795da8' },
  { id: 'birthdays', name: 'Birthdays', color: '#d8953b' },
  { id: 'holidays', name: 'Holidays', color: '#d15c4e' },
]

// A connected Google account's calendars and events, as the Worker lists them
// (googleCalendar.js): `google:`-prefixed ids, a read-only shared calendar,
// a repeating instance and a multi-day all-day event collapsed to one day.
const GOOGLE_CALENDARS = [
  {
    id: 'google:me@example.com',
    name: 'me@example.com',
    color: '#9fe1e7',
    source: 'google',
    googleCalendarId: 'me@example.com',
    readOnly: false,
  },
  {
    id: 'google:team@group.calendar.google.com',
    name: 'Team',
    color: '#f6bf26',
    source: 'google',
    googleCalendarId: 'team@group.calendar.google.com',
    readOnly: true,
  },
]
const GOOGLE_EVENTS = [
  {
    id: 'google:me@example.com:dentist',
    seriesId: 'google:me@example.com:dentist',
    title: 'Dentist',
    date: '2026-07-24',
    start: '15:00',
    duration: 60,
    calendar: 'google:me@example.com',
    source: 'google',
    recurring: true,
    readOnly: false,
    htmlLink: 'https://calendar.google.com/calendar/event?eid=dentist',
  },
  {
    id: 'google:team@group.calendar.google.com:offsite',
    seriesId: 'google:team@group.calendar.google.com:offsite',
    title: 'Team offsite',
    date: '2026-07-24',
    start: '00:00',
    duration: 1440,
    allDay: true,
    calendar: 'google:team@group.calendar.google.com',
    source: 'google',
    recurring: false,
    readOnly: true,
    htmlLink: 'https://calendar.google.com/calendar/event?eid=offsite',
  },
]

// Dated tasks appear on the calendar next to events. One all-day (no time)
// and one timed, both on the reference date, one in a project and one in
// the Inbox.
export const SEED_TASKS = [
  {
    id: 'task-1',
    projectId: 'project-1',
    parentId: null,
    content: 'Renew car insurance',
    dueDate: '2026-07-24',
    dueTime: null,
    timeZone: null,
    priority: 2,
  },
  {
    id: 'task-2',
    projectId: null,
    parentId: null,
    content: 'Call the bank',
    durationMinutes: 90,
    dueDate: '2026-07-24',
    dueTime: '15:00',
    timeZone: 'Europe/London',
    priority: null,
  },
]

// Put off to Someday: no day to show on, so not in SEED_TASKS. Tests that
// look at the Someday row pass these to mockCalendarApi. One carries an
// estimate, which a drop on the calendar runs for; the other has none.
export const SOMEDAY_TASKS = [
  {
    id: 'task-someday-1',
    projectId: 'project-1',
    parentId: null,
    content: 'Learn to juggle',
    durationMinutes: 90,
    dueDate: '9999-12-31',
    dueTime: null,
    priority: null,
  },
  {
    id: 'task-someday-2',
    projectId: null,
    parentId: null,
    content: 'Sort the garage',
    dueDate: '9999-12-31',
    dueTime: null,
    priority: null,
  },
]

const OCCURRENCE_CHANGED = 'This occurrence has already changed. Reload the tasks.'
export const TASKS_ENDPOINT = `${TASKS_API_URL}/task-items`
export const EVENTS_ENDPOINT = `${CALENDAR_API_URL}/calendar-events`
export const CALENDARS_ENDPOINT = `${CALENDAR_API_URL}/calendars`
export const isEventsEndpoint = (url) =>
  url === EVENTS_ENDPOINT || url.startsWith(`${EVENTS_ENDPOINT}?`)

// Stands in for the calendar-events and calendar-management APIs with in-memory
// lists, mirroring the local Vite fixture middleware's behavior closely
// enough for these tests.
export function mockCalendarApi({
  google = false,
  googleError = null,
  defaultCalendarId = null,
  tasks = SEED_TASKS,
  extraEvents = [],
} = {}) {
  let events = [...SEED_EVENTS, ...(google ? GOOGLE_EVENTS : []), ...extraEvents].map((event) => ({
    ...event,
  }))
  let calendars = [...SEED_CALENDARS, ...(google ? GOOGLE_CALENDARS : [])].map((calendar) => ({
    ...calendar,
  }))
  let nextId = 1
  let taskRows = tasks.map((task) => ({ completedAt: null, ...task }))
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, options = {}) => {
      const method = options.method || 'GET'
      const body = options.body ? JSON.parse(options.body) : {}

      if (isEventsEndpoint(url)) {
        if (method === 'GET') {
          // Honor the from/to window the way the real API does: non-recurring
          // rows are filtered by date, recurring masters always come back.
          const params = new URLSearchParams(url.split('?')[1] ?? '')
          const from = params.get('from')
          const to = params.get('to')
          const windowed =
            from && to
              ? events.filter(
                  (event) => event.recurrenceRule || (event.date >= from && event.date <= to),
                )
              : events
          const payload = { events: windowed }
          if (googleError) payload.googleError = googleError
          return { ok: true, json: async () => clone(payload) }
        }
        if (method === 'POST' && body.action === 'interpret') {
          const weekly = body.text.includes('every')
          return {
            ok: true,
            json: async () =>
              clone({
                draft: {
                  title: 'Dinner with Sam',
                  description: null,
                  location: null,
                  date: '2026-07-25',
                  start: '19:00',
                  duration: 120,
                  repeat: weekly ? 'weekly' : 'none',
                  repeatUntil: null,
                  repeatDays: weekly ? [5] : null,
                },
              }),
          }
        }
        if (method === 'POST') {
          const event = { id: `generated-${nextId++}`, ...body }
          events = [...events, event]
          return { ok: true, json: async () => clone({ event }) }
        }
        if (method === 'PATCH') {
          const index = events.findIndex((item) => item.id === body.id || item.seriesId === body.id)
          events[index] = { ...events[index], ...body }
          return { ok: true, json: async () => clone({ event: events[index] }) }
        }
        if (method === 'DELETE') {
          events = events.filter((item) => item.id !== body.id)
          return { ok: true, json: async () => ({ ok: true }) }
        }
      }

      if (url.startsWith(`${TASKS_ENDPOINT}?`) && method === 'GET') {
        const params = new URLSearchParams(url.split('?')[1] ?? '')
        if (params.get('view') === 'detail') {
          const item = taskRows.find((row) => row.id === params.get('id'))
          return item ? { ok: true, json: async () => clone({ item }) } : { ok: false, status: 404 }
        }
        const from = params.get('from')
        const to = params.get('to')
        if ((Date.parse(to) - Date.parse(from)) / 86400000 > 100) return { ok: false, status: 400 }
        // Open tasks, and done ones only when asked for, as the real
        // calendar view answers.
        const includeCompleted = params.get('completed') === '1'
        const items = taskRows.filter(
          (task) =>
            (includeCompleted || task.completedAt === null) &&
            task.dueDate >= from &&
            task.dueDate <= to,
        )
        return { ok: true, json: async () => clone({ items }) }
      }

      if (url === TASKS_ENDPOINT && method === 'PATCH') {
        const task = taskRows.find((row) => row.id === body.id)
        if (!task) return { ok: false, status: 404 }
        const { completed, today: _today, expectedDueDate, ...changes } = body
        // A repeating task's completion names the occurrence it completes
        // and moves the task on a week, as the real Worker would.
        if (completed && Object.hasOwn(body, 'expectedDueDate')) {
          // Nor beside a schedule change in the same request.
          if (task.recurrence && ('dueDate' in body || 'recurrence' in body)) {
            return {
              ok: false,
              status: 400,
              json: async () => ({ error: 'Save schedule changes before completing the task' }),
            }
          }
          if (!task.recurrence || expectedDueDate !== task.dueDate) {
            return { ok: false, status: 409, json: async () => ({ error: OCCURRENCE_CHANGED }) }
          }
          task.dueDate = addDays(task.dueDate, 7)
          return { ok: true, json: async () => clone({ item: task }) }
        }
        if (completed && task.recurrence) return { ok: false, status: 400 }
        Object.assign(task, changes)
        if (Object.hasOwn(body, 'completed')) {
          task.completedAt = completed ? '2026-07-24T10:30:00.000Z' : null
        }
        return { ok: true, json: async () => clone({ item: task }) }
      }

      if (url === TASKS_ENDPOINT && method === 'POST') {
        const task = {
          id: `generated-task-${nextId++}`,
          projectId: null,
          parentId: null,
          completedAt: null,
          ...body,
        }
        taskRows = [...taskRows, task]
        return { ok: true, json: async () => clone({ item: task }) }
      }

      if (String(url).split('?')[0] === CALENDARS_ENDPOINT) {
        if (method === 'GET') {
          return { ok: true, json: async () => clone({ calendars, defaultCalendarId }) }
        }
        if (method === 'POST' && body.action === 'sync') {
          const calendar = calendars.find((item) => item.id === body.id)
          if (!calendar?.subscriptionUrl)
            return { ok: false, status: 404, json: async () => ({ error: 'not found' }) }
          calendar.subscriptionSyncedAt = '2026-07-24T12:00:00.000Z'
          calendar.subscriptionError = null
          events = [
            ...events.filter((event) => event.calendar !== calendar.id),
            {
              id: `synced-${nextId++}`,
              title: 'Synced meetup',
              date: '2026-07-24',
              start: '16:00',
              duration: 30,
              calendar: calendar.id,
            },
          ]
          return {
            ok: true,
            json: async () => ({
              ok: true,
              subscriptionSyncedAt: calendar.subscriptionSyncedAt,
              subscriptionError: null,
            }),
          }
        }
        if (method === 'POST') {
          if (calendars.some((calendar) => calendar.name === body.name)) {
            return { ok: false, status: 409, json: async () => ({ error: 'duplicate' }) }
          }
          const calendar = { id: `generated-calendar-${nextId++}`, ...body }
          if (body.subscriptionUrl) {
            calendar.subscriptionSyncedAt = '2026-07-24T12:00:00.000Z'
            calendar.subscriptionError = null
            events = [
              ...events,
              {
                id: `synced-${nextId++}`,
                title: 'Imported standup',
                date: '2026-07-24',
                start: '10:00',
                duration: 30,
                calendar: calendar.id,
              },
            ]
          }
          calendars = [...calendars, calendar]
          return { ok: true, json: async () => clone({ calendar }) }
        }
        if (method === 'PATCH') {
          const index = calendars.findIndex((item) => item.id === body.id)
          if (index === -1)
            return { ok: false, status: 404, json: async () => ({ error: 'not found' }) }
          if (calendars.some((item) => item.id !== body.id && item.name === body.name)) {
            return { ok: false, status: 409, json: async () => ({ error: 'duplicate' }) }
          }
          calendars[index] = { ...calendars[index], name: body.name }
          return { ok: true, json: async () => clone({ calendar: calendars[index] }) }
        }
        if (method === 'DELETE') {
          const eventCount = events.filter((event) => event.calendar === body.id).length
          if (eventCount > 0) {
            return {
              ok: false,
              status: 409,
              json: async () => ({
                error: `This calendar has ${eventCount} event${eventCount === 1 ? '' : 's'}. Delete or move them first.`,
              }),
            }
          }
          calendars = calendars.filter((item) => item.id !== body.id)
          return { ok: true, json: async () => ({ ok: true }) }
        }
      }

      throw new Error(`Unexpected fetch: ${method} ${url}`)
    }),
  )
}

export function mockRect(element, { left = 0, width = 1100 } = {}) {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({
    top: 0,
    left,
    width,
    height: 1056,
    right: left + width,
    bottom: 1056,
    x: left,
    y: 0,
    toJSON() {},
  })
}

// The day lane holds all 24 hours at 100px each and is swiped sideways. This
// is the lane as the view opens it, scrolled so that 8 AM sits at clientX 0.
export const mockDayLane = (element) => mockRect(element, { left: -800, width: 2400 })

// Mounts and waits for the initial GET /api/calendar-events to resolve, so
// the seed events are already rendered before the test interacts with them.
// Opening a task has the Tasks stores read it and the project names; those
// requests are the stores' own business, so they are stood in for here.
export function stubTaskStores() {
  vi.spyOn(useProjectsStore(), 'loadProjects').mockResolvedValue(true)
  return vi.spyOn(useTaskItemsStore(), 'loadDetail').mockResolvedValue()
}

export async function mountCalendar(options) {
  const wrapper = mount(CalendarView, options)
  await flushPromises()
  return wrapper
}

// Wait for a lazily loaded child (event dialog, week/month grid) to mount.
export async function waitForEl(wrapper, selector) {
  await vi.waitFor(() => {
    if (!wrapper.find(selector).exists()) throw new Error(`Waiting for ${selector}`)
  })
  return wrapper.get(selector)
}

// Every CalendarView spec runs against the same fake day and backend.
export function setupCalendarViewTests() {
  beforeEach(() => {
    // CalendarView derives "today" from new Date() (re-read every minute).
    // Freeze it to match every fixture date below instead of drifting with the
    // real clock; individual tests can override the time-of-day further.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 6, 24, 10, 30))
    setActivePinia(createPinia())
    const store = useInboxStore()
    vi.spyOn(store, 'authHeaders').mockResolvedValue({})
    // Task edits from the calendar go through the Tasks store, as in the Tasks app.
    vi.spyOn(useTaskItemsStore(), 'authHeaders').mockResolvedValue({})
    vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})
    mockCalendarApi()
    // useCalendars' "already loaded" state is a module-level singleton (by
    // design, see its own comments); without this, a later test's mount would
    // reuse an earlier test's cached calendars instead of hitting the fake
    // backend mockCalendarApi() just reset above.
    resetCalendarsStateForTests()
  })

  afterEach(() => {
    vi.useRealTimers()
    // Mail-to-Calendar links are remembered in localStorage.
    localStorage.clear()
  })
}
