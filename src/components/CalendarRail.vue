<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { dateKey, meetingLink, monthGrid, normalizeCalendarEvent } from '../utils/calendarDates'
import { hasBuffers, timelineSegments } from '../features/calendar/travelTime'
import { assignLanes } from '../utils/calendarLanes'
import { useInboxStore } from '../stores/inbox'
import { useToastStore } from '../stores/toasts'
import { useTaskItemsStore } from '../stores/taskItems'
import { useCalendarStore } from '../stores/calendar'
import { useDatedCommitments } from '../composables/useDatedCommitments'
import { useCalendarRailCalendars } from '../composables/useCalendarRailCalendars'
import {
  browserTimeZone,
  calendarSession,
  isCalendarSessionCurrent,
  newEventCalendarId,
  useCalendars,
} from '../composables/useCalendars'
import { fetchCalendarEventsRange } from '../lib/calendarEventsCache'
import { TASKS_API_URL } from '../lib/apiWorkers'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import {
  TASKS_CALENDAR_COLOR,
  TASKS_CALENDAR_ID,
  TASKS_CALENDAR_NAME,
  taskToCalendarItems,
} from '../features/calendar/taskCalendarItems'
import { subscribeTaskMutations } from '../features/tasks/taskMutationRefresh'
import { addDays } from '../features/tasks/taskSchedule'
import {
  rememberedEmailCalendarEvent,
  restoreEmailCalendarEvent,
} from '../features/calendar/emailCalendarEvents'
import {
  draggedEmail,
  dropMinute,
  emailEventFields,
  emailEventTitle,
  endEmailDrag,
  isEmailDrag,
  readEmailDrag,
} from '../features/calendar/emailDrag'

// Read-only day calendar docked on the right of Mail, Documents and Tasks,
// toggled from the header (useCalendarRail). Shows one day: a mini month to
// pick it, a list of every calendar, the next event with a Join link, all-day
// chips and a timeline. Every calendar the Calendar view lists is drawn, the
// Tasks one included: tasks due that day sit among the events with a checkbox
// glyph. Each calendar in the list can be hidden from the day for a while.
// Clicking an event shows its details; editing happens in the Calendar view.
const props = defineProps({
  // A day the rail follows, such as an open daily note's. Null means today.
  date: { type: Date, default: null },
})
const emit = defineEmits(['close'])

const store = useInboxStore()
const toasts = useToastStore()
const { calendars, defaultCalendarId, writableCalendars, loadCalendars } = useCalendars(
  (init) => store.authHeaders(init),
  (message, kind) => toasts.notify(message, kind),
)
loadCalendars()
const calendarById = computed(() => new Map(calendars.value.map((c) => [c.id, c])))

// --- Calendar list --------------------------------------------------------
// The same calendars in the same order as the Calendar view's sidebar, with
// Tasks last. The list is a disclosure so a long list need not crowd the
// timeline out; whether it is open, and which calendars are hidden, live in
// useCalendarRailCalendars so they outlast the rail remounting between views.
const {
  isListOpen: calendarsOpen,
  toggleList: toggleCalendarsOpen,
  isCalendarShown,
  toggleCalendar,
} = useCalendarRailCalendars()
const TASKS_PSEUDO_CALENDAR = {
  id: TASKS_CALENDAR_ID,
  name: TASKS_CALENDAR_NAME,
  color: TASKS_CALENDAR_COLOR,
}
const listedCalendars = computed(() => {
  const local = []
  const subscribed = []
  const google = []
  for (const calendar of calendars.value) {
    if (calendar.source === 'google') google.push(calendar)
    else if (calendar.subscriptionUrl) subscribed.push(calendar)
    else local.push(calendar)
  }
  return [...local, ...subscribed, ...google, TASKS_PSEUDO_CALENDAR]
})

const HOUR_HEIGHT = 48
const hours = Array.from({ length: 24 }, (_, hour) => hour)

const now = ref(new Date())
const todayKey = computed(() => dateKey(now.value))
const selected = ref(props.date ?? new Date())
const selectedKey = computed(() => dateKey(selected.value))
const isToday = computed(() => selectedKey.value === todayKey.value)

const displayedMonth = ref(new Date(selected.value.getFullYear(), selected.value.getMonth(), 1))
function selectDay(date) {
  selected.value = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  displayedMonth.value = new Date(date.getFullYear(), date.getMonth(), 1)
}
watch(
  () => props.date && dateKey(props.date),
  () => selectDay(props.date ?? new Date()),
)
const shiftDay = (days) =>
  selectDay(
    new Date(
      selected.value.getFullYear(),
      selected.value.getMonth(),
      selected.value.getDate() + days,
    ),
  )
const shiftMonth = (months) => {
  const d = displayedMonth.value
  displayedMonth.value = new Date(d.getFullYear(), d.getMonth() + months, 1)
}
const goToday = () => selectDay(new Date())

const FULL_DATE_FMT = new Intl.DateTimeFormat(undefined, { dateStyle: 'full' })
const monthLabel = computed(() =>
  displayedMonth.value.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }),
)
const monthDays = computed(() =>
  monthGrid(displayedMonth.value).map((day) => ({
    ...day,
    ariaLabel: FULL_DATE_FMT.format(day.date),
  })),
)
const dayLabel = computed(() =>
  selected.value.toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }),
)

// --- Events ---------------------------------------------------------------
const events = ref([])
const truncated = ref(false)
const loadFailed = ref(false)
let request = 0
let disposed = false

async function loadEvents() {
  const key = selectedKey.value
  const seq = ++request
  const session = calendarSession()
  try {
    const headers = await store.authHeaders()
    if (disposed || seq !== request || !isCalendarSessionCurrent(session)) return
    // From a week before: an event that runs past midnight, or over several
    // days, leaves its remainder on this day. Tomorrow can need travel today.
    const body = await fetchCalendarEventsRange(addDays(key, -7), addDays(key, 1), {
      headers,
      maxAgeMs: RETURN_STALE_MS,
    })
    if (disposed || seq !== request || !isCalendarSessionCurrent(session)) return
    events.value = (Array.isArray(body.events) ? body.events : [])
      .map(normalizeCalendarEvent)
      .flatMap(timelineSegments)
      .filter((event) => event.date === key)
    truncated.value = Boolean(body.truncated)
    loadFailed.value = false
  } catch (error) {
    if (disposed || seq !== request || !isCalendarSessionCurrent(session)) return
    console.error('Failed to load the calendar sidebar:', error)
    events.value = []
    loadFailed.value = true
  }
}

// Tasks due on the day, done ones included, shaped as calendar items the way
// the Calendar view shapes them. A separate request from the events, so the
// tasks Worker failing leaves the events readable and the other way round.
const tasks = ref([])
let tasksRequest = 0

async function loadTasks() {
  const key = selectedKey.value
  const seq = ++tasksRequest
  const session = calendarSession()
  const superseded = () => disposed || seq !== tasksRequest || !isCalendarSessionCurrent(session)
  try {
    const headers = await store.authHeaders()
    if (superseded()) return
    const body = await jsonRequest(
      // From the day before: a timed task that runs past midnight leaves its
      // remainder on this day.
      `${TASKS_API_URL}/task-items?view=calendar&from=${addDays(key, -1)}&to=${key}&completed=1`,
      { ...UNTRACKED, headers },
    )
    if (superseded()) return
    tasks.value = (Array.isArray(body.items) ? body.items : [])
      .flatMap(taskToCalendarItems)
      .filter((item) => item.date === key)
  } catch (error) {
    if (superseded()) return
    console.error('Failed to load tasks for the calendar sidebar:', error)
    tasks.value = []
  }
}
const loadDay = () => Promise.all([loadEvents(), loadTasks()])
watch(calendarSession, () => {
  events.value = []
  tasks.value = []
  openEvent.value = null
  truncated.value = false
  loadFailed.value = false
  void loadCalendars()
  void loadDay()
})
// A task completed, moved or deleted elsewhere on the page (the Tasks view,
// its sidebar) is read back straight away.
const stopTaskMutations = subscribeTaskMutations(useTaskItemsStore(), () => void loadTasks())

const { calendarCommitments, refresh: refreshCommitments } = useDatedCommitments({
  refreshOnFocus: false,
})
const isTask = (event) => event.kind === 'task'
const taskIcon = (event) => (event.done ? 'check_box' : 'check_box_outline_blank')
const dayItems = computed(() =>
  [
    ...events.value,
    ...tasks.value,
    ...calendarCommitments.value.filter((item) => item.date === selectedKey.value),
  ].filter((item) => isCalendarShown(isTask(item) ? TASKS_CALENDAR_ID : item.calendar)),
)

const minutesOf = (value) => {
  const [h, m] = String(value).split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}
const nowMinutes = computed(() => now.value.getHours() * 60 + now.value.getMinutes())

const allDayEvents = computed(() => dayItems.value.filter((event) => event.allDay))

// Timed events laid out in side-by-side lanes where they overlap.
const timedEvents = computed(() =>
  assignLanes(
    dayItems.value
      .filter((event) => !event.allDay)
      .map((event) => {
        const start = minutesOf(event.start)
        const end = Math.min(
          start +
            Math.max(Number(event.duration) || 0, event.bufferFor || hasBuffers(event) ? 1 : 15),
          24 * 60,
        )
        return { event, start, end }
      }),
  ),
)

function eventColor(event) {
  if (event.calendar === TASKS_CALENDAR_ID) return TASKS_CALENDAR_COLOR
  return calendarById.value.get(event.calendar)?.color || null
}
function eventStyle(item) {
  const style = {
    top: `${(item.start * HOUR_HEIGHT) / 60}px`,
    height: `${Math.max(((item.end - item.start) * HOUR_HEIGHT) / 60 - 2, item.event.bufferFor || hasBuffers(item.event) ? 2 : 18)}px`,
    left: `calc(44px + (100% - 44px) * ${item.lane / item.lanes})`,
    width: `calc(${100 / item.lanes}% - ${44 / item.lanes + 2}px)`,
  }
  const color = eventColor(item.event)
  if (color) style['--event-color'] = color
  return style
}
const isPast = (item) => isToday.value && item.end <= nowMinutes.value
const showsTime = (item) => item.end - item.start >= 40

const TIME_FMT = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const HOUR_FMT = new Intl.DateTimeFormat(undefined, { hour: 'numeric' })
const timeLabel = (minutes) => TIME_FMT.format(new Date(2000, 0, 1, 0, minutes))
const hourLabel = (hour) => HOUR_FMT.format(new Date(2000, 0, 1, hour))

// --- Dropping an email ---------------------------------------------------
// An inbox row dragged here becomes a 30-minute event at the quarter hour
// under the pointer, on the day shown (features/calendar/emailDrag.js). The
// preview follows the pointer; Undo on the toast takes the event away again.
const calendarStore = useCalendarStore()
const dropPreviewMinute = ref(null)
const DROP_MINUTES = 30
const dropPreviewStyle = computed(() => ({
  top: `${(dropPreviewMinute.value * HOUR_HEIGHT) / 60}px`,
  height: `${(DROP_MINUTES * HOUR_HEIGHT) / 60 - 2}px`,
}))
const dropPreviewTitle = computed(() =>
  draggedEmail.value ? emailEventTitle(draggedEmail.value) : '',
)
// A drag that ends anywhere else leaves no preview behind.
watch(draggedEmail, (email) => {
  if (!email) dropPreviewMinute.value = null
})

const minuteUnderPointer = (event) =>
  dropMinute(event.clientY - event.currentTarget.getBoundingClientRect().top, HOUR_HEIGHT)

function overTimeline(event) {
  if (!isEmailDrag(event.dataTransfer)) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'copy'
  dropPreviewMinute.value = minuteUnderPointer(event)
}

function leaveTimeline(event) {
  // Passing over an event inside the timeline is not leaving it.
  if (!event.currentTarget.contains(event.relatedTarget)) dropPreviewMinute.value = null
}

async function dropOnTimeline(event) {
  if (!isEmailDrag(event.dataTransfer)) return
  event.preventDefault()
  // Where and for whom it was dropped, fixed before anything is awaited.
  const minute = minuteUnderPointer(event)
  const date = selectedKey.value
  const session = calendarSession()
  const email = readEmailDrag(event.dataTransfer)
  dropPreviewMinute.value = null
  endEmailDrag()
  if (!email) return
  // A drop made while the calendar list is still loading waits for it.
  if (!writableCalendars.value.length) {
    await loadCalendars({ force: true })
    if (!isCalendarSessionCurrent(session)) return
  }
  const calendar = newEventCalendarId(defaultCalendarId.value, writableCalendars.value)
  if (!calendar) {
    toasts.notify('Add a calendar you can edit first.', 'error')
    return
  }
  const fields = emailEventFields({
    email,
    date,
    minute,
    calendar,
    timeZone: browserTimeZone(),
    origin: window.location.origin,
  })
  const previousLink = rememberedEmailCalendarEvent(email.id)
  let created
  try {
    created = await calendarStore.createEvent(fields, { sourceMessageId: email.id })
  } catch (error) {
    console.error('Failed to add an email to the calendar:', error)
    toasts.notify("Couldn't add the email to your calendar.", 'error')
    return
  }
  void loadEvents()
  if (!created) return
  toasts.notify(`Added "${fields.title}" at ${timeLabel(minute)}`, 'success', {
    label: 'Undo',
    run: () => removeDroppedEvent(created.id, email.id, previousLink),
  })
}

async function removeDroppedEvent(id, messageId, previousLink) {
  let deleted
  try {
    deleted = await calendarStore.deleteEvent(id)
  } catch (error) {
    console.error('Failed to remove a dropped email event:', error)
    toasts.notify("Couldn't remove the event.", 'error')
    return
  }
  // False: the account changed first, so nothing was deleted.
  if (!deleted) return
  restoreEmailCalendarEvent(messageId, id, previousLink)
  void loadEvents()
}

const upNext = computed(() => {
  if (!isToday.value) return null
  // A task with a due time is not something to join or turn up to.
  const next = timedEvents.value.find(
    (item) => item.start > nowMinutes.value && !isTask(item.event) && !item.event.bufferFor,
  )
  if (!next) return null
  const minutes = next.start - nowMinutes.value
  const countdown =
    minutes < 60
      ? `in ${minutes} min`
      : `in ${Math.floor(minutes / 60)} hr${minutes % 60 ? ` ${minutes % 60} min` : ''}`
  return { ...next, countdown, link: meetingLink(next.event) }
})

// --- Details --------------------------------------------------------------
const openEvent = ref(null)
const openEventDetails = computed(() => {
  // A day's piece of an event past midnight shows the whole event.
  const event = openEvent.value?.bufferFor ?? openEvent.value?.segmentOf ?? openEvent.value
  if (!event) return null
  const start = minutesOf(event.start)
  return {
    event,
    day:
      event.date === selectedKey.value
        ? dayLabel.value
        : FULL_DATE_FMT.format(new Date(`${event.date}T12:00:00`)),
    when: event.allDay
      ? 'All day'
      : `${timeLabel(start)} – ${timeLabel(start + (Number(event.duration) || 0))}`,
    calendarName:
      event.calendar === TASKS_CALENDAR_ID
        ? TASKS_CALENDAR_NAME
        : (calendarById.value.get(event.calendar)?.name ?? null),
    link: event.calendar === TASKS_CALENDAR_ID ? null : meetingLink(event),
  }
})
watch(selectedKey, () => {
  openEvent.value = null
})
watch(dayItems, (items) => {
  if (!openEvent.value) return
  const updated = items.find(
    (item) => item.id === openEvent.value.id && item.kind === openEvent.value.kind,
  )
  openEvent.value = updated ?? null
})

// --- Scrolling and refresh ------------------------------------------------
const timeline = ref(null)
function scrollToFocus() {
  const el = timeline.value
  if (!el) return
  const first = timedEvents.value[0]?.start
  const focus = isToday.value ? nowMinutes.value : (first ?? 8 * 60)
  const offset = isToday.value ? el.clientHeight / 3 : 16
  el.scrollTop = Math.max(0, (focus * HOUR_HEIGHT) / 60 - offset)
}
watch(
  selectedKey,
  async () => {
    await loadDay()
    await nextTick()
    scrollToFocus()
  },
  { immediate: true },
)

let timer
let lastRefresh = Date.now()
function tick() {
  if (document.visibilityState === 'hidden') return
  const previousDay = todayKey.value
  now.value = new Date()
  // Following "today" across midnight, unless a daily note pins the day.
  if (previousDay !== todayKey.value && !props.date && selectedKey.value === previousDay) goToday()
  else if (Date.now() - lastRefresh >= 300_000) refresh()
}
function refresh() {
  void refreshCommitments()
  const previousDay = todayKey.value
  lastRefresh = Date.now()
  now.value = new Date()
  if (previousDay !== todayKey.value && !props.date && selectedKey.value === previousDay) {
    goToday()
    return Promise.resolve()
  }
  return loadDay()
}
// Coming back to the tab fires both visibilitychange and focus; skip rapid
// alt-tabbing inside a 30s window and coalesce overlapping return refreshes.
const RETURN_STALE_MS = 30_000
let returnRefresh = null
function refreshOnReturn() {
  if (returnRefresh || Date.now() - lastRefresh < RETURN_STALE_MS) return
  const pending = refresh()
  returnRefresh = pending
  void pending.finally(() => {
    if (returnRefresh === pending) returnRefresh = null
  })
}
function onVisibilityChange() {
  if (document.visibilityState === 'visible') refreshOnReturn()
}
function onKeydown(event) {
  if (event.key === 'Escape' && openEvent.value) {
    openEvent.value = null
    event.stopPropagation()
  }
}
onMounted(() => {
  timer = setInterval(tick, 30_000)
  window.addEventListener('focus', refreshOnReturn)
  document.addEventListener('visibilitychange', onVisibilityChange)
})
onUnmounted(() => {
  disposed = true
  stopTaskMutations()
  clearInterval(timer)
  window.removeEventListener('focus', refreshOnReturn)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>

<template>
  <aside class="calendar-rail" aria-label="Calendar" @keydown="onKeydown">
    <header class="cr-head">
      <h2 class="cr-title">
        <template v-if="isToday"
          >Today <span class="cr-title-date">· {{ dayLabel }}</span></template
        >
        <template v-else>{{ dayLabel }}</template>
      </h2>
      <button v-if="!isToday" type="button" class="cr-today" @click="goToday">Today</button>
      <button type="button" class="cr-icon-btn" aria-label="Previous day" @click="shiftDay(-1)">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.5 5-7 7 7 7" /></svg>
      </button>
      <button type="button" class="cr-icon-btn" aria-label="Next day" @click="shiftDay(1)">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9.5 5 7 7-7 7" /></svg>
      </button>
      <button
        type="button"
        class="cr-icon-btn"
        aria-label="Hide calendar sidebar"
        @click="emit('close')"
      >
        <span class="material-symbols-outlined" aria-hidden="true">close</span>
      </button>
    </header>

    <div class="cr-month">
      <div class="cr-month-head">
        <span class="cr-month-label">{{ monthLabel }}</span>
        <span>
          <button
            type="button"
            class="cr-icon-btn"
            aria-label="Previous month"
            @click="shiftMonth(-1)"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.5 5-7 7 7 7" /></svg>
          </button>
          <button type="button" class="cr-icon-btn" aria-label="Next month" @click="shiftMonth(1)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9.5 5 7 7-7 7" /></svg>
          </button>
        </span>
      </div>
      <div class="cr-weekdays" aria-hidden="true">
        <span v-for="(label, index) in ['M', 'T', 'W', 'T', 'F', 'S', 'S']" :key="index">{{
          label
        }}</span>
      </div>
      <div class="cr-grid">
        <button
          v-for="day in monthDays"
          :key="day.key"
          type="button"
          class="cr-day"
          :class="{
            'out-of-month': !day.inMonth,
            today: day.key === todayKey,
            selected: day.key === selectedKey,
          }"
          :aria-label="day.ariaLabel"
          :aria-pressed="day.key === selectedKey"
          @click="selectDay(day.date)"
        >
          {{ day.label }}
        </button>
      </div>
    </div>

    <section class="cr-calendars">
      <button
        type="button"
        class="cr-calendars-toggle"
        :aria-expanded="calendarsOpen"
        aria-controls="cr-calendar-list"
        @click="toggleCalendarsOpen"
      >
        <span>Calendars</span>
        <span class="material-symbols-outlined" aria-hidden="true">{{
          calendarsOpen ? 'expand_less' : 'expand_more'
        }}</span>
      </button>
      <div
        v-show="calendarsOpen"
        id="cr-calendar-list"
        class="cr-calendar-list"
        role="group"
        aria-label="Calendars"
      >
        <button
          v-for="calendar in listedCalendars"
          :key="calendar.id"
          type="button"
          class="cr-calendar"
          :class="{ muted: !isCalendarShown(calendar.id) }"
          :aria-pressed="isCalendarShown(calendar.id)"
          :style="{ '--calendar-color': calendar.color }"
          @click="toggleCalendar(calendar.id)"
        >
          <span class="cr-calendar-color" aria-hidden="true">
            <svg v-if="isCalendarShown(calendar.id)" viewBox="0 0 16 16">
              <path d="m3.5 8 2.7 2.7 6.3-6.2" />
            </svg>
          </span>
          <span class="cr-calendar-name">{{ calendar.name }}</span>
        </button>
      </div>
    </section>

    <div
      v-if="upNext"
      class="cr-up-next"
      :style="eventColor(upNext.event) ? { '--event-color': eventColor(upNext.event) } : undefined"
    >
      <span class="cr-up-next-bar" aria-hidden="true"></span>
      <button type="button" class="cr-up-next-body" @click="openEvent = upNext.event">
        <span class="cr-up-next-label">Up next · {{ upNext.countdown }}</span>
        <span class="cr-up-next-title">{{ upNext.event.title }}</span>
        <span class="cr-up-next-time"
          >{{ timeLabel(upNext.start) }} –
          {{ timeLabel(upNext.start + (Number(upNext.event.duration) || 0)) }}</span
        >
      </button>
      <a
        v-if="upNext.link"
        class="cr-join"
        :href="upNext.link"
        target="_blank"
        rel="noopener noreferrer"
        >Join</a
      >
    </div>

    <p v-if="loadFailed" class="cr-note" role="status">Couldn't load this day's events.</p>
    <p v-else-if="truncated" class="cr-note" role="status">
      Some events could not be shown. Open Calendar to see them all.
    </p>

    <div v-if="allDayEvents.length" class="cr-all-day" aria-label="All-day events">
      <button
        v-for="event in allDayEvents"
        :key="event.id"
        type="button"
        class="cr-all-day-chip"
        :class="{ task: isTask(event), done: event.done }"
        :style="eventColor(event) ? { '--event-color': eventColor(event) } : undefined"
        @click="openEvent = event"
      >
        <span
          v-if="isTask(event)"
          class="material-symbols-outlined cr-task-icon"
          aria-hidden="true"
          >{{ taskIcon(event) }}</span><span class="cr-chip-title">{{ event.title }}</span>
        <span v-if="event.done" class="visually-hidden">(done)</span>
      </button>
    </div>

    <div ref="timeline" class="cr-timeline">
      <div
        class="cr-timeline-body"
        :style="{ height: `${24 * HOUR_HEIGHT}px` }"
        @dragover="overTimeline"
        @dragleave="leaveTimeline"
        @drop="dropOnTimeline"
      >
        <div
          v-for="hour in hours"
          :key="hour"
          class="cr-hour"
          :style="{ top: `${hour * HOUR_HEIGHT}px` }"
        >
          <span v-if="hour" class="cr-hour-label">{{ hourLabel(hour) }}</span>
        </div>
        <button
          v-for="item in timedEvents"
          :key="item.event.id"
          type="button"
          class="cr-event"
          :class="{
            past: isPast(item),
            task: isTask(item.event),
            done: item.event.done,
            buffer: item.event.bufferFor,
          }"
          :title="item.event.bufferFor ? item.event.title : undefined"
          :style="eventStyle(item)"
          @click="openEvent = item.event"
        >
          <strong
            ><span
              v-if="isTask(item.event)"
              class="material-symbols-outlined cr-task-icon"
              aria-hidden="true"
              >{{ taskIcon(item.event) }}</span>{{ item.event.title }}</strong
          >
          <span v-if="item.event.done" class="visually-hidden">(done)</span>
          <small v-if="showsTime(item)"
            >{{ timeLabel(item.start)
            }}<template v-if="item.event.location"> · {{ item.event.location }}</template></small
          >
        </button>
        <div
          v-if="dropPreviewMinute !== null"
          class="cr-event cr-drop-preview"
          :style="dropPreviewStyle"
          aria-hidden="true"
        >
          <strong>{{ dropPreviewTitle }}</strong>
          <small>{{ timeLabel(dropPreviewMinute) }}</small>
        </div>
        <div
          v-if="isToday"
          class="cr-now"
          :style="{ top: `${(nowMinutes * HOUR_HEIGHT) / 60}px` }"
          aria-hidden="true"
        ></div>
      </div>
    </div>

    <footer class="cr-foot">
      <RouterLink :to="{ name: 'calendar', query: { date: selectedKey } }"
        >Open Calendar</RouterLink
      >
    </footer>

    <section
      v-if="openEventDetails"
      class="cr-details"
      role="dialog"
      :aria-label="isTask(openEventDetails.event) ? 'Task details' : 'Event details'"
      :style="
        eventColor(openEventDetails.event)
          ? { '--event-color': eventColor(openEventDetails.event) }
          : undefined
      "
    >
      <button
        type="button"
        class="cr-icon-btn cr-details-close"
        :aria-label="isTask(openEventDetails.event) ? 'Close task details' : 'Close event details'"
        @click="openEvent = null"
      >
        <span class="material-symbols-outlined" aria-hidden="true">close</span>
      </button>
      <h3><span class="cr-swatch" aria-hidden="true"></span>{{ openEventDetails.event.title }}</h3>
      <dl>
        <dt>When</dt>
        <dd>{{ openEventDetails.day }}, {{ openEventDetails.when }}</dd>
        <template v-if="openEventDetails.calendarName">
          <dt>Calendar</dt>
          <dd>{{ openEventDetails.calendarName }}</dd>
        </template>
        <template v-if="openEventDetails.event.location">
          <dt>Where</dt>
          <dd>{{ openEventDetails.event.location }}</dd>
        </template>
        <template v-if="isTask(openEventDetails.event)">
          <dt>Status</dt>
          <dd>{{ openEventDetails.event.done ? 'Done' : 'To do' }}</dd>
        </template>
      </dl>
      <div class="cr-details-actions">
        <a
          v-if="openEventDetails.link"
          class="cr-join"
          :href="openEventDetails.link"
          target="_blank"
          rel="noopener noreferrer"
          >Join</a
        >
        <RouterLink
          v-if="isTask(openEventDetails.event)"
          class="cr-secondary"
          :to="{
            path: '/tasks',
            query: {
              project: openEventDetails.event.projectId,
              task: openEventDetails.event.taskId,
            },
          }"
          >Open task</RouterLink
        >
        <RouterLink
          v-else-if="openEventDetails.event.kind === 'commitment'"
          class="cr-secondary"
          :to="{
            path: '/inbox',
            query: { open: openEventDetails.event.commitment.message.id, linked: '1' },
          }"
          >Open email</RouterLink
        >
        <RouterLink
          v-else
          class="cr-secondary"
          :to="{
            name: 'calendar',
            query: { date: openEventDetails.event.date, event: openEventDetails.event.id },
          }"
          >Open in Calendar</RouterLink
        >
      </div>
    </section>
  </aside>
</template>

<style scoped>
.calendar-rail {
  position: relative;
  width: 300px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  margin-left: 8px;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  overflow: hidden;
  color: var(--text-primary);
}

.cr-head {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 10px 8px 6px 14px;
}

.cr-title {
  flex: 1;
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cr-title-date {
  font-weight: 400;
  color: var(--text-secondary);
}

.cr-today {
  border: 1px solid var(--border-color);
  background: var(--bg-card);
  color: var(--text-primary);
  border-radius: 6px;
  padding: 2px 8px;
  font-size: 12px;
  cursor: pointer;
}

.cr-icon-btn {
  display: inline-grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}

.cr-icon-btn .material-symbols-outlined {
  font-size: 18px;
}

/* Chevrons are inline SVG: the icon font is a subset without them. */
.cr-icon-btn svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.cr-icon-btn:hover,
.cr-today:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.cr-month {
  padding: 0 12px 8px;
}

.cr-month-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 0 4px 4px;
}

.cr-month-label {
  font-size: 12.5px;
  font-weight: 600;
}

.cr-weekdays,
.cr-grid {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  text-align: center;
}

.cr-weekdays span {
  font-size: 10.5px;
  color: var(--text-secondary);
  padding-bottom: 2px;
}

.cr-day {
  justify-self: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--text-primary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.cr-day:hover {
  background: var(--bg-hover);
}

.cr-day.out-of-month {
  color: var(--text-secondary);
  opacity: 0.5;
}

.cr-day.today {
  color: var(--text-blue);
  font-weight: 700;
}

.cr-day.selected {
  background: var(--accent);
  color: #fff;
  font-weight: 700;
  opacity: 1;
}

.cr-calendars {
  margin: 0 12px 8px;
  border-top: 1px solid var(--border-color);
}

.cr-calendars-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 6px 4px 4px;
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  cursor: pointer;
}

.cr-calendars-toggle:hover {
  color: var(--text-primary);
}

.cr-calendars-toggle .material-symbols-outlined {
  font-size: 18px;
}

.cr-calendar-list {
  display: grid;
  max-height: 148px;
  overflow-y: auto;
}

.cr-calendar {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 3px 4px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-primary);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}

.cr-calendar:hover {
  background: var(--bg-hover);
}

.cr-calendar.muted {
  color: var(--text-secondary);
}

.cr-calendar-color {
  flex: none;
  display: grid;
  place-items: center;
  width: 14px;
  height: 14px;
  border: 2px solid var(--calendar-color, var(--accent));
  border-radius: 4px;
  background: var(--calendar-color, var(--accent));
  color: #fff;
}

.cr-calendar.muted .cr-calendar-color {
  background: transparent;
}

.cr-calendar-color svg {
  width: 10px;
  height: 10px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.cr-calendar-name {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cr-up-next {
  display: grid;
  grid-template-columns: 3px 1fr auto;
  gap: 10px;
  align-items: center;
  margin: 2px 12px 10px;
  padding: 8px 10px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
}

.cr-up-next-bar {
  align-self: stretch;
  border-radius: 2px;
  background: var(--event-color, var(--accent));
}

.cr-up-next-body {
  display: grid;
  min-width: 0;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.cr-up-next-label {
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--text-secondary);
}

.cr-up-next-title {
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cr-up-next-time {
  font-size: 12px;
  color: var(--text-secondary);
}

.cr-join {
  border-radius: 6px;
  background: var(--accent);
  color: #fff;
  font-size: 12px;
  font-weight: 600;
  padding: 5px 10px;
  text-decoration: none;
}

.cr-join:hover {
  background: var(--accent-hover);
}

.cr-note {
  margin: 0 12px 8px;
  font-size: 12px;
  color: var(--text-secondary);
}

.cr-all-day {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 6px 12px 8px 50px;
  border-top: 1px solid var(--border-color);
}

.cr-all-day-chip {
  border: 0;
  border-left: 3px solid var(--event-color, var(--text-blue));
  border-radius: 4px;
  padding: 2px 8px;
  font-size: 11.5px;
  color: var(--text-primary);
  background: color-mix(in srgb, var(--event-color, var(--text-blue)) 16%, var(--bg-card));
  cursor: pointer;
}

/* A task is told from an event by its dashed edge and checkbox glyph, as on
   the Calendar view. Done, it stays on its day, faded and struck through. */
.cr-all-day-chip.task,
.cr-event.task {
  border-left-style: dashed;
}

.cr-all-day-chip.done,
.cr-event.done {
  opacity: 0.7;
}

.cr-all-day-chip.done .cr-chip-title,
.cr-event.done strong {
  text-decoration: line-through;
}

.cr-task-icon {
  display: inline-block;
  font-size: 14px;
  vertical-align: -3px;
  margin-right: 4px;
}

.cr-timeline {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  border-top: 1px solid var(--border-color);
  padding: 8px 8px 8px 0;
}

.cr-timeline-body {
  position: relative;
}

.cr-hour {
  position: absolute;
  left: 44px;
  right: 0;
  border-top: 1px solid var(--border-color);
}

.cr-hour-label {
  position: absolute;
  right: calc(100% + 6px);
  top: -8px;
  font-size: 10.5px;
  color: var(--text-secondary);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.cr-event {
  position: absolute;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 2px 6px;
  border: 0;
  border-left: 3px solid var(--event-color, var(--text-blue));
  border-radius: 5px;
  background: color-mix(in srgb, var(--event-color, var(--text-blue)) 16%, var(--bg-card));
  color: var(--text-primary);
  text-align: left;
  font-size: 12px;
  line-height: 1.3;
  cursor: pointer;
}

.cr-event.buffer {
  border-left-style: dashed;
  padding-block: 0;
  font-size: 11px;
}

/* Where a dragged email will land: the event it would become, outlined. */
.cr-event.cr-drop-preview {
  left: 0;
  right: 0;
  border: 1px dashed var(--text-blue);
  background: color-mix(in srgb, var(--text-blue) 12%, var(--bg-card));
  pointer-events: none;
}

.cr-event:hover {
  background: color-mix(in srgb, var(--event-color, var(--text-blue)) 26%, var(--bg-card));
}

.cr-event strong {
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cr-event small {
  font-size: 11px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cr-event.past {
  opacity: 0.55;
}

.cr-now {
  position: absolute;
  left: 40px;
  right: 0;
  border-top: 2px solid var(--danger);
  pointer-events: none;
}

.cr-now::before {
  content: '';
  position: absolute;
  left: -4px;
  top: -5px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--danger);
}

.cr-foot {
  border-top: 1px solid var(--border-color);
  padding: 8px 14px;
  font-size: 12.5px;
}

.cr-foot a {
  color: var(--text-blue);
  text-decoration: none;
}

.cr-foot a:hover {
  text-decoration: underline;
}

.cr-details {
  position: absolute;
  left: 8px;
  right: 8px;
  bottom: 44px;
  z-index: var(--z-popover);
  display: grid;
  gap: 8px;
  padding: 14px 14px 12px;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  background: var(--bg-dialog);
  box-shadow: var(--shadow-lg);
}

.cr-details h3 {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  margin: 0;
  padding-right: 24px;
  font-size: 14px;
  overflow-wrap: anywhere;
}

.cr-swatch {
  flex: none;
  width: 10px;
  height: 10px;
  margin-top: 4px;
  border-radius: 3px;
  background: var(--event-color, var(--text-blue));
}

.cr-details dl {
  display: grid;
  grid-template-columns: 64px 1fr;
  gap: 4px 8px;
  margin: 0;
  font-size: 12.5px;
}

.cr-details dt {
  color: var(--text-secondary);
}

.cr-details dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}

.cr-details-close {
  position: absolute;
  top: 8px;
  right: 8px;
}

.cr-details-actions {
  display: flex;
  gap: 6px;
  align-items: center;
}

.cr-secondary {
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 4px 10px;
  font-size: 12px;
  color: var(--text-primary);
  text-decoration: none;
}

.cr-secondary:hover {
  background: var(--bg-hover);
}

.calendar-rail button:focus-visible,
.calendar-rail a:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

/* Narrow windows: float over the content instead of squeezing it. */
@media (max-width: 1100px) {
  .calendar-rail {
    position: absolute;
    top: 0;
    right: 8px;
    bottom: 8px;
    z-index: var(--z-drawer);
    box-shadow: var(--shadow-lg);
  }
}

/* Phones keep the inbox's "next event" chip instead. */
@media (max-width: 760px) {
  .calendar-rail {
    display: none;
  }
}
</style>
