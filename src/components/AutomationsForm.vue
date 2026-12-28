<script setup>
import { computed, inject, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import {
  DEFAULT_EXPRESSION,
  automationJob,
  chainTrigger,
  cronLabel,
  cronTrigger,
  eventTrigger,
  eventTriggerLabel,
  formatMoment,
  isChainTrigger,
  isEventTrigger,
  localTimeZone,
} from '../features/automations/automationJobs'
import {
  canonicalCron,
  parseSchedule,
  scheduleInputValue,
} from '../features/automations/humanSchedule'
import {
  EXTERNAL_AUTOMATION_CONNECTIONS,
  automationConnection,
  customConnectionCard,
} from '../features/automations/automationConnections'
import { automationRoute, automationSection } from '../features/automations/automations'
import { MCP_CONNECTIONS, mcpConnections } from '../features/automations/mcpConnections'
import AutomationBuilder from './AutomationBuilder.vue'
import AutomationDryRunPreview from './AutomationDryRunPreview.vue'
import AutomationRunDetails from './AutomationRunDetails.vue'
import {
  compileWorkflow,
  defaultWorkflow,
  suggestWorkflowName,
} from '../features/automations/automationBuilder'
import { useAutomationsStore } from '../stores/automations'

// One form for an automation, used twice: Create Automation (/automations/new,
// filled in from a Templates card's ?job=) and an automation's settings
// (/automations/job?id=<id>). Both ask for the same things: a name, the AI
// Task, a cron schedule and the MCP connections it may use.
const route = useRoute()
const router = useRouter()
const store = useAutomationsStore()

const isSettings = automationSection(route.params.section).id === 'job'
const id = String(route.query.id ?? '')
const automation = computed(() =>
  isSettings ? (store.personalAutomations.find((row) => row.id === id) ?? null) : null,
)

const job = isSettings ? null : automationJob(route.query.job)
const draft = reactive({
  name: job?.title ?? '',
  instruction: job?.instruction ?? '',
  triggerKind: 'cron',
  scheduleInput: scheduleInputValue(job?.expression ?? DEFAULT_EXPRESSION),
  eventFrom: '',
  eventSubject: '',
  eventLabel: '',
  chainSourceId: '',
  useCookieMcp: true,
  // The MCP connections it may use, by server id.
  mcpServers: [],
})
// A new automation keeps time where the person is; a saved one keeps the
// zone it was saved with, wherever the person is now.
const timeZone = computed(() => automation.value?.trigger?.timeZone || localTimeZone())

// The settings start from the saved automation once it is there, and only
// then: a later read must not undo what the person has typed.
const isFilled = ref(!isSettings)
watch(
  automation,
  (row) => {
    if (!row || isFilled.value) return
    draft.name = row.name ?? ''
    draft.instruction = row.instruction ?? ''
    if (isChainTrigger(row.trigger)) {
      draft.triggerKind = 'chain'
      draft.chainSourceId = row.trigger.sourceAutomationId ?? ''
    } else if (isEventTrigger(row.trigger)) {
      draft.triggerKind = 'event'
      draft.eventFrom = row.trigger.from ?? ''
      draft.eventSubject = row.trigger.subject ?? ''
      draft.eventLabel = row.trigger.label ?? ''
    } else {
      draft.triggerKind = 'cron'
      draft.scheduleInput = scheduleInputValue(row.trigger?.expression ?? '')
    }
    draft.useCookieMcp = row.useCookieMcp ?? true
    draft.mcpServers = [...(row.mcpServers ?? [])]
    isFilled.value = true
  },
  { immediate: true },
)
// Which of the directory's servers the person has connected, by server id;
// null until that is known. A server known not to be connected cannot be
// ticked, only unticked.
const api = inject(MCP_CONNECTIONS, mcpConnections)
const connected = ref(null)
const customConnections = ref([])
async function loadConnections() {
  try {
    const connections = await api.listConnections()
    connected.value = new Set(
      connections.filter((connection) => connection.connected).map(({ server }) => server),
    )
    customConnections.value = connections
      .filter((connection) => connection.custom)
      .map(customConnectionCard)
  } catch (error) {
    // The boxes stay usable: a run says so if a connection is missing.
    console.error('Failed to read the MCP connections:', error)
  }
}
const externalConnections = computed(() => [
  ...EXTERNAL_AUTOMATION_CONNECTIONS,
  ...customConnections.value,
])
const isConnected = (serverId) => connected.value?.has(serverId) ?? null
function toggleServer(serverId, on) {
  const others = draft.mcpServers.filter((server) => server !== serverId)
  draft.mcpServers = on ? [...others, serverId] : others
}
const sameServers = (a, b) => a.length === b.length && a.every((server) => b.includes(server))

// A direct visit or a reload lands here before anything has been read.
onMounted(() => {
  if (isSettings && !store.isLoaded) store.load()
  loadConnections()
})

const chainableAutomations = computed(() =>
  store.personalAutomations.filter((row) => row.id !== id),
)
const chainedFollowers = computed(() =>
  isSettings
    ? store.personalAutomations.filter(
        (row) => isChainTrigger(row.trigger) && row.trigger.sourceAutomationId === id,
      )
    : [],
)

watch(
  () => draft.triggerKind,
  (kind) => {
    if (kind === 'chain' && !store.isLoaded) store.load()
  },
)

const parsedSchedule = computed(() => parseSchedule(draft.scheduleInput))
const expression = computed(() => parsedSchedule.value.expression)
const scheduleProblem = computed(() =>
  draft.triggerKind === 'cron' ? parsedSchedule.value.problem : null,
)
const scheduleWords = computed(() => cronLabel(expression.value))
const currentTrigger = computed(() => {
  if (draft.triggerKind === 'chain') {
    return chainTrigger({
      sourceAutomationId: draft.chainSourceId,
      timeZone: timeZone.value,
    })
  }
  if (draft.triggerKind === 'event') {
    return eventTrigger({
      event: 'email_received',
      from: draft.eventFrom,
      subject: draft.eventSubject,
      label: draft.eventLabel,
      timeZone: timeZone.value,
    })
  }
  return cronTrigger(expression.value, timeZone.value)
})
const sameTrigger = (a, b) => {
  if (isEventTrigger(a) !== isEventTrigger(b)) return false
  if (isChainTrigger(a) || isChainTrigger(b)) {
    return (
      isChainTrigger(a) &&
      isChainTrigger(b) &&
      (a.sourceAutomationId ?? '') === (b.sourceAutomationId ?? '')
    )
  }
  if (isEventTrigger(a)) {
    return (
      a.event === b.event &&
      (a.from ?? '') === (b.from ?? '') &&
      (a.subject ?? '') === (b.subject ?? '') &&
      (a.label ?? '') === (b.label ?? '')
    )
  }
  return canonicalCron(a?.expression) === canonicalCron(b?.expression)
}
const mode = ref(route.query.mode === 'builder' && !isSettings ? 'builder' : 'ai')
const workflow = ref(defaultWorkflow())

function applyCompiledWorkflow(compiled) {
  draft.instruction = compiled.instruction
  if (compiled.isChain) {
    draft.triggerKind = 'chain'
    draft.chainSourceId = compiled.trigger?.sourceAutomationId ?? ''
  } else if (compiled.isEvent) {
    draft.triggerKind = 'event'
    draft.eventFrom = compiled.trigger.from ?? ''
    draft.eventSubject = compiled.trigger.subject ?? ''
    draft.eventLabel = compiled.trigger.label ?? ''
  } else {
    draft.triggerKind = 'cron'
    draft.scheduleInput = scheduleInputValue(compiled.expression)
  }
}

function switchMode(next) {
  if (mode.value === next) return
  mode.value = next
  if (next === 'builder') {
    applyCompiledWorkflow(
      compileWorkflow(workflow.value, timeZone.value, chainableAutomations.value),
    )
    if (!draft.name.trim()) draft.name = suggestWorkflowName(workflow.value)
  }
}

watch(
  workflow,
  (value) => {
    if (mode.value !== 'builder') return
    if (value?.trigger?.type === 'automation_succeeded' && !store.isLoaded) store.load()
    applyCompiledWorkflow(compileWorkflow(value, timeZone.value, chainableAutomations.value))
  },
  { deep: true },
)

const isMissing = computed(
  () =>
    !draft.name.trim() ||
    !draft.instruction.trim() ||
    (draft.triggerKind === 'chain' && !draft.chainSourceId.trim()),
)

// Only what differs from the saved automation is sent.
const changes = computed(() => {
  const row = automation.value
  const changed = {}
  if (!row) return changed
  if (draft.name.trim() !== row.name) changed.name = draft.name.trim()
  if (draft.instruction.trim() !== (row.instruction ?? '')) {
    changed.instruction = draft.instruction.trim()
  }
  if (!sameTrigger(currentTrigger.value, row.trigger)) {
    changed.trigger = currentTrigger.value
  }
  if (!sameServers(draft.mcpServers, row.mcpServers ?? [])) {
    changed.mcpServers = [...draft.mcpServers]
  }
  if (draft.useCookieMcp !== (row.useCookieMcp ?? true)) changed.useCookieMcp = draft.useCookieMcp
  return changed
})
const hasChanges = computed(() => Object.keys(changes.value).length > 0)

const isSaving = ref(false)
const isDryRunning = ref(false)
const dryRunResult = ref(null)
const canDryRun = computed(
  () => !isMissing.value && !scheduleProblem.value && !isSaving.value && !isDryRunning.value,
)
const canSave = computed(
  () =>
    !isMissing.value &&
    !scheduleProblem.value &&
    !isSaving.value &&
    (!isSettings || hasChanges.value),
)

const dashboardRoute = automationRoute(automationSection('dashboard'))
const cookieConnectionRoute = automationConnection('cookie').to

// Recent runs (with details/logs) shown inside an automation's settings.
const recentRuns = ref([])
const runsLoading = ref(false)
const runsFailed = ref(false)
const expandedRunId = ref(null)
let runsSeq = 0

async function loadRecentRuns(automationId = automation.value?.id) {
  if (!isSettings || !automationId) return
  const seq = ++runsSeq
  runsLoading.value = true
  runsFailed.value = false
  try {
    const runs = await store.loadAutomationRuns(automationId)
    if (seq !== runsSeq) return
    recentRuns.value = runs
    if (
      runs.length &&
      (!expandedRunId.value || !runs.some((run) => run.id === expandedRunId.value))
    ) {
      expandedRunId.value = runs[0].id
    } else if (!runs.length) {
      expandedRunId.value = null
    }
  } catch (error) {
    console.error('Failed to load recent automation runs:', error)
    if (seq === runsSeq) runsFailed.value = true
  } finally {
    if (seq === runsSeq) runsLoading.value = false
  }
}

watch(
  () => automation.value?.id,
  (automationId) => {
    if (isSettings && automationId) loadRecentRuns(automationId)
  },
  { immediate: true },
)

async function dryRun() {
  if (!canDryRun.value) return
  isDryRunning.value = true
  try {
    const result = await store.dryRunDraft({
      name: draft.name.trim(),
      instruction: draft.instruction.trim(),
      trigger: currentTrigger.value,
      mcpServers: [...draft.mcpServers],
      useCookieMcp: draft.useCookieMcp,
    })
    if (result) dryRunResult.value = result
  } finally {
    isDryRunning.value = false
  }
}

async function save() {
  if (!canSave.value) return
  isSaving.value = true
  const saved = isSettings
    ? await store.update(id, changes.value)
    : await store.create({
        name: draft.name.trim(),
        instruction: draft.instruction.trim(),
        trigger: currentTrigger.value,
        mcpServers: [...draft.mcpServers],
        useCookieMcp: draft.useCookieMcp,
      })
  isSaving.value = false
  if (saved) router.push(dashboardRoute)
}
</script>

<template>
  <div class="form-page page page-column" data-testid="automations-form">
    <template v-if="!isSettings || automation">
      <header class="page-header">
        <template v-if="isSettings">
          <h1 class="page-title">Automation settings</h1>
          <p class="page-subtitle">Change what “{{ automation.name }}” does and when it runs.</p>
        </template>
        <template v-else>
          <h1 class="page-title">Create Automation</h1>
          <p class="page-subtitle">
            Give it a name, say what Cookie’s AI should do, and choose when it runs.
          </p>
        </template>
      </header>

      <p v-if="job" class="form-template">
        <span class="material-symbols-outlined" aria-hidden="true">{{ job.icon }}</span>
        <span>Filled in from the “{{ job.title }}” template. Change anything you like.</span>
      </p>

      <div v-if="isSettings" class="form-facts">
        <p v-if="automation.enabled && isChainTrigger(automation.trigger)">
          {{ eventTriggerLabel(automation.trigger, store.automations) }}. Runs automatically right
          after it succeeds.
        </p>
        <p v-else-if="automation.enabled && isEventTrigger(automation.trigger)">
          {{ eventTriggerLabel(automation.trigger, store.automations) }}. Checked within 5 minutes.
        </p>
        <p v-else-if="automation.enabled && automation.nextRunAt">
          Next run {{ formatMoment(automation.nextRunAt, timeZone) }}, {{ timeZone }} time.
        </p>
        <p v-else-if="!automation.enabled">Switched off. Switch it on from the Dashboard.</p>
        <p v-if="chainedFollowers.length">
          Chains into: {{ chainedFollowers.map((row) => `“${row.name}”`).join(', ') }}.
        </p>
      </div>

      <form v-if="isFilled" class="form-fields" @submit.prevent="save">
        <div class="form-field">
          <label for="automation-name">Name</label>
          <input
            id="automation-name"
            class="field"
            v-model="draft.name"
            type="text"
            maxlength="120"
            required
            autocomplete="off"
          />
        </div>

        <div class="mode-toggle" role="group" aria-label="Editor mode">
          <button
            type="button"
            class="mode-btn"
            :aria-pressed="mode === 'ai'"
            @click="switchMode('ai')"
          >
            AI Task
          </button>
          <button
            type="button"
            class="mode-btn"
            :aria-pressed="mode === 'builder'"
            @click="switchMode('builder')"
          >
            Visual Builder
          </button>
        </div>

        <AutomationBuilder
          v-if="mode === 'builder'"
          v-model="workflow"
          :time-zone="timeZone"
          :automations="chainableAutomations"
        />

        <template v-else>
          <div class="form-field">
            <label for="automation-task">AI Task</label>
            <textarea
              id="automation-task"
              class="field"
              v-model="draft.instruction"
              rows="4"
              maxlength="2000"
              required
              aria-describedby="automation-task-hint"
            ></textarea>
            <p id="automation-task-hint" class="form-hint">
              Cookie follows these instructions on each run. It can also sync Todoist and rebuild AI
              Today.
            </p>
          </div>

          <div class="form-field">
            <label for="automation-trigger-kind">Trigger</label>
            <select id="automation-trigger-kind" v-model="draft.triggerKind" class="field">
              <option value="cron">Schedule</option>
              <option value="event">When an email arrives</option>
              <option value="chain">When another automation finishes</option>
            </select>
          </div>

          <div v-if="draft.triggerKind === 'chain'" class="form-field">
            <label for="automation-chain-source">Run after</label>
            <select
              id="automation-chain-source"
              v-model="draft.chainSourceId"
              class="field"
              required
            >
              <option value="">Choose an automation…</option>
              <option v-for="item in chainableAutomations" :key="item.id" :value="item.id">
                {{ item.name }}
              </option>
            </select>
            <p class="form-hint">
              Runs automatically whenever the selected automation finishes successfully, receiving
              its summary and output as context.
            </p>
          </div>

          <template v-else-if="draft.triggerKind === 'event'">
            <div class="form-field">
              <label for="automation-event-from">From (optional)</label>
              <input
                id="automation-event-from"
                v-model="draft.eventFrom"
                class="field"
                type="text"
                maxlength="200"
                placeholder="supplier@example.com or supplier name"
              />
            </div>
            <div class="form-field">
              <label for="automation-event-subject">Subject contains (optional)</label>
              <input
                id="automation-event-subject"
                v-model="draft.eventSubject"
                class="field"
                type="text"
                maxlength="200"
                placeholder="Invoice"
              />
            </div>
            <div class="form-field">
              <label for="automation-event-label">Label (optional)</label>
              <input
                id="automation-event-label"
                v-model="draft.eventLabel"
                class="field"
                type="text"
                maxlength="100"
                placeholder="Receipts"
              />
              <p class="form-hint">
                Runs once for each new screened-in, non-spam email matching these filters (checked
                within 5 minutes). Cookie includes the email’s details with the AI Task.
              </p>
            </div>
          </template>

          <div v-else class="form-field">
            <label for="automation-schedule">Schedule</label>
            <input
              id="automation-schedule"
              v-model="draft.scheduleInput"
              class="field"
              type="text"
              maxlength="120"
              required
              placeholder="every weekday at 8am"
              autocomplete="off"
              aria-describedby="automation-schedule-hint automation-schedule-reading"
            />
            <p id="automation-schedule-hint" class="form-hint">
              Type a schedule in plain English, such as “every weekday at 8am”, “every Friday at
              5pm”, or “every 2 hours from 9am to 5pm”. Runs at most once an hour.
            </p>
            <p
              id="automation-schedule-reading"
              class="form-reading"
              :class="{ 'is-problem': scheduleProblem }"
              role="status"
            >
              <template v-if="scheduleProblem">{{ scheduleProblem }}.</template>
              <template v-else-if="scheduleWords">
                {{ scheduleWords }}, {{ timeZone }} time ·
                <code class="form-reading-cron">{{ expression }}</code>
              </template>
              <template v-else>
                Runs on the cron schedule “{{ expression }}”, {{ timeZone }} time.
              </template>
            </p>
          </div>
        </template>

        <fieldset class="form-field form-connections">
          <legend>MCP Connections</legend>
          <p id="automation-connections-hint" class="form-hint">
            Choose which connections this automation can use. Third-party connections can include
            tools that change or delete data.
          </p>
          <ul>
            <li>
              <label>
                <input id="automation-cookie-mcp" v-model="draft.useCookieMcp" type="checkbox" />
                Cookie
              </label>
              <router-link class="form-link" :to="cookieConnectionRoute">Cookie tools</router-link>
            </li>
            <li v-for="connection in externalConnections" :key="connection.id">
              <label>
                <input
                  type="checkbox"
                  :checked="draft.mcpServers.includes(connection.id)"
                  :disabled="
                    isConnected(connection.id) === false &&
                    !draft.mcpServers.includes(connection.id)
                  "
                  aria-describedby="automation-connections-hint"
                  @change="toggleServer(connection.id, $event.target.checked)"
                />
                {{ connection.title }}
              </label>
              <span v-if="isConnected(connection.id) === false" class="form-hint">
                Not connected.
                <router-link class="form-link" :to="connection.to"
                  >Connect {{ connection.title }}</router-link
                >
              </span>
            </li>
          </ul>
        </fieldset>

        <div class="form-actions">
          <p v-if="isMissing" class="form-hint">Give the automation a name and an AI Task.</p>
          <button type="button" class="btn btn-secondary" :disabled="!canDryRun" @click="dryRun">
            {{ isDryRunning ? 'Dry running...' : 'Dry run' }}
          </button>
          <button type="submit" class="btn btn-primary" :disabled="!canSave">
            <template v-if="isSettings">{{ isSaving ? 'Saving...' : 'Save' }}</template>
            <template v-else>{{ isSaving ? 'Creating...' : 'Create automation' }}</template>
          </button>
        </div>

        <AutomationDryRunPreview
          v-if="dryRunResult"
          :run="dryRunResult"
          @close="dryRunResult = null"
        />
      </form>

      <section
        v-if="isSettings"
        class="form-runs"
        aria-labelledby="automation-runs-title"
        data-testid="automation-settings-runs"
      >
        <div class="form-runs-header">
          <h2 id="automation-runs-title" class="section-title">Recent runs</h2>
          <button
            type="button"
            class="btn btn-secondary"
            :disabled="runsLoading"
            @click="loadRecentRuns()"
          >
            {{ runsLoading ? 'Refreshing...' : 'Refresh' }}
          </button>
        </div>

        <p v-if="runsLoading && !recentRuns.length" class="form-note">Loading recent runs…</p>
        <p v-else-if="runsFailed && !recentRuns.length" class="form-note" role="alert">
          Could not load recent runs.
          <button type="button" class="form-link" @click="loadRecentRuns()">Try again</button>
        </p>
        <ol v-else-if="recentRuns.length" class="settings-runs">
          <li
            v-for="run in recentRuns"
            :key="run.id"
            class="settings-run"
            :class="`is-${run.status}`"
            data-testid="settings-run"
          >
            <button
              type="button"
              class="settings-run-toggle"
              :aria-expanded="expandedRunId === run.id"
              @click="expandedRunId = expandedRunId === run.id ? null : run.id"
            >
              <span class="settings-run-dot" aria-hidden="true"></span>
              <span class="settings-run-text">
                <span class="settings-run-summary">
                  <template v-if="run.status === 'running'">Running...</template>
                  <template v-else>
                    <span v-if="run.status === 'failed'" class="settings-run-failed">Failed.</span>
                    {{ run.summary }}
                  </template>
                </span>
                <span v-if="run.model" class="settings-run-meta">
                  <code class="settings-run-model" data-testid="settings-run-model">{{
                    run.model
                  }}</code>
                </span>
              </span>
              <time class="settings-run-time" :datetime="run.startedAt">{{
                formatMoment(run.startedAt, timeZone)
              }}</time>
              <span class="material-symbols-outlined settings-run-chevron" aria-hidden="true">{{
                expandedRunId === run.id ? 'expand_less' : 'expand_more'
              }}</span>
            </button>
            <AutomationRunDetails v-if="expandedRunId === run.id" :run="run" />
          </li>
        </ol>
        <p v-else class="form-note" data-testid="settings-runs-empty">
          No runs yet for this automation.
        </p>
      </section>
    </template>

    <p v-else-if="store.loadFailed && !store.isLoaded" class="form-note" role="alert">
      Could not load your automations.
      <button type="button" class="form-link" @click="store.load()">Try again</button>
    </p>
    <p v-else-if="!store.isLoaded" class="form-note" role="status">Loading...</p>
    <div v-else class="form-missing">
      <h1 class="page-title">Automation not found</h1>
      <p class="form-note">
        It may have been deleted.
        <router-link class="form-link" :to="dashboardRoute">Back to the Dashboard</router-link>
      </p>
    </div>
  </div>
</template>

<style scoped>
.form-missing h1 {
  margin-bottom: 4px;
}

.form-template {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 0 0 24px;
  padding: 12px 16px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background-color: var(--bg-card);
  font-size: 14px;
}

.form-facts {
  margin: 0 0 24px;
}

.form-facts p {
  margin: 0 0 6px;
  color: var(--text-secondary);
  font-size: 14px;
}

.form-fields {
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.form-field textarea {
  min-height: 96px;
}

.form-reading-cron {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-secondary);
}

.form-connections {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.form-connections legend {
  margin-bottom: 8px;
  padding: 0;
  font-size: 14px;
  font-weight: 600;
}

/* A fieldset lays its children out as a block, so the gap is set here. */
.form-connections > .form-hint {
  margin-bottom: 10px;
}

.form-connections ul {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.form-connections li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
}

.form-connections label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 400;
}

.form-hint,
.form-reading,
.form-note {
  margin: 0;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.5;
}

.form-reading {
  color: var(--text-primary);
}

.form-reading.is-problem {
  color: var(--danger);
}

.form-note {
  font-size: 14px;
}

.form-link {
  padding: 0;
  border: 0;
  background: none;
  color: var(--text-blue);
  font: inherit;
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
}

.form-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 16px;
}

.mode-toggle {
  display: inline-flex;
  align-self: flex-start;
  padding: 3px;
  border-radius: 9px;
  background: var(--bg-input);
}

.mode-btn {
  padding: 5px 14px;
  border: 0;
  border-radius: 7px;
  background: none;
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}

.mode-btn:hover {
  color: var(--text-primary);
}

.mode-btn[aria-pressed='true'] {
  background: var(--bg-dialog);
  color: var(--text-primary);
  box-shadow: var(--shadow-sm);
}

.form-runs {
  margin-top: 36px;
  padding-top: 24px;
  border-top: 1px solid var(--border-color);
}

.form-runs-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}

.form-runs-header h2 {
  margin: 0;
}

.settings-runs {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.settings-run-toggle {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  width: 100%;
  padding: 8px;
  border: 0;
  border-radius: var(--radius-control);
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.settings-run-toggle:hover,
.settings-run-toggle[aria-expanded='true'] {
  background-color: var(--bg-input);
}

.settings-run-toggle:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.settings-run-dot {
  flex-shrink: 0;
  width: 10px;
  height: 10px;
  margin-top: 6px;
  border-radius: 50%;
  background-color: var(--text-secondary);
}

.settings-run.is-succeeded .settings-run-dot {
  background-color: var(--text-green);
}

.settings-run.is-failed .settings-run-dot {
  background-color: var(--danger);
}

.settings-run-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.settings-run-summary {
  color: var(--text-primary);
  font-size: 13px;
}

.settings-run-failed {
  margin-inline-end: 4px;
  color: var(--danger);
  font-weight: 600;
}

.settings-run-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.settings-run-model {
  padding: 1px 6px;
  border-radius: 999px;
  background-color: var(--bg-input);
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: 11px;
}

.settings-run-time {
  flex-shrink: 0;
  color: var(--text-secondary);
  font-size: 13px;
}

.settings-run-chevron {
  flex-shrink: 0;
  color: var(--text-secondary);
  font-size: 18px;
}

@media (max-width: 760px) {
  .form-actions {
    flex-wrap: wrap;
  }
}
</style>
