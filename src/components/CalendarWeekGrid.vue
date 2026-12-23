<script setup>
import { computed } from 'vue'

import { hasBuffers } from '../features/calendar/travelTime'
import { dateKey } from '../utils/calendarDates'
import { assignLanes } from '../utils/calendarLanes'
import {
  END_HOUR,
  START_HOUR,
  TIME_FMT,
  WEEK_HOUR_HEIGHT,
  eventColorVars,
  eventTime,
  formatWeekdayShort,
  parseStart,
  taskEventIcon,
  timeLabel,
} from '../utils/calendarTime'

// The Calendar view's week: seven columns over the working hours, with an
// all-day banner under the day headings.
const props = defineProps({
  // The week's seven dates, Monday first.
  days: { type: Array, required: true },
  // The visible events' timed and all-day pieces.
  timedEvents: { type: Array, required: true },
  allDayEvents: { type: Array, required: true },
  colors: { type: Map, required: true },
  todayKey: { type: String, required: true },
  now: { type: Date, required: true },
  // The range dragged out or dropped onto the grid (useCalendarDrag).
  preview: { type: Object, default: null },
  drag: { type: Object, required: true },
})

const emit = defineEmits(['edit'])

const hours = Array.from({ length: END_HOUR - START_HOUR + 1 }, (_, index) => START_HOUR + index)
const weekBodyHeight = (END_HOUR - START_HOUR) * WEEK_HOUR_HEIGHT

const colorVars = (event) => eventColorVars(props.colors, event)
const isToday = (date) => dateKey(date) === props.todayKey

const allDayEventsForWeek = computed(() =>
  props.days.map((date) => props.allDayEvents.filter((event) => event.date === dateKey(date))),
)

// The week grid previously filtered every timed event against all seven day
// keys inline in the template — O(events × 7) per render, and drag-to-create
// re-renders on every snapped mousemove.
const weekDateKeys = computed(() => new Set(props.days.map(dateKey)))
const weekTimedEvents = computed(() =>
  props.timedEvents.filter((event) => weekDateKeys.value.has(event.date)),
)

const weekDayIndexByKey = computed(
  () => new Map(props.days.map((date, index) => [dateKey(date), index])),
)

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
    height: `${Math.max(((clippedEnd - clippedStart) / 60) * hourHeight, event.bufferFor || hasBuffers(event) ? 2 : 38)}px`,
    ...colorVars(event),
  }
}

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

const weekDragPreviewStyle = computed(() => {
  const range = props.preview
  if (!range) return null
  const dayIndex = weekDayIndexByKey.value.get(dateKey(range.date)) ?? -1
  return {
    top: `${(range.start - START_HOUR * 60) * (WEEK_HOUR_HEIGHT / 60)}px`,
    height: `${Math.max((range.end - range.start) * (WEEK_HOUR_HEIGHT / 60), 6)}px`,
    left: `calc(${(dayIndex * 100) / 7}% + 8px)`,
    width: 'calc(100% / 7 - 16px)',
  }
})

const nowMinutes = computed(() => props.now.getHours() * 60 + props.now.getMinutes())
// Hide the week's line entirely when the wall clock falls outside its
// 8 AM–7 PM grid, rather than clamping it to the edges.
const nowVisible = computed(
  () => nowMinutes.value >= START_HOUR * 60 && nowMinutes.value <= END_HOUR * 60,
)
const nowLabel = computed(() => TIME_FMT.format(props.now))
const todayWeekIndex = computed(() => props.days.findIndex((date) => isToday(date)))
const weekCurrentTimeStyle = computed(() => ({
  top: `${(nowMinutes.value - START_HOUR * 60) * (WEEK_HOUR_HEIGHT / 60)}px`,
  left: `calc(${todayWeekIndex.value} * (100% / 7))`,
  width: 'calc(100% / 7)',
}))
</script>

<template>
  <section class="week-calendar calendar-surface" aria-label="Week view">
    <div class="week-day-header">
      <div class="week-time-spacer"></div>
      <div v-for="date in days" :key="dateKey(date)" class="week-day-heading">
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
        :key="dateKey(days[index])"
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
          :style="colorVars(event)"
          @click="emit('edit', event)"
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
        @dragover="(event) => drag.overSomedayDrop(event, 'week')"
        @dragleave="drag.leaveSomedayDrop"
        @drop="(event) => drag.dropSomedayTask(event, 'week')"
      >
        <div
          v-for="date in days"
          :key="dateKey(date)"
          class="week-day-column"
          @mousedown="(event) => drag.beginDrag(event, date, 'week')"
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
            {
              'task-event': item.event.kind === 'task',
              'travel-buffer': item.event.bufferFor,
              'task-done': item.event.done,
            },
          ]"
          :title="
            item.event.bufferFor
              ? item.event.title + ' · ' + item.event.duration + ' min'
              : undefined
          "
          :style="weekEventStyle(item)"
          @click="emit('edit', item.event)"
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
</template>

<style scoped src="./calendarEvents.css"></style>

<style scoped>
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

.week-calendar {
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

.week-day-heading > span {
  color: var(--calendar-label);
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  letter-spacing: 0.5px;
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

.week-day-heading strong.today {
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
  font-variant-numeric: tabular-nums;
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
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  opacity: 0.8;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>

<style scoped src="./calendarTasks.css"></style>
