<script setup>
import { computed } from 'vue'

import {
  argEntries,
  formatArgValue,
  modelDisplayName,
} from '../features/automations/automationRunFormat'

const props = defineProps({
  run: { type: Object, required: true },
  canRunNow: { type: Boolean, default: false },
  busy: { type: Boolean, default: false },
})

const emit = defineEmits(['close', 'run-now'])

const TOOL_LABELS = {
  cookie_reschedule_overdue_tasks: 'Reschedule overdue tasks',
  cookie_sync_todoist: 'Sync Todoist',
  cookie_refresh_ai_today: 'Rebuild AI Today',
  cookie_refresh_news_picks: 'Refresh news picks',
  cookie_create_task: 'Create task',
  cookie_update_task: 'Update task',
  cookie_create_task_comment: 'Add task comment',
  cookie_update_task_comment: 'Edit task comment',
  cookie_add_task_dependency: 'Add task dependency',
  cookie_remove_task_dependency: 'Remove task dependency',
  cookie_create_task_label: 'Create task label',
  cookie_update_task_label: 'Update task label',
  cookie_create_task_filter: 'Create task filter',
  cookie_update_task_filter: 'Update task filter',
  cookie_create_project: 'Create task project',
  cookie_update_project: 'Update task project',
  cookie_update_message: 'Update email',
  cookie_update_commitment: 'Update commitment',
  cookie_refresh_commitments: 'Scan mail for commitments',
  cookie_create_label: 'Create label',
  cookie_update_label: 'Update label',
  cookie_save_draft: 'Save email draft',
  cookie_create_event: 'Create calendar event',
  cookie_update_event: 'Update calendar event',
  cookie_create_document: 'Create document',
  cookie_update_document: 'Update document',
  cookie_send_push_notification: 'Send push notification',
}

function toolLabel(name) {
  if (Object.hasOwn(TOOL_LABELS, name)) return TOOL_LABELS[name]
  if (String(name).includes('__')) {
    const [server, tool] = String(name).split('__', 2)
    return `${server}: ${tool.replaceAll(/[_-]+/g, ' ')}`
  }
  return String(name ?? 'Action')
    .replaceAll(/^cookie_/g, '')
    .replaceAll('_', ' ')
}

const details = computed(() => props.run.details ?? {})
const model = computed(() => modelDisplayName(details.value.model || props.run.model))
const plannedActions = computed(() =>
  Array.isArray(details.value.plannedActions) ? details.value.plannedActions : [],
)
const logs = computed(() => (Array.isArray(details.value.logs) ? details.value.logs : []))
const sampleEvent = computed(() => details.value.sampleEvent ?? null)
const sampleChainRun = computed(() => details.value.sampleChainRun ?? null)
const chainedAutomations = computed(() =>
  Array.isArray(details.value.chainedAutomations) ? details.value.chainedAutomations : [],
)
</script>

<template>
  <section
    class="dry-run-preview"
    :class="`is-${run.status}`"
    aria-live="polite"
    data-testid="dry-run-preview"
  >
    <header class="dry-run-header">
      <div class="dry-run-title-group">
        <span class="dry-run-badge">Dry run</span>
        <strong v-if="run.automationName" class="dry-run-name">{{ run.automationName }}</strong>
        <code v-if="model" class="dry-run-model" data-testid="dry-run-model">{{ model }}</code>
        <span class="dry-run-safe">No changes were made</span>
      </div>
      <button
        type="button"
        class="dry-run-close"
        aria-label="Dismiss dry run preview"
        @click="emit('close')"
      >
        <span class="material-symbols-outlined" aria-hidden="true">close</span>
      </button>
    </header>

    <p v-if="sampleEvent" class="dry-run-sample" data-testid="dry-run-sample-event">
      <span class="material-symbols-outlined" aria-hidden="true">mail</span>
      <span>
        Tested with matching email: <strong>“{{ sampleEvent.subject }}”</strong> from
        {{ sampleEvent.from }}
      </span>
    </p>

    <p v-if="sampleChainRun" class="dry-run-sample" data-testid="dry-run-sample-chain">
      <span class="material-symbols-outlined" aria-hidden="true">bolt</span>
      <span>
        Tested after <strong>“{{ sampleChainRun.automationName }}”</strong>
        <template v-if="sampleChainRun.summary"> ({{ sampleChainRun.summary }}) </template>
        <template v-else> (no previous successful run yet)</template>
      </span>
    </p>

    <p class="dry-run-summary" data-testid="dry-run-summary">
      <span v-if="run.status === 'failed'" class="dry-run-failed">Failed.</span>
      {{ run.summary }}
    </p>

    <div v-if="details.output" class="dry-run-section">
      <h3>Preview output</h3>
      <p class="dry-run-output">{{ details.output }}</p>
    </div>

    <div class="dry-run-section">
      <h3>
        Planned actions
        <span v-if="plannedActions.length" class="dry-run-count"
          >({{ plannedActions.length }})</span
        >
      </h3>
      <ol v-if="plannedActions.length" class="dry-run-actions" data-testid="dry-run-actions">
        <li v-for="(action, index) in plannedActions" :key="index" class="dry-run-action">
          <div class="dry-run-action-head">
            <span class="dry-run-action-label">{{ toolLabel(action.tool) }}</span>
            <code>{{ action.tool }}</code>
            <span class="dry-run-pill">Would run</span>
          </div>
          <p v-if="action.preview" class="dry-run-action-preview">{{ action.preview }}</p>
          <dl v-if="argEntries(action.arguments).length" class="dry-run-args">
            <div v-for="entry in argEntries(action.arguments)" :key="entry.key" class="dry-run-arg">
              <dt>{{ entry.key }}</dt>
              <dd>{{ entry.value }}</dd>
            </div>
          </dl>
        </li>
      </ol>
      <p v-else class="dry-run-empty">No changes would be made.</p>
    </div>

    <div v-if="chainedAutomations.length" class="dry-run-section" data-testid="dry-run-chained">
      <h3>Would trigger next</h3>
      <p class="dry-run-empty">
        {{ chainedAutomations.map((item) => `“${item.name}”`).join(', ') }}
      </p>
    </div>

    <div v-if="logs.length" class="dry-run-section">
      <h3>Steps checked</h3>
      <ol class="dry-run-logs">
        <li v-for="(entry, index) in logs" :key="index">
          <code>{{ entry.tool }}</code>
          <span
            :class="{
              'is-failed': entry.failed,
              'is-simulated': !entry.failed && entry.simulated,
            }"
          >
            {{ entry.failed ? 'Failed' : entry.simulated ? 'Simulated' : 'Read' }}
          </span>
          <dl v-if="argEntries(entry.input).length" class="dry-run-args">
            <div v-for="arg in argEntries(entry.input)" :key="arg.key" class="dry-run-arg">
              <dt>{{ arg.key }}</dt>
              <dd>{{ arg.value }}</dd>
            </div>
          </dl>
          <p v-else-if="entry.input !== undefined && entry.input !== null" class="dry-run-empty">
            {{ formatArgValue(entry.input) }}
          </p>
        </li>
      </ol>
    </div>

    <footer v-if="canRunNow" class="dry-run-footer">
      <button type="button" class="btn btn-secondary" @click="emit('close')">Dismiss</button>
      <button type="button" class="btn btn-primary" :disabled="busy" @click="emit('run-now')">
        Run for real
      </button>
    </footer>
  </section>
</template>

<style scoped>
button {
  min-width: var(--target-size);
  min-height: var(--target-size);
}
button:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

.dry-run-preview {
  margin-top: 16px;
  padding: 16px 20px;
  border: 1px solid var(--border-color);
  border-left: 3px solid var(--accent);
  border-radius: var(--radius-card);
  background-color: var(--bg-card);
  font-size: 13px;
}

.dry-run-preview.is-failed {
  border-left-color: var(--danger);
}

.dry-run-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
}

.dry-run-title-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.dry-run-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  background-color: var(--bg-input);
  color: var(--text-primary);
  font-size: var(--font-small);
  font-weight: 600;
  letter-spacing: 0.02em;
  text-transform: uppercase;
}

.dry-run-name {
  font-size: 14px;
  color: var(--text-primary);
}

.dry-run-model {
  padding: 1px 7px;
  border-radius: 999px;
  background-color: var(--bg-input);
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: var(--font-small);
}

.dry-run-safe {
  color: var(--text-secondary);
  font-size: var(--font-small);
}

.dry-run-close {
  align-items: center;
  justify-content: center;
  display: inline-flex;
  padding: 4px;
  border: 0;
  border-radius: var(--radius-control);
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
}

.dry-run-close:hover,
.dry-run-close:focus-visible {
  background-color: var(--bg-input);
  color: var(--text-primary);
}

.dry-run-close .material-symbols-outlined {
  font-size: 18px;
}

.dry-run-sample {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 10px;
  padding: 8px 10px;
  border-radius: var(--radius-control);
  background-color: var(--bg-input);
  color: var(--text-secondary);
  font-size: var(--font-small);
}

.dry-run-sample .material-symbols-outlined {
  font-size: 16px;
}

.dry-run-summary {
  margin: 0 0 14px;
  color: var(--text-primary);
  font-size: 14px;
  line-height: 1.5;
}

.dry-run-failed {
  margin-inline-end: 4px;
  color: var(--danger);
  font-weight: 600;
}

.dry-run-section + .dry-run-section {
  margin-top: 14px;
}

.dry-run-section h3 {
  margin: 0 0 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.dry-run-count {
  color: var(--text-secondary);
  font-weight: 500;
}

.dry-run-output {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--radius-control);
  background-color: var(--bg-input);
  color: var(--text-primary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.dry-run-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.dry-run-action {
  padding: 10px 12px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  background-color: var(--bg-surface, var(--bg-input));
}

.dry-run-action-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.dry-run-action-label {
  font-weight: 600;
  color: var(--text-primary);
}

.dry-run-action-head code {
  color: var(--text-secondary);
  font-size: var(--font-small);
}

.dry-run-pill {
  margin-inline-start: auto;
  padding: 1px 7px;
  border-radius: 999px;
  background-color: var(--bg-input);
  color: var(--text-secondary);
  font-size: var(--font-small);
  font-weight: 600;
}

.dry-run-action-preview {
  margin: 6px 0 0;
  color: var(--text-primary);
}

.dry-run-args {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 8px 0 0;
}

.dry-run-arg {
  display: flex;
  gap: 8px;
  font-size: var(--font-small);
}

.dry-run-arg dt {
  min-width: 84px;
  color: var(--text-secondary);
  font-family: var(--font-mono);
}

.dry-run-arg dd {
  margin: 0;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.dry-run-empty {
  margin: 0;
  color: var(--text-secondary);
}

.dry-run-logs {
  margin: 0;
  padding-inline-start: 22px;
  overflow-wrap: anywhere;
}

.dry-run-logs li + li {
  margin-top: 4px;
}

.dry-run-logs span {
  margin-inline-start: 8px;
  color: var(--text-secondary);
}

.dry-run-logs .is-failed {
  color: var(--danger);
}

.dry-run-logs .is-simulated {
  color: var(--text-blue);
  font-weight: 500;
}

.dry-run-footer {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--border-color);
}
</style>
