<script setup>
import { dateKey, normalizeCalendarEvent } from '../utils/calendarDates'
import { eventDaySegments, isContinuationSegment } from '../utils/calendarEventSegments'
import { gapLabel, gapsBetween } from '../utils/calendarGaps'
import { assignLanes } from '../utils/calendarLanes'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useInboxStore } from '../stores/inbox'
import {
  browserTimeZone,
  calendarEventsUrl,
  calendarOwnerSession,
  calendarSession,
  isCalendarSessionCurrent,
  isGoogleCalendarId,
  useCalendars,
} from '../composables/useCalendars'
import SidebarResizer from '../components/SidebarResizer.vue'
import TaskDetailPanel from '../components/TaskDetailPanel.vue'
import { useBucketCandidate, useBucketPin } from '../composables/useBucketCandidate'
import { eventBucketItem } from '../lib/bucketItems'
import { useBucketsStore } from '../stores/buckets'
import { CALENDAR_API_URL, TASKS_API_URL } from '../lib/apiWorkers'
import { relinkEmailCalendarEvent, rememberEmailCalendarEvent } from '../lib/emailCalendarEvents'
import {
  conflictKey,
  loadDismissedConflicts,
  saveDismissedConflicts,
} from '../lib/dismissedConflicts'
import {
  TASKS_CALENDAR_COLOR,
  TASKS_CALENDAR_ID,
  TASKS_CALENDAR_NAME,
  TIMED_TASK_MINUTES,
  taskToCalendarItems,
  taskCalendarWindows,
} from '../lib/taskCalendarItems'
import { subscribeTaskMutations } from '../lib/taskMutationRefresh'
import { SOMEDAY } from '../lib/taskSomeday'
import { useProjectsStore } from '../stores/projects'
import { useTaskItemsStore } from '../stores/taskItems'

const store = useInboxStore()
const buckets = useBucketsStore()
// Optional in standalone view tests; used for event links.
const router = useRouter()
const {
  calendars,
  defaultCalendarId: preferredCalendarId,
  localCalendars,
  writableCalendars,
  subscribedCalendars,
  googleCalendars,
  loadCalendars,
} = useCalendars(
  (init) => store.authHeaders(init),
  (message, kind) => store.notify(message, kind),
)

const addDays = (date, days) => {
  const next = new Date(date)
  next.setDate(next.getDate() + days)
  return next
}

const startOfWeek = (date) => {
  const start = new Date(date)
  const mondayOffset = (start.getDay() + 6) % 7
  start.setDate(start.getDate() - mondayOffset)
  return start
}

// Only surfaced within a bounded lookahead: a double-booking three months out
// is easy to fix before it matters, so it isn't worth an actionable warning
// today the way one happening this week or next is.
const CONFLICT_WINDOW_DAYS = 30

// Ticks every minute (see onMounted) so the current-time line and "today"
// follow the wall clock, including past midnight.
const now = ref(new Date())
let nowTimer = null
// Keyed on the day's start timestamp so the per-minute tick only invalidates
// "today" and its dependants when the date actually rolls over.
const todayStart = computed(() =>
  new Date(now.value.getFullYear(), now.value.getMonth(), now.value.getDate()).getTime(),
)
const referenceDate = computed(() => new Date(todayStart.value))
const todayKey = computed(() => dateKey(referenceDate.value))
const WEEK_HOUR_HEIGHT = 72
const START_HOUR = 8
const END_HOUR = 19
const DAY_MINUTES = 24 * 60
// The minutes each surface lays out. The week grid shows the working hours;
// the day strip holds the whole day and is swiped through, opening on the
// same working hours.
const AXES = {
  day: { first: 0, last: DAY_MINUTES },
  week: { first: START_HOUR * 60, last: END_HOUR * 60 },
}

const SNAP_MINUTES = 15

const viewMode = ref('day')
function linkedEventDate() {
  const value = router?.currentRoute.value.query.date
  if (!value || Array.isArray(value) || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const date = new Date(`${value}T12:00:00`)
  const [year, month, day] = value.split('-').map(Number)
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? date
    : null
}
const selectedDate = ref(linkedEventDate() ?? new Date(referenceDate.value))
const showNewEvent = ref(false)
const eventForm = ref(null)
const editingEventId = ref(null)
// The event the dialog was opened on, for what the form cannot carry: where
// it comes from (Google or Cookie), its Google link, whether it repeats.
const editingEvent = ref(null)
const eventFormReadOnly = ref(false)
const eventSaving = ref(false)
const eventTitleInput = ref(null)
const eventAiTextarea = ref(null)
const eventCreationMode = ref('ai')
const eventAiInput = ref('')
const eventAiError = ref('')
const dragDraft = ref(null)

const visibleCalendars = ref(new Set())

// An existing event open in the dialog is what 'b' pins to the bucket. The
// dialog keeps focus in its fields, where a plain 'b' types, so its header
// also carries a pin button.
const openEventItem = computed(() =>
  showNewEvent.value && editingEventId.value ? eventBucketItem(editingEvent.value) : null,
)
useBucketCandidate(openEventItem)
const pinToBucket = useBucketPin()
function pinOpenEvent() {
  if (openEventItem.value) pinToBucket(openEventItem.value)
}

// Tasks with a due date show on the calendar through a pseudo-calendar of
// their own, so they toggle like any other calendar in the sidebar.
const TASKS_PSEUDO_CALENDAR = {
  id: TASKS_CALENDAR_ID,
  name: TASKS_CALENDAR_NAME,
  color: TASKS_CALENDAR_COLOR,
}

const calendarSections = computed(() => [
  { id: 'calendars', label: 'Calendars', calendars: localCalendars.value },
  ...(subscribedCalendars.value.length
    ? [
        {
          id: 'subscribed-calendars',
          label: 'Subscribed calendars',
          calendars: subscribedCalendars.value,
        },
      ]
    : []),
  ...(googleCalendars.value.length
    ? [{ id: 'google-calendars', label: 'Google Calendar', calendars: googleCalendars.value }]
    : []),
  { id: 'tasks', label: 'Tasks', calendars: [TASKS_PSEUDO_CALENDAR] },
])

const editingGoogleEvent = computed(() => editingEvent.value?.source === 'google')
// A Google calendar as the destination: repeat rules are not sent to Google
// from here (they are set in Google Calendar), so the form hides them.
const googleTarget = computed(() => isGoogleCalendarId(eventForm.value?.calendar))
// An event stays with its source: a Cookie event moves between Cookie
// calendars, a Google event between the account's writable Google calendars.
// A new event may go to either.
const eventCalendarOptions = computed(() => {
  if (eventFormReadOnly.value) return calendars.value
  if (!editingEventId.value) return writableCalendars.value
  return writableCalendars.value.filter(
    (calendar) => (calendar.source === 'google') === editingGoogleEvent.value,
  )
})

const calendarColorById = computed(
  () =>
    new Map([
      ...calendars.value.map((calendar) => [calendar.id, calendar.color]),
      [TASKS_CALENDAR_ID, TASKS_CALENDAR_COLOR],
    ]),
)

// Sets the --event-color custom property an event chip reads for its tint, so
// entries visually match their owning calendar the same way the sidebar list
// does. Left unset (falls back to the neutral default) for a calendar that's
// been removed or hasn't loaded yet — status tones (conflict/accepted/
// suggested/dark) still take over via CSS class specificity regardless.
function eventColorVars(event) {
  const color = calendarColorById.value.get(event.calendar)
  return color ? { '--event-color': color } : {}
}

// A task's chip carries a checkbox glyph, ticked once the task is done.
function taskEventIcon(event) {
  return event.done ? 'check_box' : 'check_box_outline_blank'
}

async function loadVisibleCalendars() {
  await loadCalendars()
  visibleCalendars.value = new Set([
    ...calendars.value.map((calendar) => calendar.id),
    TASKS_CALENDAR_ID,
  ])
}

// The calendar a new event starts in: the one chosen in Settings when it is
// still somewhere an event can be filed, else Personal, else the first
// writable calendar.
function defaultCalendarId() {
  const chosen = preferredCalendarId.value
  if (chosen && writableCalendars.value.some((calendar) => calendar.id === chosen)) return chosen
  return (
    writableCalendars.value.find((calendar) => calendar.name === 'Personal')?.id ??
    writableCalendars.value[0]?.id
  )
}

const events = ref([])
const eventsTruncated = ref(false)
// Tasks due inside the loaded window, done ones included, already shaped as
// calendar items (lib/taskCalendarItems). Kept apart from events so nothing
// that edits or saves events ever sees a task; they only meet in
// visibleEvents.
const calendarTasks = ref([])
let tasksRequestSeq = 0
let tasksWindow = null

async function loadCalendarTasks(from, to) {
  const seq = ++tasksRequestSeq
  const session = calendarSession()
  tasksWindow = { from, to }
  try {
    const headers = await store.authHeaders()
    if (unmounted || seq !== tasksRequestSeq || !isCalendarSessionCurrent(session)) return
    const pages = await Promise.all(
      taskCalendarWindows(from, to).map(async (window) => {
        const response = await fetch(
          // Done tasks stay on their day, struck through, so the window asks
          // for them too.
          `${TASKS_API_URL}/task-items?view=calendar&from=${window.from}&to=${window.to}&completed=1`,
          { headers },
        )
        if (!response.ok)
          throw new Error(`GET /task-items?view=calendar responded ${response.status}`)
        const { items } = await response.json()
        return Array.isArray(items) ? items : []
      }),
    )
    if (unmounted || seq !== tasksRequestSeq || !isCalendarSessionCurrent(session)) return
    calendarTasks.value = pages.flat().flatMap(taskToCalendarItems)
  } catch (error) {
    if (unmounted || seq !== tasksRequestSeq || !isCalendarSessionCurrent(session)) return
    // Tasks are an overlay on the calendar: a failure keeps the events
    // readable rather than blocking them.
    console.error('Failed to load tasks for the calendar:', error)
  }
}

// Tasks put off to Someday have no day to sit on, so they line the foot of
// the calendar in every view, under the same Tasks toggle as dated tasks.
// With none, the row is not shown at all.
// They are read once, when the calendar opens: a task ticked here stays in
// the row, ticked, so a slip can be undone, and is gone the next time.
const somedayTasks = ref([])

const somedayTask = ({ id, content, durationMinutes, priority }) => ({
  id,
  content,
  durationMinutes: durationMinutes ?? null,
  priority: priority ?? null,
  done: false,
  saving: false,
})

let somedayRequestSeq = 0

async function loadSomedayTasks() {
  const seq = ++somedayRequestSeq
  const session = calendarSession()
  try {
    const headers = await store.authHeaders()
    if (unmounted || seq !== somedayRequestSeq || !isCalendarSessionCurrent(session)) return
    const response = await fetch(
      `${TASKS_API_URL}/task-items?view=calendar&from=${SOMEDAY}&to=${SOMEDAY}`,
      { headers },
    )
    if (!response.ok) throw new Error(`GET /task-items?view=calendar responded ${response.status}`)
    const { items } = await response.json()
    if (unmounted || seq !== somedayRequestSeq || !isCalendarSessionCurrent(session)) return
    // A reload after an edit in the task panel keeps the rows ticked here.
    const ticked = somedayTasks.value.filter((task) => task.done)
    somedayTasks.value = [
      ...(Array.isArray(items) ? items : [])
        .filter((item) => !ticked.some((task) => task.id === item.id))
        .map(somedayTask),
      ...ticked,
    ]
  } catch (error) {
    if (unmounted || seq !== somedayRequestSeq || !isCalendarSessionCurrent(session)) return
    // Like dated tasks, an overlay: the calendar stays readable without it.
    console.error('Failed to load Someday tasks for the calendar:', error)
  }
}

async function patchTask(body) {
  const headers = await store.authHeaders({ 'Content-Type': 'application/json' })
  const response = await fetch(`${TASKS_API_URL}/task-items`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`PATCH /task-items responded ${response.status}`)
  return response.json()
}

async function toggleSomedayTask(task) {
  if (task.saving) return
  const session = calendarSession()
  const done = !task.done
  task.done = done
  task.saving = true
  try {
    await patchTask({ id: task.id, completed: done })
  } catch (error) {
    if (unmounted || !isCalendarSessionCurrent(session)) return
    task.done = !done
    console.error('Failed to update a Someday task:', error)
    store.notify('Failed to update the task.', 'error')
  } finally {
    task.saving = false
  }
}

// In the day view a task's checkbox ticks it off where it sits; only the
// rest of the chip opens the panel. The tick shows at once and is undone if
// the save fails. The reload afterwards picks up what completion changes
// beyond the tick, such as a repeating task moving to its next date.
const savingTaskIds = new Set()

async function toggleCalendarTask(event) {
  const id = event.taskId
  if (savingTaskIds.has(id)) return
  const session = calendarSession()
  const done = !event.done
  // An overnight task is two chips for one task, so both follow the tick.
  const setDone = (value) => {
    for (const item of calendarTasks.value) if (item.taskId === id) item.done = value
  }
  savingTaskIds.add(id)
  setDone(done)
  try {
    await patchTask({ id, completed: done })
    if (unmounted || !isCalendarSessionCurrent(session)) return
    if (tasksWindow) void loadCalendarTasks(tasksWindow.from, tasksWindow.to)
  } catch (error) {
    if (unmounted || !isCalendarSessionCurrent(session)) return
    setDone(!done)
    console.error('Failed to update a task from the calendar:', error)
    store.notify('Failed to update the task.', 'error')
  } finally {
    savingTaskIds.delete(id)
  }
}

// A task opens here, in the same panel the Tasks app shows, rather than
// leaving the calendar. The panel reads the task and the project names from
// the Tasks stores, which the calendar has not loaded, and the task is read
// afresh each time: a copy already in the store predates anything the
// calendar itself has since changed (a drag to another time, say).
const taskItems = useTaskItemsStore()
const taskProjects = useProjectsStore()
const openTaskId = ref('')

function openTask(id) {
  openTaskId.value = id
  void taskProjects.loadProjects()
  void taskItems.loadDetail(id)
}

// Whatever the panel changes (a new date, a rename, completion, a delete) is
// read back onto the calendar as it is saved.
function reloadTasks() {
  if (tasksWindow) void loadCalendarTasks(tasksWindow.from, tasksWindow.to)
  void loadSomedayTasks()
}
const stopTaskMutations = subscribeTaskMutations(taskItems, reloadTasks)

// A Someday task dragged from the row, and the slot it hangs over on the day
// lane or the week grid, drawn like the range dragged out for a new event.
// The month view has no time axis, so it takes no drops.
const draggedSomedayTask = ref(null)
const somedayDrop = ref(null)

const somedayTaskMinutes = (task) => task.durationMinutes ?? TIMED_TASK_MINUTES

function beginSomedayDrag(event, task) {
  draggedSomedayTask.value = task
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', task.content)
}

function endSomedayDrag() {
  draggedSomedayTask.value = null
  somedayDrop.value = null
}

// The slot under the pointer on a drop surface. The day lane runs its hours
// across; the week grid is one surface for all seven columns, so the column
// under the pointer names the date and the height the time. The task starts
// at the pointer, no later than the surface's last quarter hour.
function somedaySlot(event, view) {
  const rect = event.currentTarget.getBoundingClientRect()
  const lastStart = AXES[view].last - SNAP_MINUTES
  if (view === 'day') {
    return {
      date: selectedDate.value,
      startMinutes: Math.min(
        minutesFromOffset(event.clientX - rect.left, rect.width / 24, view),
        lastStart,
      ),
    }
  }
  const column = Math.floor(((event.clientX - rect.left) / rect.width) * 7)
  return {
    date: weekDays.value[Math.min(Math.max(column, 0), 6)],
    startMinutes: Math.min(
      minutesFromOffset(event.clientY - rect.top, WEEK_HOUR_HEIGHT, view),
      lastStart,
    ),
  }
}

function overSomedayDrop(event, view) {
  const task = draggedSomedayTask.value
  if (!task) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
  const slot = somedaySlot(event, view)
  const current = somedayDrop.value
  // dragover fires every few milliseconds; most land in the same quarter hour.
  if (
    current &&
    current.startMinutes === slot.startMinutes &&
    dateKey(current.date) === dateKey(slot.date)
  )
    return
  somedayDrop.value = { view, ...slot, duration: somedayTaskMinutes(task) }
}

// dragleave also fires on the way onto a child of the surface (an event
// chip, an hour line); the pointer is still inside then, so the preview stays.
function leaveSomedayDrop(event) {
  if (!somedayDrop.value) return
  const rect = event.currentTarget.getBoundingClientRect()
  const inside =
    event.clientX > rect.left &&
    event.clientX < rect.right &&
    event.clientY > rect.top &&
    event.clientY < rect.bottom
  if (!inside) somedayDrop.value = null
}

function dropSomedayTask(event, view) {
  const task = draggedSomedayTask.value
  if (!task) return
  event.preventDefault()
  const { date, startMinutes } = somedaySlot(event, view)
  endSomedayDrag()
  void scheduleSomedayTask(task, dateKey(date), minutesToTimeString(startMinutes))
}

// Dropped on a day, a Someday task is due there at that time and runs for its
// estimate, or the calendar's usual thirty minutes without one. It moves to
// the day at once and comes back to its place in the row if the save fails.
async function scheduleSomedayTask(task, dueDate, dueTime) {
  const index = somedayTasks.value.indexOf(task)
  if (index === -1 || task.saving) return
  const session = calendarSession()
  task.saving = true
  somedayTasks.value.splice(index, 1)
  const placed = (row) => [
    ...calendarTasks.value.filter((item) => item.taskId !== task.id),
    ...taskToCalendarItems(row),
  ]
  calendarTasks.value = placed({ ...task, dueDate, dueTime })
  try {
    const { item } = await patchTask({
      id: task.id,
      dueDate,
      dueTime,
      timeZone: browserTimeZone(),
    })
    if (unmounted || !isCalendarSessionCurrent(session)) return
    calendarTasks.value = placed(item)
  } catch (error) {
    if (unmounted || !isCalendarSessionCurrent(session)) return
    calendarTasks.value = calendarTasks.value.filter((item) => item.taskId !== task.id)
    somedayTasks.value.splice(Math.min(index, somedayTasks.value.length), 0, task)
    console.error('Failed to schedule a Someday task:', error)
    store.notify('Failed to schedule the task.', 'error')
  } finally {
    task.saving = false
  }
}

// Events are fetched in a padded window around the visible date rather than
// the user's whole history — the API windows non-recurring rows by event_date
// and clips recurring expansion to from/to. loadedEventRange remembers what
// the last successful fetch covered; navigation refetches only once the view
// needs dates outside it, so week-to-week browsing stays free.
const EVENT_RANGE_VIEW_DAYS = 45
const EVENT_RANGE_PAD_DAYS = 60
const MAX_REFERENCE_BRIDGE_MS = 180 * 86_400_000
const loadedEventRange = ref(null)
let eventsRequestSeq = 0
let eventsLoadedAt = 0

// The visible grid needs at most ±45 days around selectedDate (a month grid
// spans six weeks); when browsing near today, also include the conflict window
// and the auto-scheduled week anchored on referenceDate ("today") without
// bridging years into a single oversized request.
function requiredEventRange() {
  const viewBounds = [
    addDays(selectedDate.value, -EVENT_RANGE_VIEW_DAYS),
    addDays(selectedDate.value, EVENT_RANGE_VIEW_DAYS),
  ]
  if (
    Math.abs(selectedDate.value.getTime() - referenceDate.value.getTime()) <=
    MAX_REFERENCE_BRIDGE_MS
  ) {
    viewBounds.push(
      addDays(referenceDate.value, -7),
      addDays(referenceDate.value, CONFLICT_WINDOW_DAYS + 1),
    )
  }
  const bounds = viewBounds.map((date) => date.getTime())
  return { from: new Date(Math.min(...bounds)), to: new Date(Math.max(...bounds)) }
}

async function loadEvents() {
  const required = requiredEventRange()
  const from = dateKey(addDays(required.from, -EVENT_RANGE_PAD_DAYS))
  const to = dateKey(addDays(required.to, EVENT_RANGE_PAD_DAYS))
  const seq = ++eventsRequestSeq
  const session = calendarSession()
  void loadCalendarTasks(from, to)
  try {
    const headers = await store.authHeaders()
    if (unmounted || seq !== eventsRequestSeq || !isCalendarSessionCurrent(session)) return
    const response = await fetch(calendarEventsUrl(from, to), { headers })
    if (!response.ok) throw new Error(`GET /calendar-events responded ${response.status}`)
    const { events: rows, googleError, truncated } = await response.json()
    // A rapid navigation may have started a newer load for a different
    // window; dropping the stale response keeps events/loadedEventRange
    // describing the same fetch.
    if (unmounted || seq !== eventsRequestSeq || !isCalendarSessionCurrent(session)) return
    events.value = rows.map(normalizeCalendarEvent)
    eventsTruncated.value = Boolean(truncated)
    loadedEventRange.value = { from, to }
    eventsLoadedAt = Date.now()
    reportGoogleError(googleError)
    // Navigation during the request may have moved past the window it asked
    // for (the watcher only compares against the previous window).
    ensureEventRange()
  } catch (error) {
    if (unmounted || seq !== eventsRequestSeq || !isCalendarSessionCurrent(session)) return
    console.error('Failed to load calendar events:', error)
    store.notify('Failed to load calendar events.', 'error')
  }
}

// Google's events failing to load leaves the stored ones intact, so the
// response succeeds and carries the problem as `googleError`. Each distinct
// message is shown once, not again on every refetch while it persists.
let lastGoogleError = null
function reportGoogleError(message) {
  const next = message ? String(message) : null
  if (next && next !== lastGoogleError) store.notify(next, 'error')
  lastGoogleError = next
}

// Google events are read live and can change behind Cookie's back, so a
// window that already covers the visible dates goes stale on its own.
// Stored events have no such source of outside change, so none of this runs
// unless a Google calendar is showing. The minute tick refreshes a window
// every few minutes (sooner while Google's part of it failed to load);
// returning to a hidden tab refreshes after a minute away.
const GOOGLE_REFRESH_MS = 5 * 60_000
const EVENTS_STALE_AFTER_MS = 60_000
const calendarRoot = ref(null)
function refreshStaleGoogleEvents(maxAgeMs) {
  // Only a view that is actually on the page refetches; a detached one (a
  // test fixture left mounted, a view mid-teardown) has nothing to show.
  if (!calendarRoot.value?.isConnected) return
  if (document.visibilityState !== 'visible' || !googleCalendars.value.length) return
  if (Date.now() - eventsLoadedAt >= maxAgeMs) loadEvents()
}
function onVisibilityChange() {
  refreshStaleGoogleEvents(EVENTS_STALE_AFTER_MS)
}
function onMinuteTick() {
  now.value = new Date()
  refreshStaleGoogleEvents(lastGoogleError ? EVENTS_STALE_AFTER_MS : GOOGLE_REFRESH_MS)
}

// Nothing loaded yet (first load failed or is still in flight) always
// refetches; the seq guard in loadEvents drops any superseded response.
function ensureEventRange() {
  const loaded = loadedEventRange.value
  const required = requiredEventRange()
  if (!loaded || dateKey(required.from) < loaded.from || dateKey(required.to) > loaded.to) {
    loadEvents()
  }
}

watch([selectedDate, referenceDate], ensureEventRange)

const visibleEvents = computed(() =>
  [...events.value, ...calendarTasks.value].filter((event) =>
    visibleCalendars.value.has(event.calendar),
  ),
)
// All-day events (e.g. holidays synced from a subscribed calendar) render in
// a compact banner rather than being positioned by start time/duration in
// the hourly grid — that's what previously made one stretch across the
// entire visible timeline.
// What the day, week and month grids draw: an event running past midnight
// appears on each day it covers. Conflicts and counts read whole events.
const visibleEventSegments = computed(() => visibleEvents.value.flatMap(eventDaySegments))
const timedVisibleEvents = computed(() =>
  visibleEventSegments.value.filter((event) => !event.allDay),
)
const allDayVisibleEvents = computed(() =>
  visibleEventSegments.value.filter((event) => event.allDay),
)

// The real current week (anchored on referenceDate/"today"), independent of
// whatever day/week/month the user has navigated to — the "Auto-scheduled"
// insight card reports on this week, not the one being viewed.
const thisWeekDateKeys = computed(
  () =>
    new Set(
      Array.from({ length: 7 }, (_, index) =>
        dateKey(addDays(startOfWeek(referenceDate.value), index)),
      ),
    ),
)
// Genuine count, not fabricated copy: true only for events flagged
// is_auto_scheduled server-side (migration 0033). No feature sets that flag
// yet, so this reads 0 until an actual auto-scheduling feature exists.
const autoScheduledCount = computed(
  () =>
    visibleEvents.value.filter(
      (event) => event.autoScheduled && thisWeekDateKeys.value.has(event.date),
    ).length,
)

const eventInterval = (event) => {
  const start = new Date(`${event.date}T${String(event.start).slice(0, 5)}:00`)
  return { start, end: new Date(start.getTime() + event.duration * 60_000) }
}

// Overlaps the user has dismissed from the insight card, kept in this browser.
const dismissedConflicts = ref(loadDismissedConflicts())

// The first (earliest-starting) pair of timed events whose intervals overlap
// within the next CONFLICT_WINDOW_DAYS and that the user hasn't dismissed, or
// null if there isn't one. All-day
// events (holidays, etc.) are excluded — they aren't "conflicts" in the
// scheduling sense. The card reads "<later event>" overlaps "<earlier event>"
// by N min on <day>, and its action opens `date` in the day view.
const detectedConflict = computed(() => {
  const windowStart = referenceDate.value
  const windowEnd = addDays(referenceDate.value, CONFLICT_WINDOW_DAYS)
  const candidates = visibleEvents.value
    .filter((event) => !event.allDay && event.kind !== 'task')
    .filter((event) => {
      const eventDate = new Date(`${event.date}T00:00:00`)
      return eventDate >= windowStart && eventDate <= windowEnd
    })
    .map((event) => ({ event, ...eventInterval(event) }))
    .sort((a, b) => a.start - b.start)

  for (let i = 0; i < candidates.length; i += 1) {
    for (let j = i + 1; j < candidates.length; j += 1) {
      const earlier = candidates[i]
      const later = candidates[j]
      // Sorted by start, so once a candidate starts at/after this one's end,
      // every later candidate does too — the no-conflict common case is
      // linear instead of scanning all pairs.
      if (later.start >= earlier.end) break
      const key = conflictKey(earlier.event, later.event)
      if (earlier.start < later.end && !dismissedConflicts.value.has(key)) {
        const overlapMs = Math.min(earlier.end, later.end) - Math.max(earlier.start, later.start)
        return {
          key,
          earlierTitle: earlier.event.title,
          laterTitle: later.event.title,
          overlapMinutes: Math.round(overlapMs / 60_000),
          dayLabel: formatWeekdayShort(earlier.start),
          date: new Date(`${earlier.event.date}T00:00:00`),
          startMinutes: timeStringToMinutes(earlier.event.start),
        }
      }
    }
  }
  return null
})

// The conflict card stays until the overlap itself is gone (an event moved,
// shortened or deleted) or the user dismisses it. Show takes the user to the
// day where the two events collide.
function showConflict() {
  if (!detectedConflict.value) return
  const { date, startMinutes } = detectedConflict.value
  showDay(new Date(date))
  void nextTick(() => revealDayTime(startMinutes))
}

// Hides this overlap for good; the card moves on to the next one, if any.
function dismissConflict() {
  if (!detectedConflict.value) return
  const dismissed = new Set(dismissedConflicts.value)
  dismissed.add(detectedConflict.value.key)
  dismissedConflicts.value = dismissed
  saveDismissedConflicts(dismissed)
}

// The day strip is wider than its frame and scrolls sideways, so a swipe (or
// a sideways wheel) carries it through the hours either side of the working
// day it opens on.
const dayTimeline = ref(null)

function scrollDayTo(minutes) {
  const lane = dayTimeline.value?.querySelector('.day-event-lane')
  if (!lane) return
  // The lane sits one side padding into the strip, so this share of its width
  // leaves `minutes` that padding in from the frame's left edge.
  dayTimeline.value.scrollLeft = (minutes / DAY_MINUTES) * lane.offsetWidth
}

// Brings a time into view: the working hours when it falls well inside them,
// otherwise the strip starting an hour before it.
function revealDayTime(minutes) {
  const working = minutes >= START_HOUR * 60 && minutes <= (END_HOUR - 2) * 60
  scrollDayTo(working ? START_HOUR * 60 : Math.max(minutes - 60, 0))
}

// The strip is built afresh each time the day view opens, and starts at the
// working hours; moving between days leaves it where it was swiped to.
watch(dayTimeline, () => scrollDayTo(START_HOUR * 60), { flush: 'post' })

// One formatter instance per shape, not per call — Intl.DateTimeFormat
// construction is expensive and several of these run inside render paths
// (header title, week headings, drag re-renders).
const LONG_DATE_FMT = new Intl.DateTimeFormat('en-US', {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  year: 'numeric',
})
const MONTH_FMT = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' })
const SHORT_MONTH_DAY_FMT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
const WEEKDAY_SHORT_FMT = new Intl.DateTimeFormat('en-US', { weekday: 'short' })
const TIME_FMT = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })

const formatLongDate = (date) => LONG_DATE_FMT.format(date)
const formatMonth = (date) => MONTH_FMT.format(date)
const formatShortMonthDay = (date) => SHORT_MONTH_DAY_FMT.format(date)
const formatWeekdayShort = (date) => WEEKDAY_SHORT_FMT.format(date)

const headerTitle = computed(() => {
  if (viewMode.value === 'day') return formatLongDate(selectedDate.value)
  if (viewMode.value === 'month') return formatMonth(selectedDate.value)
  const start = startOfWeek(selectedDate.value)
  const end = addDays(start, 6)
  const endLabel = start.getMonth() === end.getMonth() ? end.getDate() : formatShortMonthDay(end)
  return `${formatShortMonthDay(start)} – ${endLabel}, ${end.getFullYear()}`
})

const weekDays = computed(() => {
  const start = startOfWeek(selectedDate.value)
  return Array.from({ length: 7 }, (_, index) => addDays(start, index))
})

const monthDays = computed(() => {
  const first = new Date(selectedDate.value.getFullYear(), selectedDate.value.getMonth(), 1)
  const last = new Date(selectedDate.value.getFullYear(), selectedDate.value.getMonth() + 1, 0)
  const gridStart = startOfWeek(first)
  const gridEndKey = dateKey(addDays(startOfWeek(last), 6))
  const days = []
  for (let date = gridStart; dateKey(date) <= gridEndKey; date = addDays(date, 1)) days.push(date)
  return days
})

const hours = Array.from({ length: END_HOUR - START_HOUR + 1 }, (_, index) => START_HOUR + index)
const dayHours = Array.from({ length: 25 }, (_, hour) => hour)
// How many times wider than its frame the day strip is, so the frame shows
// the working hours' worth of it at a time.
const DAY_ZOOM = 24 / (END_HOUR - START_HOUR)
const weekBodyHeight = (END_HOUR - START_HOUR) * WEEK_HOUR_HEIGHT

const eventsForDay = computed(() =>
  timedVisibleEvents.value.filter((event) => event.date === dateKey(selectedDate.value)),
)
const allDayEventsForDay = computed(() =>
  allDayVisibleEvents.value.filter((event) => event.date === dateKey(selectedDate.value)),
)
const allDayEventsForWeek = computed(() =>
  weekDays.value.map((date) =>
    allDayVisibleEvents.value.filter((event) => event.date === dateKey(date)),
  ),
)

const timeLabel = (hour) => `${hour % 12 || 12} ${hour % 24 >= 12 ? 'PM' : 'AM'}`

const parseStart = (start) => {
  const [hour, minute] = start.split(':').map(Number)
  return { hour, minute }
}

const eventPosition = (event, hourHeight) => {
  const { hour, minute } = parseStart(event.start)
  const startMinutes = hour * 60 + minute
  const endMinutes = startMinutes + Number(event.duration)
  const visibleStart = START_HOUR * 60
  const visibleEnd = END_HOUR * 60
  const clippedStart = Math.max(startMinutes, visibleStart)
  const clippedEnd = Math.min(endMinutes, visibleEnd)

  if (clippedEnd <= clippedStart) return { display: 'none' }

  return {
    top: `${((clippedStart - visibleStart) / 60) * hourHeight}px`,
    height: `${Math.max(((clippedEnd - clippedStart) / 60) * hourHeight, 38)}px`,
    ...eventColorVars(event),
  }
}

// Day view runs time left to right across the full width of its lane, so its
// positions are shares of the day rather than pixels.
const dayShare = (minutes) => `${(minutes / DAY_MINUTES) * 100}%`
const dayOffset = dayShare

// The day's timed events, clipped to the day. Events that overlap
// share the lane's height in stacked rows instead of covering each other.
const dayEventItems = computed(() => {
  const items = eventsForDay.value.map((event) => {
    const { hour, minute } = parseStart(event.start)
    const start = hour * 60 + minute
    return {
      event,
      start,
      end: Math.min(start + Number(event.duration), DAY_MINUTES),
    }
  })
  assignLanes(items.filter((item) => item.end > item.start))
  return items
})

// How long the breaks between the day's events are, named in the lane where
// each one falls. A break under an hour is too narrow to carry its label.
const LABELLED_GAP_MINUTES = 60
const dayGaps = computed(() =>
  gapsBetween(dayEventItems.value.filter((item) => item.end > item.start))
    .filter((gap) => gap.end - gap.start >= LABELLED_GAP_MINUTES)
    .map((gap) => ({
      start: gap.start,
      label: gapLabel(gap.end - gap.start),
      style: { left: dayOffset(gap.start), width: dayShare(gap.end - gap.start) },
    })),
)

const dayEventStyle = ({ event, start, end, lane, lanes }) => {
  if (end <= start) return { display: 'none' }
  return {
    left: dayOffset(start),
    width: dayShare(end - start),
    top: `${(lane / lanes) * 100}%`,
    height: `${100 / lanes}%`,
    ...eventColorVars(event),
  }
}

const weekDayIndexByKey = computed(
  () => new Map(weekDays.value.map((date, index) => [dateKey(date), index])),
)

const weekEventItems = computed(() => {
  const byDay = new Map()
  const visibleStart = START_HOUR * 60
  const visibleEnd = END_HOUR * 60
  for (const event of weekTimedEvents.value) {
    const { hour, minute } = parseStart(event.start)
    const start = Math.max(hour * 60 + minute, visibleStart)
    const end = Math.min(hour * 60 + minute + Number(event.duration), visibleEnd)
    const item = { event, start, end, lane: 0, lanes: 1 }
    const bucket = byDay.get(event.date)
    if (bucket) bucket.push(item)
    else byDay.set(event.date, [item])
  }
  const laidOut = []
  for (const items of byDay.values()) {
    assignLanes(items.filter((item) => item.end > item.start))
    laidOut.push(...items)
  }
  return laidOut
})

const weekEventStyle = (item) => {
  const event = item.event ?? item
  const lane = item.lane ?? 0
  const lanes = item.lanes ?? 1
  const dayIndex = weekDayIndexByKey.value.get(event.date) ?? -1
  const columnStartPct = (dayIndex * 100) / 7
  const lanePct = 100 / (7 * lanes)
  const left =
    lanes === 1
      ? `calc(${columnStartPct}% + 8px)`
      : `calc(${columnStartPct + lane * lanePct}% + ${8 - (lane * 16) / lanes}px)`
  const width = lanes === 1 ? 'calc(100% / 7 - 16px)' : `calc(${lanePct}% - ${16 / lanes + 2}px)`
  return {
    ...eventPosition(event, WEEK_HOUR_HEIGHT),
    left,
    width,
  }
}

const snapMinutes = (minutes) => Math.round(minutes / SNAP_MINUTES) * SNAP_MINUTES
const clampMinutes = (minutes, view) =>
  Math.min(Math.max(minutes, AXES[view].first), AXES[view].last)

const minutesFromOffset = (offset, hourSize, view) =>
  clampMinutes(snapMinutes(AXES[view].first + (offset / hourSize) * 60), view)

const minutesToTimeString = (minutes) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

const timeStringToMinutes = (value) => {
  const [hour, minute] = value.split(':').map(Number)
  return hour * 60 + minute
}

// Whole days from one YYYY-MM-DD to another. Both parse as UTC midnight, so a
// clock change between them does not cost an hour.
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000)
const shiftDateKey = (key, days) => dateKey(addDays(new Date(`${key}T00:00:00`), days))

// The slot drawn on a surface while something is dragged over it: the range
// dragged out for a new event, or the time a Someday task from the row hangs
// over.
function previewRange(view) {
  const draft = dragDraft.value
  if (draft?.view === view) {
    return {
      date: draft.date,
      start: Math.min(draft.anchorMinutes, draft.currentMinutes),
      end: Math.max(draft.anchorMinutes, draft.currentMinutes),
    }
  }
  const drop = somedayDrop.value
  if (drop?.view === view) {
    return {
      date: drop.date,
      start: drop.startMinutes,
      end: Math.min(drop.startMinutes + drop.duration, AXES[view].last),
    }
  }
  return null
}

const dayDragPreviewStyle = computed(() => {
  const range = previewRange('day')
  if (!range) return null
  return { left: dayOffset(range.start), width: dayShare(range.end - range.start) }
})

const weekDragPreviewStyle = computed(() => {
  const range = previewRange('week')
  if (!range) return null
  const dayIndex = weekDayIndexByKey.value.get(dateKey(range.date)) ?? -1
  return {
    top: `${(range.start - START_HOUR * 60) * (WEEK_HOUR_HEIGHT / 60)}px`,
    height: `${Math.max((range.end - range.start) * (WEEK_HOUR_HEIGHT / 60), 6)}px`,
    left: `calc(${(dayIndex * 100) / 7}% + 8px)`,
    width: 'calc(100% / 7 - 16px)',
  }
})

const eventTime = (event) => {
  const { hour, minute } = parseStart(event.start)
  const suffix = hour >= 12 ? 'PM' : 'AM'
  const displayHour = hour % 12 || 12
  return `${displayHour}:${String(minute).padStart(2, '0')} ${suffix}`
}

// "9:00 AM – 9:30 AM", from the event's own times rather than the part of it
// the visible hours show.
const eventTimeRange = (event) => {
  const { hour, minute } = parseStart(event.start)
  const endMinutes = (hour * 60 + minute + Number(event.duration)) % (24 * 60)
  return `${eventTime(event)} – ${eventTime({ start: minutesToTimeString(endMinutes) })}`
}

const isToday = (date) => dateKey(date) === todayKey.value
const isCurrentMonth = (date) => date.getMonth() === selectedDate.value.getMonth()
// One O(N) bucketing pass instead of a full-array filter per month cell —
// the 42-cell month grid made that O(42×N) on every render.
const visibleEventsByDate = computed(() => {
  const byDate = new Map()
  for (const event of visibleEventSegments.value) {
    const bucket = byDate.get(event.date)
    if (bucket) bucket.push(event)
    else byDate.set(event.date, [event])
  }
  return byDate
})
const EMPTY_EVENTS = []
const eventsForDate = (date) => visibleEventsByDate.value.get(dateKey(date)) ?? EMPTY_EVENTS

// The week grid previously filtered every timed event against all seven day
// keys inline in the template — O(events × 7) per render, and drag-to-create
// re-renders on every snapped mousemove.
const weekDateKeys = computed(() => new Set(weekDays.value.map(dateKey)))
const weekTimedEvents = computed(() =>
  timedVisibleEvents.value.filter((event) => weekDateKeys.value.has(event.date)),
)

const nowMinutes = computed(() => now.value.getHours() * 60 + now.value.getMinutes())
// Hide the week's line entirely when the wall clock falls outside its
// 8 AM–7 PM grid, rather than clamping it to the edges. The day strip holds
// every hour, so its line always has a place.
const nowVisible = computed(
  () => nowMinutes.value >= START_HOUR * 60 && nowMinutes.value <= END_HOUR * 60,
)
const nowLabel = computed(() => TIME_FMT.format(now.value))
const dayCurrentTimeStyle = computed(() => ({ left: dayOffset(nowMinutes.value) }))
const todayWeekIndex = computed(() => weekDays.value.findIndex((date) => isToday(date)))
const weekCurrentTimeStyle = computed(() => ({
  top: `${(nowMinutes.value - START_HOUR * 60) * (WEEK_HOUR_HEIGHT / 60)}px`,
  left: `calc(${todayWeekIndex.value} * (100% / 7))`,
  width: 'calc(100% / 7)',
}))

function toggleCalendar(calendarId) {
  const next = new Set(visibleCalendars.value)
  if (next.has(calendarId)) next.delete(calendarId)
  else next.add(calendarId)
  visibleCalendars.value = next
}

function setView(mode) {
  viewMode.value = mode
}

function showDay(date) {
  selectedDate.value = date
  setView('day')
}

function navigate(direction) {
  const current = selectedDate.value
  if (viewMode.value === 'month') {
    const targetMonth = current.getMonth() + direction
    const maxDay = new Date(current.getFullYear(), targetMonth + 1, 0).getDate()
    selectedDate.value = new Date(
      current.getFullYear(),
      targetMonth,
      Math.min(current.getDate(), maxDay),
    )
    return
  }
  const next = new Date(current)
  next.setDate(next.getDate() + direction * (viewMode.value === 'week' ? 7 : 1))
  selectedDate.value = next
}

function goToday() {
  selectedDate.value = new Date(referenceDate.value)
}

const REPEAT_FREQUENCIES = ['none', 'daily', 'weekly', 'monthly', 'yearly']
const WEEKDAY_OPTIONS = [
  { code: 'MO', label: 'M' },
  { code: 'TU', label: 'T' },
  { code: 'WE', label: 'W' },
  { code: 'TH', label: 'T' },
  { code: 'FR', label: 'F' },
  { code: 'SA', label: 'S' },
  { code: 'SU', label: 'S' },
]

function parseRepeatFrequency(recurrenceRule) {
  if (!recurrenceRule) return 'none'
  const freq = recurrenceRule.split(';')[0].toLowerCase()
  return REPEAT_FREQUENCIES.includes(freq) ? freq : 'none'
}

function parseRepeatUntil(recurrenceRule) {
  const match = recurrenceRule?.match(/UNTIL=(\d{4}-\d{2}-\d{2})/)
  return match ? match[1] : ''
}

function parseRepeatDays(recurrenceRule) {
  const match = recurrenceRule?.match(/BYDAY=([A-Z,]+)/)
  return match ? match[1].split(',') : []
}

// The email a Mail "Add to calendar" draft came from, kept until its dialog
// closes so the saved event can be linked back to it.
let newEventSourceMessageId = null

// Neither opener may replace the dialog while a save/delete is in flight: the
// request closes the dialog when it finishes, which would discard the new one.
function openNewEvent(prefill) {
  if (eventSaving.value) return
  editingEventId.value = null
  editingEvent.value = null
  eventFormReadOnly.value = false
  newEventSourceMessageId = prefill?.sourceMessageId ?? null
  eventCreationMode.value = prefill ? 'advanced' : 'ai'
  eventAiInput.value = ''
  eventAiError.value = ''
  const prefillDate = prefill?.date
  const date =
    prefillDate instanceof Date ? dateKey(prefillDate) : prefillDate || dateKey(selectedDate.value)
  const start = prefill?.start ?? (prefill ? minutesToTimeString(prefill.startMinutes) : '14:00')
  const end = prefill?.end ?? (prefill ? minutesToTimeString(prefill.endMinutes) : '14:30')
  eventForm.value = {
    title: prefill?.title || '',
    description: prefill?.description || '',
    location: prefill?.location || '',
    date,
    start,
    // A suggested 23:00 to 01:00 ends the next day.
    endDate: end < start ? shiftDateKey(date, 1) : date,
    end,
    calendar: defaultCalendarId(),
    repeat: 'none',
    repeatUntil: '',
    repeatDays: [],
  }
  showNewEvent.value = true
}

// Moving the start date moves the end date with it, so the event keeps its
// length.
function moveEventDate(date) {
  const form = eventForm.value
  const days = daysBetween(form.date, date)
  if (Number.isFinite(days) && form.endDate) form.endDate = shiftDateKey(form.endDate, days)
  form.date = date
}

function toggleRepeatDay(code) {
  const days = eventForm.value.repeatDays
  eventForm.value.repeatDays = days.includes(code)
    ? days.filter((day) => day !== code)
    : [...days, code]
}

function editEvent(item) {
  if (eventSaving.value) return
  // A day's piece of an event past midnight opens the whole event.
  const event = item.segmentOf ?? item
  // A task has its own panel rather than the event dialog.
  if (event.kind === 'task') {
    openTask(event.taskId)
    return
  }
  editingEventId.value = event.seriesId ?? event.id
  editingEvent.value = event
  eventCreationMode.value = 'advanced'
  eventAiInput.value = ''
  eventAiError.value = ''
  // Subscribed-calendar events are entirely sync-managed, and a Google
  // calendar the account can only read refuses writes — the dialog opens
  // read-only rather than letting the user hit a 403 on save/delete.
  eventFormReadOnly.value = !writableCalendars.value.some(
    (calendar) => calendar.id === event.calendar,
  )
  const date = event.seriesDate ?? event.date
  const duration = Math.max(Number(event.duration) || 0, 0)
  // An all-day event shows 00:00 to 23:59 on its last day; saving those times
  // keeps it all-day.
  const endMinutes = event.allDay
    ? Math.max(Math.ceil(duration / DAY_MINUTES), 1) * DAY_MINUTES - 1
    : timeStringToMinutes(event.start) + duration
  eventForm.value = {
    title: event.title,
    description: event.description || '',
    location: event.location || '',
    date,
    start: event.start,
    endDate: shiftDateKey(date, Math.floor(endMinutes / DAY_MINUTES)),
    end: minutesToTimeString(endMinutes % DAY_MINUTES),
    allDay: Boolean(event.allDay),
    calendar: event.calendar,
    repeat: parseRepeatFrequency(event.recurrenceRule),
    repeatUntil: parseRepeatUntil(event.recurrenceRule),
    repeatDays: parseRepeatDays(event.recurrenceRule),
  }
  showNewEvent.value = true
}

// Wait for both events and calendar permissions before opening a deep link.
const calendarReady = ref(false)
let openedEventLink = null
// Protect a submitted dialog until it closes, including after failure. Set
// this at the operation boundary: batched route watchers can run after the
// request has already failed and cleared eventSaving.
let linkedEventWaitingForDialog = false
function openLinkedEvent() {
  if (!showNewEvent.value) linkedEventWaitingForDialog = false
  const query = router?.currentRoute.value.query
  const date = linkedEventDate()
  if (
    !calendarReady.value ||
    !date ||
    !query?.event ||
    Array.isArray(query.event) ||
    linkedEventWaitingForDialog ||
    eventSaving.value
  )
    return
  const key = `${query.date}/${query.event}`
  if (openedEventLink === key) return
  const event = events.value.find((item) => item.id === query.event && item.date === query.date)
  if (!event) return
  viewMode.value = 'day'
  visibleCalendars.value.add(event.calendar)
  editEvent(event)
  openedEventLink = key
}
watch([events, calendarReady, eventSaving, showNewEvent], openLinkedEvent)
watch(
  () => [router?.currentRoute.value.query.date, router?.currentRoute.value.query.event],
  () => {
    openedEventLink = null
    if (!eventSaving.value && !linkedEventWaitingForDialog) closeNewEvent()
    const date = linkedEventDate()
    if (date) selectedDate.value = date
    openLinkedEvent()
  },
)

function clearLinkedEventQuery() {
  const query = router?.currentRoute.value.query
  if (query?.event && openedEventLink === `${query.date}/${query.event}`) {
    const rest = { ...query }
    delete rest.event
    router.replace({ query: rest })
  }
}

// User-initiated dismissal (Escape, overlay, Close/Cancel). Blocked while a
// save/delete is in flight, as AddTaskDialog does: those requests resolve
// against the dialog's state and close it themselves when they finish.
function dismissEventDialog() {
  if (eventSaving.value) return
  closeNewEvent()
  // Closing an event opened from a link takes `event` out of the URL, so
  // the same link (a bucket row, the Mail next-event chip) opens it again
  // rather than being a navigation to where the page already is. A newer
  // link held back by a failed save keeps its URL: this close opens it.
  clearLinkedEventQuery()
}

function closeNewEvent() {
  showNewEvent.value = false
  eventForm.value = null
  editingEventId.value = null
  editingEvent.value = null
  newEventSourceMessageId = null
  eventAiInput.value = ''
  eventAiError.value = ''
}

function showAdvancedEvent() {
  eventCreationMode.value = 'advanced'
}

async function createEventFromText() {
  if (eventSaving.value) return
  const text = eventAiInput.value.trim()
  if (!text) return
  const calendar = eventForm.value.calendar || defaultCalendarId()
  if (!calendar) {
    store.notify('Create a calendar before adding events.', 'error')
    return
  }

  const session = calendarSession()
  linkedEventWaitingForDialog = true
  eventSaving.value = true
  eventAiError.value = ''
  try {
    const headers = await store.authHeaders({ 'Content-Type': 'application/json' })
    if (unmounted || !isCalendarSessionCurrent(session)) return
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    const interpretResponse = await fetch(`${CALENDAR_API_URL}/calendar-events`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'interpret', text, timeZone }),
    })
    if (unmounted || !isCalendarSessionCurrent(session)) return
    if (!interpretResponse.ok) {
      const error = new Error(`AI event request responded ${interpretResponse.status}`)
      error.status = interpretResponse.status
      throw error
    }
    const { draft } = await interpretResponse.json()
    if (unmounted || !isCalendarSessionCurrent(session)) return
    // Same rules as saveEvent: a Google-bound event takes no repeat rule from
    // here, and the zone tells Google what wall-clock time the draft means.
    const fields = { ...draft, calendar, tone: 'accepted', timeZone }
    if (isGoogleCalendarId(calendar)) {
      fields.repeat = 'none'
      fields.repeatUntil = null
      fields.repeatDays = null
    }
    const createResponse = await fetch(`${CALENDAR_API_URL}/calendar-events`, {
      method: 'POST',
      headers,
      body: JSON.stringify(fields),
    })
    if (unmounted || !isCalendarSessionCurrent(session)) return
    if (!createResponse.ok) {
      throw new Error(`POST /calendar-events responded ${createResponse.status}`)
    }
    await loadEvents()
    if (unmounted || !isCalendarSessionCurrent(session)) return
    closeNewEvent()
  } catch (error) {
    if (unmounted || !isCalendarSessionCurrent(session)) return
    console.error('Failed to create calendar event from text:', error)
    eventAiError.value =
      error.status === 429
        ? 'You have made too many AI requests. Please wait a moment and try again.'
        : 'Cookie could not create that event. Try adding a clear date and time, or use Advanced.'
  } finally {
    if (!unmounted && isCalendarSessionCurrent(session)) eventSaving.value = false
  }
}

async function saveEvent() {
  if (eventSaving.value) return
  const title = eventForm.value.title.trim()
  if (!title) return
  const { date, endDate, start, end, allDay } = eventForm.value
  const { location, description, repeat, repeatUntil, repeatDays } = eventForm.value
  const startMinutes = start ? timeStringToMinutes(start) : NaN
  const endMinutes = end ? daysBetween(date, endDate) * DAY_MINUTES + timeStringToMinutes(end) : NaN
  if (!Number.isFinite(startMinutes) || !Number.isFinite(endMinutes)) {
    store.notify('Choose a valid start and end time.', 'error')
    return
  }
  if (endMinutes < startMinutes) {
    store.notify('Choose an end after the start.', 'error')
    return
  }
  const keepsAllDay = Boolean(allDay && start === '00:00' && end === '23:59')
  const duration = keepsAllDay ? endMinutes + 1 : Math.max(endMinutes - startMinutes, SNAP_MINUTES)
  const trimmedLocation = location.trim() || null
  const trimmedDescription = description.trim() || null
  const calendar = eventForm.value.calendar || defaultCalendarId()
  if (!calendar) {
    store.notify('Create a calendar before adding events.', 'error')
    return
  }

  // A Google-bound event takes no repeat rule from here; the browser's zone
  // tells Google what wall-clock time the date and start mean.
  const toGoogle = isGoogleCalendarId(calendar)
  const effectiveRepeat = toGoogle ? 'none' : repeat
  const fields = {
    title,
    date,
    start,
    duration,
    location: trimmedLocation,
    description: trimmedDescription,
    calendar,
    repeat: effectiveRepeat,
    repeatUntil: effectiveRepeat === 'none' ? null : repeatUntil || null,
    repeatDays: effectiveRepeat === 'weekly' && repeatDays.length ? repeatDays : null,
    timeZone: browserTimeZone(),
  }
  if (keepsAllDay) fields.allDay = true

  // Captured before the first await so the request always targets the event
  // the dialog was opened on.
  const editingId = editingEventId.value
  const session = calendarSession()
  linkedEventWaitingForDialog = true
  eventSaving.value = true
  try {
    const headers = await store.authHeaders({ 'Content-Type': 'application/json' })
    if (unmounted || !isCalendarSessionCurrent(session)) return
    if (editingId) {
      const existing = events.value.find((event) => (event.seriesId ?? event.id) === editingId)
      const response = await fetch(`${CALENDAR_API_URL}/calendar-events`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ id: editingId, ...fields, tone: existing?.tone ?? null }),
      })
      if (unmounted || !isCalendarSessionCurrent(session)) return
      if (!response.ok) throw new Error(`PATCH /calendar-events responded ${response.status}`)
      // An event made from an email stays that email's after it moves.
      relinkEmailCalendarEvent(editingId, date)
      // Non-recurring edits can be applied in place from the server's returned
      // row, avoiding a full ±210-day reload. Recurring series need
      // re-expansion, and so does a Google event: an all-day one spanning
      // several days comes back as one row per day.
      if (effectiveRepeat === 'none' && !toGoogle && !existing?.recurrenceRule) {
        const { event: updated } = await response.json()
        if (unmounted || !isCalendarSessionCurrent(session)) return
        const normalized = normalizeCalendarEvent({ ...updated, seriesId: updated.id })
        events.value = events.value.map((event) =>
          (event.seriesId ?? event.id) === editingId ? normalized : event,
        )
        closeNewEvent()
        clearLinkedEventQuery()
        return
      }
    } else {
      const response = await fetch(`${CALENDAR_API_URL}/calendar-events`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...fields, tone: 'accepted' }),
      })
      if (unmounted || !isCalendarSessionCurrent(session)) return
      if (!response.ok) throw new Error(`POST /calendar-events responded ${response.status}`)
      // Link the new event to the email it was suggested from so the reader
      // shows it as added instead of offering it again.
      if (newEventSourceMessageId) {
        const { event: created } = await response.json().catch(() => ({}))
        if (unmounted || !isCalendarSessionCurrent(session)) return
        if (created?.id) {
          rememberEmailCalendarEvent(newEventSourceMessageId, {
            id: created.id,
            date: created.date ?? date,
          })
        }
      }
    }
    // Recurring series are expanded into occurrences server-side, so a full
    // reload is the simplest way to keep every occurrence in sync.
    await loadEvents()
    if (unmounted || !isCalendarSessionCurrent(session)) return
    closeNewEvent()
    if (editingId) clearLinkedEventQuery()
  } catch (error) {
    if (unmounted || !isCalendarSessionCurrent(session)) return
    console.error('Failed to save calendar event:', error)
    store.notify('Failed to save event.', 'error')
  } finally {
    if (!unmounted && isCalendarSessionCurrent(session)) eventSaving.value = false
  }
}

async function deleteEvent() {
  if (!editingEventId.value || eventSaving.value) return
  const id = editingEventId.value
  const session = calendarSession()
  linkedEventWaitingForDialog = true
  eventSaving.value = true
  try {
    const headers = await store.authHeaders({ 'Content-Type': 'application/json' })
    if (unmounted || !isCalendarSessionCurrent(session)) return
    const response = await fetch(`${CALENDAR_API_URL}/calendar-events`, {
      method: 'DELETE',
      headers,
      body: JSON.stringify({ id }),
    })
    if (unmounted || !isCalendarSessionCurrent(session)) return
    if (!response.ok) throw new Error(`DELETE /calendar-events responded ${response.status}`)
    await loadEvents()
    if (unmounted || !isCalendarSessionCurrent(session)) return
    closeNewEvent()
    clearLinkedEventQuery()
  } catch (error) {
    if (unmounted || !isCalendarSessionCurrent(session)) return
    console.error('Failed to delete calendar event:', error)
    store.notify('Failed to delete event.', 'error')
  } finally {
    if (!unmounted && isCalendarSessionCurrent(session)) eventSaving.value = false
  }
}

// The dialog is aria-modal, so focus returns to whatever opened it once it
// closes. The watcher runs before the DOM update, while the opener still
// holds focus.
let eventDialogOpener = null
watch(showNewEvent, (open) => {
  if (open) {
    eventDialogOpener = document.activeElement
    return
  }
  const opener = eventDialogOpener
  eventDialogOpener = null
  nextTick(() => {
    if (opener?.isConnected) opener.focus?.()
    // A palette "Create Event" request that waited on this dialog opens now.
    consumeNewEventRequest()
  })
})

// Keeps Tab/Shift+Tab cycling inside the modal dialog.
function onEventDialogKeydown(event) {
  if (event.key !== 'Tab') return
  const focusable = [
    ...event.currentTarget.querySelectorAll('a[href], input, select, textarea, button'),
  ].filter((element) => !element.disabled)
  const first = focusable[0]
  const last = focusable.at(-1)
  if (!first) return
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

watch([showNewEvent, eventCreationMode], ([open, mode]) => {
  if (!open) return
  nextTick(() => {
    if (mode === 'ai') eventAiTextarea.value?.focus()
    else eventTitleInput.value?.focus()
  })
})

// The command palette's "Create Event" command (opened with '/') bumps this
// counter instead of calling into the view directly.
watch(
  () => store.calendarNewEventRequestId,
  () => consumeNewEventRequest(),
)

// A request that arrived during a save/delete stays pending until the save
// finishes and its dialog is closed. A failed save keeps the dialog (and the
// user's edits) open, so the request waits for the close watcher above.
watch(eventSaving, (saving) => {
  if (!saving && !showNewEvent.value) consumeNewEventRequest()
})

// Palette navigation for this view. Immediate so a request raised just
// before the view mounted is honoured on arrival.
watch(
  () => store.calendarActionRequest,
  (request) => {
    if (!request) return
    store.calendarActionRequest = null
    const { action } = request
    if (action === 'today') goToday()
    else if (action === 'previous') navigate(-1)
    else if (action === 'next') navigate(1)
    else if (action.startsWith('view:')) setView(action.slice('view:'.length))
  },
  { immediate: true },
)

// A request raised before this view mounted (the palette on another route)
// is still pending, so the mount path opens it once calendars have loaded.
function consumeNewEventRequest() {
  if (!store.calendarNewEventPending || eventSaving.value) return
  const draft = store.calendarNewEventDraft
  store.calendarNewEventPending = false
  store.calendarNewEventDraft = null
  openNewEvent(draft)
}

// Where a pointer sits on the dragged surface's time axis: across the day
// lane, whose hours share its width, or down a week column at a fixed height
// per hour. The surface is measured afresh each time, since it may have been
// scrolled under the pointer since the drag began.
function dragMinutes(event, { view, surface }) {
  const rect = surface.getBoundingClientRect()
  return view === 'day'
    ? minutesFromOffset(event.clientX - rect.left, rect.width / 24, view)
    : minutesFromOffset(event.clientY - rect.top, WEEK_HOUR_HEIGHT, view)
}

function beginDrag(event, date, view) {
  if (event.button !== 0) return
  event.preventDefault()
  const axis = { view, surface: event.currentTarget }
  const minutes = dragMinutes(event, axis)
  dragDraft.value = {
    ...axis,
    date: new Date(date),
    anchorMinutes: minutes,
    currentMinutes: minutes,
  }
  window.addEventListener('mousemove', onDragMove)
  window.addEventListener('mouseup', onDragEnd)
}

function onDragMove(event) {
  if (!dragDraft.value) return
  const { currentMinutes } = dragDraft.value
  const minutes = dragMinutes(event, dragDraft.value)
  // Minutes snap to 15-minute steps, so most mousemoves resolve to the same
  // value — skip them instead of re-rendering the whole grid per pixel.
  if (minutes === currentMinutes) return
  dragDraft.value = { ...dragDraft.value, currentMinutes: minutes }
}

function onDragEnd() {
  window.removeEventListener('mousemove', onDragMove)
  window.removeEventListener('mouseup', onDragEnd)
  if (!dragDraft.value) return
  const { view, date, anchorMinutes, currentMinutes } = dragDraft.value
  // The dialog's times are clock times, which stop a minute short of midnight,
  // and a click at the bottom edge of the week grid still reserves at least
  // one quarter-hour slot.
  const maxStart = Math.min(AXES[view].last, DAY_MINUTES) - SNAP_MINUTES
  const startMinutes = Math.min(anchorMinutes, currentMinutes, maxStart)
  const endMinutes = Math.min(
    currentMinutes === anchorMinutes
      ? clampMinutes(startMinutes + 30, view)
      : Math.max(anchorMinutes, currentMinutes),
    DAY_MINUTES - 1,
  )
  dragDraft.value = null
  openNewEvent({
    date,
    startMinutes,
    endMinutes: Math.max(endMinutes, startMinutes + SNAP_MINUTES),
  })
}

// A timed event or task picked up on the day lane and carried along it to
// another time the same day. The chip stays where it was, dimmed, while a
// preview shows the slot it would take; letting go saves the new start. A
// press that never travels is still the click that opens the event.
const MOVE_THRESHOLD_PX = 4
const moveDraft = ref(null)
// Events with a move being saved; one cannot be picked up again until the
// save settles, so a failed save always has one place to put it back.
const movingIds = new Set()
// The click that follows the mouseup of a drag must not open the event.
let moveClickSuppressed = false

// A repeating Cookie event is one series, so dragging one occurrence would
// move them all; that stays a deliberate edit in the dialog. A task running
// past midnight shows its remainder on the next day, which is not a start;
// the same goes for an event's pieces after its first day.
function canMoveEvent(event) {
  if (movingIds.has(event.id) || isContinuationSegment(event)) return false
  if (event.kind === 'task') return !event.id.endsWith(':continuation')
  return !event.recurrenceRule && writableCalendars.value.some(({ id }) => id === event.calendar)
}

function beginEventMove(event, item) {
  if (event.button !== 0 || !canMoveEvent(item.event)) return
  const lane = event.currentTarget.parentElement
  const rect = lane.getBoundingClientRect()
  // The first day's piece of an event past midnight moves the whole event.
  const moved = item.event.segmentOf ?? item.event
  const start = timeStringToMinutes(moved.start)
  moveDraft.value = {
    event: moved,
    lane,
    // Where on the lane the event was picked up; the lane may be scrolled
    // under the pointer before it is put down.
    grabOffset: event.clientX - rect.left,
    hourSize: rect.width / 24,
    start,
    startMinutes: start,
    // The event stays inside the day; one already running past midnight can
    // stay where it is or come in.
    earliest: 0,
    latest: Math.max(DAY_MINUTES - Number(moved.duration), start),
    dragging: false,
  }
  window.addEventListener('mousemove', onEventMove)
  window.addEventListener('mouseup', onEventMoveEnd)
}

function onEventMove(event) {
  const draft = moveDraft.value
  if (!draft) return
  const travelled = event.clientX - draft.lane.getBoundingClientRect().left - draft.grabOffset
  if (!draft.dragging && Math.abs(travelled) < MOVE_THRESHOLD_PX) return
  // The start moves in quarter-hour steps from where it was, so an event at
  // 9:05 keeps its five past.
  const startMinutes = Math.min(
    Math.max(draft.start + snapMinutes((travelled / draft.hourSize) * 60), draft.earliest),
    draft.latest,
  )
  if (draft.dragging && startMinutes === draft.startMinutes) return
  moveDraft.value = { ...draft, startMinutes, dragging: true }
}

function endEventMove() {
  window.removeEventListener('mousemove', onEventMove)
  window.removeEventListener('mouseup', onEventMoveEnd)
  const draft = moveDraft.value
  moveDraft.value = null
  return draft
}

function onEventMoveEnd() {
  const draft = endEventMove()
  if (!draft?.dragging) return
  moveClickSuppressed = true
  setTimeout(() => {
    moveClickSuppressed = false
  })
  if (draft.startMinutes !== draft.start) {
    void moveEvent(draft.event, minutesToTimeString(draft.startMinutes))
  }
}

function openDayEvent(event) {
  if (moveClickSuppressed) return
  editEvent(event)
}

const dayMovePreview = computed(() => {
  const draft = moveDraft.value
  if (!draft?.dragging) return null
  const { event, startMinutes } = draft
  const end = Math.min(startMinutes + Number(event.duration), DAY_MINUTES)
  return {
    event,
    time: eventTimeRange({ ...event, start: minutesToTimeString(startMinutes) }),
    style: {
      left: dayOffset(startMinutes),
      width: dayShare(end - startMinutes),
      ...eventColorVars(event),
    },
  }
})

async function saveEventStart(event, start, session) {
  const headers = await store.authHeaders({ 'Content-Type': 'application/json' })
  if (unmounted || !isCalendarSessionCurrent(session)) return
  const response = await fetch(`${CALENDAR_API_URL}/calendar-events`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({
      id: event.seriesId ?? event.id,
      title: event.title,
      date: event.seriesDate ?? event.date,
      start,
      duration: event.duration,
      location: event.location ?? null,
      description: event.description ?? null,
      calendar: event.calendar,
      repeat: 'none',
      repeatUntil: null,
      repeatDays: null,
      tone: event.tone ?? null,
      timeZone: browserTimeZone(),
    }),
  })
  if (unmounted || !isCalendarSessionCurrent(session)) return
  if (!response.ok) throw new Error(`PATCH /calendar-events responded ${response.status}`)
  const { event: saved } = await response.json()
  if (unmounted || !isCalendarSessionCurrent(session)) return
  const normalized = normalizeCalendarEvent({ ...saved, seriesId: saved.id })
  events.value = events.value.map((row) => (row.id === event.id ? normalized : row))
}

async function saveTaskStart(item, start, session) {
  const { item: saved } = await patchTask({
    id: item.taskId,
    dueTime: start,
    timeZone: browserTimeZone(),
  })
  if (unmounted || !isCalendarSessionCurrent(session)) return
  calendarTasks.value = [
    ...calendarTasks.value.filter((row) => row.taskId !== item.taskId),
    ...taskToCalendarItems(saved),
  ]
}

// The event sits at its new time at once and goes back if the save fails.
async function moveEvent(event, start) {
  const session = calendarSession()
  const isTask = event.kind === 'task'
  const previousTaskRows = isTask
    ? calendarTasks.value.filter((row) => row.taskId === event.taskId)
    : null
  const placeEvent = (value) => {
    events.value = events.value.map((row) => (row.id === event.id ? { ...row, start: value } : row))
  }
  movingIds.add(event.id)
  if (isTask) {
    calendarTasks.value = calendarTasks.value
      .filter((row) => row.taskId !== event.taskId || row.id === event.id)
      .map((row) => (row.id === event.id ? { ...row, start } : row))
  } else {
    placeEvent(start)
  }
  try {
    if (isTask) await saveTaskStart(event, start, session)
    else await saveEventStart(event, start, session)
  } catch (error) {
    if (unmounted || !isCalendarSessionCurrent(session)) return
    if (isTask) {
      calendarTasks.value = [
        ...calendarTasks.value.filter((row) => row.taskId !== event.taskId),
        ...previousTaskRows,
      ]
    } else {
      placeEvent(event.start)
    }
    console.error('Failed to move a calendar event:', error)
    store.notify(isTask ? 'Failed to move the task.' : 'Failed to move the event.', 'error')
  } finally {
    movingIds.delete(event.id)
  }
}

watch(calendarOwnerSession, () => {
  events.value = []
  calendarTasks.value = []
  somedayTasks.value = []
  loadedEventRange.value = null
  closeNewEvent()
  openTaskId.value = ''
  if (!unmounted) {
    void loadSomedayTasks()
    void Promise.all([loadVisibleCalendars(), loadEvents()])
  }
})

function onKeydown(event) {
  if (event.key === 'Escape' && showNewEvent.value) dismissEventDialog()
}

// Leaving before the first load settles must not take a pending new-event
// request with it: consuming it here would drop it with this unmounted view.
let unmounted = false
onMounted(async () => {
  document.addEventListener('keydown', onKeydown)
  document.addEventListener('visibilitychange', onVisibilityChange)
  nowTimer = setInterval(onMinuteTick, 60_000)
  void loadSomedayTasks()
  await Promise.all([loadVisibleCalendars(), loadEvents()])
  if (!unmounted) {
    calendarReady.value = true
    consumeNewEventRequest()
  }
})
onUnmounted(() => {
  unmounted = true
  stopTaskMutations()
  clearInterval(nowTimer)
  document.removeEventListener('keydown', onKeydown)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('mousemove', onDragMove)
  window.removeEventListener('mouseup', onDragEnd)
  endEventMove()
})
</script>

<template>
  <section ref="calendarRoot" class="calendar-view" aria-label="Calendar">
    <aside class="left-sidebar calendar-sidebar" aria-label="Calendar sidebar">
      <button type="button" class="compose-btn calendar-sidebar-create" @click="openNewEvent()">
        <span class="material-symbols-outlined" aria-hidden="true">add</span>
        <span>New event</span>
      </button>

      <div v-for="section in calendarSections" :key="section.id" class="calendar-sidebar-section">
        <div class="sb-section-label calendar-sidebar-label">
          <span>{{ section.label }}</span>
        </div>

        <nav class="sidebar-nav calendar-list" :aria-label="section.label">
          <div v-for="calendar in section.calendars" :key="calendar.id" class="calendar-list-row">
            <button
              type="button"
              class="nav-item calendar-list-item"
              :class="{ muted: !visibleCalendars.has(calendar.id) }"
              :aria-pressed="visibleCalendars.has(calendar.id)"
              @click="toggleCalendar(calendar.id)"
            >
              <span
                class="calendar-color"
                :style="{ '--calendar-list-color': calendar.color }"
                aria-hidden="true"
              >
                <svg v-if="visibleCalendars.has(calendar.id)" viewBox="0 0 16 16">
                  <path d="m3.5 8 2.7 2.7 6.3-6.2" />
                </svg>
              </span>
              <span class="nav-text">{{ calendar.name }}</span>
            </button>
          </div>
        </nav>
      </div>

      <router-link
        class="nav-item calendar-manage-link"
        :to="{ name: 'settings', params: { section: 'calendar' } }"
      >
        <span class="material-symbols-outlined" aria-hidden="true">settings</span>
        <span class="nav-text">Manage calendars</span>
      </router-link>
    </aside>
    <SidebarResizer />

    <div class="calendar-main">
      <div class="calendar-content">
        <div class="calendar-page">
          <header class="calendar-page-header" :class="{ 'is-month': viewMode === 'month' }">
            <span class="calendar-eyebrow">Calendar</span>

            <div class="calendar-toolbar">
              <div class="calendar-date-controls">
                <h1>{{ headerTitle }}</h1>
                <div class="calendar-navigation" aria-label="Calendar navigation">
                  <button type="button" aria-label="Previous period" @click="navigate(-1)">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="m14.5 5-7 7 7 7" />
                    </svg>
                  </button>
                  <button type="button" aria-label="Next period" @click="navigate(1)">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="m9.5 5 7 7-7 7" />
                    </svg>
                  </button>
                  <button type="button" class="today-button" @click="goToday">Today</button>
                </div>
              </div>

              <div class="calendar-header-actions">
                <div class="calendar-view-tabs" aria-label="Calendar view">
                  <button
                    v-for="mode in ['day', 'week', 'month']"
                    :key="mode"
                    type="button"
                    :class="{ active: viewMode === mode }"
                    :aria-pressed="viewMode === mode"
                    @click="setView(mode)"
                  >
                    {{ mode.charAt(0).toUpperCase() + mode.slice(1) }}
                  </button>
                </div>

                <button
                  v-if="viewMode === 'month'"
                  type="button"
                  class="new-event-button month-new-event-button"
                  @click="openNewEvent()"
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                  New event
                </button>
              </div>
            </div>
          </header>

          <p v-if="eventsTruncated" role="status" class="calendar-truncation-notice">
            Some events could not be shown. View a shorter date range or select fewer calendars.
          </p>

          <section
            v-if="viewMode !== 'week'"
            class="calendar-insights"
            aria-label="Calendar insights"
          >
            <article v-if="detectedConflict" class="calendar-insight-card">
              <span class="insight-icon conflict-icon material-symbols-outlined" aria-hidden="true">
                warning_amber
              </span>
              <div class="insight-copy">
                <h2>Scheduling conflict</h2>
                <p>
                  "{{ detectedConflict.laterTitle }}" overlaps "{{ detectedConflict.earlierTitle }}"
                  by {{ detectedConflict.overlapMinutes }} min on {{ detectedConflict.dayLabel }}.
                </p>
                <button type="button" class="primary-small-button" @click="showConflict">
                  Show
                </button>
                <button type="button" class="secondary-small-button" @click="dismissConflict">
                  Dismiss
                </button>
              </div>
            </article>

            <article
              v-if="autoScheduledCount > 0"
              class="calendar-insight-card auto-scheduled-card"
            >
              <span class="insight-icon auto-icon material-symbols-outlined" aria-hidden="true"
                >bolt</span
              >
              <div class="insight-copy">
                <h2>Auto-scheduled</h2>
                <p>
                  Cookie booked {{ autoScheduledCount }}
                  {{ autoScheduledCount === 1 ? 'event' : 'events' }} this week around your
                  availability.
                </p>
              </div>
            </article>
          </section>

          <section
            v-if="viewMode === 'day'"
            class="day-calendar calendar-surface"
            aria-label="Day view"
          >
            <h2>{{ formatLongDate(selectedDate) }}</h2>
            <div
              v-if="allDayEventsForDay.length"
              class="all-day-row"
              role="group"
              aria-label="All-day events"
            >
              <button
                v-for="event in allDayEventsForDay"
                :key="event.id"
                type="button"
                class="calendar-event all-day-event"
                :class="[
                  `tone-${event.tone || 'default'}`,
                  { 'task-event': event.kind === 'task', 'task-done': event.done },
                ]"
                :style="eventColorVars(event)"
                @click="editEvent(event)"
              >
                <span
                  v-if="event.kind === 'task'"
                  class="material-symbols-outlined task-event-icon task-event-check"
                  role="checkbox"
                  tabindex="0"
                  :aria-checked="event.done"
                  :aria-label="`Complete ${event.title}`"
                  @mousedown.stop
                  @click.stop="toggleCalendarTask(event)"
                  @keydown.enter.stop.prevent="toggleCalendarTask(event)"
                  @keydown.space.stop.prevent="toggleCalendarTask(event)"
                  >{{ taskEventIcon(event) }}</span
                >
                {{ event.title }}
              </button>
            </div>
            <div ref="dayTimeline" class="day-timeline" :style="{ '--day-zoom': DAY_ZOOM }">
              <div class="day-hour-axis">
                <span
                  v-for="hour in dayHours"
                  :key="hour"
                  class="day-hour-label"
                  :style="{ left: dayOffset(hour * 60) }"
                >
                  {{ timeLabel(hour) }}
                </span>
              </div>
              <div
                class="day-event-lane"
                @mousedown.self="(event) => beginDrag(event, selectedDate, 'day')"
                @dragover="(event) => overSomedayDrop(event, 'day')"
                @dragleave="leaveSomedayDrop"
                @drop="(event) => dropSomedayTask(event, 'day')"
              >
                <div
                  v-for="hour in dayHours"
                  :key="hour"
                  class="day-hour-line"
                  :style="{ left: dayOffset(hour * 60) }"
                ></div>
                <span v-for="gap in dayGaps" :key="gap.start" class="day-gap" :style="gap.style">
                  {{ gap.label }}
                </span>
                <button
                  v-for="item in dayEventItems"
                  :key="item.event.id"
                  type="button"
                  class="calendar-event day-event"
                  :class="[
                    `tone-${item.event.tone || 'default'}`,
                    {
                      'task-event': item.event.kind === 'task',
                      'task-done': item.event.done,
                      moving: dayMovePreview?.event.id === item.event.id,
                    },
                  ]"
                  :style="dayEventStyle(item)"
                  @mousedown="(event) => beginEventMove(event, item)"
                  @click="openDayEvent(item.event)"
                >
                  <span class="day-event-label">
                    <span class="day-event-time">{{
                      eventTimeRange(item.event.segmentOf ?? item.event)
                    }}</span>
                    <span class="day-event-title">
                      <span
                        v-if="item.event.kind === 'task'"
                        class="material-symbols-outlined task-event-icon task-event-check"
                        role="checkbox"
                        tabindex="0"
                        :aria-checked="item.event.done"
                        :aria-label="`Complete ${item.event.title}`"
                        @mousedown.stop
                        @click.stop="toggleCalendarTask(item.event)"
                        @keydown.enter.stop.prevent="toggleCalendarTask(item.event)"
                        @keydown.space.stop.prevent="toggleCalendarTask(item.event)"
                        >{{ taskEventIcon(item.event) }}</span
                      >
                      <strong>{{ item.event.title }}</strong>
                    </span>
                  </span>
                </button>
                <div
                  v-if="dayDragPreviewStyle"
                  class="calendar-event day-event drag-preview"
                  :style="dayDragPreviewStyle"
                ></div>
                <div
                  v-if="dayMovePreview"
                  class="calendar-event day-event drag-preview move-preview"
                  :style="dayMovePreview.style"
                >
                  <span class="day-event-label">
                    <span class="day-event-time">{{ dayMovePreview.time }}</span>
                    <span class="day-event-title">
                      <strong>{{ dayMovePreview.event.title }}</strong>
                    </span>
                  </span>
                </div>
                <div
                  v-if="isToday(selectedDate)"
                  class="current-time-line day-current-time"
                  :style="dayCurrentTimeStyle"
                  :aria-label="`Current time ${nowLabel}`"
                >
                  <span></span>
                </div>
              </div>
            </div>
          </section>

          <section
            v-else-if="viewMode === 'week'"
            class="week-calendar calendar-surface"
            aria-label="Week view"
          >
            <div class="week-day-header">
              <div class="week-time-spacer"></div>
              <div v-for="date in weekDays" :key="dateKey(date)" class="week-day-heading">
                <span>{{ formatWeekdayShort(date) }}</span>
                <strong :class="{ today: isToday(date) }">{{ date.getDate() }}</strong>
              </div>
            </div>
            <div
              v-if="allDayEventsForWeek.some((dayEvents) => dayEvents.length)"
              class="all-day-row week-all-day-row"
              role="group"
              aria-label="All-day events"
            >
              <div class="week-time-spacer"></div>
              <div
                v-for="(dayEvents, index) in allDayEventsForWeek"
                :key="dateKey(weekDays[index])"
                class="week-all-day-cell"
              >
                <button
                  v-for="event in dayEvents"
                  :key="event.id"
                  type="button"
                  class="calendar-event all-day-event"
                  :class="[
                    `tone-${event.tone || 'default'}`,
                    { 'task-event': event.kind === 'task', 'task-done': event.done },
                  ]"
                  :style="eventColorVars(event)"
                  @click="editEvent(event)"
                >
                  <span
                    v-if="event.kind === 'task'"
                    class="material-symbols-outlined task-event-icon"
                    aria-hidden="true"
                    >{{ taskEventIcon(event) }}</span
                  >
                  {{ event.title }}
                </button>
              </div>
            </div>
            <div class="week-timeline" :style="{ height: `${weekBodyHeight}px` }">
              <div class="week-time-axis">
                <div
                  v-for="(hour, index) in hours"
                  :key="hour"
                  class="week-hour-label"
                  :style="{ top: `${index * WEEK_HOUR_HEIGHT}px` }"
                >
                  {{ timeLabel(hour) }}
                </div>
              </div>
              <div
                class="week-grid"
                @dragover="(event) => overSomedayDrop(event, 'week')"
                @dragleave="leaveSomedayDrop"
                @drop="(event) => dropSomedayTask(event, 'week')"
              >
                <div
                  v-for="date in weekDays"
                  :key="dateKey(date)"
                  class="week-day-column"
                  @mousedown="(event) => beginDrag(event, date, 'week')"
                ></div>
                <div
                  v-for="(_, index) in hours"
                  :key="index"
                  class="week-hour-line"
                  :style="{ top: `${index * WEEK_HOUR_HEIGHT}px` }"
                ></div>
                <button
                  v-for="item in weekEventItems"
                  :key="item.event.id"
                  type="button"
                  class="calendar-event week-event"
                  :class="[
                    `tone-${item.event.tone || 'default'}`,
                    { 'task-event': item.event.kind === 'task', 'task-done': item.event.done },
                  ]"
                  :style="weekEventStyle(item)"
                  @click="editEvent(item.event)"
                >
                  <span
                    v-if="item.event.kind === 'task'"
                    class="material-symbols-outlined task-event-icon"
                    aria-hidden="true"
                    >{{ taskEventIcon(item.event) }}</span
                  >
                  <strong>{{ item.event.title }}</strong>
                  <span v-if="item.event.duration >= 60"
                    >{{ eventTime(item.event) }} · {{ item.event.duration }} min</span
                  >
                </button>
                <div
                  v-if="weekDragPreviewStyle"
                  class="calendar-event week-event drag-preview"
                  :style="weekDragPreviewStyle"
                ></div>
                <div
                  v-if="todayWeekIndex !== -1 && nowVisible"
                  class="current-time-line week-current-time"
                  :style="weekCurrentTimeStyle"
                  :aria-label="`Current time ${nowLabel}`"
                >
                  <span></span>
                </div>
              </div>
            </div>
          </section>

          <section v-else class="month-calendar calendar-surface" aria-label="Month view">
            <div class="month-weekdays" aria-hidden="true">
              <span v-for="day in ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']" :key="day">
                {{ day }}
              </span>
            </div>
            <div class="month-grid">
              <article
                v-for="date in monthDays"
                :key="dateKey(date)"
                class="month-day"
                :class="{ muted: !isCurrentMonth(date) }"
              >
                <button
                  type="button"
                  class="month-date"
                  :class="{ today: isToday(date) }"
                  :aria-label="`View ${formatLongDate(date)}`"
                  @click="showDay(date)"
                >
                  {{ date.getDate() }}
                </button>
                <div class="month-events">
                  <button
                    v-for="event in eventsForDate(date)"
                    :key="event.id"
                    type="button"
                    class="month-event"
                    :class="[
                      `tone-${event.tone || 'default'}`,
                      { 'task-event': event.kind === 'task', 'task-done': event.done },
                    ]"
                    :style="eventColorVars(event)"
                    @click="editEvent(event)"
                  >
                    <span
                      v-if="event.kind === 'task'"
                      class="material-symbols-outlined task-event-icon"
                      aria-hidden="true"
                      >{{ taskEventIcon(event) }}</span
                    >
                    {{ event.title }}
                  </button>
                </div>
              </article>
            </div>
          </section>
        </div>
      </div>

      <section
        v-if="visibleCalendars.has(TASKS_CALENDAR_ID) && somedayTasks.length"
        class="someday-strip"
        aria-label="Someday tasks"
      >
        <span class="someday-label">Someday:</span>
        <ul class="someday-list">
          <li
            v-for="task in somedayTasks"
            :key="task.id"
            class="someday-task"
            :class="{ done: task.done }"
          >
            <button
              type="button"
              class="someday-check"
              role="checkbox"
              :aria-checked="task.done"
              :aria-label="`Complete ${task.content}`"
              @click="toggleSomedayTask(task)"
            >
              <svg v-if="task.done" viewBox="0 0 16 16" aria-hidden="true">
                <path d="m3.5 8 2.7 2.7 6.3-6.2" />
              </svg>
            </button>
            <button
              type="button"
              class="someday-title"
              :draggable="!task.done"
              @click="openTask(task.id)"
              @dragstart="beginSomedayDrag($event, task)"
              @dragend="endSomedayDrag"
            >
              {{ task.content }}
            </button>
          </li>
        </ul>
      </section>
    </div>

    <TaskDetailPanel
      v-if="openTaskId"
      :key="openTaskId"
      :task-id="openTaskId"
      @open="openTask"
      @close="openTaskId = ''"
    />

    <Transition name="calendar-modal">
      <div v-if="showNewEvent" class="new-event-overlay" @mousedown.self="dismissEventDialog">
        <section
          class="new-event-dialog"
          role="dialog"
          aria-modal="true"
          :aria-label="editingEventId ? 'Edit event' : 'New event'"
          @keydown="onEventDialogKeydown"
        >
          <template v-if="eventCreationMode === 'ai' && !editingEventId">
            <header class="new-event-dialog-header">
              <div class="new-event-ai-heading">
                <h2>New event</h2>
                <p>Describe the event in your own words.</p>
              </div>
              <button
                type="button"
                class="new-event-close"
                aria-label="Close"
                @click="dismissEventDialog"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m6 6 12 12M18 6 6 18" />
                </svg>
              </button>
            </header>

            <div class="new-event-ai-body">
              <textarea
                ref="eventAiTextarea"
                v-model="eventAiInput"
                class="new-event-ai-input"
                name="event-natural-language"
                aria-label="Describe your event"
                placeholder="Dinner with Sam tomorrow at 7pm for two hours"
                maxlength="1000"
                :disabled="eventSaving"
                @keydown.meta.enter.prevent="createEventFromText"
                @keydown.ctrl.enter.prevent="createEventFromText"
              ></textarea>
              <p class="new-event-ai-hint">Include a date and time. Press ⌘ Enter to create.</p>
              <p v-if="eventAiError" class="new-event-ai-error" role="alert">
                {{ eventAiError }}
              </p>
            </div>

            <footer class="new-event-dialog-actions new-event-ai-actions">
              <button type="button" class="new-event-advanced" @click="showAdvancedEvent">
                Advanced
              </button>
              <div class="new-event-dialog-actions-right">
                <button type="button" class="new-event-cancel" @click="dismissEventDialog">
                  Cancel
                </button>
                <button
                  type="button"
                  class="new-event-create"
                  :disabled="!eventAiInput.trim() || eventSaving"
                  @click="createEventFromText"
                >
                  {{ eventSaving ? 'Creating…' : 'Create Event' }}
                </button>
              </div>
            </footer>
          </template>

          <template v-else>
            <header class="new-event-dialog-header">
              <div class="new-event-dialog-fields">
                <input
                  ref="eventTitleInput"
                  v-model="eventForm.title"
                  type="text"
                  class="new-event-title-input"
                  placeholder="New event"
                  aria-label="Event title"
                  :disabled="eventFormReadOnly"
                  @keydown.enter.prevent="saveEvent"
                />
                <input
                  v-model="eventForm.description"
                  type="text"
                  class="new-event-description-input"
                  placeholder="Tell Cookie what you need — it fills in the rest"
                  aria-label="Event description"
                  :disabled="eventFormReadOnly"
                />
              </div>
              <button
                v-if="editingEventId"
                type="button"
                class="new-event-close new-event-pin"
                :class="{ pinned: buckets.isCandidatePinned }"
                :aria-pressed="buckets.isCandidatePinned"
                :aria-label="buckets.isCandidatePinned ? 'Unpin from bucket' : 'Pin to bucket'"
                :title="buckets.isCandidatePinned ? 'Unpin from bucket' : 'Pin to bucket'"
                @click="pinOpenEvent"
              >
                <span class="material-symbols-outlined" aria-hidden="true">push_pin</span>
              </button>
              <button
                type="button"
                class="new-event-close"
                aria-label="Close"
                @click="dismissEventDialog"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m6 6 12 12M18 6 6 18" />
                </svg>
              </button>
            </header>

            <p v-if="eventFormReadOnly" class="new-event-readonly-note">
              {{
                editingGoogleEvent
                  ? 'This Google calendar is read-only in Cookie.'
                  : 'Synced from an external calendar — read-only.'
              }}
            </p>
            <p v-if="editingGoogleEvent" class="new-event-readonly-note new-event-google-note">
              <span>
                {{
                  editingEvent.recurring
                    ? 'One occurrence of a repeating Google Calendar event.'
                    : 'Google Calendar event.'
                }}
              </span>
              <a
                v-if="editingEvent.htmlLink"
                :href="editingEvent.htmlLink"
                target="_blank"
                rel="noopener noreferrer"
              >
                Open in Google Calendar
              </a>
            </p>

            <div class="new-event-datetime">
              <label class="new-event-field new-event-datetime-field">
                <span>Date</span>
                <input
                  :value="eventForm.date"
                  type="date"
                  :disabled="eventFormReadOnly"
                  @input="moveEventDate($event.target.value)"
                />
              </label>
              <label class="new-event-field new-event-datetime-field">
                <span>Start</span>
                <input v-model="eventForm.start" type="time" :disabled="eventFormReadOnly" />
              </label>
              <label class="new-event-field new-event-datetime-field">
                <span>End date</span>
                <input
                  v-model="eventForm.endDate"
                  type="date"
                  :min="eventForm.date"
                  :disabled="eventFormReadOnly"
                />
              </label>
              <label class="new-event-field new-event-datetime-field">
                <span>End</span>
                <input v-model="eventForm.end" type="time" :disabled="eventFormReadOnly" />
              </label>
            </div>

            <div class="new-event-location-wrap">
              <label class="new-event-field">
                <span>Location</span>
                <input
                  v-model="eventForm.location"
                  type="text"
                  placeholder="Add location"
                  :disabled="eventFormReadOnly"
                />
              </label>
              <label class="new-event-field">
                <span>Calendar</span>
                <select
                  v-model="eventForm.calendar"
                  aria-label="Event calendar"
                  :disabled="eventFormReadOnly"
                >
                  <option
                    v-for="calendar in eventCalendarOptions"
                    :key="calendar.id"
                    :value="calendar.id"
                  >
                    {{ calendar.name }}
                  </option>
                </select>
              </label>
            </div>

            <p
              v-if="googleTarget && !eventFormReadOnly && !editingGoogleEvent"
              class="new-event-readonly-note"
            >
              Repeats for Google Calendar events are set in Google Calendar.
            </p>

            <div v-if="!eventFormReadOnly && !googleTarget" class="new-event-location-wrap">
              <label class="new-event-field">
                <span>Repeats</span>
                <select v-model="eventForm.repeat" aria-label="Event repeats">
                  <option value="none">Does not repeat</option>
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                  <option value="yearly">Yearly</option>
                </select>
              </label>
              <label v-if="eventForm.repeat !== 'none'" class="new-event-field">
                <span>Ends</span>
                <input
                  v-model="eventForm.repeatUntil"
                  type="date"
                  aria-label="Repeat ends"
                  :min="eventForm.date"
                />
              </label>
            </div>

            <div
              v-if="eventForm.repeat === 'weekly' && !googleTarget"
              class="new-event-repeat-days"
              role="group"
              aria-label="Repeat on days"
            >
              <button
                v-for="day in WEEKDAY_OPTIONS"
                :key="day.code"
                type="button"
                class="new-event-repeat-day"
                :class="{ 'is-selected': eventForm.repeatDays.includes(day.code) }"
                :aria-pressed="eventForm.repeatDays.includes(day.code)"
                @click="toggleRepeatDay(day.code)"
              >
                {{ day.label }}
              </button>
            </div>

            <footer v-if="eventFormReadOnly" class="new-event-dialog-actions">
              <div class="new-event-dialog-actions-right">
                <button type="button" class="new-event-cancel" @click="dismissEventDialog">
                  Close
                </button>
              </div>
            </footer>
            <footer v-else class="new-event-dialog-actions">
              <button
                v-if="editingEventId"
                type="button"
                class="new-event-delete"
                :disabled="eventSaving"
                @click="deleteEvent"
              >
                {{ eventForm.repeat !== 'none' ? 'Delete series' : 'Delete' }}
              </button>
              <div class="new-event-dialog-actions-right">
                <button type="button" class="new-event-cancel" @click="dismissEventDialog">
                  Cancel
                </button>
                <button
                  type="button"
                  class="new-event-create"
                  :disabled="!eventForm.title.trim() || eventSaving"
                  @click="saveEvent"
                >
                  {{ editingEventId ? 'Save Event' : 'Create Event' }}
                </button>
              </div>
            </footer>
          </template>
        </section>
      </div>
    </Transition>
  </section>
</template>

<style scoped>
.calendar-view {
  /* Local stacking inside the calendar grid: events, a drag preview over
     them, then the current-time line over both. */
  --z-cal-event: 1;
  --z-cal-drag: 2;
  --z-cal-now: 3;

  --calendar-canvas: var(--bg-card);
  --calendar-surface: var(--bg-dialog);
  --calendar-ink: var(--text-primary);
  --calendar-muted: var(--text-secondary);
  --calendar-label: var(--text-secondary);
  --calendar-muted-date: color-mix(in srgb, var(--text-secondary) 60%, transparent);
  --calendar-line: var(--border-color);
  --calendar-soft: var(--bg-hover);
  --calendar-mint: var(--bg-input);
  --calendar-mint-strong: var(--text-blue);
  --calendar-coral: #e5484d;
  --calendar-coral-soft: rgba(229, 72, 77, 0.1);
  --calendar-event-line: var(--border-color);
  --calendar-event-surface: var(--bg-input);
  --calendar-event-ink: var(--text-primary);
  --calendar-conflict-line: #e5484d;
  --calendar-conflict-surface: rgba(229, 72, 77, 0.1);
  --calendar-accepted-line: #4cb782;
  --calendar-accepted-surface: rgba(76, 183, 130, 0.12);
  --calendar-accepted-ink: #1d7f56;
  --calendar-suggested: var(--text-purple);
  --calendar-input: var(--bg-input);
  --calendar-overlay: rgba(0, 0, 0, 0.35);
  --calendar-emphasis: var(--text-blue);
  --calendar-on-emphasis: #ffffff;
  --calendar-time-line: #e5484d;
  --calendar-disabled: var(--border-color);
  --calendar-disabled-ink: var(--text-secondary);
  --calendar-card-shadow: var(--shadow-sm);
  --calendar-dialog-shadow: var(--shadow-lg);
  flex: 1;
  display: flex;
  min-height: 0;
  overflow: hidden;
  background: var(--calendar-canvas);
  color: var(--calendar-ink);
}

[data-theme='dark'] .calendar-view {
  --calendar-coral: #eb6e6e;
  --calendar-coral-soft: rgba(235, 110, 110, 0.16);
  --calendar-conflict-line: #eb6e6e;
  --calendar-conflict-surface: rgba(235, 110, 110, 0.16);
  --calendar-accepted-line: #62d29c;
  --calendar-accepted-surface: rgba(98, 210, 156, 0.16);
  --calendar-accepted-ink: #62d29c;
  --calendar-time-line: #eb6e6e;
  --calendar-overlay: rgba(0, 0, 0, 0.68);
  color-scheme: dark;
}

.calendar-sidebar.left-sidebar {
  width: var(--sidebar-width, 230px);
  padding: 12px;
  gap: 10px;
  overflow-y: auto;
  background: var(--calendar-canvas);
  border-color: var(--calendar-line);
  color: var(--calendar-ink);
}

.calendar-sidebar-section {
  min-width: 0;
}

.calendar-sidebar-label {
  display: flex;
  align-items: center;
  padding-top: 12px;
  color: var(--calendar-muted);
}

.calendar-list-item.nav-item {
  width: 100%;
  border: 0;
  background: transparent;
  color: var(--calendar-ink);
  cursor: pointer;
  font-family: var(--font-stack);
  text-align: left;
}

.calendar-list-item.nav-item:hover,
.calendar-list-item.nav-item:focus-visible {
  background: var(--calendar-soft);
  outline: none;
}

.calendar-list-item.muted {
  color: var(--calendar-muted);
}

.calendar-color {
  width: 15px;
  height: 15px;
  border: 2px solid var(--calendar-list-color);
  border-radius: 5px;
  background: var(--calendar-list-color);
  color: #fff;
  display: grid;
  place-items: center;
  flex: 0 0 auto;
}

.calendar-list-item.muted .calendar-color {
  background: transparent;
}

.calendar-color svg {
  width: 11px;
  height: 11px;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 2;
}

.calendar-list-row {
  min-width: 0;
}

.calendar-manage-link {
  margin-top: auto;
  color: var(--calendar-muted);
  text-decoration: none;
}

.calendar-manage-link:hover,
.calendar-manage-link:focus-visible {
  background: var(--calendar-soft);
  color: var(--calendar-ink);
  outline: none;
}

.calendar-manage-link .material-symbols-outlined {
  font-size: 19px;
}

/* The scrolling calendar with the Someday row held under it. */
.calendar-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.calendar-content {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  background: var(--calendar-canvas);
}

.someday-strip {
  flex: 0 0 auto;
  min-height: 52px;
  padding: 0 32px;
  display: flex;
  align-items: center;
  gap: 12px;
  border-top: 1px solid var(--calendar-line);
  background: var(--calendar-surface);
}

.someday-label {
  flex: 0 0 auto;
  color: var(--calendar-label);
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

/* One row however many tasks there are: it scrolls sideways rather than
   growing up over the calendar. */
.someday-list {
  min-width: 0;
  margin: 0;
  padding: 8px 0;
  display: flex;
  gap: 8px;
  list-style: none;
  overflow-x: auto;
  scrollbar-width: thin;
}

.someday-task {
  flex: 0 0 auto;
  max-width: 320px;
  height: 34px;
  padding: 0 14px 0 8px;
  display: flex;
  align-items: center;
  gap: 8px;
  border-radius: 17px;
  background: var(--calendar-soft);
}

.someday-check {
  flex: 0 0 auto;
  width: 18px;
  height: 18px;
  padding: 0;
  display: grid;
  place-items: center;
  border: 1.5px solid var(--calendar-muted-date);
  border-radius: 50%;
  background: var(--calendar-surface);
  color: var(--calendar-ink);
  cursor: pointer;
}

.someday-check:hover,
.someday-check:focus-visible {
  border-color: var(--calendar-emphasis);
  outline: none;
}

.someday-check svg {
  width: 12px;
  height: 12px;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 2.4;
}

.someday-title {
  min-width: 0;
  padding: 0;
  border: 0;
  background: none;
  color: var(--calendar-ink);
  font: inherit;
  font-size: 14px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.someday-title:hover,
.someday-title:focus-visible {
  text-decoration: underline;
  outline: none;
}

.someday-task.done .someday-title {
  color: var(--calendar-muted);
  text-decoration: line-through;
}

.calendar-page {
  width: 100%;
  min-width: 0;
  padding: 24px 32px 48px;
}

.calendar-page-header {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 18px;
}

.calendar-eyebrow {
  color: var(--calendar-label);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.16em;
  line-height: 1;
  text-transform: uppercase;
}

.calendar-toolbar {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
}

.calendar-date-controls,
.calendar-navigation,
.calendar-header-actions,
.calendar-view-tabs,
.new-event-button,
.new-event-dialog-header,
.new-event-dialog-actions {
  display: flex;
  align-items: center;
}

.calendar-date-controls {
  min-width: 0;
  gap: 16px;
}

.calendar-date-controls h1 {
  margin: 0;
  color: var(--calendar-ink);
  font-size: clamp(24px, 2.4vw, 32px);
  font-weight: 600;
  letter-spacing: -0.045em;
  line-height: 1.05;
  white-space: nowrap;
}

.calendar-navigation {
  gap: 8px;
  flex: 0 0 auto;
}

.calendar-navigation button {
  width: 38px;
  height: 38px;
  border: 1px solid var(--calendar-line);
  border-radius: 50%;
  background: transparent;
  color: var(--calendar-muted);
  cursor: pointer;
  display: grid;
  place-items: center;
  transition:
    background-color var(--transition-fast),
    color var(--transition-fast),
    transform var(--transition-fast);
}

.calendar-navigation button:hover,
.calendar-navigation button:focus-visible {
  background: var(--calendar-soft);
  color: var(--calendar-ink);
  outline: none;
}

.calendar-navigation button:active {
  transform: scale(0.96);
}

.calendar-navigation svg,
.new-event-button svg,
.new-event-close svg {
  width: 18px;
  height: 18px;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 2;
}

.calendar-navigation .today-button {
  width: auto;
  min-width: 78px;
  padding: 0 16px;
  border-radius: 999px;
  font-family: var(--font-stack);
  font-size: 14px;
  font-weight: 400;
}

.calendar-header-actions {
  gap: 14px;
  flex: 0 0 auto;
}

.calendar-view-tabs {
  width: 252px;
  height: 42px;
  padding: 3px;
  border-radius: 999px;
  background: var(--calendar-soft);
}

.calendar-view-tabs button {
  flex: 1;
  align-self: stretch;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--calendar-muted);
  cursor: pointer;
  font-family: var(--font-stack);
  font-size: 14px;
  font-weight: 600;
  text-transform: capitalize;
  transition:
    background-color var(--transition-fast),
    box-shadow var(--transition-fast),
    color var(--transition-fast);
}

.calendar-view-tabs button:hover,
.calendar-view-tabs button:focus-visible {
  color: var(--calendar-ink);
  outline: none;
}

.calendar-view-tabs button.active {
  background: var(--calendar-surface);
  box-shadow: var(--calendar-card-shadow);
  color: var(--calendar-ink);
}

.new-event-button {
  justify-content: center;
  gap: 8px;
  min-width: 142px;
  height: 42px;
  padding: 0 18px;
  border: 1px solid var(--calendar-emphasis);
  border-radius: 12px;
  background: var(--calendar-emphasis);
  color: var(--calendar-on-emphasis);
  cursor: pointer;
  font-family: var(--font-stack);
  font-size: 14px;
  font-weight: 500;
  transition:
    filter var(--transition-fast),
    transform var(--transition-fast);
}

.new-event-button:hover,
.new-event-button:focus-visible {
  filter: brightness(1.15);
  outline: none;
}

.new-event-button:active {
  transform: scale(0.98);
}

.calendar-insights {
  margin-top: 28px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.calendar-page-header:not(.is-month) + .calendar-insights {
  margin-top: 32px;
}

.calendar-insight-card {
  min-height: 168px;
  padding: 24px;
  border: 1px solid var(--calendar-line);
  border-radius: 16px;
  background: var(--calendar-surface);
  box-shadow: var(--calendar-card-shadow);
  display: flex;
  align-items: flex-start;
  gap: 16px;
}

.insight-icon {
  width: 44px;
  height: 44px;
  border-radius: 13px;
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  font-size: 22px;
}

.conflict-icon {
  background: var(--calendar-coral-soft);
  color: var(--calendar-coral);
}

.auto-icon {
  background: var(--calendar-soft);
  color: var(--calendar-event-ink);
}

.insight-copy {
  min-width: 0;
}

.insight-copy h2 {
  margin: 2px 0 6px;
  color: var(--calendar-ink);
  font-size: 16px;
  font-weight: 600;
  line-height: 1.2;
}

.insight-copy p {
  margin: 0;
  color: var(--calendar-muted);
  font-size: 14px;
  line-height: 1.48;
}

.primary-small-button,
.secondary-small-button {
  min-height: 34px;
  margin-top: 16px;
  padding: 0 16px;
  border-radius: 999px;
  cursor: pointer;
  font-family: var(--font-stack);
  font-size: 13px;
  font-weight: 600;
}

.secondary-small-button {
  margin-left: 8px;
  border: 1px solid var(--calendar-line);
  background: transparent;
  color: var(--calendar-ink);
}

.secondary-small-button:hover,
.secondary-small-button:focus-visible {
  background: var(--calendar-soft);
  outline: 2px solid color-mix(in srgb, var(--calendar-mint-strong) 32%, transparent);
  outline-offset: 2px;
}

.primary-small-button {
  border: 1px solid var(--calendar-emphasis);
  background: var(--calendar-emphasis);
  color: var(--calendar-on-emphasis);
}

.primary-small-button:hover,
.primary-small-button:focus-visible {
  filter: brightness(1.12);
  outline: 2px solid color-mix(in srgb, var(--calendar-mint-strong) 32%, transparent);
  outline-offset: 2px;
}

.auto-scheduled-card {
  grid-column: 1 / -1;
  min-height: 104px;
  align-items: center;
}

.calendar-surface {
  margin-top: 28px;
  border: 1px solid var(--calendar-line);
  border-radius: 16px;
  background: var(--calendar-surface);
  box-shadow: var(--calendar-card-shadow);
  overflow: hidden;
}

/* The day card takes the height left under the header, down to the foot of
   the page; with more above it than the page can hold, the page scrolls. */
.calendar-content:has(.day-calendar) {
  display: flex;
  flex-direction: column;
}

.calendar-page:has(> .day-calendar) {
  flex: 1 0 auto;
  padding-bottom: 24px;
  display: flex;
  flex-direction: column;
}

.day-calendar {
  flex: 1 0 auto;
  display: flex;
  flex-direction: column;
}

.day-calendar > h2 {
  flex: 0 0 auto;
  height: 76px;
  margin: 0;
  padding: 26px 36px;
  border-bottom: 1px solid var(--calendar-line);
  color: var(--calendar-ink);
  font-size: 18px;
  font-weight: 600;
}

/* Day view reads left to right: the hours run along the top and each event
   is a column as wide as it is long, with its label turned to run up it. The
   strip holds the whole day, wider than its frame, and is swiped or scrolled
   sideways through the hours; an hour never gets narrower than a label. */
.day-timeline {
  --day-strip-width: max(calc(100% * var(--day-zoom)), 1440px);
  flex: 1 0 auto;
  padding: 0 36px 28px;
  display: flex;
  flex-direction: column;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  scrollbar-width: thin;
}

.day-hour-axis {
  position: relative;
  flex: 0 0 auto;
  width: var(--day-strip-width);
  height: 44px;
}

.day-hour-label {
  position: absolute;
  bottom: 10px;
  transform: translateX(-50%);
  color: var(--calendar-label);
  font-family: var(--font-mono);
  font-size: 12px;
  white-space: nowrap;
}

.day-event-lane {
  position: relative;
  flex: 1 0 auto;
  width: var(--day-strip-width);
  min-height: 340px;
  cursor: crosshair;
}

.day-hour-line {
  position: absolute;
  top: 0;
  bottom: 0;
  border-left: 1px solid var(--calendar-line);
  pointer-events: none;
}

/* How long a break between two events is, in the foot of the lane where the
   break falls. It is a caption on the lane, so clicks and drags pass through. */
.day-gap {
  position: absolute;
  bottom: 0;
  padding: 0 0 8px 8px;
  overflow: hidden;
  color: var(--calendar-muted-date);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  pointer-events: none;
}

.calendar-event {
  /* --event-color is set per-event from its owning calendar's color (see
     eventColorVars in the script) so entries match the sidebar's calendar
     list; status tones below override it for conflict/accepted/suggested. */
  border: 1px solid var(--event-color, var(--calendar-event-line));
  border-radius: 10px;
  background: color-mix(
    in srgb,
    var(--event-color, var(--calendar-event-surface)) 16%,
    var(--calendar-surface)
  );
  color: var(--event-color, var(--calendar-ink));
  overflow: hidden;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition: filter var(--transition-fast);
}

.calendar-event:hover,
.calendar-event:focus-visible {
  filter: brightness(0.97);
  outline: none;
}

[data-theme='dark'] .calendar-event:hover,
[data-theme='dark'] .calendar-event:focus-visible {
  filter: brightness(1.15);
}

.calendar-event strong {
  display: block;
  min-width: 0;
  overflow: hidden;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.day-event {
  position: absolute;
  min-width: 22px;
  padding: 10px 2px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  container-type: inline-size;
}

/* Vertical text reads top to bottom; the half turn makes it read upwards,
   with the time to the left of the title. */
.day-event-label {
  max-height: 100%;
  writing-mode: vertical-rl;
  transform: rotate(180deg);
  text-align: center;
}

.day-event-time {
  display: block;
  margin-left: 3px;
  overflow: hidden;
  font-family: var(--font-mono);
  font-size: 11px;
  opacity: 0.8;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.day-event-title {
  display: flex;
  align-items: center;
  justify-content: center;
}

.day-event-title strong {
  min-height: 0;
}

/* A column too narrow for two lines keeps its title. */
@container (max-width: 34px) {
  .day-event-time {
    display: none;
  }
}

.day-event.drag-preview {
  top: 0;
  bottom: 0;
  min-width: 6px;
}

/* An event being carried along the lane: the chip it left is dimmed, and the
   slot it would take keeps the event's own colour. */
.day-event.moving {
  opacity: 0.45;
}

.day-event.move-preview {
  border-color: var(--event-color, var(--calendar-emphasis));
  background: color-mix(
    in srgb,
    var(--event-color, var(--calendar-emphasis)) 22%,
    var(--calendar-surface)
  );
}

.all-day-row {
  border-bottom: 1px solid var(--calendar-line);
}

.day-calendar .all-day-row {
  flex: 0 0 auto;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 10px 36px;
}

.day-calendar .all-day-event {
  max-width: 100%;
}

.week-all-day-row {
  display: grid;
  grid-template-columns: 76px repeat(7, minmax(0, 1fr));
}

.week-all-day-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 6px;
  border-right: 1px solid var(--calendar-line);
}

.week-all-day-cell:last-child {
  border-right: 0;
}

.all-day-event {
  padding: 4px 10px;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tone-dark {
  border-color: var(--calendar-emphasis);
  background: var(--calendar-emphasis);
  color: var(--calendar-on-emphasis);
}

.tone-conflict {
  border-color: var(--calendar-conflict-line);
  background: var(--calendar-conflict-surface);
  color: var(--calendar-coral);
}

.tone-accepted {
  border-color: var(--calendar-accepted-line);
  background: var(--calendar-accepted-surface);
  color: var(--calendar-accepted-ink);
}

.tone-suggested {
  border: 2px dashed var(--calendar-suggested);
  background: var(--calendar-surface);
  color: var(--calendar-mint-strong);
}

.calendar-event.drag-preview {
  z-index: var(--z-cal-drag);
  border: 2px dashed var(--calendar-emphasis);
  background: color-mix(in srgb, var(--calendar-emphasis) 14%, transparent);
  pointer-events: none;
}

.current-time-line {
  position: absolute;
  z-index: var(--z-cal-now);
  height: 2px;
  background: var(--calendar-time-line);
  pointer-events: none;
}

.current-time-line span {
  position: absolute;
  left: -7px;
  top: -6px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--calendar-time-line);
}

.day-current-time {
  top: 0;
  bottom: 0;
  width: 2px;
  height: auto;
  margin-left: -1px;
}

.day-current-time span {
  left: -6px;
  top: -7px;
}

.week-calendar {
  margin-top: 48px;
  min-width: 930px;
}

.week-day-header {
  height: 92px;
  display: grid;
  grid-template-columns: 76px repeat(7, minmax(0, 1fr));
  border-bottom: 1px solid var(--calendar-line);
}

.week-time-spacer {
  border-right: 1px solid var(--calendar-line);
}

.week-day-heading {
  border-right: 1px solid var(--calendar-line);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
}

.week-day-heading:last-child {
  border-right: 0;
}

.week-day-heading > span,
.month-weekdays span {
  color: var(--calendar-label);
  font-family: var(--font-mono);
  font-size: 12px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}

.week-day-heading strong {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  color: var(--calendar-ink);
  display: grid;
  place-items: center;
  font-size: 15px;
  font-weight: 500;
}

.week-day-heading strong.today,
.month-date.today {
  background: var(--calendar-emphasis);
  color: var(--calendar-on-emphasis);
}

.week-timeline {
  position: relative;
  display: grid;
  grid-template-columns: 76px 1fr;
}

.week-time-axis {
  position: relative;
  border-right: 1px solid var(--calendar-line);
}

.week-hour-label {
  position: absolute;
  right: 14px;
  transform: translateY(-10px);
  color: var(--calendar-label);
  font-family: var(--font-mono);
  font-size: 11px;
}

.week-grid {
  position: relative;
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
}

.week-day-column {
  border-right: 1px solid var(--calendar-line);
  cursor: crosshair;
}

.week-day-column:last-of-type {
  border-right: 0;
}

.week-hour-line {
  position: absolute;
  left: 0;
  right: 0;
  border-top: 1px solid var(--calendar-line);
  pointer-events: none;
}

.week-event {
  position: absolute;
  z-index: var(--z-cal-event);
  padding: 6px 8px;
  font-size: 13px;
}

.week-event span {
  display: block;
  margin-top: 4px;
  font-family: var(--font-mono);
  font-size: 11px;
  opacity: 0.8;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.month-calendar {
  margin-top: 28px;
  min-width: 900px;
}

.month-weekdays {
  height: 48px;
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  align-items: center;
  border-bottom: 1px solid var(--calendar-line);
  text-align: center;
}

.month-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
}

.month-day {
  position: relative;
  min-height: 132px;
  padding: 14px 10px 10px;
  border-right: 1px solid var(--calendar-line);
  border-bottom: 1px solid var(--calendar-line);
}

.month-day:nth-child(7n) {
  border-right: 0;
}

.month-day:nth-last-child(-n + 7) {
  border-bottom: 0;
}

.month-day.muted .month-date {
  color: var(--calendar-muted-date);
}

.month-date {
  padding: 0;
  border: 0;
  background: transparent;
  font-family: inherit;
  cursor: pointer;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  color: var(--calendar-ink);
  display: grid;
  place-items: center;
  font-size: 14px;
  font-weight: 500;
}

/* Extend the date button across the cell. Event buttons paint above it. */
.month-date::after {
  content: '';
  position: absolute;
  inset: 0;
}

.month-date:hover {
  text-decoration: underline;
}

.month-events {
  margin-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.month-event {
  position: relative;
  width: 100%;
  min-height: 28px;
  padding: 5px 8px;
  border: 1px solid var(--event-color, var(--calendar-event-line));
  border-radius: 8px;
  background: color-mix(
    in srgb,
    var(--event-color, var(--calendar-event-surface)) 16%,
    var(--calendar-surface)
  );
  color: var(--event-color, var(--calendar-event-ink));
  font-family: inherit;
  font-size: 12px;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  transition: filter var(--transition-fast);
}

.month-event:hover,
.month-event:focus-visible {
  filter: brightness(0.97);
  outline: none;
}

[data-theme='dark'] .month-event:hover,
[data-theme='dark'] .month-event:focus-visible {
  filter: brightness(1.15);
}

.month-event.tone-dark {
  border-color: var(--calendar-emphasis);
  background: var(--calendar-emphasis);
  color: var(--calendar-on-emphasis);
}

.month-event.tone-conflict {
  border-color: var(--calendar-conflict-line);
  background: var(--calendar-conflict-surface);
  color: var(--calendar-coral);
}

.month-event.tone-accepted {
  border-color: var(--calendar-accepted-line);
  background: var(--calendar-accepted-surface);
  color: var(--calendar-accepted-ink);
}

.new-event-overlay {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  padding: 4px;
  background: var(--calendar-overlay);
  display: flex;
  align-items: center;
  justify-content: center;
}

.new-event-dialog {
  width: min(640px, calc(100vw - 32px));
  padding: 28px;
  border-radius: 12px;
  background: var(--calendar-surface);
  box-shadow: var(--calendar-dialog-shadow);
}

.new-event-dialog-header {
  gap: 16px;
}

.new-event-ai-heading {
  flex: 1;
  min-width: 0;
}

.new-event-ai-heading h2 {
  margin: 0;
  color: var(--calendar-ink);
  font-size: 22px;
  font-weight: 600;
  line-height: 1.15;
}

.new-event-ai-heading p {
  margin: 6px 0 0;
  color: var(--calendar-muted);
  font-size: 14px;
  line-height: 1.45;
}

.new-event-ai-body {
  margin-top: 24px;
}

.new-event-ai-input {
  display: block;
  width: 100%;
  min-height: 164px;
  padding: 16px;
  resize: vertical;
  border: 1px solid var(--calendar-line);
  border-radius: 12px;
  outline: none;
  background: var(--calendar-input);
  color: var(--calendar-ink);
  font-family: var(--font-stack);
  font-size: 16px;
  line-height: 1.5;
  transition:
    border-color var(--transition-fast),
    box-shadow var(--transition-fast);
}

.new-event-ai-input::placeholder {
  color: var(--calendar-muted);
  opacity: 1;
}

.new-event-ai-input:focus {
  border-color: var(--calendar-emphasis);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--calendar-emphasis) 20%, transparent);
}

.new-event-ai-input:disabled {
  opacity: 0.65;
}

.new-event-ai-hint,
.new-event-ai-error {
  margin: 8px 2px 0;
  font-size: 12px;
  line-height: 1.45;
}

.new-event-ai-hint {
  color: var(--calendar-muted);
}

.new-event-ai-error {
  color: var(--calendar-coral);
}

.new-event-dialog-fields {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.new-event-title-input,
.new-event-description-input {
  width: 100%;
  border: none;
  border-bottom: 1px solid transparent;
  outline: none;
  background: transparent;
  padding: 0;
  font-family: var(--font-stack);
  color: var(--calendar-ink);
  transition: border-color var(--transition-fast);
}

.new-event-title-input {
  font-size: 22px;
  font-weight: 600;
  line-height: 1.15;
}

.new-event-description-input {
  font-size: 14px;
}

.new-event-title-input::placeholder,
.new-event-description-input::placeholder {
  color: var(--calendar-muted);
  opacity: 1;
}

.new-event-title-input:hover,
.new-event-title-input:focus,
.new-event-description-input:hover,
.new-event-description-input:focus {
  border-bottom-color: var(--calendar-line);
}

.new-event-close {
  width: 36px;
  height: 36px;
  margin-left: auto;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--calendar-muted);
  cursor: pointer;
  display: grid;
  place-items: center;
}

.new-event-close:hover,
.new-event-close:focus-visible {
  background: var(--calendar-soft);
  color: var(--calendar-ink);
  outline: none;
}

/* The pin sits beside the close button, which keeps the right edge. */
.new-event-pin + .new-event-close {
  margin-left: 4px;
}

.new-event-pin .material-symbols-outlined {
  font-size: 20px;
}

.new-event-pin.pinned {
  color: var(--accent);
}

.new-event-readonly-note {
  margin: 16px 0 0;
  font-size: 13px;
  color: var(--calendar-muted);
}

.new-event-google-note {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
}

.new-event-google-note a {
  color: var(--calendar-ink);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.new-event-datetime {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  margin-top: 24px;
}

.new-event-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.new-event-field span {
  color: var(--calendar-muted);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.new-event-field input,
.new-event-field select {
  height: 40px;
  padding: 0 12px;
  border: 1px solid var(--calendar-line);
  border-radius: 10px;
  outline: none;
  background: var(--calendar-input);
  color: var(--calendar-ink);
  font-family: var(--font-stack);
  font-size: 14px;
  color-scheme: light;
}

[data-theme='dark'] .new-event-field input,
[data-theme='dark'] .new-event-field select {
  color-scheme: dark;
}

.new-event-field input::placeholder {
  color: var(--calendar-muted);
  opacity: 1;
}

.new-event-field input:focus,
.new-event-field select:focus {
  border-color: var(--calendar-emphasis);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--calendar-emphasis) 20%, transparent);
}

.new-event-datetime-field {
  flex: 1;
  min-width: 0;
}

.new-event-location-wrap {
  display: grid;
  grid-template-columns: 2fr 1fr;
  gap: 12px;
  margin-top: 16px;
}

.new-event-repeat-days {
  display: flex;
  gap: 6px;
  margin-top: 12px;
}

.new-event-repeat-day {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: 1px solid var(--calendar-line);
  border-radius: 999px;
  background: var(--calendar-input);
  color: var(--calendar-ink);
  font-family: var(--font-stack);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.new-event-repeat-day.is-selected {
  border-color: var(--calendar-emphasis);
  background: var(--calendar-emphasis);
  color: var(--calendar-emphasis-ink, #fff);
}

.new-event-dialog-actions {
  margin-top: 24px;
  justify-content: flex-start;
  gap: 12px;
}

.new-event-dialog-actions-right {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-left: auto;
}

.new-event-cancel,
.new-event-create,
.new-event-advanced,
.new-event-delete {
  height: 42px;
  padding: 0 20px;
  border-radius: 999px;
  cursor: pointer;
  font-family: var(--font-stack);
  font-size: 14px;
  font-weight: 500;
}

.new-event-cancel {
  border: 1px solid var(--calendar-line);
  background: var(--calendar-surface);
  color: var(--calendar-muted);
}

.new-event-advanced {
  border: 1px solid transparent;
  background: transparent;
  color: var(--calendar-emphasis);
}

.new-event-advanced:hover,
.new-event-advanced:focus-visible {
  background: var(--calendar-soft);
  outline: none;
}

.new-event-create {
  min-width: 150px;
  border: 1px solid var(--calendar-emphasis);
  background: var(--calendar-emphasis);
  color: var(--calendar-on-emphasis);
}

.new-event-create:disabled {
  border-color: var(--calendar-disabled);
  background: var(--calendar-disabled);
  color: var(--calendar-disabled-ink);
  cursor: not-allowed;
}

.new-event-delete {
  border: 1px solid transparent;
  background: transparent;
  color: #e5484d;
}

.new-event-delete:hover,
.new-event-delete:focus-visible {
  background: rgba(229, 72, 77, 0.08);
  outline: none;
}

.calendar-modal-enter-active,
.calendar-modal-leave-active {
  transition: opacity 180ms ease;
}

.calendar-modal-enter-active .new-event-dialog,
.calendar-modal-leave-active .new-event-dialog {
  transition: transform 180ms ease;
}

.calendar-modal-enter-from,
.calendar-modal-leave-to {
  opacity: 0;
}

.calendar-modal-enter-from .new-event-dialog,
.calendar-modal-leave-to .new-event-dialog {
  transform: translateY(-8px) scale(0.985);
}

@media (max-width: 1120px) {
  .calendar-sidebar.left-sidebar {
    width: 220px;
  }

  .calendar-toolbar,
  .calendar-date-controls {
    align-items: flex-start;
    flex-direction: column;
  }

  .calendar-header-actions {
    width: 100%;
    justify-content: space-between;
  }

  .calendar-page-header.is-month .calendar-header-actions {
    flex-wrap: wrap;
  }

  .calendar-insight-card {
    padding: 32px;
  }
}

@media (max-width: 760px) {
  .calendar-view {
    flex-direction: column;
  }

  .calendar-sidebar.left-sidebar {
    width: 100%;
    min-height: 72px;
    padding: 10px 12px;
    border-right: 0;
    border-bottom: 1px solid var(--calendar-line);
    flex-direction: row;
    align-items: center;
    gap: 10px;
    overflow-x: auto;
    overflow-y: hidden;
  }

  .calendar-sidebar-create.compose-btn {
    min-width: 124px;
    flex: 0 0 auto;
  }

  .calendar-sidebar-section,
  .calendar-list {
    display: flex;
    align-items: center;
    flex-direction: row;
    gap: 4px;
  }

  .calendar-sidebar-label {
    display: none;
  }

  .calendar-list-item.nav-item {
    width: auto;
    min-width: max-content;
    padding-inline: 10px;
  }

  .calendar-page {
    padding: 24px 16px 48px;
  }

  .calendar-page-header {
    gap: 20px;
  }

  .calendar-date-controls h1 {
    font-size: 28px;
    white-space: normal;
  }

  .calendar-navigation button {
    width: 40px;
    height: 40px;
  }

  .calendar-navigation .today-button {
    min-width: 82px;
    padding-inline: 16px;
    font-size: 14px;
  }

  .calendar-header-actions {
    align-items: stretch;
    flex-direction: column;
  }

  .calendar-view-tabs {
    width: 100%;
    height: 44px;
  }

  .calendar-view-tabs button {
    font-size: 14px;
  }

  .new-event-button,
  .month-new-event-button {
    width: 100%;
    min-width: 0;
    height: 44px;
    border-radius: 12px;
    font-size: 14px;
  }

  .calendar-insights {
    margin-top: 32px;
    grid-template-columns: 1fr;
    gap: 16px;
  }

  .calendar-page-header:not(.is-month) + .calendar-insights {
    margin-top: 32px;
  }

  .calendar-insight-card,
  .auto-scheduled-card {
    grid-column: auto;
    min-height: 0;
    padding: 24px;
    border-radius: 20px;
  }

  .insight-icon {
    width: 44px;
    height: 44px;
    border-radius: 13px;
    font-size: 22px;
  }

  .insight-copy h2 {
    font-size: 16px;
  }

  .insight-copy p {
    font-size: 14px;
  }

  .calendar-surface {
    margin-top: 32px;
    border-radius: 20px;
  }

  .calendar-content:has(.week-calendar),
  .calendar-content:has(.month-calendar) {
    overflow-x: auto;
  }

  .day-calendar > h2 {
    height: 96px;
    padding: 30px 36px;
    font-size: 26px;
  }

  .week-calendar {
    margin-top: 44px;
  }

  .new-event-overlay {
    padding: 16px;
  }

  .new-event-dialog {
    width: 100%;
    padding: 28px 22px 24px;
    border-radius: 28px;
  }

  .new-event-dialog-header {
    gap: 14px;
  }

  .new-event-title-input {
    font-size: 26px;
  }

  .new-event-description-input {
    font-size: 16px;
  }

  .new-event-dialog-actions {
    margin-top: 28px;
    align-items: stretch;
    flex-direction: column-reverse;
    gap: 10px;
  }

  .new-event-dialog-actions-right {
    flex-direction: column-reverse;
    align-items: stretch;
    width: 100%;
    margin-left: 0;
  }

  .new-event-cancel,
  .new-event-create,
  .new-event-advanced,
  .new-event-delete {
    width: 100%;
    min-width: 0;
    height: 56px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .calendar-navigation button,
  .calendar-view-tabs button,
  .new-event-button,
  .calendar-modal-enter-active,
  .calendar-modal-leave-active,
  .calendar-modal-enter-active .new-event-dialog,
  .calendar-modal-leave-active .new-event-dialog {
    transition-duration: 0s;
  }
}

/* Tasks on the calendar: same tint pipeline as events (their pseudo-calendar
   colour flows in through --event-color) but a dashed outline and a checkbox
   glyph so a to-do is never mistaken for a meeting. */
.task-event {
  border-style: dashed;
}

/* A task completed on its day stays put, ticked, faded and struck through.
   The glyph is an inline block so the line runs through the title alone. */
.task-event.task-done {
  opacity: 0.7;
}

.all-day-event.task-done,
.month-event.task-done,
.day-event.task-done strong,
.week-event.task-done strong {
  text-decoration: line-through;
}

.task-event-icon {
  display: inline-block;
  font-size: 15px;
  vertical-align: -3px;
  margin-right: 4px;
}

.task-event-check {
  cursor: pointer;
  border-radius: 3px;
}

.task-event-check:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 1px;
}

.day-event.task-event .task-event-icon {
  margin: 0 0 4px;
}

.week-event.task-event .task-event-icon {
  float: left;
  margin-top: 1px;
}
</style>
