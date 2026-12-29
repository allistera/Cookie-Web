<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

import AutomationCreator from './AutomationCreator.vue'
import AutomationDryRunPreview from './AutomationDryRunPreview.vue'
import AutomationRunDetails from './AutomationRunDetails.vue'
import { chatGptUrl } from '../lib/askChatGpt'
import {
  automationWhen,
  formatMoment,
  isChainTrigger,
} from '../features/automations/automationJobs'
import { jobTrigger, mailTrigger, mailResult } from '../features/automations/automationRules'
import {
  AUTOMATION_SECTIONS,
  NEW_AUTOMATION_SECTION,
  automationRoute,
  automationSettingsRoute,
} from '../features/automations/automations'
import { useInboxStore } from '../stores/inbox'
import { useAutomationsStore } from '../stores/automations'

const EXAMPLE = 'Every Friday, add a task to review what I completed this week'
const chatGptLink = chatGptUrl(EXAMPLE)

const createRoute = automationRoute(NEW_AUTOMATION_SECTION)
const store = useAutomationsStore()
const expandedRunId = ref(null)
const dryRunResult = ref(null)
const preview = ref(null)
const dryRunningId = ref(null)

const inbox = useInboxStore()
const loading = ref(true)
const mailFailed = ref(false)
const updating = ref(new Set())
const expanded = ref(null)
const menu = ref(null)
const history = ref(null)
const showActivity = ref(false)
const failed = computed(() => mailFailed.value || store.loadFailed)
const rows = computed(() => [
  ...(store.loadFailed
    ? []
    : store.personalAutomations.map((item) => ({
        key: 'job-' + item.id,
        item,
        trigger: jobTrigger(item, store.automations),
        result: item.instruction?.length <= 120 ? item.instruction : item.name,
        busy: store.busy.includes(item.id),
      }))),
  ...(mailFailed.value
    ? []
    : inbox.rules.map((item) => ({
        key: 'mail-' + item.id,
        item,
        mail: true,
        trigger: mailTrigger(item),
        result: mailResult(item, inbox),
        busy: updating.value.has(item.id),
      }))),
])
const count = computed(() => rows.value.filter((row) => row.item.enabled).length)

async function load() {
  loading.value = true
  const [, rules] = await Promise.all([
    store.load(),
    inbox.loadRules().catch(() => false),
    inbox.loadLabels(),
    inbox.loadCategories(),
  ])
  mailFailed.value = rules === false
  loading.value = false
}

function closeMenu() {
  if (menu.value) menu.value.open = false
}

function dismiss(event) {
  if (!menu.value?.contains(event.target)) closeMenu()
}

function escape() {
  closeMenu()
  menu.value?.querySelector('summary')?.focus()
}

function openHistory() {
  showActivity.value = true
  nextTick(() => history.value?.focus())
}

onMounted(() => {
  load()
  document.addEventListener('click', dismiss)
  document.addEventListener('focusin', dismiss)
})
onBeforeUnmount(() => {
  document.removeEventListener('click', dismiss)
  document.removeEventListener('focusin', dismiss)
})

async function dryRun(automation) {
  dryRunningId.value = automation.id
  try {
    const result = await store.dryRun(automation.id)
    if (result) {
      dryRunResult.value = result
      await nextTick()
      preview.value?.$el?.focus()
    }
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
  if (ran) openHistory()
}

async function runFromPreview() {
  const automationId = dryRunResult.value?.automationId
  if (!automationId) return
  dryRunResult.value = null
  const automation = store.personalAutomations.find((row) => row.id === automationId)
  if (automation) await runNow(automation)
  else await store.runNow(automationId)
}

async function toggle(row, event) {
  const box = event.target
  const { item, mail } = row
  if (mail) updating.value.add(item.id)
  try {
    const changed = mail
      ? await inbox.updateRule(item, { enabled: box.checked })
      : await store.setEnabled(item.id, box.checked)
    // Restore the native checkbox when the server refuses the change.
    if (!changed) box.checked = item.enabled
  } finally {
    if (mail) updating.value.delete(item.id)
  }
}

function remove(automation) {
  if (window.confirm(`Delete “${automation.name}”? Its activity is deleted with it.`)) {
    store.remove(automation.id)
  }
}
</script>

<template>
  <div class="dashboard-page" data-testid="automations-dashboard">
    <section class="dashboard-list" aria-labelledby="dashboard-list-title">
      <header>
        <h1 id="dashboard-list-title">
          What Cookie handles.<span aria-live="polite">{{
            loading ? 'Loading…' : failed ? 'Some rules unavailable.' : count + ' running.'
          }}</span>
        </h1>
        <details ref="menu" @keydown.esc.prevent="escape">
          <summary aria-label="More automation options" title="More automation options">
            <svg
              aria-hidden="true"
              width="20"
              height="20"
              viewBox="0 0 20 20"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
            >
              <path d="M4 10h.1M10 10h.1M16 10h.1" />
            </svg>
          </summary>
          <div class="options" @click="closeMenu">
            <button type="button" @click="openHistory">Recent activity</button>
            <RouterLink :to="createRoute">Advanced setup</RouterLink>
            <RouterLink to="/settings/rules">Email rules</RouterLink>
            <RouterLink
              v-for="section in AUTOMATION_SECTIONS.slice(1)"
              :key="section.id"
              :to="automationRoute(section)"
              >{{ section.id === 'mcp-server' ? 'MCP server' : section.label }}</RouterLink
            >
            <a class="dashboard-start" :href="chatGptLink" target="_blank" rel="noopener noreferrer"
              >Open ChatGPT</a
            >
          </div>
        </details>
      </header>
      <p v-if="!loading && failed" class="dashboard-note" role="alert">
        <span v-if="store.loadFailed">Could not load your automations.</span>
        <span v-if="mailFailed">Could not load your email rules.</span>
        <button type="button" @click="load">Try again</button>
      </p>
      <p v-else-if="!loading && !rows.length" class="dashboard-note">
        You have no automations yet.
        <RouterLink :to="createRoute">Create one</RouterLink>
      </p>
      <ul v-if="!loading" class="dashboard-automations">
        <li
          v-for="row in rows"
          :key="row.key"
          :data-testid="row.mail ? 'dashboard-mail-rule' : 'dashboard-automation'"
        >
          <div class="rule">
            <button
              type="button"
              class="rule-summary"
              :disabled="row.busy"
              :aria-expanded="expanded === row.key"
              :aria-controls="row.key"
              @click="expanded = expanded === row.key ? null : row.key"
            >
              <strong>{{ row.trigger }}</strong>
              <span>{{ row.result }}</span>
            </button>
            <label class="dashboard-switch">
              <input
                type="checkbox"
                role="switch"
                :checked="row.item.enabled"
                :disabled="row.busy"
                :aria-label="row.item.name || row.trigger + ', ' + row.result"
                @change="toggle(row, $event)"
              />
              <span aria-hidden="true"></span>
            </label>
          </div>
          <div v-show="expanded === row.key" :id="row.key" class="rule-details">
            <strong v-if="row.item.name" class="dashboard-automation-name">{{
              row.item.name
            }}</strong>
            <RouterLink v-if="row.mail" to="/settings/rules">Manage email rules</RouterLink>
            <template v-else>
              <p v-if="row.item.instruction !== row.result">{{ row.item.instruction }}</p>
              <p class="dashboard-automation-when">
                {{ automationWhen(row.item, undefined, store.automations) }}
              </p>
              <div class="actions">
                <RouterLink
                  class="dashboard-settings"
                  :to="automationSettingsRoute(row.item.id)"
                  :aria-label="'Settings for ' + row.item.name"
                  >Settings</RouterLink
                >
                <button
                  type="button"
                  :disabled="row.busy"
                  :aria-label="'Dry run ' + row.item.name"
                  @click="dryRun(row.item)"
                >
                  {{ dryRunningId === row.item.id ? 'Dry running…' : 'Dry run' }}
                </button>
                <button
                  type="button"
                  :disabled="row.busy"
                  :aria-label="'Run ' + row.item.name + ' now'"
                  @click="runNow(row.item)"
                >
                  Run now
                </button>
                <button
                  type="button"
                  class="dashboard-delete"
                  :disabled="row.busy"
                  :aria-label="'Delete ' + row.item.name"
                  @click="remove(row.item)"
                >
                  Delete
                </button>
              </div>
            </template>
          </div>
        </li>
      </ul>
      <AutomationDryRunPreview
        ref="preview"
        tabindex="-1"
        v-if="dryRunResult"
        :run="dryRunResult"
        :can-run-now="Boolean(dryRunResult.automationId)"
        :busy="Boolean(dryRunResult.automationId && store.busy.includes(dryRunResult.automationId))"
        @close="dryRunResult = null"
        @run-now="runFromPreview"
      />

      <section
        v-if="showActivity"
        class="dashboard-activity"
        aria-labelledby="dashboard-activity-title"
      >
        <header>
          <h2 id="dashboard-activity-title" ref="history" tabindex="-1">Recent activity</h2>
          <button
            type="button"
            @click="
              expandedRunId = null;
              showActivity = false;
              escape()
            "
          >
            Close
          </button>
        </header>
        <p v-if="store.loadFailed">Activity is unavailable.</p>
        <ol v-else-if="store.personalRuns.length" class="dashboard-runs">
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

        <p v-else role="status">No automation runs yet.</p>
      </section>
    </section>
    <AutomationCreator :loading="loading" />
  </div>
</template>

<style scoped>
.dashboard-page {
  margin: 0 auto;
  padding: 56px var(--space-4) 64px;
  width: 100%;
  max-width: 1120px;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 288px;
  align-items: start;
  gap: clamp(40px, 7.5vw, 96px);
  font-size: var(--font-body);
  color: var(--text-primary);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
header,
.rule {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--space-2);
}
.dashboard-list > header {
  margin-bottom: 40px;
  align-items: start;
}
h1 {
  font-size: var(--heading-large);
  font-weight: 700;
  line-height: 1.12;
  letter-spacing: var(--heading-tracking);
}
h1 span {
  display: block;
  color: var(--heading-accent);
}
h2 {
  font-size: 20px;
}
button,
a,
summary {
  cursor: pointer;
  background: none;
  border: none;
  color: inherit;
  font: inherit;
  font-weight: 600;
  text-align: left;
  display: inline-flex;
  align-items: center;
  min-height: var(--target-size);
  min-width: var(--target-size);
  border-radius: var(--radius-control);
}
:is(button, a, summary):focus-visible,
.dashboard-switch:focus-within {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
button:disabled {
  cursor: wait;
}
details {
  position: relative;
}
summary {
  justify-content: center;
  color: var(--text-secondary);
  border-radius: var(--radius-pill);
}
summary::-webkit-details-marker {
  display: none;
}
summary:hover,
details[open] summary,
.options :is(a, button):hover,
.actions :is(button, a):hover {
  background: var(--light-sage);
}
.options {
  position: absolute;
  z-index: var(--z-popover);
  top: 100%;
  right: 0;
  display: grid;
  width: 224px;
  max-height: 50vh;
  overflow: auto;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-menu);
  padding: var(--space-1);
  box-shadow: 0 12px 32px color-mix(in srgb, var(--cookie-ink) 12%, transparent);
}
.options :is(a, button),
.actions :is(button, a) {
  text-decoration: none;
  padding: 0 var(--space-2);
}
.dashboard-note {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-1);
}
.dashboard-note :is(a, button) {
  text-decoration: underline;
}
ul,
ol {
  list-style: none;
}
li {
  border-top: 1px solid var(--border-color);
}
.rule-summary {
  flex: 1;
  min-width: 0;
  display: grid;
  justify-items: start;
  align-content: center;
  gap: 2px;
  min-height: 79px;
  padding-block: var(--space-1);
  font-weight: 400;
}
.rule-summary strong {
  font-size: 17px;
  font-weight: 600;
  line-height: 1.4;
}
.rule-summary span,
.dashboard-automation-when,
.dashboard-run-summary,
.dashboard-run-time {
  color: var(--text-secondary);
}
.rule-summary:hover strong {
  text-decoration: underline;
  text-underline-offset: 4px;
}
.dashboard-switch {
  flex: none;
  position: relative;
  display: grid;
  place-items: center end;
  width: var(--target-size);
  height: var(--target-size);
  border-radius: var(--radius-pill);
}
.dashboard-switch input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  cursor: pointer;
}
.dashboard-switch span {
  width: 42px;
  height: 24px;
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--text-secondary) 50%, var(--bg-app));
  padding: 3px;
}
.dashboard-switch span::after {
  content: '';
  display: block;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--bg-card);
  box-shadow: var(--shadow-sm);
}
.dashboard-switch input:checked + span {
  background: var(--switch-on);
}
.dashboard-switch input:checked + span::after {
  margin-left: 18px;
}
.dashboard-switch input:disabled {
  cursor: wait;
}
.rule-details {
  display: grid;
  gap: var(--space-1);
  padding-bottom: var(--space-2);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  margin-left: calc(-1 * var(--space-2));
}
.dashboard-delete,
.dashboard-run-failed {
  color: var(--urgent);
}
.dashboard-activity {
  margin-top: var(--space-4);
}
.dashboard-activity header {
  margin-bottom: var(--space-2);
}
.dashboard-run-toggle {
  width: 100%;
  gap: var(--space-2);
  font-weight: 400;
  padding: var(--space-2) var(--space-1);
}
.dashboard-run-text {
  flex: 1;
  min-width: 0;
}
.dashboard-run-head {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
  align-items: center;
}
.dashboard-run-name {
  font-weight: 600;
}
.dashboard-run-model,
.dashboard-run-time {
  font-size: 14px;
}
.dashboard-run-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--text-secondary);
}
.is-succeeded .dashboard-run-dot {
  background: var(--heading-accent);
}
.is-failed .dashboard-run-dot {
  background: var(--urgent);
}
.dashboard-run-toggle:hover,
.dashboard-run-toggle[aria-expanded='true'] {
  background: var(--light-sage);
}
@media (max-width: 860px) {
  .dashboard-page {
    grid-template-columns: minmax(0, 1fr);
    padding: var(--space-4) var(--space-2);
  }
  .dashboard-list > header {
    margin-bottom: var(--space-4);
  }
  .dashboard-run-toggle {
    gap: var(--space-1);
    flex-wrap: wrap;
  }
  .dashboard-run-text {
    flex-basis: 70%;
  }
}
@media (max-width: 460px) {
  .dashboard-list > header {
    display: block;
    position: relative;
  }
  h1 span {
    padding-right: var(--target-size);
  }
  details {
    position: absolute;
    bottom: -4px;
    right: 0;
  }
}
@media (forced-colors: active) {
  .dashboard-switch input {
    opacity: 1;
  }
  .dashboard-switch span {
    display: none;
  }
}
</style>
