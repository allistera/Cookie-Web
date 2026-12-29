<script setup>
import { computed } from 'vue'
import { weekAxis } from '../features/calendar/plan'
import { minutesToTimeString } from '../utils/calendarTime'

const props = defineProps({
  week: { type: Object, required: true },
  now: { type: Date, required: true },
  today: { type: String, required: true },
})
const minute = computed(() => props.now.getHours() * 60 + props.now.getMinutes())
const axis = computed(() => weekAxis(props.week.days, props.today, minute.value))
const details = (item) => {
  if (item.taskId) return { name: 'tasks', query: { project: item.projectId, task: item.taskId } }
  const event = item.segmentOf ?? item
  const { date, id } = event.bufferFor ?? event
  return { name: 'calendar', query: { date, event: id } }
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
