<script setup>
import { dateKey } from '../utils/calendarDates'
import { bufferValues, timelineSegments } from '../features/calendar/travelTime'
import {
  addDays,
  formatLongDate,
  formatMonth,
  formatShortMonthDay,
  formatWeekdayShort,
  startOfWeek,
} from '../utils/calendarTime'
import { computed, nextTick, onMounted, onUnmounted, provide, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useInboxStore } from '../stores/inbox'
import { useAppBusStore } from '../stores/appBus'
import { useToastStore } from '../stores/toasts'
import {
  CONFLICT_WINDOW_DAYS,
  paddedEventWindow,
  requiredEventRange,
  useCalendarStore,
} from '../stores/calendar'
import {
  calendarOwnerSession,
  calendarSession,
  isCalendarSessionCurrent,
  useCalendars,
} from '../composables/useCalendars'
import { useCalendarDrag } from '../composables/useCalendarDrag'
import { EVENT_EDITOR, useCalendarEventEditor } from '../composables/useCalendarEventEditor'
import { useCalendarTasks } from '../composables/useCalendarTasks'
import CommitmentRow from '../components/CommitmentRow.vue'
import { useDatedCommitments } from '../composables/useDatedCommitments'
import CalendarDayGrid from '../components/CalendarDayGrid.vue'
import CalendarEventDialog from '../components/CalendarEventDialog.vue'
import CalendarInsights from '../components/CalendarInsights.vue'
import CalendarMonthGrid from '../components/CalendarMonthGrid.vue'
import CalendarSidebar from '../components/CalendarSidebar.vue'
import CalendarSomedayRow from '../components/CalendarSomedayRow.vue'
import CalendarWeekGrid from '../components/CalendarWeekGrid.vue'
import SidebarResizer from '../components/SidebarResizer.vue'
import TaskDetailPanel from '../components/TaskDetailPanel.vue'
import {
  conflictKey,
  loadDismissedConflicts,
  saveDismissedConflicts,
} from '../features/calendar/dismissedConflicts'
import {
  TASKS_CALENDAR_COLOR,
  TASKS_CALENDAR_ID,
  TASKS_CALENDAR_NAME,
} from '../features/calendar/taskCalendarItems'
import { useProjectsStore } from '../stores/projects'
import { useTaskItemsStore } from '../stores/taskItems'

// Cookie Calendar. The events and their requests are the calendar store's;
// tasks on the calendar, the event dialog and the pointer on the grids each
// have a composable; the grids, sidebar, insights and Someday row are
// components. What is left here is what the view shows: the date, the
// period, which calendars, and the clock.

const store = useInboxStore()
const appBus = useAppBusStore()
const toasts = useToastStore()
const calendar = useCalendarStore()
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
  (message, kind) => toasts.notify(message, kind),
)

// Leaving before the first load settles must not take a pending new-event
// request with it: consuming it here would drop it with this unmounted view.
let unmounted = false
const isUnmounted = () => unmounted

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

const visibleCalendars = ref(new Set())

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

const calendarColorById = computed(
  () =>
    new Map([
      ...calendars.value.map((item) => [item.id, item.color]),
      [TASKS_CALENDAR_ID, TASKS_CALENDAR_COLOR],
    ]),
)

async function loadVisibleCalendars() {
  await loadCalendars()
  visibleCalendars.value = new Set([...calendars.value.map((item) => item.id), TASKS_CALENDAR_ID])
}

// The calendar a new event starts in: the one chosen in Settings when it is
// still somewhere an event can be filed, else Personal, else the first
// writable calendar.
function defaultCalendarId() {
  const chosen = preferredCalendarId.value
  if (chosen && writableCalendars.value.some((item) => item.id === chosen)) return chosen
  return (
    writableCalendars.value.find((item) => item.name === 'Personal')?.id ??
    writableCalendars.value[0]?.id
  )
}

const {
  calendarTasks,
  somedayTasks,
  loadCalendarTasks,
  loadSomedayTasks,
  toggleSomedayTask,
  toggleCalendarTask,
  scheduleSomedayTask,
  moveTask,
  resetTasks,
} = useCalendarTasks(isUnmounted)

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

// Loads the padded window around what the view needs, tasks with it.
async function loadEvents() {
  const window = paddedEventWindow(requiredEventRange(selectedDate.value, referenceDate.value))
  void loadCalendarTasks(window.from, window.to)
  // Navigation during the request may have moved past the window it asked
  // for (the watcher only compares against the previous window).
  if ((await calendar.loadEvents(window)) && !unmounted) ensureEventRange()
}

// Nothing loaded yet (first load failed or is still in flight) always
// refetches; the seq guard in the store drops any superseded response.
function ensureEventRange() {
  if (!calendar.coversRange(requiredEventRange(selectedDate.value, referenceDate.value))) {
    loadEvents()
  }
}

watch([selectedDate, referenceDate], ensureEventRange)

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
  if (Date.now() - calendar.eventsLoadedAt >= maxAgeMs) loadEvents()
}
function onVisibilityChange() {
  refreshStaleGoogleEvents(EVENTS_STALE_AFTER_MS)
}
function onMinuteTick() {
  now.value = new Date()
  refreshStaleGoogleEvents(calendar.lastGoogleError ? EVENTS_STALE_AFTER_MS : GOOGLE_REFRESH_MS)
}

const { calendarCommitments, refresh: refreshCommitments, removeLinked } = useDatedCommitments()
const visibleEvents = computed(() =>
  [...calendar.events, ...calendarTasks.value, ...calendarCommitments.value].filter((event) =>
    visibleCalendars.value.has(event.calendar),
  ),
)
// All-day events (e.g. holidays synced from a subscribed calendar) render in
// a compact banner rather than being positioned by start time/duration in
// the hourly grid — that's what previously made one stretch across the
// entire visible timeline.
// What the day, week and month grids draw: an event running past midnight
// appears on each day it covers. Conflicts and counts read whole events.
const visibleEventSegments = computed(() => visibleEvents.value.flatMap(timelineSegments))
// Month lists each appointment just once, with a travel indicator.
const monthEvents = computed(() => visibleEventSegments.value.filter((event) => !event.bufferFor))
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
  const { prepMinutes, travelBeforeMinutes, travelAfterMinutes } = bufferValues(event)
  return {
    start: new Date(start.getTime() - (prepMinutes + travelBeforeMinutes) * 60_000),
    end: new Date(start.getTime() + (Number(event.duration) + travelAfterMinutes) * 60_000),
  }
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
    .map((event) => ({ event, ...eventInterval(event) }))
    .filter(({ start, end }) => end > windowStart && start < windowEnd)
    .sort((a, b) => a.start - b.start)

  for (let i = 0; i < candidates.length; i += 1) {
    for (let j = i + 1; j < candidates.length; j += 1) {
      const earlier = candidates[i]
      const later = candidates[j]
      // Sorted by start, so once a candidate starts at/after this one's end,
      // every later candidate does too — the no-conflict common case is
      // linear instead of scanning all pairs.
      if (later.start >= earlier.end) break
      if (later.start < windowStart) continue
      const key = conflictKey(earlier.event, later.event)
      if (earlier.start < later.end && !dismissedConflicts.value.has(key)) {
        const overlapMs = Math.min(earlier.end, later.end) - Math.max(earlier.start, later.start)
        return {
          key,
          earlierTitle: earlier.event.title,
          laterTitle: later.event.title,
          overlapMinutes: Math.round(overlapMs / 60_000),
          dayLabel: formatWeekdayShort(later.start),
          date: new Date(later.start.getFullYear(), later.start.getMonth(), later.start.getDate()),
          startMinutes: later.start.getHours() * 60 + later.start.getMinutes(),
        }
      }
    }
  }
  return null
})

const dayGrid = ref(null)

// The conflict card stays until the overlap itself is gone (an event moved,
// shortened or deleted) or the user dismisses it. Show takes the user to the
// day where the two events collide.
function showConflict() {
  if (!detectedConflict.value) return
  const { date, startMinutes } = detectedConflict.value
  showDay(new Date(date))
  void nextTick(() => dayGrid.value?.revealDayTime(startMinutes))
}

// Hides this overlap for good; the card moves on to the next one, if any.
function dismissConflict() {
  if (!detectedConflict.value) return
  const dismissed = new Set(dismissedConflicts.value)
  dismissed.add(detectedConflict.value.key)
  dismissedConflicts.value = dismissed
  saveDismissedConflicts(dismissed)
}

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

const eventsForDay = computed(() =>
  timedVisibleEvents.value.filter((event) => event.date === dateKey(selectedDate.value)),
)
const allDayEventsForDay = computed(() =>
  allDayVisibleEvents.value.filter((event) => event.date === dateKey(selectedDate.value)),
)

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

// Wait for both events and calendar permissions before opening a deep link.
const calendarReady = ref(false)

const editor = useCalendarEventEditor({
  router,
  selectedDate,
  viewMode,
  visibleCalendars,
  calendarReady,
  calendars,
  writableCalendars,
  defaultCalendarId,
  linkedEventDate,
  loadEvents,
  openTask,
  isUnmounted,
})
provide(EVENT_EDITOR, editor)
const { openNewEvent, editEvent: editCalendarEvent, closeNewEvent, consumeNewEventRequest } = editor
const promiseDialog = ref(null)
const promiseId = ref(null)
const selectedPromise = computed(
  () => calendarCommitments.value.find((event) => event.id === promiseId.value)?.commitment,
)
watch(
  selectedPromise,
  (item) => {
    if (item && !promiseDialog.value.open) promiseDialog.value.showModal()
    else if (!item && promiseDialog.value.open) promiseDialog.value.close()
  },
  { flush: 'post' },
)

function editEvent(event) {
  if (event.kind !== 'commitment') return editCalendarEvent(event.bufferFor ?? event)
  promiseId.value = event.id
}

// Palette navigation for this view. Immediate so a request raised just
// before the view mounted is honoured on arrival.
watch(
  () => appBus.calendarActionRequest,
  (request) => {
    if (!request) return
    appBus.calendarActionRequest = null
    const { action } = request
    if (action === 'today') goToday()
    else if (action === 'previous') navigate(-1)
    else if (action === 'next') navigate(1)
    else if (action.startsWith('view:')) setView(action.slice('view:'.length))
  },
  { immediate: true },
)

// An event or task dragged along the day lane to `start`: a task through the
// Tasks store, an event through the calendar store. Each sits at its new
// time at once and goes back if the save fails.
async function moveEvent(event, start) {
  if (event.kind === 'task') return moveTask(event, start)
  const session = calendarSession()
  try {
    await calendar.moveEvent(event, start)
  } catch (error) {
    if (unmounted || !isCalendarSessionCurrent(session)) return
    console.error('Failed to move a calendar event:', error)
    toasts.notify('Failed to move the event.', 'error')
  }
}

const drag = useCalendarDrag({
  selectedDate,
  weekDays,
  canWrite: (calendarId) => writableCalendars.value.some(({ id }) => id === calendarId),
  openNewEvent,
  moveEvent,
  scheduleSomedayTask,
})
const { surface, moveDraft, dayPreview, weekPreview, beginSomedayDrag, endSomedayDrag } = drag

function openDayEvent(event) {
  if (drag.isMoveClick()) return
  editEvent(event)
}

watch(calendarOwnerSession, () => {
  calendar.reset()
  resetTasks()
  closeNewEvent()
  openTaskId.value = ''
  if (!unmounted) {
    void loadSomedayTasks()
    void Promise.all([loadVisibleCalendars(), loadEvents()])
  }
})

onMounted(async () => {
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
  clearInterval(nowTimer)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  // Drops whatever event request is still in flight for this view.
  calendar.reset()
})
</script>

<template>
  <section ref="calendarRoot" class="calendar-view" aria-label="Calendar">
    <CalendarSidebar
      :sections="calendarSections"
      :visible="visibleCalendars"
      @new-event="openNewEvent()"
      @toggle="toggleCalendar"
    />
    <SidebarResizer />

    <div class="calendar-main">
      <div class="calendar-content">
        <div class="calendar-page">
          <header class="calendar-page-header" :class="{ 'is-month': viewMode === 'month' }">
            <div class="calendar-toolbar">
              <div class="calendar-date-controls">
                <h1 class="page-title">{{ headerTitle }}</h1>
                <div class="calendar-navigation" aria-label="Calendar navigation">
                  <button
                    type="button"
                    class="btn btn-secondary btn-icon"
                    aria-label="Previous period"
                    @click="navigate(-1)"
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="m14.5 5-7 7 7 7" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    class="btn btn-secondary btn-icon"
                    aria-label="Next period"
                    @click="navigate(1)"
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="m9.5 5 7 7-7 7" />
                    </svg>
                  </button>
                  <button type="button" class="btn btn-secondary today-button" @click="goToday">
                    Today
                  </button>
                </div>
              </div>

              <div class="calendar-header-actions">
                <div class="calendar-view-tabs segmented" aria-label="Calendar view">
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
                  class="btn btn-primary new-event-button month-new-event-button"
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

          <p v-if="calendar.eventsTruncated" role="status" class="calendar-truncation-notice">
            Some events could not be shown. View a shorter date range or select fewer calendars.
          </p>

          <CalendarInsights
            v-if="viewMode !== 'week'"
            :conflict="detectedConflict"
            :auto-scheduled-count="autoScheduledCount"
            @show-conflict="showConflict"
            @dismiss-conflict="dismissConflict"
          />

          <CalendarDayGrid
            v-if="viewMode === 'day'"
            ref="dayGrid"
            :date="selectedDate"
            :events="eventsForDay"
            :all-day-events="allDayEventsForDay"
            :colors="calendarColorById"
            :is-today="dateKey(selectedDate) === todayKey"
            :now="now"
            :preview="dayPreview"
            :move-draft="moveDraft"
            :drag="surface"
            @edit="editEvent"
            @open="openDayEvent"
            @toggle-task="toggleCalendarTask"
          />

          <CalendarWeekGrid
            v-else-if="viewMode === 'week'"
            :days="weekDays"
            :timed-events="timedVisibleEvents"
            :all-day-events="allDayVisibleEvents"
            :colors="calendarColorById"
            :today-key="todayKey"
            :now="now"
            :preview="weekPreview"
            :drag="surface"
            @edit="editEvent"
          />

          <CalendarMonthGrid
            v-else
            :date="selectedDate"
            :events="monthEvents"
            :colors="calendarColorById"
            :today-key="todayKey"
            @edit="editEvent"
            @show-day="showDay"
          />
        </div>
      </div>

      <CalendarSomedayRow
        v-if="visibleCalendars.has(TASKS_CALENDAR_ID) && somedayTasks.length"
        :tasks="somedayTasks"
        @toggle="toggleSomedayTask"
        @open="openTask"
        @drag-start="beginSomedayDrag"
        @drag-end="endSomedayDrag"
      />
    </div>

    <TaskDetailPanel
      v-if="openTaskId"
      :key="openTaskId"
      :task-id="openTaskId"
      @open="openTask"
      @close="openTaskId = ''"
    />

    <dialog
      ref="promiseDialog"
      class="promise-dialog"
      aria-label="Commitment"
      @close="promiseId = null"
    >
      <template v-if="selectedPromise">
        <header>
          <strong>Commitment</strong>
          <button class="btn btn-text" type="button" @click="promiseDialog.close()">Close</button>
        </header>
        <CommitmentRow
          :item="selectedPromise"
          @linked="removeLinked"
          @refresh="refreshCommitments"
        />
      </template>
    </dialog>
    <CalendarEventDialog />
  </section>
</template>

<style scoped>
.promise-dialog {
  width: min(460px, 90vw);
  padding: 18px;
  background: var(--bg-card);
  color: var(--text-primary);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
}
.promise-dialog::backdrop {
  background: rgb(0 0 0 / 35%);
}
.promise-dialog header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.calendar-view {
  /* Local stacking inside the calendar grid: events, a drag preview over
     them, then the current-time line over both. */
  --z-cal-event: 1;
  --z-cal-drag: 2;
  --z-cal-now: 3;

  --calendar-surface: var(--bg-dialog);
  --calendar-ink: var(--text-primary);
  --calendar-muted: var(--text-secondary);
  --calendar-label: var(--text-secondary);
  --calendar-muted-date: color-mix(in srgb, var(--text-secondary) 60%, transparent);
  --calendar-line: var(--border-color);
  --calendar-soft: var(--bg-hover);
  --calendar-mint-strong: var(--text-blue);
  --calendar-coral: var(--danger);
  --calendar-coral-soft: var(--danger-soft);
  --calendar-event-line: var(--border-color);
  --calendar-event-surface: var(--bg-input);
  --calendar-event-ink: var(--text-primary);
  --calendar-conflict-line: var(--danger);
  --calendar-conflict-surface: var(--danger-soft);
  --calendar-accepted-line: #4cb782;
  --calendar-accepted-surface: rgba(76, 183, 130, 0.12);
  --calendar-accepted-ink: #1d7f56;
  --calendar-suggested: var(--text-purple);
  --calendar-input: var(--bg-input);
  --calendar-overlay: rgba(0, 0, 0, 0.35);
  --calendar-emphasis: var(--text-blue);
  --calendar-on-emphasis: #ffffff;
  --calendar-time-line: var(--danger);
  --calendar-card-shadow: var(--shadow-sm);
  --calendar-dialog-shadow: var(--shadow-lg);
  flex: 1;
  display: flex;
  min-height: 0;
  color: var(--calendar-ink);
}

[data-theme='dark'] .calendar-view {
  --calendar-accepted-line: #62d29c;
  --calendar-accepted-surface: rgba(98, 210, 156, 0.16);
  --calendar-accepted-ink: #62d29c;
  --calendar-overlay: rgba(0, 0, 0, 0.68);
  color-scheme: dark;
}

/* The scrolling calendar with the Someday row held under it. */
.calendar-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.calendar-content {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
}

.calendar-page {
  width: 100%;
  min-width: 0;
  padding: var(--page-top) var(--page-gutter) 48px;
}

/* The controls are taller than the title; the margin keeps the title on the
   line it has on the other pages. */
.calendar-toolbar {
  width: 100%;
  margin-block: -3px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
}

.calendar-date-controls,
.calendar-navigation,
.calendar-header-actions {
  display: flex;
  align-items: center;
}

.calendar-date-controls {
  min-width: 0;
  gap: 16px;
}

.calendar-date-controls h1 {
  white-space: nowrap;
}

.calendar-navigation {
  gap: 8px;
  flex: 0 0 auto;
}

.calendar-navigation svg,
.new-event-button svg {
  width: 18px;
  height: 18px;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 2;
}

.calendar-header-actions {
  gap: 14px;
  flex: 0 0 auto;
}

.calendar-surface {
  margin-top: 20px;
  border: 1px solid var(--calendar-line);
  border-radius: var(--radius-card);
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

@media (max-width: 1120px) {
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
}

@media (max-width: 760px) {
  .calendar-view {
    flex-direction: column;
  }

  .calendar-date-controls h1 {
    white-space: normal;
  }

  .calendar-header-actions {
    align-items: stretch;
    flex-direction: column;
  }

  .calendar-view-tabs {
    width: 100%;
  }

  .calendar-view-tabs button {
    flex: 1;
  }

  .calendar-content:has(.week-calendar),
  .calendar-content:has(.month-calendar) {
    overflow-x: auto;
  }
}
</style>
