<script setup>
import { computed, ref } from 'vue'

const props = defineProps({
  person: { type: Object, required: true },
  busy: { type: Boolean, default: false },
})

const emit = defineEmits(['set', 'done', 'snooze', 'dismiss', 'clear', 'compose', 'create-task'])

const CADENCES = [
  { days: 30, label: 'Every month' },
  { days: 60, label: 'Every 2 months' },
  { days: 90, label: 'Every 3 months' },
  { days: 180, label: 'Every 6 months' },
]

const selectedDays = ref(props.person.keepInTouch?.days || 90)
const editingCadence = ref(false)

const kit = computed(() => props.person.keepInTouch ?? {})
const stats = computed(() => props.person.stats ?? {})
const displayName = computed(() => props.person.name || props.person.address)

const silenceText = computed(() => {
  const days = stats.value.daysSinceContact
  if (days === null || days === undefined) return ''
  if (days >= 365) {
    const years = Math.floor(days / 365)
    return years === 1 ? 'over a year' : `${years} years`
  }
  const months = Math.max(1, Math.round(days / 30))
  return months === 1 ? '1 month' : `${months} months`
})

const cadenceLabel = computed(() => {
  const days = kit.value.days
  if (!days) return ''
  const preset = CADENCES.find((c) => c.days === days)
  return preset ? preset.label : `Every ${days} days`
})

const DAY_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})

function formatDate(ymd) {
  if (!ymd) return ''
  return DAY_FMT.format(new Date(`${ymd}T00:00:00Z`))
}

function saveCadence(days = selectedDays.value) {
  editingCadence.value = false
  emit('set', { days: Number(days) })
}
</script>

<template>
  <section
    v-if="kit.suggested"
    class="kit-banner kit-suggested"
    aria-label="Keep in touch suggestion"
  >
    <div class="kit-main">
      <span class="kit-icon" aria-hidden="true">
        <span class="material-symbols-outlined">notifications_active</span>
      </span>
      <div class="kit-copy">
        <strong>Keep in touch with {{ displayName }}?</strong>
        <p>
          You exchanged {{ stats.totalCount }} emails with {{ displayName }} and haven't heard from
          them in {{ silenceText }}.
        </p>
      </div>
    </div>
    <div class="kit-actions">
      <select
        v-model.number="selectedDays"
        class="kit-select"
        aria-label="Keep in touch cadence"
        :disabled="busy"
      >
        <option v-for="option in CADENCES" :key="option.days" :value="option.days">
          {{ option.label }}
        </option>
      </select>
      <button type="button" class="btn btn-primary btn-sm" :disabled="busy" @click="saveCadence()">
        Set reminder
      </button>
      <button type="button" class="btn btn-secondary btn-sm" @click="emit('compose')">
        Write now
      </button>
      <button type="button" class="btn btn-text btn-sm" :disabled="busy" @click="emit('dismiss')">
        Dismiss
      </button>
    </div>
  </section>

  <section
    v-else-if="kit.days"
    class="kit-banner"
    :class="{ 'kit-due': kit.due }"
    aria-label="Keep in touch reminder"
  >
    <div class="kit-main">
      <span class="kit-icon" aria-hidden="true">
        <span class="material-symbols-outlined">schedule</span>
      </span>
      <div class="kit-copy">
        <strong>
          Keep in touch · {{ cadenceLabel }}
          <span v-if="kit.overdue" class="kit-pill late">Overdue</span>
          <span v-else-if="kit.dueToday" class="kit-pill due">Due today</span>
        </strong>
        <p v-if="kit.nextAt">Next check-in: {{ formatDate(kit.nextAt) }}</p>
      </div>
    </div>

    <div v-if="editingCadence" class="kit-actions">
      <select
        v-model.number="selectedDays"
        class="kit-select"
        aria-label="Keep in touch cadence"
        :disabled="busy"
      >
        <option v-for="option in CADENCES" :key="option.days" :value="option.days">
          {{ option.label }}
        </option>
      </select>
      <button type="button" class="btn btn-primary btn-sm" :disabled="busy" @click="saveCadence()">
        Save
      </button>
      <button type="button" class="btn btn-text btn-sm" @click="editingCadence = false">
        Cancel
      </button>
    </div>

    <div v-else class="kit-actions">
      <button v-if="kit.due" type="button" class="btn btn-primary btn-sm" @click="emit('compose')">
        Write email
      </button>
      <button type="button" class="btn btn-secondary btn-sm" :disabled="busy" @click="emit('done')">
        Checked in
      </button>
      <button
        type="button"
        class="btn btn-secondary btn-sm"
        :disabled="busy"
        @click="emit('snooze', { days: 14 })"
      >
        Snooze 2 weeks
      </button>
      <button
        type="button"
        class="btn btn-text btn-sm"
        :disabled="busy"
        @click="emit('create-task')"
      >
        Add task
      </button>
      <button
        type="button"
        class="btn btn-text btn-sm"
        :disabled="busy"
        @click="
          () => {
            selectedDays = kit.days || 90
            editingCadence = true
          }
        "
      >
        Change
      </button>
      <button type="button" class="btn btn-text btn-sm" :disabled="busy" @click="emit('clear')">
        Turn off
      </button>
    </div>
  </section>

  <section v-else class="kit-compact" aria-label="Keep in touch">
    <div class="kit-compact-copy">
      <span class="material-symbols-outlined" aria-hidden="true">notifications_active</span>
      <span>Want Cookie to remind you to check in with {{ displayName }}?</span>
    </div>
    <div class="kit-actions">
      <select
        v-model.number="selectedDays"
        class="kit-select"
        aria-label="Keep in touch cadence"
        :disabled="busy"
      >
        <option v-for="option in CADENCES" :key="option.days" :value="option.days">
          {{ option.label }}
        </option>
      </select>
      <button
        type="button"
        class="btn btn-secondary btn-sm"
        :disabled="busy"
        @click="saveCadence()"
      >
        Keep in touch
      </button>
    </div>
  </section>
</template>

<style scoped>
.kit-banner,
.kit-compact {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 16px;
  padding: 14px 16px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background: var(--bg-card);
}

.kit-suggested,
.kit-due {
  border-color: color-mix(in srgb, var(--text-blue) 35%, var(--border-color));
  background: color-mix(in srgb, var(--accent-soft) 45%, var(--bg-card));
}

.kit-main {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 220px;
  flex: 1;
}

.kit-icon {
  display: grid;
  width: 36px;
  height: 36px;
  flex-shrink: 0;
  place-items: center;
  border-radius: 50%;
  background: var(--accent-soft);
  color: var(--text-blue);
}

.kit-copy strong {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
}

.kit-copy p {
  margin: 2px 0 0;
  color: var(--text-secondary);
  font-size: 13px;
}

.kit-compact-copy {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-secondary);
  font-size: 13px;
}

.kit-compact-copy .material-symbols-outlined {
  font-size: 18px;
  color: var(--text-blue);
}

.kit-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.kit-select {
  padding: 5px 8px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-card);
  color: var(--text-primary);
  font: inherit;
  font-size: 12px;
}

.btn-sm {
  font-size: 12px;
  padding: 5px 10px;
}

.kit-pill {
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}

.kit-pill.late {
  background: color-mix(in srgb, var(--danger) 14%, transparent);
  color: var(--danger);
}

.kit-pill.due {
  background: var(--accent-soft);
  color: var(--text-blue);
}
</style>
