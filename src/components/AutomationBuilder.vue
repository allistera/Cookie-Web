<script setup>
import { computed } from 'vue'
import {
  ACTION_TYPES,
  AMOUNT_CURRENCIES,
  AMOUNT_OPERATORS,
  CONDITION_TYPES,
  MAX_INSTRUCTION_LENGTH,
  TASK_PRIORITIES,
  TRIGGER_TYPES,
  WEEKDAYS,
  compileWorkflow,
  newAction,
  newCondition,
} from '../features/automations/automationBuilder'

const props = defineProps({
  modelValue: { type: Object, required: true },
  timeZone: { type: String, default: 'UTC' },
  automations: { type: Array, default: () => [] },
})
const emit = defineEmits(['update:modelValue'])

const compiled = computed(() =>
  compileWorkflow(props.modelValue, props.timeZone, props.automations),
)

function patchWorkflow(patch) {
  emit('update:modelValue', { ...props.modelValue, ...patch })
}

function patchTrigger(patch) {
  patchWorkflow({ trigger: { ...props.modelValue.trigger, ...patch } })
}

function toggleDay(day) {
  const current = props.modelValue.trigger.days ?? []
  const next = current.includes(day) ? current.filter((d) => d !== day) : [...current, day]
  patchTrigger({ days: next.length ? next : [day] })
}

function addCondition() {
  patchWorkflow({ conditions: [...props.modelValue.conditions, newCondition('email_from')] })
}

function updateCondition(id, patch) {
  patchWorkflow({
    conditions: props.modelValue.conditions.map((condition) =>
      condition.id === id ? { ...condition, ...patch } : condition,
    ),
  })
}

function removeCondition(id) {
  patchWorkflow({
    conditions: props.modelValue.conditions.filter((condition) => condition.id !== id),
  })
}

function addAction() {
  patchWorkflow({ actions: [...props.modelValue.actions, newAction('create_task')] })
}

function updateAction(id, patch) {
  patchWorkflow({
    actions: props.modelValue.actions.map((action) =>
      action.id === id ? { ...action, ...patch } : action,
    ),
  })
}

function removeAction(id) {
  if (props.modelValue.actions.length <= 1) return
  patchWorkflow({
    actions: props.modelValue.actions.filter((action) => action.id !== id),
  })
}

function moveAction(index, delta) {
  const target = index + delta
  const list = [...props.modelValue.actions]
  if (target < 0 || target >= list.length) return
  const [moved] = list.splice(index, 1)
  list.splice(target, 0, moved)
  patchWorkflow({ actions: list })
}

function addElseAction() {
  const current = props.modelValue.elseActions ?? []
  patchWorkflow({ elseActions: [...current, newAction('archive_email')] })
}

function updateElseAction(id, patch) {
  const current = props.modelValue.elseActions ?? []
  patchWorkflow({
    elseActions: current.map((action) => (action.id === id ? { ...action, ...patch } : action)),
  })
}

function removeElseAction(id) {
  const current = props.modelValue.elseActions ?? []
  patchWorkflow({ elseActions: current.filter((action) => action.id !== id) })
}

const conditionMeta = (type) => CONDITION_TYPES.find((item) => item.type === type)
const actionMeta = (type) => ACTION_TYPES.find((item) => item.type === type)
</script>

<template>
  <div class="builder" data-testid="automation-builder">
    <!-- WHEN: Trigger -->
    <section class="builder-node builder-node-trigger" aria-label="Trigger">
      <header class="builder-node-header">
        <span class="builder-node-badge is-trigger">
          <span class="material-symbols-outlined" aria-hidden="true">bolt</span>
          When
        </span>
        <span class="builder-node-title">Trigger</span>
      </header>

      <div class="builder-controls">
        <select
          class="field builder-select"
          aria-label="Trigger type"
          :value="modelValue.trigger.type"
          @change="patchTrigger({ type: $event.target.value })"
        >
          <option v-for="option in TRIGGER_TYPES" :key="option.type" :value="option.type">
            {{ option.label }}
          </option>
        </select>

        <input
          v-if="['daily', 'weekdays', 'weekly', 'monthly'].includes(modelValue.trigger.type)"
          type="time"
          class="field builder-time"
          aria-label="Trigger time"
          :value="modelValue.trigger.time"
          @input="patchTrigger({ time: $event.target.value })"
        />

        <label v-if="modelValue.trigger.type === 'monthly'" class="builder-inline-field">
          <span>Day</span>
          <input
            type="number"
            min="1"
            max="31"
            class="field builder-num"
            aria-label="Day of month"
            :value="modelValue.trigger.dayOfMonth"
            @input="patchTrigger({ dayOfMonth: Number($event.target.value) })"
          />
        </label>

        <template v-if="modelValue.trigger.type === 'hourly'">
          <label class="builder-inline-field">
            <span>Every</span>
            <input
              type="number"
              min="1"
              max="12"
              class="field builder-num"
              aria-label="Interval hours"
              :value="modelValue.trigger.intervalHours"
              @input="patchTrigger({ intervalHours: Number($event.target.value) })"
            />
            <span>h</span>
          </label>
          <label class="builder-inline-field">
            <span>from</span>
            <input
              type="number"
              min="0"
              max="23"
              class="field builder-num"
              aria-label="Start hour"
              :value="modelValue.trigger.startHour"
              @input="patchTrigger({ startHour: Number($event.target.value) })"
            />
          </label>
          <label class="builder-inline-field">
            <span>to</span>
            <input
              type="number"
              min="0"
              max="23"
              class="field builder-num"
              aria-label="End hour"
              :value="modelValue.trigger.endHour"
              @input="patchTrigger({ endHour: Number($event.target.value) })"
            />
          </label>
          <label class="builder-inline-field">
            <span>at minute</span>
            <input
              type="number"
              min="0"
              max="59"
              class="field builder-num"
              aria-label="Trigger minute"
              :value="modelValue.trigger.minute"
              @input="patchTrigger({ minute: Number($event.target.value) })"
            />
          </label>
          <label class="builder-check">
            <input
              type="checkbox"
              :checked="modelValue.trigger.weekdaysOnly"
              @change="patchTrigger({ weekdaysOnly: $event.target.checked })"
            />
            <span>Weekdays only</span>
          </label>
        </template>

        <template v-if="modelValue.trigger.type === 'email_received'">
          <input
            type="text"
            class="field builder-grow"
            aria-label="Trigger sender filter"
            placeholder="From sender or name (optional)"
            :value="modelValue.trigger.from"
            @input="patchTrigger({ from: $event.target.value })"
          />
          <input
            type="text"
            class="field builder-grow"
            aria-label="Trigger subject filter"
            placeholder="Subject contains (optional)"
            :value="modelValue.trigger.subject"
            @input="patchTrigger({ subject: $event.target.value })"
          />
          <input
            type="text"
            class="field builder-grow"
            aria-label="Trigger label filter"
            placeholder="Label (optional)"
            :value="modelValue.trigger.label"
            @input="patchTrigger({ label: $event.target.value })"
          />
        </template>

        <template v-if="modelValue.trigger.type === 'automation_succeeded'">
          <select
            class="field builder-grow"
            aria-label="Run after automation"
            :value="modelValue.trigger.sourceAutomationId"
            @change="patchTrigger({ sourceAutomationId: $event.target.value })"
          >
            <option value="">Choose an automation…</option>
            <option v-for="item in automations" :key="item.id" :value="item.id">
              {{ item.name }}
            </option>
          </select>
        </template>

        <input
          v-if="modelValue.trigger.type === 'custom'"
          type="text"
          class="field builder-grow"
          aria-label="Custom schedule"
          placeholder="every weekday at 8am"
          :value="modelValue.trigger.expression"
          @input="patchTrigger({ expression: $event.target.value })"
        />
      </div>

      <div
        v-if="modelValue.trigger.type === 'weekly'"
        class="builder-days"
        role="group"
        aria-label="Days of week"
      >
        <button
          v-for="day in WEEKDAYS"
          :key="day.value"
          type="button"
          class="builder-day-btn"
          :aria-pressed="(modelValue.trigger.days ?? []).includes(day.value)"
          @click="toggleDay(day.value)"
        >
          {{ day.label }}
        </button>
      </div>

      <p class="builder-node-summary">
        <template v-if="compiled.isEvent">
          {{ compiled.scheduleLabel }} · Checked within 5 minutes.
        </template>
        <template v-else-if="compiled.scheduleLabel">
          {{ compiled.scheduleLabel }}, {{ timeZone }} time
        </template>
        <template v-else>Cron “{{ compiled.expression }}”, {{ timeZone }} time</template>
      </p>
    </section>

    <div class="builder-connector" aria-hidden="true">
      <span class="builder-connector-line"></span>
      <span class="material-symbols-outlined builder-connector-arrow">expand_more</span>
    </div>

    <!-- IF: Conditions -->
    <section class="builder-node builder-node-conditions" aria-label="Conditions">
      <header class="builder-node-header">
        <span class="builder-node-badge is-condition">
          <span class="material-symbols-outlined" aria-hidden="true">filter_alt</span>
          If
        </span>
        <span class="builder-node-title">Conditions</span>
        <span class="builder-node-optional">Optional</span>

        <div
          v-if="modelValue.conditions.length > 1"
          class="builder-match-toggle"
          role="group"
          aria-label="Match mode"
        >
          <button
            type="button"
            class="builder-match-btn"
            :aria-pressed="modelValue.matchMode !== 'any'"
            @click="patchWorkflow({ matchMode: 'all' })"
          >
            All (AND)
          </button>
          <button
            type="button"
            class="builder-match-btn"
            :aria-pressed="modelValue.matchMode === 'any'"
            @click="patchWorkflow({ matchMode: 'any' })"
          >
            Any (OR)
          </button>
        </div>
      </header>

      <div v-if="modelValue.conditions.length" class="builder-step-list">
        <div
          v-for="condition in modelValue.conditions"
          :key="condition.id"
          class="builder-step-card"
        >
          <select
            class="field builder-select"
            aria-label="Condition type"
            :value="condition.type"
            @change="
              updateCondition(condition.id, {
                type: $event.target.value,
                value:
                  $event.target.value === 'calendar_upcoming'
                    ? '2'
                    : $event.target.value === 'amount_threshold'
                      ? '500'
                      : '',
                operator: 'gt',
                currency: 'GBP',
              })
            "
          >
            <option v-for="option in CONDITION_TYPES" :key="option.type" :value="option.type">
              {{ option.label }}
            </option>
          </select>

          <template v-if="conditionMeta(condition.type)?.valueType === 'amount'">
            <select
              class="field builder-due"
              aria-label="Amount operator"
              :value="condition.operator || 'gt'"
              @change="updateCondition(condition.id, { operator: $event.target.value })"
            >
              <option v-for="op in AMOUNT_OPERATORS" :key="op.value" :value="op.value">
                {{ op.label }}
              </option>
            </select>
            <select
              class="field builder-currency"
              aria-label="Amount currency"
              :value="condition.currency || 'GBP'"
              @change="updateCondition(condition.id, { currency: $event.target.value })"
            >
              <option v-for="curr in AMOUNT_CURRENCIES" :key="curr.value" :value="curr.value">
                {{ curr.label }}
              </option>
            </select>
            <input
              type="number"
              min="0"
              step="any"
              class="field builder-amount"
              aria-label="Amount threshold"
              placeholder="500"
              :value="condition.value"
              @input="updateCondition(condition.id, { value: $event.target.value })"
            />
          </template>
          <label
            v-else-if="conditionMeta(condition.type)?.valueType === 'hours'"
            class="builder-inline-field"
          >
            <input
              type="number"
              min="1"
              max="48"
              class="field builder-num"
              aria-label="Hours ahead"
              :value="condition.value"
              @input="updateCondition(condition.id, { value: $event.target.value })"
            />
            <span>hours</span>
          </label>
          <input
            v-else-if="conditionMeta(condition.type)?.needsValue"
            type="text"
            class="field builder-grow"
            :aria-label="`${conditionMeta(condition.type).label} value`"
            :placeholder="conditionMeta(condition.type).placeholder"
            :value="condition.value"
            @input="updateCondition(condition.id, { value: $event.target.value })"
          />

          <button
            type="button"
            class="builder-icon-btn"
            title="Remove condition"
            aria-label="Remove condition"
            @click="removeCondition(condition.id)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">close</span>
          </button>
        </div>
      </div>
      <p v-else class="builder-node-summary">No conditions — runs every time the trigger fires.</p>

      <button type="button" class="builder-add-btn" @click="addCondition">
        <span class="material-symbols-outlined" aria-hidden="true">add</span>
        Add condition
      </button>
    </section>

    <div class="builder-connector" aria-hidden="true">
      <span class="builder-connector-line"></span>
      <span class="material-symbols-outlined builder-connector-arrow">expand_more</span>
    </div>

    <!-- THEN: Actions -->
    <section class="builder-node builder-node-actions" aria-label="Actions">
      <header class="builder-node-header">
        <span class="builder-node-badge is-action">
          <span class="material-symbols-outlined" aria-hidden="true">play_arrow</span>
          Then
        </span>
        <span class="builder-node-title">Actions</span>
      </header>

      <div class="builder-step-list">
        <div
          v-for="(action, index) in modelValue.actions"
          :key="action.id"
          class="builder-step-card builder-action-card"
        >
          <div class="builder-action-top">
            <span class="builder-step-index">{{ index + 1 }}</span>
            <select
              class="field builder-select"
              :aria-label="`Action ${index + 1} type`"
              :value="action.type"
              @change="
                updateAction(action.id, { type: $event.target.value, value: '', detail: '' })
              "
            >
              <option v-for="option in ACTION_TYPES" :key="option.type" :value="option.type">
                {{ option.label }}
              </option>
            </select>

            <div class="builder-step-tools">
              <button
                type="button"
                class="builder-icon-btn"
                title="Move action up"
                :aria-label="`Move action ${index + 1} up`"
                :disabled="index === 0"
                @click="moveAction(index, -1)"
              >
                <span class="material-symbols-outlined" aria-hidden="true">expand_less</span>
              </button>
              <button
                type="button"
                class="builder-icon-btn"
                title="Move action down"
                :aria-label="`Move action ${index + 1} down`"
                :disabled="index === modelValue.actions.length - 1"
                @click="moveAction(index, 1)"
              >
                <span class="material-symbols-outlined" aria-hidden="true">expand_more</span>
              </button>
              <button
                type="button"
                class="builder-icon-btn"
                title="Remove action"
                :aria-label="`Remove action ${index + 1}`"
                :disabled="modelValue.actions.length <= 1"
                @click="removeAction(action.id)"
              >
                <span class="material-symbols-outlined" aria-hidden="true">close</span>
              </button>
            </div>
          </div>

          <div
            v-if="
              [
                'create_task',
                'create_document',
                'label_email',
                'create_event',
                'send_notification',
                'custom',
              ].includes(action.type)
            "
            class="builder-action-params"
          >
            <template v-if="action.type === 'create_task'">
              <input
                type="text"
                class="field builder-grow"
                aria-label="Task title"
                placeholder="Task title (or leave blank to infer from trigger)"
                :value="action.value"
                @input="updateAction(action.id, { value: $event.target.value })"
              />
              <select
                class="field builder-due"
                aria-label="Task due date"
                :value="action.due"
                @change="updateAction(action.id, { due: $event.target.value })"
              >
                <option value="today">Due today</option>
                <option value="tomorrow">Due tomorrow</option>
                <option value="none">No due date</option>
              </select>
              <select
                class="field builder-due"
                aria-label="Task priority"
                :value="action.priority || 'normal'"
                @change="updateAction(action.id, { priority: $event.target.value })"
              >
                <option v-for="p in TASK_PRIORITIES" :key="p.value" :value="p.value">
                  {{ p.label }}
                </option>
              </select>
            </template>

            <template v-else-if="action.type === 'create_document'">
              <input
                type="text"
                class="field builder-grow"
                aria-label="Document title"
                placeholder="Document title (e.g. Morning Digest)"
                :value="action.value"
                @input="updateAction(action.id, { value: $event.target.value })"
              />
              <input
                type="text"
                class="field builder-grow"
                aria-label="Document contents"
                placeholder="What to include (optional)"
                :value="action.detail"
                @input="updateAction(action.id, { detail: $event.target.value })"
              />
            </template>

            <input
              v-else-if="action.type === 'label_email'"
              type="text"
              class="field builder-grow"
              aria-label="Label name"
              placeholder="Label name (e.g. Receipts)"
              :value="action.value"
              @input="updateAction(action.id, { value: $event.target.value })"
            />

            <template v-else-if="action.type === 'create_event'">
              <input
                type="text"
                class="field builder-grow"
                aria-label="Event title"
                placeholder="Event title"
                :value="action.value"
                @input="updateAction(action.id, { value: $event.target.value })"
              />
              <input
                type="text"
                class="field builder-grow"
                aria-label="Event details"
                placeholder="Duration / time details (optional)"
                :value="action.detail"
                @input="updateAction(action.id, { detail: $event.target.value })"
              />
            </template>

            <input
              v-else-if="action.type === 'send_notification'"
              type="text"
              class="field builder-grow"
              aria-label="Notification message"
              placeholder="Notification message"
              :value="action.value"
              @input="updateAction(action.id, { value: $event.target.value })"
            />

            <input
              v-else-if="action.type === 'custom'"
              type="text"
              class="field builder-grow"
              :aria-label="`${actionMeta(action.type).label} instruction`"
              placeholder="Describe what Cookie should do"
              :value="action.value"
              @input="updateAction(action.id, { value: $event.target.value })"
            />
          </div>
        </div>
      </div>

      <button type="button" class="builder-add-btn" @click="addAction">
        <span class="material-symbols-outlined" aria-hidden="true">add</span>
        Add action
      </button>
    </section>

    <!-- OTHERWISE: Else branch (shown when conditions exist) -->
    <template v-if="modelValue.conditions.length">
      <div class="builder-connector" aria-hidden="true">
        <span class="builder-connector-line"></span>
        <span class="material-symbols-outlined builder-connector-arrow">expand_more</span>
      </div>

      <section class="builder-node builder-node-else" aria-label="Otherwise actions">
        <header class="builder-node-header">
          <span class="builder-node-badge is-else">
            <span class="material-symbols-outlined" aria-hidden="true">filter_alt</span>
            Else
          </span>
          <span class="builder-node-title">Otherwise</span>
          <span class="builder-node-optional">Optional</span>
        </header>

        <div v-if="(modelValue.elseActions ?? []).length" class="builder-step-list">
          <div
            v-for="(action, index) in modelValue.elseActions"
            :key="action.id"
            class="builder-step-card builder-action-card"
          >
            <div class="builder-action-top">
              <span class="builder-step-index">{{ index + 1 }}</span>
              <select
                class="field builder-select"
                :aria-label="`Otherwise action ${index + 1} type`"
                :value="action.type"
                @change="
                  updateElseAction(action.id, { type: $event.target.value, value: '', detail: '' })
                "
              >
                <option v-for="option in ACTION_TYPES" :key="option.type" :value="option.type">
                  {{ option.label }}
                </option>
              </select>
              <div class="builder-step-tools">
                <button
                  type="button"
                  class="builder-icon-btn"
                  title="Remove otherwise action"
                  :aria-label="`Remove otherwise action ${index + 1}`"
                  @click="removeElseAction(action.id)"
                >
                  <span class="material-symbols-outlined" aria-hidden="true">close</span>
                </button>
              </div>
            </div>

            <div
              v-if="
                [
                  'create_task',
                  'create_document',
                  'label_email',
                  'create_event',
                  'send_notification',
                  'custom',
                ].includes(action.type)
              "
              class="builder-action-params"
            >
              <template v-if="action.type === 'create_task'">
                <input
                  type="text"
                  class="field builder-grow"
                  aria-label="Otherwise task title"
                  placeholder="Task title"
                  :value="action.value"
                  @input="updateElseAction(action.id, { value: $event.target.value })"
                />
                <select
                  class="field builder-due"
                  aria-label="Otherwise task priority"
                  :value="action.priority || 'normal'"
                  @change="updateElseAction(action.id, { priority: $event.target.value })"
                >
                  <option v-for="p in TASK_PRIORITIES" :key="p.value" :value="p.value">
                    {{ p.label }}
                  </option>
                </select>
              </template>
              <input
                v-else
                type="text"
                class="field builder-grow"
                :aria-label="`Otherwise ${actionMeta(action.type).label} value`"
                placeholder="Details or label"
                :value="action.value"
                @input="updateElseAction(action.id, { value: $event.target.value })"
              />
            </div>
          </div>
        </div>
        <p v-else class="builder-node-summary">Do nothing when the condition(s) are not met.</p>

        <button type="button" class="builder-add-btn" @click="addElseAction">
          <span class="material-symbols-outlined" aria-hidden="true">add</span>
          Add otherwise action
        </button>
      </section>
    </template>

    <!-- Live compiled preview -->
    <div class="builder-preview" role="status">
      <div class="builder-preview-header">
        <strong>Workflow preview</strong>
        <code class="builder-preview-cron">{{
          compiled.isChain
            ? 'event: automation_succeeded'
            : compiled.isEvent
              ? 'event: email_received'
              : compiled.expression
        }}</code>
      </div>
      <pre v-if="compiled.instruction" class="builder-preview-text">{{ compiled.instruction }}</pre>
      <p v-else class="builder-node-summary">Add at least one action to generate instructions.</p>
      <p v-if="compiled.tooLong" class="builder-error" role="alert">
        Generated instructions exceed {{ MAX_INSTRUCTION_LENGTH }} characters. Shorten a step.
      </p>
    </div>
  </div>
</template>

<style scoped>
.builder {
  display: flex;
  flex-direction: column;
  gap: 0;
}

.builder-node {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background: var(--bg-card);
}

.builder-node-trigger {
  border-left: 3px solid var(--accent);
}

.builder-node-conditions {
  border-left: 3px solid #d97706;
}

.builder-node-actions {
  border-left: 3px solid #059669;
}

.builder-node-else {
  border-left: 3px solid var(--text-secondary);
}

.builder-currency {
  width: 96px;
}

.builder-amount {
  width: 110px;
}

.builder-node-header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.builder-node-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  background: var(--bg-input);
  color: var(--text-primary);
}

.builder-node-badge .material-symbols-outlined {
  font-size: 15px;
}

.builder-node-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.builder-node-optional {
  font-size: 12px;
  color: var(--text-secondary);
}

.builder-controls,
.builder-action-params,
.builder-action-top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.builder-select {
  min-width: 170px;
}

.builder-time {
  width: 130px;
}

.builder-due {
  width: 140px;
}

.builder-num {
  width: 68px;
}

.builder-cron {
  flex: 1;
  min-width: 160px;
  font-family: var(--font-mono);
}

.builder-grow {
  flex: 1;
  min-width: 180px;
}

.builder-inline-field {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text-secondary);
}

.builder-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text-primary);
}

.builder-days {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.builder-day-btn {
  padding: 4px 10px;
  border: 1px solid var(--border-color);
  border-radius: 999px;
  background: var(--bg-input);
  color: var(--text-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.builder-day-btn[aria-pressed='true'] {
  border-color: var(--accent);
  background: var(--accent);
  color: #fff;
}

.builder-connector {
  display: flex;
  flex-direction: column;
  align-items: center;
  height: 28px;
  justify-content: center;
  color: var(--text-secondary);
}

.builder-connector-line {
  width: 2px;
  height: 12px;
  background: var(--border-color);
}

.builder-connector-arrow {
  font-size: 18px;
  line-height: 12px;
}

.builder-match-toggle {
  display: inline-flex;
  margin-left: auto;
  padding: 2px;
  border-radius: 7px;
  background: var(--bg-input);
}

.builder-match-btn {
  padding: 3px 8px;
  border: 0;
  border-radius: 5px;
  background: none;
  color: var(--text-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.builder-match-btn[aria-pressed='true'] {
  background: var(--bg-dialog);
  color: var(--text-primary);
  box-shadow: var(--shadow-sm);
}

.builder-step-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.builder-step-card {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-input);
}

.builder-action-card {
  flex-direction: column;
  align-items: stretch;
}

.builder-step-index {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 999px;
  background: var(--bg-dialog);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 600;
  flex-shrink: 0;
}

.builder-step-tools {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
}

.builder-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
}

.builder-icon-btn:hover:not(:disabled) {
  background: var(--bg-dialog);
  color: var(--text-primary);
}

.builder-icon-btn:disabled {
  opacity: 0.35;
  cursor: default;
}

.builder-icon-btn .material-symbols-outlined {
  font-size: 18px;
}

.builder-add-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  align-self: flex-start;
  padding: 5px 10px;
  border: 1px dashed var(--border-color);
  border-radius: 7px;
  background: none;
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}

.builder-add-btn:hover {
  border-color: var(--text-primary);
  color: var(--text-primary);
}

.builder-add-btn .material-symbols-outlined {
  font-size: 17px;
}

.builder-node-summary {
  margin: 0;
  color: var(--text-secondary);
  font-size: 13px;
}

.builder-preview {
  margin-top: 16px;
  padding: 12px 14px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-input);
}

.builder-preview-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 6px;
  font-size: 12px;
  color: var(--text-secondary);
}

.builder-preview-cron {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-primary);
}

.builder-preview-text {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: inherit;
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-primary);
}

.builder-error {
  margin: 6px 0 0;
  font-size: 13px;
  color: var(--danger);
}

@media (max-width: 640px) {
  .builder-match-toggle {
    margin-left: 0;
  }
}
</style>
