<script setup>
import { computed, ref, watch } from 'vue'
import { taskSlotOnDay, weekAxis } from '../features/calendar/plan'
import { DEFAULT_WORKING_HOURS } from '../features/calendar/workingHours'
import { minutesToTimeString, timeStringToMinutes } from '../utils/calendarTime'

const props = defineProps({
  week: { type: Object, required: true },
  now: { type: Date, required: true },
  today: { type: String, required: true },
  dragging: Object,
  workingHours: { type: Object, default: () => DEFAULT_WORKING_HOURS },
})
const emit = defineEmits(['place'])
const minute = computed(() => props.now.getHours() * 60 + props.now.getMinutes())
const axis = computed(() =>
  weekAxis(props.week.days, props.today, minute.value, props.workingHours),
)
const details = (item) => {
  if (item.taskId) return { name: 'tasks', query: { project: item.projectId, task: item.taskId } }
  const event = item.segmentOf ?? item
  const { date, id } = event.bufferFor ?? event
  return { name: 'calendar', query: { date, event: id } }
}

const preview = ref(null)
watch(
  () => props.dragging,
  () => {
    preview.value = null
  },
)

function dragOver(event, day) {
  if (!props.dragging) return
  event.preventDefault()
  const line = event.currentTarget.querySelector('.timeline')
  const y = event.clientY - line.getBoundingClientRect().top
  // The stacked layout and day headings have no time scale. Offer that
  // day's first gap, with its exact time visible before release.
  const targets = axis.value.targets
  const point =
    y >= 0 && getComputedStyle(line).display === 'block'
      ? targets.reduce((best, next) =>
          Math.abs(next.top - y) < Math.abs(best.top - y) ? next : best,
        )
      : null
  const slot = taskSlotOnDay(
    props.dragging,
    [...day.allDay, ...day.timed],
    day.date,
    props.now,
    point?.minute,
    props.workingHours,
  )
  event.dataTransfer.dropEffect = slot ? 'move' : 'none'
  const minute = slot ? timeStringToMinutes(slot.start) : null
  preview.value = {
    date: day.date,
    minute,
    top: point?.top ?? targets.find((row) => row.minute === minute)?.top ?? 0,
    label: slot ? slot.start + ' · ' + slot.duration + ' min' : 'Unavailable',
  }
}

function leave(event, day) {
  if (preview.value?.date === day.date && !event.currentTarget.contains(event.relatedTarget))
    preview.value = null
}

function drop(event, day) {
  if (!props.dragging) return
  event.preventDefault()
  const target = preview.value
  preview.value = null
  if (target?.date === day.date && target.minute != null)
    emit('place', { date: target.date, minute: target.minute })
}
</script>

<template>
  <div class="week-grid" :style="{ '--days': week.days.length, '--duration': axis.height + 'px' }">
    <div class="clock" aria-hidden="true">
      <span v-for="tick in axis.ticks" :key="tick.text" :style="{ top: tick.top + 'px' }">{{
        tick.text
      }}</span>
    </div>
    <section
      v-for="day in week.days"
      :key="day.date"
      class="day"
      :class="{ today: day.date === today }"
      :aria-label="day.label"
      @dragover="dragOver($event, day)"
      @dragleave="leave($event, day)"
      @drop="drop($event, day)"
    >
      <header>
        <h3>
          <RouterLink
            :to="{ name: 'calendar', query: { date: day.date } }"
            :aria-current="day.date === today ? 'date' : undefined"
            >{{ day.label }}</RouterLink
          >
        </h3>
        <RouterLink
          v-for="item in day.allDay"
          :key="item.id"
          class="banner"
          :class="{ deadline: item.taskId }"
          :to="details(item)"
        >
          {{ item.title }}{{ item.taskId ? ' due' : '' }}
        </RouterLink>
      </header>
      <div class="timeline">
        <div
          v-if="preview?.date === day.date"
          class="drop-preview"
          :class="{ unavailable: preview.minute == null }"
          :style="{ top: preview.top + 'px' }"
        >
          {{ preview.label }}
        </div>
        <div
          v-if="day.date === today"
          class="now"
          :style="{ top: axis.nowTop + 'px', order: minute }"
          :title="'Now ' + minutesToTimeString(minute)"
        >
          <span>Now {{ minutesToTimeString(minute) }}</span>
        </div>
        <RouterLink
          v-for="item in day.timed"
          :key="item.id"
          class="entry"
          :class="{
            appointment: day.date === today && !item.taskId && !item.linkedTask && !item.bufferFor,
            buffer: item.bufferFor,
          }"
          :to="details(item)"
          :style="{ top: axis.positions.get(item) + 'px', order: item.minute }"
          :title="item.title + ' · ' + item.start"
        >
          <strong>{{ item.title }}</strong>
          <time :datetime="day.date + 'T' + item.start">{{ item.start }}</time>
        </RouterLink>
      </div>
    </section>
  </div>
</template>

<style scoped>
.week-grid {
  display: grid;
  grid-template-columns: 64px repeat(var(--days), minmax(0, 1fr));
  grid-template-rows: auto var(--duration);
  column-gap: var(--space-1);
  font-size: 14px;
  line-height: 1.4;
}
.clock {
  grid-row: 2;
  position: relative;
  color: var(--text-secondary);
}
.clock span {
  position: absolute;
  right: 12px;
}
.day {
  display: grid;
  grid-template-rows: subgrid;
  grid-row: 1/3;
  background: var(--bg-input);
  border-radius: var(--radius-row);
  color: var(--text-secondary);
}
.day.today {
  background: var(--sage);
  color: var(--text-primary);
}
header {
  padding: 6px 6px var(--space-1);
  min-height: 112px;
}
a {
  display: flex;
  align-items: center;
  min-height: var(--target-size);
  color: inherit;
  text-decoration: none;
  overflow-wrap: anywhere;
  padding-inline: 6px;
  border-radius: var(--radius-control);
}
h3 {
  font-weight: 400;
  font-size: 15px;
}
.today h3 {
  font-weight: 700;
}
.banner {
  align-items: flex-start;
}
.deadline {
  color: color-mix(in srgb, var(--urgent) 88%, var(--text-primary));
  font-weight: 600;
}
.today .deadline {
  color: color-mix(in srgb, var(--urgent) 74%, var(--text-primary));
}
.timeline {
  position: relative;
}
.drop-preview {
  position: absolute;
  inset-inline: 4px;
  z-index: 1;
  pointer-events: none;
  text-align: center;
  padding: var(--space-1);
  background: var(--light-sage);
  color: var(--cookie-ink);
  font-weight: 600;
  border: 2px dashed var(--heading-accent);
  border-radius: var(--radius-control);
}
.drop-preview.unavailable {
  background: var(--bg-card);
  border-color: var(--urgent);
  color: var(--urgent);
}
.now {
  position: absolute;
  width: 100%;
  height: 2px;
  background: var(--text-primary);
  pointer-events: none;
}
.now span {
  position: absolute;
  clip-path: inset(50%);
  white-space: nowrap;
}
.entry {
  position: absolute;
  inset-inline: 6px;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: center;
  padding: 4px 10px;
  height: 52px;
  background: var(--bg-card);
  color: var(--text-primary);
  border: 1px solid color-mix(in srgb, var(--heading-accent) 58%, var(--bg-card));
}
.entry strong {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-weight: 600;
}
.entry.appointment {
  color: var(--cookie-paper);
  background: var(--cookie-ink);
  border-color: transparent;
}
.entry.buffer {
  border-style: dashed;
}
a:hover,
a:focus-visible {
  text-decoration: underline;
  text-underline-offset: 3px;
}
a:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
@media (max-width: 760px) {
  .week-grid {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }
  .clock {
    display: none;
  }
  .day {
    display: block;
  }
  header {
    min-height: 0;
    padding: 0 var(--space-1);
  }
  .banner {
    align-items: center;
  }
  .timeline {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    padding: 0 var(--space-1) var(--space-1);
  }
  .timeline:not(:has(> *)) {
    display: none;
  }
  .drop-preview {
    position: absolute;
    inset: 0;
    min-height: var(--target-size);
    display: grid;
    align-items: center;
  }
  .day {
    position: relative;
  }
  .timeline:has(.drop-preview) {
    position: static;
  }
  .now,
  .entry {
    position: static;
  }
  .now {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    padding: 0 6px;
    height: auto;
    background: none;
    font-weight: 600;
  }
  .now span {
    clip-path: none;
    position: static;
  }
  .now::after {
    content: '';
    flex: 1;
    height: 2px;
    background: currentColor;
  }
  .entry {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    height: auto;
    gap: var(--space-1);
  }
  .entry strong {
    white-space: normal;
  }
}
</style>
