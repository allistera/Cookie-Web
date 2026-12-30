<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  browserTimeZone,
  calendarEventsUrl,
  calendarSession,
  isCalendarSessionCurrent,
  useCalendars,
} from '../composables/useCalendars'
import { eveningPlan, freeTime } from '../features/mail/eveningReview'
import { addDays, toIso } from '../features/tasks/taskSchedule'
import { TASKS_API_URL } from '../lib/apiWorkers'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { useInboxStore } from '../stores/inbox'

const props = defineProps({
  now: { type: Date, required: true },
  version: { type: Number, required: true },
})
const store = useInboxStore()
const { workingHours, loadCalendars } = useCalendars(
  (init) => store.authHeaders(init),
  () => {},
)
const day = toIso(props.now)
const generation = store.composeGeneration
const review = ref(null)
const events = ref(null)
const plan = computed(
  () =>
    review.value &&
    events.value &&
    eveningPlan(review.value, events.value, props.now, workingHours.value),
)
const expanded = ref(false)
const failed = ref(false)
const saving = ref(false)
const message = ref('')
let sequence = 0
let disposed = false

function current() {
  return !disposed && generation === store.composeGeneration && day === toIso(new Date())
}
function count(n, noun) {
  return `${n} ${noun}${n === 1 ? '' : 's'}`
}
function weekday(date) {
  return new Date(`${date}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long' })
}

async function refresh() {
  const request = ++sequence
  const session = calendarSession()
  const valid = () => request === sequence && current() && isCalendarSessionCurrent(session)
  try {
    const headers = await store.authHeaders()
    if (!valid()) return false
    // Include meetings already in progress and departures for the day after tomorrow.
    const [summary, calendar] = await Promise.all([
      jsonRequest(`${TASKS_API_URL}/tasks/evening`, {
        ...UNTRACKED,
        headers,
        params: { date: day, timeZone: browserTimeZone() },
      }),
      jsonRequest(calendarEventsUrl(addDays(day, -30), addDays(day, 2)), {
        ...UNTRACKED,
        headers,
      }).catch(() => null),
    ])
    if (!valid()) return false
    review.value = summary
    events.value =
      Array.isArray(calendar?.events) && !calendar.googleError && !calendar.truncated
        ? calendar.events
        : null
    failed.value = false
    return Boolean(events.value)
  } catch {
    if (valid()) {
      review.value = null
      events.value = null
      failed.value = true
    }
    return false
  }
}

function reload() {
  if (!saving.value) void refresh()
}
watch([() => props.version, () => Math.floor(props.now.getTime() / 300000)], reload)
onMounted(() => {
  void loadCalendars()
  reload()
  window.addEventListener('focus', reload)
})
onUnmounted(() => {
  disposed = true
  window.removeEventListener('focus', reload)
})

async function schedule(task) {
  if (saving.value || !current()) return
  saving.value = true
  message.value = ''
  const session = calendarSession()
  try {
    // Check for calendar edits as well as the atomic task conditions on PATCH.
    const ready = await refresh()
    const suggestion = plan.value?.suggestions.find((item) => item.id === task.id)
    if (
      !ready ||
      !suggestion ||
      ['start', 'end', 'dueDate', 'content', 'durationMinutes'].some(
        (key) => suggestion[key] !== task[key],
      )
    ) {
      message.value =
        'The plan changed or could not be verified. Review it again before scheduling.'
      return
    }
    const headers = await store.authHeaders({ 'Content-Type': 'application/json' })
    if (!current() || !isCalendarSessionCurrent(session)) return
    await jsonRequest(`${TASKS_API_URL}/task-items`, {
      method: 'PATCH',
      headers,
      body: {
        id: task.id,
        dueDate: plan.value.tomorrow,
        dueTime: task.start,
        timeZone: browserTimeZone(),
        ifOpen: true,
        ifDueDate: task.dueDate,
        ifUnscheduled: true,
      },
    })
    if (!current()) return
    message.value = `Scheduled “${task.content}” for tomorrow at ${task.start}.`
    void store.loadTasks({ force: true })
    await refresh()
  } catch (error) {
    message.value =
      error.status === 409
        ? 'This task has changed. Review the updated plan.'
        : 'Could not schedule this task. Please try again.'
    await refresh()
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="ai-card evening-review" aria-labelledby="review-heading">
    <header class="card-header">
      <h2 id="review-heading">Your day in review</h2>
      <button
        v-if="plan"
        type="button"
        class="btn btn-primary"
        :aria-expanded="expanded"
        @click="expanded = !expanded"
      >
        <span class="material-symbols-outlined" aria-hidden="true">event_available</span> Plan
        Tomorrow
      </button>
    </header>
    <div class="review-body">
      <template v-if="review">
        <p>
          You completed <strong>{{ count(review.completed, 'task') }}</strong> and cleared
          <strong>{{ count(review.cleared, 'email') }}</strong>.
          <template v-if="plan"
            ><strong>{{ count(plan.ended, 'meeting') }}</strong> ended.</template
          >
        </p>
        <p>
          <RouterLink to="/commitments">{{ count(review.outstanding, 'commitment') }}</RouterLink>
          {{ review.outstanding === 1 ? 'remains' : 'remain' }} outstanding.
          <template v-if="plan"
            >Tomorrow has <strong>{{ count(plan.meetings, 'meeting') }}</strong> and approximately
            <strong>{{ freeTime(plan.free) }}</strong> of free time between
            {{ workingHours.start }} and {{ workingHours.end }}.</template
          >
        </p>
        <p v-if="review.reminder" class="reminder">
          <span class="material-symbols-outlined" aria-hidden="true">notifications</span
          ><span>{{ review.reminder.title }} · Due {{ weekday(review.reminder.date) }}</span>
        </p>
      </template>
      <p v-else-if="!failed" role="status">Loading your review…</p>
      <div v-if="failed || (review && !plan)" class="notice">
        <p>
          {{
            failed
              ? 'Your review is unavailable.'
              : 'Calendar details and planning are unavailable.'
          }}
        </p>
        <button type="button" class="btn btn-secondary" @click="reload">Retry</button>
      </div>
      <p v-if="message" role="status">{{ message }}</p>
    </div>
    <div v-if="expanded && plan" class="planner">
      <h3>Suggested schedule for {{ weekday(plan.tomorrow) }}</h3>
      <p>
        Tasks due by tomorrow use their estimates or 30 minutes by default. Scheduling moves the
        task’s due date and time.
      </p>
      <ul v-if="plan.suggestions.length">
        <li v-for="task in plan.suggestions" :key="task.id">
          <strong>{{ task.start }}–{{ task.end }}</strong>
          <span>{{ task.content }}<small>Due {{ task.dueDate }}</small></span>
          <button
            type="button"
            class="btn btn-secondary"
            :aria-label="`Schedule ${task.content} at ${task.start}`"
            :disabled="saving"
            @click="schedule(task)"
          >
            Schedule
          </button>
        </li>
      </ul>
      <p v-else>
        {{
          review.candidates.length
            ? 'No free slot fits the remaining tasks.'
            : 'No unscheduled, unblocked one-off tasks are due by tomorrow.'
        }}
      </p>
    </div>
  </section>
</template>

<style scoped>
.evening-review {
  overflow-wrap: anywhere;
}
.card-header,
.notice,
li,
.reminder {
  display: flex;
  align-items: center;
  gap: 12px;
}
.card-header,
.notice,
li {
  flex-wrap: wrap;
  justify-content: space-between;
}
.review-body,
.planner {
  display: grid;
  gap: 10px;
  padding: 18px 24px;
  line-height: 1.6;
  color: var(--text-secondary);
}
strong,
h3,
li {
  color: var(--text-primary);
  font-weight: 600;
}
a {
  color: var(--text-blue);
}
.reminder {
  color: var(--text-primary);
}
.reminder .material-symbols-outlined {
  color: var(--text-blue);
}
.planner {
  border-top: 1px solid var(--border-color);
}
h3 {
  font-size: var(--section-title-size);
}
ul {
  list-style: none;
  padding: 0;
}
li {
  border-top: 1px solid var(--border-color);
  padding: 12px 0;
  font-weight: 400;
}
li strong {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
li span {
  flex: 1 1 12rem;
  min-width: 0;
}
small {
  display: block;
  color: var(--text-secondary);
}
</style>
