<script setup>
import { computed, nextTick, onMounted, ref } from 'vue'
import { WEEKDAYS, habitDay, habitProgress, scheduleLabel } from '../features/tasks/habits'
import { dateFromIso, formatDay, monthGrid, toIso } from '../features/tasks/taskSchedule'

const props = defineProps({
  habit: { type: Object, default: null },
  today: { type: String, required: true },
  busy: Boolean,
  error: { type: String, default: '' },
})
const emit = defineEmits(['save', 'remove', 'close', 'toggle'])
const dialog = ref(null)
const titleInput = ref(null)
const mode = ref(props.habit ? 'history' : 'edit')
const name = ref('')
const days = ref([])
const paused = ref(false)
const startDate = ref(props.today)
const presets = [
  { label: 'Every day', days: [1, 2, 3, 4, 5, 6, 7] },
  { label: 'Weekdays', days: [1, 2, 3, 4, 5] },
  { label: 'Weekends', days: [6, 7] },
]
const schedule = computed(() => props.habit?.schedules.at(-1))
const stats = computed(() => habitProgress(props.habit, props.today))
const month = ref(props.today.slice(0, 7) + '-01')
const grid = computed(() => {
  const date = dateFromIso(month.value)
  return monthGrid(date.getFullYear(), date.getMonth() + 1)
})
const cells = computed(() =>
  grid.value.weeks.flat().map((date) => {
    if (!date) return null
    const state = habitDay(props.habit, date, props.today)
    return {
      date,
      state,
      label: formatDay(date, props.today),
      enabled: ['completed', 'missed', 'due'].includes(state),
    }
  }),
)

function moveMonth(offset) {
  const date = dateFromIso(month.value)
  date.setMonth(date.getMonth() + offset)
  month.value = toIso(date)
}
async function edit() {
  name.value = props.habit?.name ?? ''
  days.value = [...(schedule.value?.days ?? presets[0].days)]
  paused.value = schedule.value?.paused ?? false
  mode.value = 'edit'
  await nextTick()
  titleInput.value?.focus()
}
function submit() {
  if (!days.value.length || !name.value.trim()) return
  const fields = { name: name.value.trim(), days: days.value, paused: paused.value }
  if (!props.habit) fields.startDate = startDate.value
  emit('save', fields)
}
function close() {
  if (props.busy) return
  dialog.value.close()
  emit('close')
}
onMounted(() => {
  dialog.value.showModal()
  if (!props.habit) edit()
})
</script>

<template>
  <dialog
    ref="dialog"
    class="habit-dialog"
    aria-labelledby="habit-heading"
    @click.stop
    @keydown.stop
    @cancel.prevent="close"
  >
    <header>
      <h2 id="habit-heading">
        <template v-if="mode === 'edit'">{{ habit ? 'Edit habit' : 'New habit' }}</template>
        <template v-else-if="mode === 'delete'">Delete habit?</template>
        <template v-else>{{ habit.name }}</template>
      </h2>
      <button
        class="btn btn-icon btn-text"
        aria-label="Close habit"
        :disabled="busy"
        @click="close"
      >
        <span class="material-symbols-outlined" aria-hidden="true">close</span>
      </button>
    </header>

    <form v-if="mode === 'edit'" id="habit-form" @submit.prevent="submit">
      <fieldset :disabled="busy">
        <label
          >Habit name
          <input
            ref="titleInput"
            v-model="name"
            type="text"
            required
            maxlength="100"
            placeholder="Read for 20 minutes"
          />
        </label>
        <label v-if="!habit"
          >Start date
          <input v-model="startDate" type="date" required min="1000-01-01" :max="today" />
        </label>
        <fieldset>
          <legend>Repeat on</legend>
          <div class="presets">
            <button
              v-for="preset in presets"
              :key="preset.label"
              type="button"
              class="btn btn-secondary"
              :aria-pressed="[...days].sort().join() === preset.days.join()"
              @click="days = [...preset.days]"
            >
              {{ preset.label }}
            </button>
          </div>
          <div class="week">
            <label v-for="(day, index) in WEEKDAYS" :key="day">
              <input v-model="days" type="checkbox" :value="index + 1" :aria-label="day" />
              <span>{{ day.slice(0, 3) }}</span>
            </label>
          </div>
          <p v-if="!days.length" role="alert">Choose at least one day.</p>
        </fieldset>
        <template v-if="habit">
          <label class="pause"><input v-model="paused" type="checkbox" /> Pause habit</label>
          <p>
            Schedule changes start {{ stats.done ? 'tomorrow' : 'today' }}. Rest days and pauses
            keep your streak intact.
          </p>
        </template>
      </fieldset>
    </form>

    <div v-else-if="mode === 'history'" class="history">
      <p>
        {{ scheduleLabel(schedule, today) }} · Started
        {{ formatDay(habit.schedules[0].from, today) }}
      </p>
      <dl aria-live="polite">
        <div>
          <dt>Current streak</dt>
          <dd>{{ stats.current }}</dd>
        </div>
        <div>
          <dt>Best streak</dt>
          <dd>{{ stats.best }}</dd>
        </div>
        <div>
          <dt>Check-ins</dt>
          <dd>{{ stats.total }}</dd>
        </div>
      </dl>
      <h3>Completion history</h3>
      <div class="months">
        <button
          class="btn btn-text btn-icon"
          aria-label="Previous month"
          :disabled="month.slice(0, 7) <= habit.schedules[0].from.slice(0, 7)"
          @click="moveMonth(-1)"
        >
          <span class="material-symbols-outlined" aria-hidden="true">arrow_back</span>
        </button>
        <strong aria-live="polite">{{ grid.label }}</strong>
        <button
          class="btn btn-text btn-icon"
          aria-label="Next month"
          :disabled="month.slice(0, 7) >= today.slice(0, 7)"
          @click="moveMonth(1)"
        >
          <span class="material-symbols-outlined" aria-hidden="true">arrow_forward</span>
        </button>
      </div>
      <div class="calendar">
        <span v-for="day in WEEKDAYS" :key="day" aria-hidden="true">{{ day.slice(0, 3) }}</span>
        <template v-for="(cell, i) in cells" :key="cell?.date || i">
          <span v-if="!cell"></span>
          <button
            v-else
            :class="cell.state"
            :disabled="!cell.enabled || busy"
            :aria-label="cell.label + ', ' + cell.state"
            :aria-pressed="cell.enabled ? cell.state === 'completed' : undefined"
            :aria-current="cell.date === today ? 'date' : undefined"
            @click="emit('toggle', cell.date)"
          >
            {{ Number(cell.date.slice(-2)) }}
            <span v-if="cell.state === 'completed'" aria-hidden="true">✓</span>
          </button>
        </template>
      </div>
      <p>
        Choose a scheduled day to add or undo a check-in. Each check-in adds one to your streak.
        Rest days don’t count.
      </p>
    </div>

    <p v-else class="confirm">
      Delete <strong>{{ habit.name }}</strong> and its entire check-in history? This cannot be
      undone.
    </p>
    <p v-if="error" role="alert">{{ error }}</p>
    <footer>
      <template v-if="mode === 'edit'">
        <button
          class="btn btn-secondary"
          :disabled="busy"
          @click="habit ? (mode = 'history') : close()"
        >
          Cancel
        </button>
        <button
          class="btn btn-primary"
          type="submit"
          form="habit-form"
          :disabled="busy || !days.length || !name.trim()"
        >
          Save habit
        </button>
      </template>
      <template v-else-if="mode === 'history'">
        <button class="btn btn-text btn-danger" :disabled="busy" @click="mode = 'delete'">
          Delete
        </button>
        <button class="btn btn-secondary" :disabled="busy" @click="edit">Edit habit</button>
      </template>
      <template v-else>
        <button class="btn btn-secondary" :disabled="busy" @click="mode = 'history'">Cancel</button>
        <button class="btn btn-primary destroy" :disabled="busy" @click="emit('remove')">
          Delete habit
        </button>
      </template>
    </footer>
  </dialog>
</template>

<style scoped>
.habit-dialog {
  width: min(440px, calc(100vw - 24px));
  margin: auto;
  padding: 18px 22px;
  max-height: calc(100dvh - 32px);
  border: 1px solid var(--border-color);
  border-radius: 14px;
  color: var(--text-primary);
  background: var(--bg-dialog);
  box-shadow: var(--shadow-lg);
  font-size: 14px;
  overflow-wrap: anywhere;
}
.habit-dialog::backdrop {
  background: var(--backdrop);
}
.btn-icon {
  flex-shrink: 0;
  padding: 0;
}
header,
footer,
.months,
.presets,
.pause {
  display: flex;
  align-items: center;
  gap: 8px;
}
header,
.months {
  justify-content: space-between;
}
h2 {
  font-size: 19px;
  line-height: 1.35;
}
h3 {
  font-size: 14px;
}
footer {
  justify-content: flex-end;
  padding-top: 16px;
  margin-top: 18px;
  border-top: 1px solid var(--border-color);
}
.btn-danger {
  margin-right: auto;
}
.destroy {
  background: var(--danger);
}
p {
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-secondary);
}
.confirm,
[role='alert'] {
  margin-top: 14px;
}
[role='alert'] {
  color: var(--danger);
}
fieldset {
  padding: 0;
  border: none;
  min-width: 0;
}
form > fieldset {
  display: grid;
  gap: 18px;
  margin-top: 16px;
}
label,
legend {
  display: block;
  font-size: 13px;
  font-weight: 500;
}
input:not([type='checkbox']) {
  display: block;
  width: 100%;
  min-width: 0;
  font: inherit;
  font-size: 14px;
  padding: 10px;
  margin-top: 6px;
  border-radius: 7px;
  border: 1px solid var(--border-color);
  color: inherit;
  background: var(--bg-input);
}
input {
  accent-color: var(--accent);
}
.presets {
  margin: 8px 0;
  gap: 5px;
  flex-wrap: wrap;
}
.presets .btn {
  padding: 6px 10px;
  font-size: 12px;
}
.week,
.calendar {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 5px;
}
.week label {
  position: relative;
}
.week input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  cursor: pointer;
}
.week span,
.calendar button {
  display: grid;
  place-items: center;
  height: 40px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  color: inherit;
  font-size: 12px;
}
.week input:checked + span,
.calendar .completed {
  background: var(--accent);
  border-color: var(--accent);
  color: white;
  font-weight: 600;
}
button:focus-visible,
input:focus-visible,
.week input:focus-visible + span {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
dl {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  margin: 18px 0;
  border-radius: 10px;
  background: var(--bg-input);
  padding: 14px 0;
}
dl div {
  display: flex;
  flex-direction: column-reverse;
  text-align: center;
  gap: 4px;
}
dl div + div {
  border-left: 1px solid var(--border-color);
}
dt {
  color: var(--text-secondary);
  font-size: 12px;
}
dd {
  font-size: 22px;
  font-weight: 600;
}
.months {
  margin: 4px 0;
}
.calendar {
  text-align: center;
  margin-bottom: 14px;
}
.calendar > span {
  font-size: 12px;
  color: var(--text-secondary);
}
.calendar button {
  position: relative;
  font: inherit;
  font-size: 13px;
  background: var(--bg-input);
  cursor: pointer;
}
.calendar button span {
  position: absolute;
  top: 1px;
  right: 3px;
  font-size: 10px;
}
.calendar .off,
.calendar .future {
  color: var(--text-secondary);
  cursor: default;
  background: none;
  border-color: transparent;
}
.calendar [aria-current='date'] {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.calendar button:enabled:hover,
.week label:hover span {
  box-shadow: inset 0 0 0 2px var(--accent-hover);
}
@media (max-width: 480px) {
  .habit-dialog {
    padding: 12px;
  }
  .week,
  .calendar {
    gap: 3px;
  }
  .week span,
  .calendar button,
  .btn {
    min-height: 44px;
  }
  .presets .btn {
    padding-inline: 6px;
  }
}
</style>
