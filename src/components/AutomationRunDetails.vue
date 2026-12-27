<script setup>
import { computed, onMounted, ref } from 'vue'

import { formatMoment } from '../features/automations/automationJobs'
import { useAutomationsStore } from '../stores/automations'

const props = defineProps({ run: { type: Object, required: true } })
const store = useAutomationsStore()
const result = ref(null)
const loading = ref(true)
const failed = ref(false)

const currentRun = computed(() => result.value ?? props.run)
const running = computed(() => currentRun.value.status === 'running')
const details = computed(() => currentRun.value.details)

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

onMounted(load)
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
      <p v-if="currentRun.finishedAt" class="run-finished">
        {{ currentRun.status === 'failed' ? 'Failed' : 'Succeeded' }} ·
        <time :datetime="currentRun.finishedAt">{{ formatMoment(currentRun.finishedAt) }}</time>
      </p>
      <h3>Output</h3>
      <p class="run-output">{{ details?.output || currentRun.summary || 'No output.' }}</p>
      <h3>Logs</h3>
      <ol v-if="details?.logs.length" class="run-logs">
        <li v-for="(entry, index) in details.logs" :key="index">
          <code>{{ entry.tool }}</code>
          <span :class="{ 'run-tool-failed': entry.failed }">{{
            entry.failed ? 'Failed' : 'Succeeded'
          }}</span>
        </li>
      </ol>
      <p v-else>{{ details ? 'No tools were called.' : 'No logs were saved for this run.' }}</p>
    </template>
  </div>
</template>

<style scoped>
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

.run-details .run-output {
  margin-bottom: 12px;
  color: var(--text-primary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.run-details .run-finished {
  margin-bottom: 12px;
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
  margin-top: 6px;
}

.run-logs span {
  margin-inline-start: 8px;
  color: var(--text-secondary);
}

.run-logs .run-tool-failed {
  color: var(--danger);
}
</style>
