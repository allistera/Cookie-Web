<script setup>
import { computed, onMounted, ref } from 'vue'

import { hasBuffers } from '../features/calendar/travelTime'
import { gapLabel, gapsBetween } from '../utils/calendarGaps'
import { assignLanes } from '../utils/calendarLanes'
import {
  DAY_MINUTES,
  END_HOUR,
  START_HOUR,
  TIME_FMT,
  dayShare,
  eventColorVars,
  eventTimeRange,
  formatLongDate,
  minutesToTimeString,
  parseStart,
  taskEventIcon,
  timeLabel,
} from '../utils/calendarTime'

// The Calendar view's day: its all-day banner and a strip holding the whole
// day, time running left to right, that is swiped through the hours.
const props = defineProps({
  date: { type: Date, required: true },
  // The day's timed and all-day pieces of the visible events.
  events: { type: Array, required: true },
  allDayEvents: { type: Array, required: true },
  // Calendar id to colour, for each chip's tint.
  colors: { type: Map, required: true },
  isToday: { type: Boolean, default: false },
  now: { type: Date, required: true },
  // The range dragged out or dropped onto the lane, and an event being
  // carried along it (useCalendarDrag).
  preview: { type: Object, default: null },
  moveDraft: { type: Object, default: null },
  // The pointer handlers of useCalendarDrag.
  drag: { type: Object, required: true },
})

const emit = defineEmits(['edit', 'open', 'toggle-task'])

// Where a time sits along the lane: its share of the day.
const dayOffset = dayShare

const dayHours = Array.from({ length: 25 }, (_, hour) => hour)
// How many times wider than its frame the day strip is, so the frame shows
// the working hours' worth of it at a time.
const DAY_ZOOM = 24 / (END_HOUR - START_HOUR)

const colorVars = (event) => eventColorVars(props.colors, event)

// The day's timed events, clipped to the day. Events that overlap
// share the lane's height in stacked rows instead of covering each other.
const dayEventItems = computed(() => {
  const items = props.events.map((event) => {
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
    ...colorVars(event),
  }
}

const dayDragPreviewStyle = computed(() => {
  const range = props.preview
  if (!range) return null
  return { left: dayOffset(range.start), width: dayShare(range.end - range.start) }
})

const dayMovePreview = computed(() => {
  const draft = props.moveDraft
  if (!draft?.dragging) return null
  const { event, startMinutes } = draft
  const end = Math.min(startMinutes + Number(event.duration), DAY_MINUTES)
  return {
    event,
    time: eventTimeRange({ ...event, start: minutesToTimeString(startMinutes) }),
    style: {
      left: dayOffset(startMinutes),
      width: dayShare(end - startMinutes),
      ...colorVars(event),
    },
  }
})

const nowLabel = computed(() => TIME_FMT.format(props.now))
const dayCurrentTimeStyle = computed(() => ({
  left: dayOffset(props.now.getHours() * 60 + props.now.getMinutes()),
}))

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
onMounted(() => scrollDayTo(START_HOUR * 60))

defineExpose({ revealDayTime })
</script>

<template>
  <section class="day-calendar calendar-surface" aria-label="Day view">
    <h2 class="section-title">{{ formatLongDate(date) }}</h2>
    <div v-if="allDayEvents.length" class="all-day-row" role="group" aria-label="All-day events">
      <button
        v-for="event in allDayEvents"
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
          class="material-symbols-outlined task-event-icon task-event-check"
          role="checkbox"
          tabindex="0"
          :aria-checked="event.done"
          :aria-label="`Complete ${event.title}`"
          @mousedown.stop
          @click.stop="emit('toggle-task', event)"
          @keydown.enter.stop.prevent="emit('toggle-task', event)"
          @keydown.space.stop.prevent="emit('toggle-task', event)"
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
        @mousedown.self="(event) => drag.beginDrag(event, date, 'day')"
        @dragover="(event) => drag.overSomedayDrop(event, 'day')"
        @dragleave="drag.leaveSomedayDrop"
        @drop="(event) => drag.dropSomedayTask(event, 'day')"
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
              'travel-buffer': item.event.bufferFor,
              'has-travel': hasBuffers(item.event),
              'task-done': item.event.done,
              moving: dayMovePreview?.event.id === item.event.id,
            },
          ]"
          :title="
            item.event.bufferFor
              ? item.event.title + ' · ' + item.event.duration + ' min'
              : undefined
          "
          :style="dayEventStyle(item)"
          @mousedown="(event) => drag.beginEventMove(event, item)"
          @click="emit('open', item.event)"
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
                @click.stop="emit('toggle-task', item.event)"
                @keydown.enter.stop.prevent="emit('toggle-task', item.event)"
                @keydown.space.stop.prevent="emit('toggle-task', item.event)"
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
          v-if="isToday"
          class="current-time-line day-current-time"
          :style="dayCurrentTimeStyle"
          :aria-label="`Current time ${nowLabel}`"
        >
          <span></span>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.day-calendar {
  flex: 1 0 auto;
  display: flex;
  flex-direction: column;
}

.day-calendar > h2 {
  flex: 0 0 auto;
  padding: 16px 36px;
  border-bottom: 1px solid var(--calendar-line);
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
  font-variant-numeric: tabular-nums;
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
  font-variant-numeric: tabular-nums;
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
</style>

<style scoped src="./calendarEvents.css"></style>

<style scoped>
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
</style>

<style scoped src="./calendarTasks.css"></style>
