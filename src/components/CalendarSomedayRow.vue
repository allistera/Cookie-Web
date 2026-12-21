<script setup>
// Tasks put off to Someday, along the foot of the calendar: each can be
// ticked off, opened, or dragged onto a day.
defineProps({
  tasks: { type: Array, required: true },
})

const emit = defineEmits(['toggle', 'open', 'drag-start', 'drag-end'])
</script>

<template>
  <section class="someday-strip" aria-label="Someday tasks">
    <span class="someday-label">Someday:</span>
    <ul class="someday-list">
      <li v-for="task in tasks" :key="task.id" class="someday-task" :class="{ done: task.done }">
        <button
          type="button"
          class="someday-check"
          role="checkbox"
          :aria-checked="task.done"
          :aria-label="`Complete ${task.content}`"
          @click="emit('toggle', task)"
        >
          <svg v-if="task.done" viewBox="0 0 16 16" aria-hidden="true">
            <path d="m3.5 8 2.7 2.7 6.3-6.2" />
          </svg>
        </button>
        <button
          type="button"
          class="someday-title"
          :draggable="!task.done"
          @click="emit('open', task.id)"
          @dragstart="emit('drag-start', $event, task)"
          @dragend="emit('drag-end')"
        >
          {{ task.content }}
        </button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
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
</style>
