<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import PlanWeek from '../components/PlanWeek.vue'
import ProjectsTree from '../components/ProjectsTree.vue'
import { usePlan } from '../composables/usePlan'
import { dueText } from '../features/calendar/plan'
import { blockedLine, isBlocked } from '../features/tasks/taskDependencies'
import { timeStringToMinutes } from '../utils/calendarTime'
import { addDays } from '../features/tasks/taskSchedule'

const route = useRoute()
const router = useRouter()
const activeTab = computed(() => (route.params.tab === 'projects' ? 'projects' : 'week'))

const {
  now,
  today,
  currentWeek,
  monday,
  week,
  workingHours,
  tasks: planTasks,
  plan,
  destination,
  moveWeek,
  selectWeekOf,
  tasksFailed,
  incomplete,
  loading,
  saving,
  reload,
  reloadTasks,
  addTask,
  addError,
  schedule,
} = usePlan()
const title = computed(() => {
  if (monday.value === currentWeek.value) return 'This week'
  if (monday.value === addDays(currentWeek.value, 7)) return 'Next week'
  if (monday.value === addDays(currentWeek.value, -7)) return 'Last week'
  return 'Week of ' + week.value.start
})
const empty = computed(() =>
  week.value.days.every((day) => !day.allDay.length && !day.timed.length),
)
const text = ref('')
const input = ref(null)
const tasks = ref(null)
const disabled = computed(
  () =>
    !!saving.value || loading.value || incomplete.value || tasksFailed.value || !destination.value,
)
const dragging = ref(null)
const editing = ref(null)
const selectedDay = ref('')
const selectedTime = ref('')

watch(monday, () => {
  editing.value = null
  dragging.value = null
})

function beginDrag(event, task) {
  if (disabled.value || isBlocked(task)) return event.preventDefault()
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('application/x-cookie-plan-task', task.id)
  dragging.value = task
}

function place(target) {
  const task = dragging.value
  dragging.value = null
  if (task && !disabled.value) void schedule(task.id, target)
}

function choose(task) {
  editing.value = editing.value === task.id ? null : task.id
  selectedDay.value = week.value.days.find((day) => day.date >= today.value)?.date ?? ''
  selectedTime.value = ''
}
async function add(asTitle = false) {
  if (await addTask(text.value, asTitle)) text.value = ''
  await nextTick()
  input.value?.focus()
}
async function find(id, index, target) {
  await schedule(id, target)
  if (!plan.value.waiting.some((task) => task.id === id)) editing.value = null
  await nextTick()
  const rows = tasks.value?.querySelectorAll('li')
  const row = rows?.[index] || rows?.[index - 1]
  const next = row?.querySelector('.find:enabled') || row?.querySelector('a') || input.value
  next?.focus({ preventScroll: true })
}
function seeInWeek(date) {
  if (date) selectWeekOf(date)
  void router.push('/plan')
}
function updateTasks(next) {
  planTasks.value = next
}
</script>

<template>
  <div class="plan-view">
    <nav class="plan-tabs" aria-label="Plan views">
      <RouterLink to="/plan" :aria-current="activeTab === 'week' ? 'page' : undefined"
        >Week</RouterLink
      >
      <RouterLink to="/plan/projects" :aria-current="activeTab === 'projects' ? 'page' : undefined"
        >Projects</RouterLink
      >
    </nav>
    <ProjectsTree
      v-if="activeTab === 'projects'"
      :tasks="planTasks"
      :today="today"
      :planned-by-task-id="plan.plannedByTaskId"
      :loading="loading"
      :failed="tasksFailed"
      :saving="saving"
      :can-schedule="Boolean(destination) && !incomplete && !tasksFailed"
      @reload="reloadTasks"
      @find-time="schedule($event)"
      @see-in-week="seeInWeek"
      @tasks-updated="updateTasks"
    />
    <div v-else class="plan-grid">
      <h1>{{ title }}</h1>
      <section class="tasks" aria-labelledby="plan-tasks">
        <h2 id="plan-tasks">Tasks without a time</h2>
        <p v-if="tasksFailed" role="alert">
          Couldn’t load all tasks. <button type="button" @click="reload">Try again</button>
        </p>
        <p v-else-if="loading && !plan.waiting.length" role="status">Checking tasks…</p>
        <p v-else-if="!plan.waiting.length" role="status">No tasks need a time.</p>
        <ul ref="tasks">
          <li
            v-for="(task, index) in plan.waiting"
            :key="task.id"
            :draggable="!disabled && !isBlocked(task)"
            @dragstart="beginDrag($event, task)"
            @dragend="dragging = null"
          >
            <div class="task-heading">
              <RouterLink
                draggable="false"
                :to="{
                  name: 'tasks',
                  query: { project: task.projectId ?? 'inbox', task: task.id },
                }"
                class="task-name"
                >{{ task.content }}</RouterLink
              >
              <button
                v-if="!isBlocked(task)"
                class="grip"
                type="button"
                :disabled="disabled"
                :aria-label="'Choose a time for ' + task.content"
                title="Drag to the calendar or choose a time"
                :aria-expanded="editing === task.id"
                @click="choose(task)"
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 20 20"
                  width="20"
                  height="20"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                >
                  <path d="M7 4h.1M13 4h.1M7 10h.1M13 10h.1M7 16h.1M13 16h.1" />
                </svg>
              </button>
            </div>
            <time
              v-if="dueText(task, today)"
              :datetime="task.dueDate"
              :class="{ overdue: task.dueDate < today }"
              >{{ dueText(task, today) }}</time
            >
            <p v-if="isBlocked(task)">{{ blockedLine(task) }}</p>
            <form
              v-else-if="editing === task.id"
              class="choose"
              @submit.prevent="
                find(task.id, index, {
                  date: selectedDay,
                  minute: timeStringToMinutes(selectedTime),
                })
              "
              @keydown.esc.prevent="editing = null"
            >
              <select v-model="selectedDay" aria-label="Day" required>
                <option
                  v-for="day in week.days"
                  :key="day.date"
                  :value="day.date"
                  :disabled="day.date < today"
                >
                  {{ day.label }}
                </option>
              </select>
              <input
                v-model="selectedTime"
                type="time"
                step="900"
                :min="workingHours.start"
                :max="workingHours.end"
                required
                aria-label="Start time"
              />
              <button type="submit" class="find" :disabled="disabled">Schedule</button>
              <button type="button" @click="editing = null">Cancel</button>
            </form>
            <button
              v-else
              type="button"
              class="find"
              :aria-label="'Find a time for ' + task.content"
              :title="destination ? 'Book time in ' + destination.name : undefined"
              :disabled="disabled"
              @click="find(task.id, index)"
            >
              {{ saving === task.id ? 'Checking…' : 'Find a time' }}
            </button>
          </li>
        </ul>
        <p v-if="!loading && !incomplete && !destination" role="status">
          <RouterLink to="/settings/calendar">Choose a writable calendar</RouterLink> to find a
          time.
        </p>
        <p v-else-if="destination?.source === 'google' && plan.waiting.length">
          Time will be booked on {{ destination.name }} in Google Calendar.
        </p>
        <form @submit.prevent="add()">
          <label for="plan-task">Add a task</label>
          <div class="plan-input">
            <input
              id="plan-task"
              ref="input"
              v-model="text"
              autocomplete="off"
              placeholder="What needs doing?"
              :readonly="saving === 'add'"
              @input="addError = ''"
            />
            <button v-if="text.trim()" type="submit" :disabled="!!saving" aria-label="Save task">
              <svg
                viewBox="0 0 24 24"
                width="20"
                height="20"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                aria-hidden="true"
              >
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
          </div>
          <p v-if="saving === 'add'" role="status">Adding task…</p>
          <p v-if="addError" role="alert">
            {{ addError }}
            <button type="button" :disabled="!!saving" @click="add(true)">Add title only</button>
          </p>
        </form>
        <div class="more">
          <RouterLink :to="{ name: 'tasks' }">All tasks</RouterLink>
          <RouterLink
            :to="{ name: 'calendar', query: { date: monday === currentWeek ? today : monday } }"
            >Full calendar</RouterLink
          >
        </div>
      </section>

      <nav aria-label="Choose a week">
        <span aria-live="polite">{{ week.range }}</span>
        <button
          v-if="monday !== currentWeek"
          type="button"
          class="reset"
          :disabled="!!saving"
          @click="moveWeek(0)"
        >
          This week
        </button>
        <button
          v-for="step in [-1, 1]"
          :key="step"
          type="button"
          :aria-label="step === -1 ? 'Previous week' : 'Next week'"
          :disabled="!!saving"
          @click="moveWeek(step)"
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path :d="step === -1 ? 'M15 6l-6 6 6 6' : 'M9 6l6 6-6 6'" />
          </svg>
        </button>
      </nav>

      <section class="schedule" aria-label="Week">
        <p v-if="incomplete" role="alert">
          Some events may be missing. <button type="button" @click="reload">Try again</button>
        </p>
        <p v-else-if="loading && empty" role="status">Loading your week…</p>
        <p v-else-if="empty && !tasksFailed" role="status">Nothing planned this week.</p>
        <PlanWeek
          :week="week"
          :today="today"
          :now="now"
          :dragging="dragging"
          :working-hours="workingHours"
          @place="place"
        />
      </section>
    </div>
  </div>
</template>

<style scoped>
.plan-view {
  flex: 1;
  overflow: auto;
  color: var(--text-primary);
  font-size: var(--font-body);
  line-height: 1.5;
  display: flex;
  flex-direction: column;
}
.plan-tabs {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-4) 0;
  width: min(100%, 1552px);
  margin-inline: auto;
  flex: none;
}
.plan-tabs a {
  justify-content: center;
  min-width: var(--target-size);
  min-height: var(--target-size);
  color: var(--text-secondary);
  font-weight: 600;
  border-bottom: 2px solid transparent;
  text-decoration: none;
}
.plan-tabs a[aria-current],
.plan-tabs a:hover {
  color: var(--text-primary);
  border-color: currentColor;
}
.plan-grid {
  display: grid;
  grid-template-columns: minmax(232px, 21.75%) minmax(0, 1fr);
  gap: var(--space-2) var(--space-4);
  padding: var(--space-3) var(--space-4) var(--space-4);
  width: min(100%, 1552px);
  margin-inline: auto;
}
h1 {
  font-size: 32px;
  font-weight: 700;
  line-height: 1.15;
  align-self: center;
  letter-spacing: var(--heading-tracking);
}
.plan-grid nav,
button,
a,
.plan-input {
  display: flex;
  align-items: center;
  min-height: var(--target-size);
}
.plan-grid nav {
  grid-column: 2;
  grid-row: 1;
  color: var(--text-secondary);
  padding-left: 72px;
  gap: 4px;
}
.plan-grid nav span {
  margin-right: auto;
}
.plan-grid nav button {
  border-radius: var(--radius-pill);
}
button {
  cursor: pointer;
  min-width: var(--target-size);
  justify-content: center;
  font: inherit;
  color: inherit;
  border: 0;
  background: transparent;
  border-radius: var(--radius-control);
  font-weight: 600;
}
button:disabled {
  cursor: default;
  color: var(--text-secondary);
}
nav button:enabled:hover,
.plan-input button:enabled:hover {
  background: var(--light-sage);
  color: var(--text-primary);
}
a {
  text-decoration: none;
  color: inherit;
}
a:hover,
.find:enabled:hover,
p button:hover {
  text-decoration: underline;
  text-underline-offset: 4px;
}
:is(button, a, input, select):focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.tasks {
  min-width: 0;
  overflow-wrap: anywhere;
}
h2 {
  font-size: var(--font-body);
  font-weight: 600;
  padding: var(--space-2) 0 var(--space-1);
  border-bottom: 1px solid var(--border-color);
}
ul {
  list-style: none;
  max-height: clamp(180px, calc(100dvh - 400px), 560px);
  overflow-y: auto;
}
.task-name:focus-visible,
.find:focus-visible {
  outline-offset: -2px;
}
li {
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border-color);
}
.task-heading,
.choose {
  display: flex;
  align-items: center;
  gap: var(--space-1);
}
.task-heading {
  justify-content: space-between;
}
li[draggable='true'],
li[draggable='true'] .task-name,
.grip:enabled {
  cursor: grab;
}
.grip {
  color: var(--text-secondary);
}
.grip:enabled:hover {
  background: var(--light-sage);
}
.choose {
  margin-top: var(--space-1);
  flex-wrap: wrap;
}
.choose .find {
  margin: 0;
}
.choose input,
.choose select {
  flex: 1 1 96px;
  min-width: 0;
}
.task-name {
  padding-top: var(--space-1);
  font-size: 17px;
  font-weight: 600;
}
time,
p {
  display: block;
  font-size: 15px;
  color: var(--text-secondary);
}
time.overdue {
  color: var(--urgent);
  font-weight: 600;
}
p {
  padding-block: var(--space-2);
}
p button,
p a {
  display: inline-flex;
  color: var(--heading-accent);
  font-weight: 600;
}
.find {
  margin-top: var(--space-2);
  background: var(--light-sage);
  color: var(--text-primary);
  border: 1px solid color-mix(in srgb, var(--heading-accent) 30%, var(--light-sage));
  padding: 0 var(--space-2);
  font-size: 14px;
}
form {
  margin-top: var(--space-3);
}
label {
  display: block;
  font-weight: 600;
  font-size: 15px;
  margin-bottom: var(--space-1);
}
.plan-input {
  position: relative;
}
input,
select {
  width: 100%;
  height: var(--target-size);
  background: var(--bg-card);
  color: var(--text-primary);
  border: 1px solid color-mix(in srgb, var(--text-secondary) 50%, var(--bg-card));
  border-radius: var(--radius-control);
  font: inherit;
  padding: 0 12px;
}
.plan-input input:not(:placeholder-shown) {
  padding-right: var(--target-size);
}
input::placeholder {
  color: var(--text-secondary);
  opacity: 1;
}
.plan-input button {
  position: absolute;
  right: 0;
}
.more {
  display: flex;
  gap: var(--space-3);
  flex-wrap: wrap;
  color: var(--heading-accent);
  font-size: 14px;
  font-weight: 600;
  margin-top: var(--space-2);
}
@media (max-width: 1100px) {
  .plan-tabs {
    padding-inline: var(--space-2);
  }
  .plan-grid {
    padding: var(--space-3) var(--space-2);
    column-gap: var(--space-2);
  }
}
@media (max-width: 960px) {
  .plan-grid {
    display: flex;
    flex-direction: column;
  }
  h1 {
    align-self: flex-start;
  }
  .plan-grid nav {
    padding-left: 0;
  }
  .plan-grid nav button {
    flex-shrink: 0;
  }
  ul {
    max-height: 34vh;
  }
  .more {
    margin-top: var(--space-1);
  }
}
</style>
