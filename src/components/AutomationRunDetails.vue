<script setup>
import { computed, onMounted, ref, watch } from 'vue'

import { formatMoment } from '../features/automations/automationJobs'
import {
  argEntries,
  formatArgValue,
  modelDisplayName,
  runTriggerLabel,
} from '../features/automations/automationRunFormat'
import { useAutomationsStore } from '../stores/automations'

const props = defineProps({ run: { type: Object, required: true } })
const store = useAutomationsStore()
const result = ref(null)
const hasPreloadedDetails = () => props.run.details !== undefined && props.run.status !== 'running'
const loading = ref(!hasPreloadedDetails())
const failed = ref(false)

const currentRun = computed(() => result.value ?? props.run)
const running = computed(() => currentRun.value.status === 'running')
const details = computed(() => currentRun.value.details)
const model = computed(() => modelDisplayName(details.value?.model || currentRun.value.model))
const inputs = computed(() => details.value?.inputs ?? null)
const triggerLabel = computed(() =>
  runTriggerLabel(inputs.value?.trigger || currentRun.value.trigger, inputs.value?.event),
)
const connectionsLabel = computed(() =>
  Array.isArray(inputs.value?.connections) ? inputs.value.connections.join(', ') : '',
)
const hasInputs = computed(() =>
  Boolean(
    inputs.value &&
    (inputs.value.instruction ||
      inputs.value.timeZone ||
      connectionsLabel.value ||
      inputs.value.event),
  ),
)
const logs = computed(() => (Array.isArray(details.value?.logs) ? details.value.logs : []))

async function load() {
  loading.value = true
  failed.value = false
  try {
    result.value = await store.getRun(props.run.id)
  } catch {
    failed.value = true
  } finally {
    loading.value = false
  }
}

watch(
  () => props.run,
  () => {
    result.value = null
    failed.value = false
    if (hasPreloadedDetails()) {
      loading.value = false
    } else {
      load()
    }
  },
)

onMounted(() => {
  if (!hasPreloadedDetails()) load()
})
</script>

<template>
  <div class="run-details">
    <p v-if="loading" role="status">Loading run details…</p>
    <div v-else-if="failed" class="run-details-message">
      <p role="alert">Could not load run details.</p>
      <button type="button" class="btn btn-secondary" @click="load">Try again</button>
    </div>
    <div v-else-if="running" class="run-details-message">
      <p role="status">Output and logs will be available when the run finishes.</p>
      <button type="button" class="btn btn-secondary" @click="load">Refresh</button>
    </div>
    <template v-else>
      <div v-if="currentRun.finishedAt || model || triggerLabel" class="run-meta">
        <p v-if="currentRun.finishedAt" class="run-finished">
          {{ currentRun.status === 'failed' ? 'Failed' : 'Succeeded' }} ·
          <time :datetime="currentRun.finishedAt">{{ formatMoment(currentRun.finishedAt) }}</time>
        </p>
        <span v-if="model" class="run-meta-chip" data-testid="run-model">
          Model <code>{{ model }}</code>
        </span>
        <span v-if="triggerLabel" class="run-meta-chip" data-testid="run-trigger">
          {{ triggerLabel }}
        </span>
      </div>

      <section v-if="hasInputs" class="run-section" data-testid="run-inputs">
        <h3>Inputs</h3>
        <dl
          v-if="inputs.timeZone || connectionsLabel || inputs.event"
          class="run-kv"
          data-testid="run-input-meta"
        >
          <div v-if="inputs.event?.type === 'email_received'" class="run-kv-row">
            <dt>Email</dt>
            <dd>
              “{{ inputs.event.subject || '(no subject)' }}” from
              {{ inputs.event.from || '(unknown sender)' }}
            </dd>
          </div>
          <div v-else-if="inputs.event?.type === 'automation_succeeded'" class="run-kv-row">
            <dt>Triggered by</dt>
            <dd>
              “{{ inputs.event.automationName }}”
              <template v-if="inputs.event.summary"> — {{ inputs.event.summary }}</template>
            </dd>
          </div>
          <div v-if="connectionsLabel" class="run-kv-row">
            <dt>Connections</dt>
            <dd>{{ connectionsLabel }}</dd>
          </div>
          <div v-if="inputs.timeZone" class="run-kv-row">
            <dt>Time zone</dt>
            <dd>{{ inputs.timeZone }}</dd>
          </div>
        </dl>
        <p
          v-if="inputs.instruction"
          class="run-input-instruction"
          data-testid="run-input-instruction"
        >
          {{ inputs.instruction }}
        </p>
      </section>

      <section class="run-section">
        <h3>Output</h3>
        <p class="run-output">{{ details?.output || currentRun.summary || 'No output.' }}</p>
      </section>

      <section class="run-section">
        <h3>Logs</h3>
        <ol v-if="logs.length" class="run-logs">
          <li v-for="(entry, index) in logs" :key="index">
            <div class="run-log-head">
              <code>{{ entry.tool }}</code>
              <span :class="{ 'run-tool-failed': entry.failed }">{{
                entry.failed ? 'Failed' : 'Succeeded'
              }}</span>
            </div>
            <dl
              v-if="argEntries(entry.input).length"
              class="run-kv run-log-inputs"
              data-testid="run-log-inputs"
            >
              <div v-for="arg in argEntries(entry.input)" :key="arg.key" class="run-kv-row">
                <dt>{{ arg.key }}</dt>
                <dd>{{ arg.value }}</dd>
              </div>
            </dl>
            <pre
              v-else-if="entry.input !== undefined && entry.input !== null"
              class="run-log-raw"
              data-testid="run-log-inputs"
              >{{ formatArgValue(entry.input) }}</pre>
          </li>
        </ol>
        <p v-else>{{ details ? 'No tools were called.' : 'No logs were saved for this run.' }}</p>
      </section>
    </template>
  </div>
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

.run-details {
  margin: 6px 0 0 30px;
  padding: 12px 16px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  background-color: var(--bg-card);
  font-size: 13px;
}

.run-details h3 {
  margin: 0 0 6px;
  font-size: 14px;
}

.run-details p {
  margin: 0;
  color: var(--text-secondary);
}

.run-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  margin-bottom: 12px;
}

.run-details .run-finished {
  margin: 0;
}

.run-meta-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  background-color: var(--bg-input);
  color: var(--text-secondary);
  font-size: var(--font-small);
}

.run-meta-chip code {
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: var(--font-small);
}

.run-section + .run-section {
  margin-top: 12px;
}

.run-kv {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0 0 8px;
}

.run-kv-row {
  display: flex;
  gap: 8px;
  font-size: var(--font-small);
}

.run-kv-row dt {
  min-width: 88px;
  color: var(--text-secondary);
}

.run-kv-row dd {
  margin: 0;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.run-details .run-input-instruction {
  padding: 8px 10px;
  border-radius: var(--radius-control);
  background-color: var(--bg-input);
  color: var(--text-primary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.run-details .run-output {
  color: var(--text-primary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.run-details-message {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.run-logs {
  margin: 0;
  padding-inline-start: 22px;
  overflow-wrap: anywhere;
}

.run-logs li + li {
  margin-top: 8px;
}

.run-log-head span {
  margin-inline-start: 8px;
  color: var(--text-secondary);
}

.run-log-head .run-tool-failed {
  color: var(--danger);
}

.run-log-inputs {
  margin: 6px 0 0;
  padding: 6px 10px;
  border-radius: var(--radius-control);
  background-color: var(--bg-input);
}

.run-log-inputs dt {
  font-family: var(--font-mono);
}

.run-log-raw {
  margin: 6px 0 0;
  padding: 6px 10px;
  border-radius: var(--radius-control);
  background-color: var(--bg-input);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: var(--font-small);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
