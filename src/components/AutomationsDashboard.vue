<script setup>
import { computed, onMounted, ref } from 'vue'

import AutomationDryRunPreview from './AutomationDryRunPreview.vue'
import AutomationRunDetails from './AutomationRunDetails.vue'
import { useAuth } from '../composables/useAuth'
import { chatGptUrl } from '../lib/askChatGpt'
import {
  automationWhen,
  formatMoment,
  isChainTrigger,
} from '../features/automations/automationJobs'
import {
  NEW_AUTOMATION_SECTION,
  automationRoute,
  automationSettingsRoute,
} from '../features/automations/automations'
import { greetingNameOf } from '../lib/greetingName'
import { useAutomationsStore } from '../stores/automations'

// The Automations home: a greeting, one way to start, the person's
// automations and what they did.
const { user } = useAuth()

const now = new Date()
const today = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
}).format(now)

function partOfDay(hour) {
  if (hour < 12) return 'morning'
  return hour < 18 ? 'afternoon' : 'evening'
}

const greeting = computed(() => {
  const name = greetingNameOf(user.value)
  return `Good ${partOfDay(now.getHours())}${name ? `, ${name}` : ''}.`
})

// What the card suggests asking, and what ChatGPT's box opens holding.
const EXAMPLE = 'Every Friday, add a task to review what I completed this week'
const chatGptLink = chatGptUrl(EXAMPLE)

const createRoute = automationRoute(NEW_AUTOMATION_SECTION)
const store = useAutomationsStore()
const expandedRunId = ref(null)
const dryRunResult = ref(null)
const dryRunningId = ref(null)
// Read again on every visit: the schedule runs automations behind the page.
onMounted(() => store.load())

async function dryRun(automation) {
  dryRunningId.value = automation.id
  try {
    const result = await store.dryRun(automation.id)
    if (result) dryRunResult.value = result
  } finally {
    if (dryRunningId.value === automation.id) dryRunningId.value = null
  }
}

async function runNow(automation) {
  const ran = await store.runNow(automation.id)
  const hasChained = store.personalAutomations.some(
    (row) =>
      row.enabled &&
      isChainTrigger(row.trigger) &&
      row.trigger.sourceAutomationId === automation.id,
  )
  if (ran && hasChained) await store.load()
}

async function runFromPreview() {
  const automationId = dryRunResult.value?.automationId
  if (!automationId) return
  dryRunResult.value = null
  const automation = store.personalAutomations.find((row) => row.id === automationId)
  if (automation) await runNow(automation)
  else await store.runNow(automationId)
}

// The checkbox flips as soon as it is clicked, before the Worker has agreed.
// When the change is refused it goes back to what the automation still is:
// a box left unticked would say "off" about an automation that keeps running.
async function toggle(automation, event) {
  const box = event.target
  const changed = await store.setEnabled(automation.id, box.checked)
  if (changed) return
  const current = store.personalAutomations.find((row) => row.id === automation.id)
  if (current) box.checked = current.enabled
}

function remove(automation) {
  if (window.confirm(`Delete “${automation.name}”? Its activity is deleted with it.`)) {
    store.remove(automation.id)
  }
}
</script>

<template>
  <div class="dashboard-page page page-wide" data-testid="automations-dashboard">
    <header class="page-header">
      <h1 class="page-title">{{ greeting }}</h1>
      <p class="page-subtitle">
        <span class="dashboard-date">{{ today }}</span> · Once your automations start running, you
        will see what they did here.
      </p>
    </header>

    <a class="dashboard-start" :href="chatGptLink" target="_blank" rel="noopener noreferrer">
      <span class="dashboard-start-icon">
        <span class="material-symbols-outlined" aria-hidden="true">smart_toy</span>
      </span>
      <span class="dashboard-start-text">
        <span class="dashboard-start-title">Ask ChatGPT for your first automation</span>
        <span class="dashboard-start-example">“{{ EXAMPLE }}”</span>
      </span>
      <span class="dashboard-start-open">
        Open ChatGPT
        <span class="material-symbols-outlined" aria-hidden="true">open_in_new</span>
      </span>
    </a>

    <section class="dashboard-list" aria-labelledby="dashboard-list-title">
      <h2 id="dashboard-list-title" class="section-title">Your automations</h2>
      <p v-if="store.loadFailed" class="dashboard-note" role="alert">
        Could not load your automations.
        <button type="button" class="dashboard-link" @click="store.load()">Try again</button>
      </p>
      <p v-else-if="store.isLoaded && !store.personalAutomations.length" class="dashboard-note">
        You have no automations yet.
        <router-link class="dashboard-link" :to="createRoute">Create one</router-link>
      </p>
      <ul
        v-if="!store.loadFailed && store.personalAutomations.length"
        class="dashboard-automations"
      >
        <li
          v-for="automation in store.personalAutomations"
          :key="automation.id"
          class="dashboard-automation"
          data-testid="dashboard-automation"
        >
          <span class="dashboard-automation-text">
            <span class="dashboard-automation-name">{{ automation.name }}</span>
            <span class="dashboard-automation-when">{{
              automationWhen(automation, undefined, store.automations)
            }}</span>
          </span>
          <label class="dashboard-switch">
            <input
              type="checkbox"
              class="settings-switch"
              :checked="automation.enabled"
              :disabled="store.busy.includes(automation.id)"
              :aria-label="`${automation.name} is switched on`"
              @change="toggle(automation, $event)"
            />
            On
          </label>
          <router-link
            class="dashboard-link dashboard-settings"
            :to="automationSettingsRoute(automation.id)"
            :aria-label="`Settings for ${automation.name}`"
          >
            Settings
          </router-link>
          <button
            type="button"
            class="btn btn-secondary"
            :disabled="store.busy.includes(automation.id)"
            :aria-label="`Dry run ${automation.name}`"
            @click="dryRun(automation)"
          >
            {{ dryRunningId === automation.id ? 'Dry running...' : 'Dry run' }}
          </button>
          <button
            type="button"
            class="btn btn-secondary"
            :disabled="store.busy.includes(automation.id)"
            :aria-label="`Run ${automation.name} now`"
            @click="runNow(automation)"
          >
            Run now
          </button>
          <button
            type="button"
            class="dashboard-delete"
            :disabled="store.busy.includes(automation.id)"
            :aria-label="`Delete ${automation.name}`"
            @click="remove(automation)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">delete</span>
          </button>
        </li>
      </ul>
      <AutomationDryRunPreview
        v-if="dryRunResult"
        :run="dryRunResult"
        :can-run-now="Boolean(dryRunResult.automationId)"
        :busy="Boolean(dryRunResult.automationId && store.busy.includes(dryRunResult.automationId))"
        @close="dryRunResult = null"
        @run-now="runFromPreview"
      />
    </section>

    <section class="dashboard-activity" aria-labelledby="dashboard-activity-title">
      <h2 id="dashboard-activity-title" class="section-title">Recent activity</h2>
      <ol v-if="store.personalRuns.length" class="dashboard-runs">
        <li
          v-for="run in store.personalRuns"
          :key="run.id"
          class="dashboard-run"
          :class="`is-${run.status}`"
          data-testid="dashboard-run"
        >
          <button
            type="button"
            class="dashboard-run-toggle"
            :aria-expanded="expandedRunId === run.id"
            @click="expandedRunId = expandedRunId === run.id ? null : run.id"
          >
            <span class="dashboard-run-dot" aria-hidden="true"></span>
            <span class="dashboard-run-text">
              <span class="dashboard-run-head">
                <span class="dashboard-run-name">{{ run.automationName }}</span>
                <code
                  v-if="run.model"
                  class="dashboard-run-model"
                  data-testid="dashboard-run-model"
                  >{{ run.model }}</code
                >
              </span>
              <span class="dashboard-run-summary">
                <template v-if="run.status === 'running'">Running...</template>
                <template v-else>
                  <span v-if="run.status === 'failed'" class="dashboard-run-failed">Failed.</span>
                  {{ run.summary }}
                </template>
              </span>
            </span>
            <time class="dashboard-run-time" :datetime="run.startedAt">{{
              formatMoment(run.startedAt)
            }}</time>
            <span class="material-symbols-outlined dashboard-run-chevron" aria-hidden="true">{{
              expandedRunId === run.id ? 'expand_less' : 'expand_more'
            }}</span>
          </button>
          <AutomationRunDetails v-if="expandedRunId === run.id" :run="run" />
        </li>
      </ol>
      <div v-else class="dashboard-empty">
        <!-- The shape of the list to come, behind the message. -->
        <div class="dashboard-ghost" aria-hidden="true">
          <div v-for="row in 2" :key="row" class="dashboard-ghost-row">
            <span class="dashboard-ghost-dot"></span>
            <span class="dashboard-ghost-lines">
              <span></span>
              <span></span>
              <span></span>
            </span>
            <span class="dashboard-ghost-time"></span>
          </div>
        </div>
        <p role="status">No automation runs yet.</p>
      </div>
    </section>
  </div>
</template>

<style scoped>
.dashboard-start {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 16px 20px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background-color: var(--bg-card);
  color: var(--text-primary);
  text-decoration: none;
  transition:
    border-color var(--transition-fast),
    box-shadow var(--transition-fast);
}

.dashboard-start:hover,
.dashboard-start:focus-visible {
  border-color: var(--accent);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.06);
}

.dashboard-start-icon {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border: 1px solid var(--border-color);
  border-radius: 50%;
}

.dashboard-start-icon .material-symbols-outlined {
  font-size: 22px;
}

.dashboard-start-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.dashboard-start-title {
  font-size: 14px;
  font-weight: 600;
}

.dashboard-start-example {
  color: var(--text-secondary);
  font-size: 13px;
}

.dashboard-start-open {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 600;
}

.dashboard-start-open .material-symbols-outlined {
  font-size: 18px;
  color: var(--text-secondary);
}

.dashboard-list,
.dashboard-activity {
  margin-top: 32px;
}

.dashboard-list h2,
.dashboard-activity h2 {
  margin-bottom: 12px;
}

.dashboard-note {
  margin: 0;
  color: var(--text-secondary);
  font-size: 14px;
}

.dashboard-link {
  padding: 0;
  border: 0;
  background: none;
  color: var(--text-blue);
  font: inherit;
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
}

.dashboard-settings {
  font-size: 13px;
}

.dashboard-automations,
.dashboard-runs {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.dashboard-automations {
  gap: 12px;
}

.dashboard-note + .dashboard-automations {
  margin-top: 16px;
}

.dashboard-automation {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 14px 16px 14px 20px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background-color: var(--bg-card);
}

.dashboard-automation-text,
.dashboard-run-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.dashboard-automation-name,
.dashboard-run-name {
  font-size: 14px;
  font-weight: 600;
}

.dashboard-run-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
}

.dashboard-run-model {
  padding: 1px 6px;
  border-radius: 999px;
  background-color: var(--bg-input);
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: 11px;
}

.dashboard-automation-when,
.dashboard-run-summary,
.dashboard-run-time {
  color: var(--text-secondary);
  font-size: 13px;
}

.dashboard-switch {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  cursor: pointer;
}

.dashboard-delete {
  display: inline-flex;
  padding: 6px;
  border: 0;
  border-radius: var(--radius-control);
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
}

.dashboard-delete:hover:not(:disabled),
.dashboard-delete:focus-visible {
  background-color: var(--bg-input);
  color: var(--text-primary);
}

.dashboard-delete .material-symbols-outlined {
  font-size: 20px;
}

.dashboard-runs {
  gap: 20px;
}

.dashboard-run-toggle {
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

.dashboard-run-toggle:hover,
.dashboard-run-toggle[aria-expanded='true'] {
  background-color: var(--bg-input);
}

.dashboard-run-toggle:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.dashboard-run-chevron {
  flex-shrink: 0;
  color: var(--text-secondary);
  font-size: 18px;
}

.dashboard-run-dot {
  flex-shrink: 0;
  width: 10px;
  height: 10px;
  margin-top: 6px;
  border-radius: 50%;
  background-color: var(--text-secondary);
}

.dashboard-run.is-succeeded .dashboard-run-dot {
  background-color: var(--text-green);
}

.dashboard-run.is-failed .dashboard-run-dot {
  background-color: var(--danger);
}

.dashboard-run.is-running .dashboard-run-dot {
  background-color: var(--text-secondary);
}

.dashboard-run-failed {
  color: var(--danger);
  font-weight: 600;
}

.dashboard-run-time {
  flex-shrink: 0;
}

.dashboard-empty {
  position: relative;
}

.dashboard-empty p {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 0;
  color: var(--text-secondary);
  font-size: 14px;
  font-weight: 500;
}

.dashboard-ghost {
  display: flex;
  flex-direction: column;
  gap: 36px;
  opacity: 0.6;
}

.dashboard-ghost-row {
  display: flex;
  align-items: flex-start;
  gap: 32px;
}

.dashboard-ghost-dot {
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background-color: var(--bg-input);
}

.dashboard-ghost-lines {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.dashboard-ghost-lines span,
.dashboard-ghost-time {
  height: 10px;
  border-radius: 5px;
  background-color: var(--bg-input);
}

.dashboard-ghost-lines span:nth-child(1) {
  width: 62%;
}

.dashboard-ghost-lines span:nth-child(2) {
  width: 52%;
}

.dashboard-ghost-lines span:nth-child(3) {
  width: 12%;
}

.dashboard-ghost-time {
  flex-shrink: 0;
  width: 70px;
  margin-top: 4px;
}

@media (max-width: 760px) {
  .dashboard-start,
  .dashboard-automation {
    flex-wrap: wrap;
  }

  .dashboard-automation-text {
    flex-basis: 100%;
  }

  .dashboard-run-toggle {
    gap: 8px;
  }

  .dashboard-run-time {
    flex: 0 1 auto;
    text-align: right;
  }
}
</style>
