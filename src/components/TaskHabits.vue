<script setup>
import { computed, defineAsyncComponent, onMounted, ref } from 'vue'
import { TASKS_API_URL } from '../lib/apiWorkers'
import { authHeaders } from '../lib/authHeaders'
import { jsonRequest } from '../lib/jsonRequest'
import { addDays } from '../features/tasks/taskFilters'
import { formatDay } from '../features/tasks/taskSchedule'
import { habitDay, habitGroups, scheduleLabel } from '../features/tasks/habits'

const HabitDialog = defineAsyncComponent(() => import('./HabitDialog.vue'))
// Today lists the habits due that day; the Habits page (manage) lists them all
// and is where new ones are added.
const props = defineProps({
  today: { type: String, required: true },
  manage: Boolean,
})
const habits = ref([])
const open = ref(false)
const selectedId = ref(null)
const selected = computed(() => habits.value.find((habit) => habit.id === selectedId.value))
const busy = ref(false)
const loaded = ref(false)
const error = ref('')
const expanded = ref(true)
const week = computed(() => Array.from({ length: 7 }, (_, i) => addDays(props.today, i - 6)))
const grouped = computed(() => habitGroups(habits.value, props.today))
const due = computed(() => grouped.value.due)
const groups = computed(() =>
  [
    { id: 'due', label: 'Due today', rows: due.value },
    { id: 'rest', label: 'Not today', rows: grouped.value.rest },
    { id: 'paused', label: 'Paused', rows: grouped.value.paused },
  ].filter((group) => group.rows.length && (props.manage || group.id === 'due')),
)
// Today has nothing to say about habits on a day with none due.
const visible = computed(() => props.manage || due.value.length || error.value || open.value)
const done = computed(() => due.value.filter((row) => row.done).length)

async function request(method, path, data) {
  const headers = await authHeaders(data ? { 'Content-Type': 'application/json' } : {})
  const body = data && {
    ...data,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  }
  return jsonRequest(TASKS_API_URL + '/task-habits' + path, { method, headers, body })
}

async function run(action) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await action()
  } catch (e) {
    error.value = e.userMessage || 'Could not reach your habits. Try again.'
  } finally {
    busy.value = false
  }
}

function load() {
  return run(async () => {
    habits.value = (await request('GET', '')).habits ?? []
    loaded.value = true
  })
}

function show(habit) {
  selectedId.value = habit?.id
  open.value = true
  error.value = ''
}

function close() {
  open.value = false
  selectedId.value = null
}

function save(data) {
  const existing = selected.value
  return run(async () => {
    if (existing) {
      const result = await request('PATCH', '/' + existing.id, {
        ...data,
        revision: existing.revision,
      })
      Object.assign(existing, result.habit)
    } else {
      const result = await request('POST', '', data)
      habits.value.push(result.habit)
    }
    close()
  })
}

function remove() {
  const { id, revision } = selected.value
  return run(async () => {
    await request('DELETE', '/' + id, { revision })
    habits.value = habits.value.filter((entry) => entry.id !== id)
    close()
  })
}

function toggle(habit, date) {
  return run(async () => {
    const result = await request('PUT', '/' + habit.id + '/completion', {
      date,
      completed: !habit.completions.includes(date),
      revision: habit.revision,
    })
    Object.assign(habit, result.habit)
  })
}

onMounted(load)
</script>

<template>
  <section v-if="visible" class="habits" :class="{ manage }" aria-label="Habits">
    <div class="summary">
      <h1 v-if="manage" class="page-title">Habits</h1>
      <h2 v-else>
        <button
          v-if="due.length"
          class="disclosure"
          :aria-expanded="expanded"
          aria-controls="habit-list"
          @click="expanded = !expanded"
        >
          <span class="material-symbols-outlined" aria-hidden="true">{{
            expanded ? 'expand_more' : 'keyboard_arrow_right'
          }}</span>
          Habits
        </button>
        <template v-else>Habits</template>
      </h2>
      <span v-if="habits.length" class="progress" role="status">
        <span v-if="due.length" class="meter" aria-hidden="true"
          ><span :style="{ width: (done / due.length) * 100 + '%' }"></span
        ></span>
        {{ due.length ? done + ' of ' + due.length + ' today' : 'None due today' }}
      </span>
      <button
        v-if="manage"
        class="btn btn-primary end"
        aria-haspopup="dialog"
        :disabled="!loaded || busy"
        @click="show()"
      >
        <span class="material-symbols-outlined" aria-hidden="true">add</span>
        Add habit
      </button>
      <router-link v-else class="btn btn-text end" to="/tasks/habits">Manage habits</router-link>
    </div>
    <div v-if="error && !open" role="alert">
      {{ error }}
      <button class="btn btn-text" :disabled="busy" @click="load">Refresh habits</button>
    </div>
    <p v-if="manage && loaded && !habits.length" class="empty-state">
      No habits yet. Add one to start a streak.
    </p>
    <div v-show="manage || expanded" id="habit-list">
      <template v-for="group in groups" :key="group.id">
        <h2 v-if="manage" :id="'habits-' + group.id" class="group">{{ group.label }}</h2>
        <ul :aria-labelledby="manage ? 'habits-' + group.id : undefined">
          <li v-for="row in group.rows" :key="row.habit.id">
            <button
              v-if="row.due"
              class="tick"
              :aria-label="'Check in ' + row.habit.name"
              :aria-pressed="row.done"
              :disabled="busy"
              @click="toggle(row.habit, today)"
            >
              <span aria-hidden="true"
                ><span v-if="row.done" class="material-symbols-outlined">check</span></span
              >
            </button>
            <span v-else class="rest" aria-hidden="true">–</span>
            <button
              class="history"
              :aria-label="'History for ' + row.habit.name"
              aria-haspopup="dialog"
              :disabled="busy"
              @click="show(row.habit)"
            >
              <span class="title">
                <strong>{{ row.habit.name }}</strong>
                <small>{{ scheduleLabel(row.schedule, today) }}</small>
              </span>
              <span class="week" aria-hidden="true">
                <span
                  v-for="day in week"
                  :key="day"
                  :class="habitDay(row.habit, day, today)"
                  :title="formatDay(day, today) + ' · ' + habitDay(row.habit, day, today)"
                ></span>
              </span>
              <span class="streak" :class="{ active: row.current }">
                <span class="material-symbols-outlined" aria-hidden="true">bolt</span>
                {{ row.current ? row.current + ' in a row' : 'No streak' }}
              </span>
              <span class="material-symbols-outlined" aria-hidden="true">keyboard_arrow_right</span>
            </button>
          </li>
        </ul>
      </template>
    </div>
    <HabitDialog
      v-if="open"
      :habit="selected"
      :today="today"
      :busy="busy"
      :error="error"
      @close="close"
      @save="save"
      @remove="remove"
      @toggle="toggle(selected, $event)"
    />
  </section>
</template>

<style scoped>
.habits {
  margin-bottom: 16px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border-color);
  container-type: inline-size;
}
.habits.manage {
  border-bottom: none;
}
.summary,
.disclosure,
li,
.history,
.progress,
.week,
.streak {
  display: flex;
  align-items: center;
}
.summary,
.progress,
.history {
  gap: 12px;
}
h2 {
  font-size: 15px;
}
.group {
  margin: 24px 0 4px;
  padding-bottom: 6px;
  font-size: 14px;
  border-bottom: 1px solid var(--border-color);
}
button:not(.btn) {
  background: none;
  border: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
  border-radius: 6px;
}
button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
button:disabled {
  cursor: wait;
}
.disclosure {
  gap: 4px;
  min-height: 40px;
}
.material-symbols-outlined {
  font-size: 18px;
}
.end {
  margin-left: auto;
  min-height: 40px;
}
.btn-text.end {
  padding-inline: 6px;
}
.progress,
small,
.streak {
  font-size: 12px;
  color: var(--text-secondary);
}
.meter {
  width: 68px;
  height: 5px;
  background: var(--border-color);
  border-radius: 5px;
  overflow: hidden;
}
.meter span {
  display: block;
  height: 100%;
  background: var(--accent);
  border-radius: inherit;
}
ul {
  list-style: none;
  padding: 0;
  margin: 0;
}
li {
  margin-left: -10px;
  border-radius: var(--radius-control);
}
li:hover {
  background: var(--bg-hover);
}
.tick,
.rest {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  flex-shrink: 0;
  color: var(--text-secondary);
}
.tick > span {
  display: grid;
  place-items: center;
  width: 21px;
  height: 21px;
  border: 1.5px solid var(--text-secondary);
  border-radius: 50%;
}
.tick:hover > span {
  border-color: var(--accent);
}
.tick[aria-pressed='true'] > span {
  color: white;
  background: var(--accent);
  border-color: var(--accent);
}
.history {
  text-align: left;
  padding: 8px 4px 8px 0;
  min-width: 0;
  flex: 1;
}
.title {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 3px;
  overflow-wrap: anywhere;
}
strong {
  font-size: 14px;
  font-weight: 500;
}
.history > .material-symbols-outlined {
  color: var(--text-secondary);
}
.week {
  gap: 4px;
}
.week > span {
  width: 10px;
  height: 10px;
  border-radius: 3px;
}
.week .off {
  background: var(--text-secondary);
  transform: scale(0.3);
}
.week .missed {
  background: var(--border-color);
}
.week .completed {
  background: var(--accent);
}
.week .due {
  border: 1.5px solid var(--accent);
}
.streak {
  width: 95px;
  gap: 2px;
  justify-content: center;
  font-variant-numeric: tabular-nums;
}
.streak.active {
  color: var(--text-primary);
}
.streak.active .material-symbols-outlined {
  color: var(--schedule-line);
}
[role='alert'] {
  font-size: 13px;
  color: var(--danger);
}
@container (max-width: 470px) {
  .week,
  .meter {
    display: none;
  }
  .summary,
  .history {
    gap: 4px;
  }
  .end,
  .disclosure {
    min-height: 44px;
  }
}
@container (max-width: 310px) {
  .summary {
    flex-wrap: wrap;
  }
  .progress {
    order: 1;
    width: 100%;
  }
}
</style>
