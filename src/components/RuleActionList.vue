<script setup>
import { computed } from 'vue'
// Expiry types are named as Settings → Email expiry names them.
import { EXPIRY_TYPES } from '../features/mail/emailExpiry'
import { ACTION_TYPES, newAction, offeredActions } from '../lib/ruleActions'

const props = defineProps({
  modelValue: { type: Array, required: true },
  labels: { type: Array, default: () => [] },
  categories: { type: Array, default: () => [] },
  // The owner's Email expiry settings, or null while they are unknown.
  expiry: { type: Object, default: null },
})
const emit = defineEmits(['update:modelValue'])

const actionLabel = (type) => ACTION_TYPES.find((item) => item.type === type)?.label || type
const offered = computed(() => offeredActions(props.modelValue, props))

function update(index, changes) {
  emit(
    'update:modelValue',
    props.modelValue.map((action, i) => (i === index ? { ...action, ...changes } : action)),
  )
}

function remove(index) {
  if (props.modelValue.length <= 1) return
  emit(
    'update:modelValue',
    props.modelValue.filter((_, i) => i !== index),
  )
}

function add(event) {
  const type = event.target.value
  // The menu is a prompt, not a setting: it goes back to "+ Add action".
  event.target.value = ''
  if (!offered.value.types.includes(type)) return
  emit('update:modelValue', [...props.modelValue, newAction(type)])
}

// A number input hands back '' while it is empty or half typed.
function setDays(index, event) {
  const days = Math.round(Number(event.target.value))
  const clamped =
    event.target.value === '' || !Number.isFinite(days) ? 1 : Math.min(30, Math.max(1, days))
  event.target.value = String(clamped)
  update(index, { days: clamped })
}

// Each tag picker leaves out the tags the other rows already add.
function tagChoices(index) {
  const used = new Set(
    props.modelValue
      .filter((action, i) => i !== index && action.type === 'apply_label')
      .map((action) => action.label_id),
  )
  return props.labels.filter((label) => !used.has(label.id))
}

function expiryOff(action) {
  return props.expiry?.[action.expiry_type]?.enabled === false
}
const expiryName = (id) => EXPIRY_TYPES.find((type) => type.id === id)?.name || id
</script>

<template>
  <div class="rule-action-list">
    <span class="rule-action-heading">Then</span>
    <div v-for="(action, index) in modelValue" :key="index" class="rule-action">
      <div class="rule-action-row">
        <span class="rule-action-name">{{ actionLabel(action.type) }}</span>
        <select
          v-if="action.type === 'apply_label'"
          class="settings-select"
          :value="action.label_id || ''"
          :aria-label="`Action ${index + 1} tag`"
          @change="update(index, { label_id: $event.target.value })"
        >
          <option value="" disabled>Choose a tag</option>
          <option v-for="label in tagChoices(index)" :key="label.id" :value="label.id">
            {{ label.name }}
          </option>
        </select>
        <select
          v-else-if="action.type === 'set_category'"
          class="settings-select"
          :value="action.category_id || ''"
          :aria-label="`Action ${index + 1} category`"
          @change="update(index, { category_id: $event.target.value })"
        >
          <option value="" disabled>Choose a category</option>
          <option v-for="category in categories" :key="category.id" :value="category.id">
            {{ category.name }}
          </option>
        </select>
        <span v-else-if="action.type === 'snooze'" class="rule-action-snooze">
          <span>for</span>
          <input
            class="label-input rule-action-days"
            type="number"
            inputmode="numeric"
            min="1"
            max="30"
            step="1"
            :value="action.days"
            :aria-label="`Action ${index + 1} snooze days`"
            @change="setDays(index, $event)"
          />
          <span>days, until 8am</span>
        </span>
        <select
          v-else-if="action.type === 'set_expiry'"
          class="settings-select"
          :value="action.expiry_type"
          :aria-label="`Action ${index + 1} expiry type`"
          @change="update(index, { expiry_type: $event.target.value })"
        >
          <option v-for="type in EXPIRY_TYPES" :key="type.id" :value="type.id">
            {{ type.name }}
          </option>
        </select>
        <select
          v-else-if="action.type === 'create_task'"
          class="settings-select"
          :value="action.task_due"
          :aria-label="`Action ${index + 1} task due`"
          @change="update(index, { task_due: $event.target.value })"
        >
          <option value="today">Due today</option>
          <option value="none">No due date</option>
        </select>
        <button
          type="button"
          class="ni-action-btn label-delete-btn rule-action-remove"
          title="Remove action"
          :aria-label="`Remove action ${index + 1}`"
          :disabled="modelValue.length <= 1"
          @click="remove(index)"
        >
          <span class="material-symbols-outlined">close</span>
        </button>
      </div>
      <p v-if="action.type === 'set_expiry' && expiryOff(action)" class="settings-section-hint">
        {{ expiryName(action.expiry_type) }} expiry is off in Settings → Email expiry, so this won't
        delete anything.
      </p>
    </div>
    <select
      v-if="offered.types.length"
      class="settings-select rule-action-add"
      value=""
      aria-label="Add action"
      @change="add"
    >
      <option value="">+ Add action</option>
      <option v-for="type in offered.types" :key="type" :value="type">
        {{ actionLabel(type) }}
      </option>
    </select>
    <p v-if="offered.combinationHidden" class="settings-section-hint">
      Some actions can't be combined with ones already added.
    </p>
  </div>
</template>

<style scoped>
.rule-action-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.rule-action-heading {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}
.rule-action-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.rule-action-name {
  min-width: 96px;
  font-size: 13px;
  color: var(--text-primary);
}
.rule-action-snooze {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
}
.rule-action-days {
  width: 64px;
}
.rule-action-remove {
  margin-left: auto;
}
.rule-action-add {
  align-self: flex-start;
}
.rule-action .settings-section-hint {
  margin-top: 4px;
}
</style>
