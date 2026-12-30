<script setup>
import { computed, onMounted, toRef } from 'vue'

import { useCalendars } from '../composables/useCalendars'
import { useCapacityEvents } from '../composables/useCapacityEvents'
import { formatDisplayTime, weekdayNameOf } from '../features/calendar/workingHours'
import { UNESTIMATED_MINUTES, capacityLine, dayCapacity } from '../features/tasks/dailyCapacity'
import { useInboxStore } from '../stores/inbox'

// One day's tasks against the time its calendar leaves free, shown above
// Today and under each day of Upcoming. It turns amber when the tasks do not
// fit, and says nothing on a day with no tasks.
const props = defineProps({
  // The day weighed and the local date, both YYYY-MM-DD.
  date: { type: String, required: true },
  today: { type: String, required: true },
  // The open tasks to do that day.
  tasks: { type: Array, required: true },
  // More of the list is still to be loaded, so the tasks are a least amount.
  more: Boolean,
})

const inbox = useInboxStore()
const { workingHours, loadCalendars } = useCalendars(
  (init) => inbox.authHeaders(init),
  () => {},
)
onMounted(() => {
  void loadCalendars()
})
const { eventsByDay, nowMinutes, isLoaded, isPartial } = useCapacityEvents(toRef(props, 'today'))

const capacity = computed(() =>
  dayCapacity({
    tasks: props.tasks,
    events: eventsByDay.value.get(props.date) ?? [],
    nowMinutes: props.date === props.today ? nowMinutes.value : null,
    date: props.date,
    workingHours: workingHours.value,
  }),
)
const isOver = computed(() => isLoaded.value && capacity.value.overMinutes > 0)
const line = computed(() => {
  const text = capacityLine(capacity.value, isLoaded.value)
  return text && props.more ? `At least ${text}` : text
})
// How the line was arrived at: shown on hover, and read out after it.
const note = computed(() => {
  const count = capacity.value.unestimated
  const parts = [
    capacity.value.workingDay
      ? `Free time is ${formatDisplayTime(workingHours.value.start)} to ${formatDisplayTime(workingHours.value.end)}, less your calendar events.`
      : `${weekdayNameOf(props.date) || 'This day'} is outside your working days.`,
  ]
  if (count) {
    parts.push(
      `${count} ${count === 1 ? 'task has' : 'tasks have'} no estimate and ${
        count === 1 ? 'is' : 'are'
      } counted as ${UNESTIMATED_MINUTES} minutes${count === 1 ? '' : ' each'}.`,
    )
  }
  if (props.more) parts.push('Only the tasks loaded so far are counted.')
  if (isPartial.value) parts.push('Some calendar events could not be loaded.')
  return parts.join(' ')
})
</script>

<template>
  <p
    v-if="line"
    class="daily-capacity"
    :class="{ over: isOver }"
    :title="note"
    data-testid="daily-capacity"
  >
    <span v-if="isOver" class="visually-hidden">Overcommitted: </span>{{ line
    }}<span v-if="isLoaded" class="visually-hidden">. {{ note }}</span>
  </p>
</template>

<style scoped>
.daily-capacity {
  margin: 4px 0 0;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 400;
}

.daily-capacity.over {
  color: var(--schedule-line);
  font-weight: 500;
}
</style>
