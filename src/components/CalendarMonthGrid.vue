<script setup>
import { computed } from 'vue'

import { hasBuffers } from '../features/calendar/travelTime'
import { dateKey } from '../utils/calendarDates'
import {
  addDays,
  eventColorVars,
  formatLongDate,
  startOfWeek,
  taskEventIcon,
} from '../utils/calendarTime'

// The Calendar view's month: six weeks or fewer of day cells listing each
// day's events. A date opens that day.
const props = defineProps({
  // Any date in the month shown.
  date: { type: Date, required: true },
  // Every visible event piece, all-day and timed.
  events: { type: Array, required: true },
  colors: { type: Map, required: true },
  todayKey: { type: String, required: true },
})

const emit = defineEmits(['edit', 'show-day'])

const colorVars = (event) => eventColorVars(props.colors, event)
const isToday = (date) => dateKey(date) === props.todayKey
const isCurrentMonth = (date) => date.getMonth() === props.date.getMonth()

const monthDays = computed(() => {
  const first = new Date(props.date.getFullYear(), props.date.getMonth(), 1)
  const last = new Date(props.date.getFullYear(), props.date.getMonth() + 1, 0)
  const gridStart = startOfWeek(first)
  const gridEndKey = dateKey(addDays(startOfWeek(last), 6))
  const days = []
  for (let date = gridStart; dateKey(date) <= gridEndKey; date = addDays(date, 1)) days.push(date)
  return days
})

// One O(N) bucketing pass instead of a full-array filter per month cell —
// the 42-cell month grid made that O(42×N) on every render.
const eventsByDate = computed(() => {
  const byDate = new Map()
  for (const event of props.events) {
    const bucket = byDate.get(event.date)
    if (bucket) bucket.push(event)
    else byDate.set(event.date, [event])
  }
  return byDate
})
const EMPTY_EVENTS = []
const eventsForDate = (date) => eventsByDate.value.get(dateKey(date)) ?? EMPTY_EVENTS
</script>

<template>
  <section class="month-calendar calendar-surface" aria-label="Month view">
    <div class="month-weekdays" aria-hidden="true">
      <span v-for="day in ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']" :key="day">
        {{ day }}
      </span>
    </div>
    <div class="month-grid">
      <article
        v-for="day in monthDays"
        :key="dateKey(day)"
        class="month-day"
        :class="{ muted: !isCurrentMonth(day) }"
      >
        <button
          type="button"
          class="month-date"
          :class="{ today: isToday(day) }"
          :aria-label="`View ${formatLongDate(day)}`"
          @click="emit('show-day', day)"
        >
          {{ day.getDate() }}
        </button>
        <div class="month-events">
          <button
            v-for="event in eventsForDate(day)"
            :key="event.id"
            type="button"
            class="month-event"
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
            <span
              v-if="hasBuffers(event)"
              class="material-symbols-outlined task-event-icon"
              aria-label="Includes preparation or travel time"
              title="Includes preparation or travel time"
              >schedule</span
            >
            {{ event.title }}
          </button>
        </div>
      </article>
    </div>
  </section>
</template>

<style scoped src="./calendarEvents.css"></style>

<style scoped>
.month-weekdays span {
  color: var(--calendar-label);
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  letter-spacing: 0.5px;
  text-transform: uppercase;
}

.month-date.today {
  background: var(--calendar-emphasis);
  color: var(--calendar-on-emphasis);
}

.month-calendar {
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
  border-radius: var(--radius-control);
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
</style>

<style scoped src="./calendarTasks.css"></style>
