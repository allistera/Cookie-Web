<script setup>
import { computed, reactive, ref } from 'vue'

defineProps({
  address: { type: String, required: true },
  dates: { type: Array, default: () => [] },
  busy: { type: Boolean, default: false },
})

const emit = defineEmits(['add', 'update', 'remove'])

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

const showForm = ref(false)
const editingId = ref(null)
const formError = ref('')
const form = reactive({
  kind: 'birthday',
  label: 'Birthday',
  month: 1,
  day: 1,
  year: '',
  repeatsYearly: true,
})

const maxDay = computed(() => {
  const yearNum = form.year ? Number(form.year) : 2024
  const validYear = Number.isInteger(yearNum) && yearNum >= 1900 && yearNum <= 2200 ? yearNum : 2024
  return new Date(Date.UTC(validYear, Number(form.month), 0)).getUTCDate()
})

function openAdd() {
  editingId.value = null
  form.kind = 'birthday'
  form.label = 'Birthday'
  form.month = new Date().getMonth() + 1
  form.day = new Date().getDate()
  form.year = ''
  form.repeatsYearly = true
  formError.value = ''
  showForm.value = true
}

function openEdit(item) {
  editingId.value = item.id
  form.kind = item.kind || 'custom'
  form.label = item.label || ''
  form.month = item.month
  form.day = item.day
  form.year = item.year ? String(item.year) : ''
  form.repeatsYearly = item.repeatsYearly !== false
  formError.value = ''
  showForm.value = true
}

function onKindChange() {
  if (form.kind === 'birthday' && (!form.label || form.label === 'Anniversary')) {
    form.label = 'Birthday'
    form.repeatsYearly = true
  } else if (form.kind === 'anniversary' && (!form.label || form.label === 'Birthday')) {
    form.label = 'Anniversary'
    form.repeatsYearly = true
  } else if (
    form.kind === 'custom' &&
    (form.label === 'Birthday' || form.label === 'Anniversary')
  ) {
    form.label = ''
  }
}

function submit() {
  formError.value = ''
  const label = form.label.trim()
  if (!label) {
    formError.value = 'Enter a label for this date.'
    return
  }
  const month = Number(form.month)
  const day = Number(form.day)
  const year = form.year.trim() === '' ? null : Number(form.year.trim())
  if (year !== null && (!Number.isInteger(year) || year < 1900 || year > 2200)) {
    formError.value = 'Year must be between 1900 and 2200.'
    return
  }
  if (!form.repeatsYearly && year === null) {
    formError.value = 'One-off dates need a year.'
    return
  }
  if (day < 1 || day > maxDay.value) {
    formError.value = `Day must be between 1 and ${maxDay.value} for ${MONTHS[month - 1]}.`
    return
  }

  const payload = {
    kind: form.kind,
    label,
    month,
    day,
    year,
    repeatsYearly: form.repeatsYearly,
  }
  if (editingId.value) {
    emit('update', editingId.value, payload, () => {
      showForm.value = false
      editingId.value = null
    })
  } else {
    emit('add', payload, () => {
      showForm.value = false
    })
  }
}

function dateIcon(kind) {
  if (kind === 'birthday') return 'favorite'
  if (kind === 'anniversary') return 'star'
  return 'calendar_month'
}

function formatDateText(item) {
  const base = `${item.day} ${MONTHS[item.month - 1] || ''}`
  if (!item.year) return base
  return `${base} ${item.year}`
}

function countdownLabel(item) {
  if (item.daysUntil === 0) return 'Today'
  if (item.daysUntil === 1) return 'Tomorrow'
  if (item.daysUntil > 1 && item.daysUntil <= 60) return `In ${item.daysUntil} days`
  if (item.daysUntil < 0) return 'Passed'
  return item.nextOccurrence
}
</script>

<template>
  <section class="person-card" aria-label="Birthdays and dates worth remembering">
    <div class="person-card-head">
      <div>
        <h3>Dates to remember</h3>
        <small>Birthdays, anniversaries &amp; milestones</small>
      </div>
      <button
        v-if="!showForm"
        type="button"
        class="btn btn-secondary btn-sm"
        :disabled="busy"
        @click="openAdd"
      >
        <span class="material-symbols-outlined" aria-hidden="true">add</span>
        Add date
      </button>
    </div>

    <form v-if="showForm" class="date-form" @submit.prevent="submit">
      <div class="date-form-row">
        <label>
          <span>Type</span>
          <select v-model="form.kind" @change="onKindChange">
            <option value="birthday">Birthday</option>
            <option value="anniversary">Anniversary</option>
            <option value="custom">Other date</option>
          </select>
        </label>
        <label>
          <span>Label</span>
          <input
            v-model="form.label"
            maxlength="120"
            placeholder="e.g. Birthday, Contract renewal"
            required
          />
        </label>
      </div>

      <div class="date-form-triple">
        <label>
          <span>Day</span>
          <input v-model.number="form.day" type="number" min="1" :max="maxDay" required />
        </label>
        <label>
          <span>Month</span>
          <select v-model.number="form.month">
            <option v-for="(name, idx) in MONTHS" :key="name" :value="idx + 1">
              {{ name }}
            </option>
          </select>
        </label>
        <label>
          <span>Year (optional)</span>
          <input
            v-model="form.year"
            type="text"
            inputmode="numeric"
            maxlength="4"
            placeholder="YYYY"
          />
        </label>
      </div>

      <label class="date-checkbox">
        <input v-model="form.repeatsYearly" type="checkbox" />
        <span>Repeats every year</span>
      </label>

      <p v-if="formError" class="date-form-error" role="alert">{{ formError }}</p>

      <div class="date-form-actions">
        <button type="button" class="btn btn-text btn-sm" @click="showForm = false">Cancel</button>
        <button type="submit" class="btn btn-primary btn-sm" :disabled="busy">
          {{ editingId ? 'Save date' : 'Add date' }}
        </button>
      </div>
    </form>

    <ul v-if="dates.length" class="dates-list">
      <li v-for="item in dates" :key="item.id" class="date-row">
        <span class="date-icon" aria-hidden="true">
          <span class="material-symbols-outlined">{{ dateIcon(item.kind) }}</span>
        </span>
        <div class="date-copy">
          <div class="date-title-line">
            <strong>{{ item.label }}</strong>
            <span
              class="date-countdown"
              :class="{ soon: item.daysUntil >= 0 && item.daysUntil <= 14 }"
            >
              {{ countdownLabel(item) }}
            </span>
          </div>
          <small>
            {{ formatDateText(item) }}
            <template v-if="item.upcomingYears && item.kind === 'birthday'">
              · Turning {{ item.upcomingYears }}
            </template>
            <template v-else-if="item.upcomingYears"> · {{ item.upcomingYears }} years </template>
          </small>
        </div>
        <div class="date-row-actions">
          <button
            type="button"
            class="icon-btn"
            :aria-label="`Edit ${item.label}`"
            :disabled="busy"
            @click="openEdit(item)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">edit</span>
          </button>
          <button
            type="button"
            class="icon-btn"
            :aria-label="`Delete ${item.label}`"
            :disabled="busy"
            @click="emit('remove', item.id)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">delete</span>
          </button>
        </div>
      </li>
    </ul>

    <p v-else-if="!showForm" class="dates-empty">
      No saved dates yet. Add a birthday or milestone worth remembering.
    </p>
  </section>
</template>

<style scoped>
.person-card {
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background: var(--bg-card);
  padding: 16px 18px;
}

.person-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}

.person-card-head h3 {
  margin: 0;
  font-size: 14px;
}

.person-card-head small {
  color: var(--text-secondary);
  font-size: 12px;
}

.btn-sm {
  font-size: 12px;
  padding: 5px 10px;
}

.date-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  margin-bottom: 12px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  background: var(--bg-hover);
}

.date-form-row {
  display: grid;
  grid-template-columns: 120px minmax(0, 1fr);
  gap: 8px;
}

.date-form-triple {
  display: grid;
  grid-template-columns: 72px minmax(0, 1fr) 88px;
  gap: 8px;
}

.date-form label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--text-secondary);
}

.date-form input,
.date-form select {
  padding: 6px 8px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-card);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
}

.date-form .date-checkbox {
  flex-direction: row;
  align-items: center;
  gap: 8px;
  color: var(--text-primary);
}

.date-form-error {
  margin: 0;
  color: var(--danger);
  font-size: 12px;
}

.date-form-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}

.dates-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.date-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: var(--radius-control);
  background: var(--bg-hover);
}

.date-icon {
  display: grid;
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  place-items: center;
  border-radius: 50%;
  background: var(--accent-soft);
  color: var(--text-blue);
}

.date-icon .material-symbols-outlined {
  font-size: 17px;
}

.date-copy {
  flex: 1;
  min-width: 0;
}

.date-title-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.date-title-line strong {
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.date-countdown {
  font-size: 11px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.date-countdown.soon {
  color: var(--text-blue);
  font-weight: 600;
}

.date-copy small {
  color: var(--text-secondary);
  font-size: 12px;
}

.date-row-actions {
  display: flex;
  gap: 2px;
}

.icon-btn {
  display: grid;
  width: 28px;
  height: 28px;
  place-items: center;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}

.icon-btn:hover:not(:disabled) {
  background: var(--bg-card);
  color: var(--text-primary);
}

.icon-btn .material-symbols-outlined {
  font-size: 16px;
}

.dates-empty {
  margin: 4px 0 0;
  color: var(--text-secondary);
  font-size: 13px;
}
</style>
