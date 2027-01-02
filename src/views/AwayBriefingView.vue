<script setup>
import { computed, ref, watch } from 'vue'
import { useDatedCommitments } from '../composables/useDatedCommitments'
import { usePlan } from '../composables/usePlan'
import { awayActivity } from '../features/mail/awayActivity'
import { awayBriefing, dateSpan, recentAbsence, sinceDay } from '../features/mail/awayBriefing'
import { acknowledgeAway } from '../features/mail/awayPresence'
import { attentionHeading } from '../features/mail/today'
import { isBlocked } from '../features/tasks/taskDependencies'
import { dateFromIso } from '../features/tasks/taskSchedule'
import { itemLink } from '../features/timeline/timelineItems'
import { useInboxStore } from '../stores/inbox'
import { useOutOfOfficeStore } from '../stores/outOfOffice'

const inbox = useInboxStore()
const office = useOutOfOfficeStore()
const {
  tasks,
  plan,
  today,
  schedule,
  destination,
  incomplete,
  loading,
  saving,
  tasksFailed,
  reload,
} = usePlan()
const { open: commitments, loaded, failed, refresh } = useDatedCommitments()
const periods = [
  ['yesterday', 'Since yesterday'],
  ['friday', 'Since Friday'],
  ['away', 'While I was away'],
  ['custom', 'Choose dates'],
]
const absence = computed(() => recentAbsence(plan.value.pieces, office.document, today.value))
const selected = ref('')
const from = ref(sinceDay('yesterday', today.value).from)
const to = ref(today.value)
const custom = ref(null)
const revision = ref(0)
const activity = ref(null)
const error = ref(false)
const ready = ref(false)
const invalid = computed(
  () =>
    !dateFromIso(from.value) ||
    !dateFromIso(to.value) ||
    from.value > to.value ||
    to.value > today.value,
)
const range = computed(() => {
  if (selected.value === 'away') return absence.value
  if (selected.value === 'custom') return custom.value
  return selected.value && sinceDay(selected.value, today.value)
})

void inbox.loadTasks({ force: true })
watch(
  () => inbox.composeOwnerSub,
  (sub) => {
    if (sub) acknowledgeAway(sub)
  },
  { immediate: true },
)
watch([loading, () => office.loading], ([pending, checking]) => {
  if (pending || checking) return
  ready.value = true
  if (!selected.value) selected.value = absence.value ? 'away' : 'yesterday'
})

function choose(key) {
  if (key === 'custom') custom.value = null
  selected.value = key
}

function retry() {
  reload()
  void refresh()
  void inbox.loadTasks({ force: true })
  revision.value++
}

// A refresh of the same calendar range should leave the current report in place.
watch(
  [() => range.value?.from, () => range.value?.to, revision, () => inbox.composeGeneration],
  async (_, __, onCleanup) => {
    const dates = range.value
    activity.value = null
    error.value = false
    if (!dates) return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const { signal } = controller
    try {
      const data = await awayActivity(dates, await inbox.authHeaders(), signal)
      if (!signal.aborted) activity.value = data
    } catch {
      if (!signal.aborted) error.value = true
    }
  },
)

const report = computed(() => {
  if (
    !range.value ||
    !ready.value ||
    !activity.value ||
    (!loaded.value && !failed.value) ||
    (!inbox.tasksLoaded && inbox.isTasksLoading)
  )
    return null
  return awayBriefing({
    range: range.value,
    today: today.value,
    activity: activity.value,
    gathered: inbox,
    tasks: tasks.value,
    commitments: commitments.value,
    pieces: plan.value.pieces,
  })
})
const partial = computed(
  () =>
    activity.value?.partial ||
    tasksFailed.value ||
    incomplete.value ||
    failed.value ||
    inbox.tasksError,
)
const sections = computed(() => [
  ['Decisions made', report.value.decisions],
  ['Meetings changed', report.value.changes],
  ['New deadlines', report.value.deadlines],
])
function draft(row) {
  return row.messageId && inbox.drafts.find((item) => item.replyToMessageId === row.messageId)
}
function canPlan(row) {
  return (
    row.task &&
    !row.messageId &&
    !isBlocked(row.task) &&
    plan.value.waiting.some((task) => task.id === row.task.id)
  )
}
</script>

<template>
  <div class="away">
    <div class="brief">
      <nav aria-label="Briefing dates">
        <button
          v-for="[key, label] in periods"
          :key="key"
          type="button"
          :aria-pressed="selected === key"
          @click="choose(key)"
        >
          {{ label }}
        </button>
      </nav>
      <form v-if="selected === 'custom'" @submit.prevent="!invalid && (custom = { from, to })">
        <label>From<input type="date" v-model="from" :max="today" required /></label>
        <label>To<input type="date" v-model="to" :max="today" required /></label>
        <button class="primary" :disabled="invalid">Show briefing</button>
        <p v-if="invalid" role="alert">
          Choose a start date on or before the end date, up to today.
        </p>
      </form>

      <h1>
        While you were away.<span v-if="report" aria-live="polite">{{
          partial && !report.attention.length
            ? 'Some activity is missing.'
            : attentionHeading(report.attention.length)
        }}</span>
      </h1>
      <p v-if="range" class="period">
        Covers {{ dateSpan(range, today)
        }}<template v-if="range.source === 'calendar'"
          >, the days marked as leave in your calendar</template
        ><template v-else-if="range.source">, based on your out-of-office dates</template>.
      </p>
      <p v-if="error" role="alert">
        Couldn’t load your briefing. <button @click="retry">Try again</button>
      </p>
      <p v-else-if="selected === 'away' && !absence" role="status">
        {{
          incomplete
            ? 'Couldn’t check all your calendar entries.'
            : 'No recent time away found in your calendar or out-of-office settings.'
        }}
        <button v-if="incomplete" @click="retry">Try again</button>
        <button @click="choose('custom')">Choose dates</button>
      </p>
      <p v-else-if="selected === 'custom' && !custom" role="status">
        Choose the dates you want to catch up on.
      </p>
      <p v-else-if="!report" role="status">Preparing your briefing…</p>
      <template v-else>
        <p v-if="partial" role="alert">
          Some activity may be missing. <button @click="retry">Try again</button>
        </p>
        <ul v-if="report.attention.length" class="attention" aria-label="Needs your attention">
          <li v-for="row in report.attention" :key="row.key">
            <div>
              <h2>{{ row.title }}</h2>
              <p v-if="row.detail">{{ row.detail }}</p>
            </div>
            <button v-if="draft(row)" class="primary" @click="inbox.openDraft(draft(row))">
              Review reply
            </button>
            <button
              v-else-if="canPlan(row) && destination"
              class="primary"
              :disabled="!!saving || loading || incomplete || tasksFailed"
              @click="schedule(row.task.id)"
            >
              {{ saving === row.task.id ? 'Checking…' : 'Find a time' }}
            </button>
            <RouterLink v-else class="primary" :to="row.to">{{
              row.messageId ? 'Read email' : 'Open task'
            }}</RouterLink>
          </li>
        </ul>
        <section v-for="[title, rows] in sections" :key="title">
          <h2>{{ title }}</h2>
          <ul v-if="rows.length">
            <li v-for="row in rows" :key="row.key">
              <div>
                {{ row.title }}
                <p v-if="row.detail">{{ row.detail }}</p>
              </div>
              <RouterLink :to="row.plan || row.to">{{
                row.plan ? 'View plan' : row.task ? 'Open task' : 'Read email'
              }}</RouterLink>
            </li>
          </ul>
          <p v-else>
            {{ partial ? 'None found in the available activity.' : 'None found for these dates.' }}
          </p>
        </section>
        <section>
          <h2>Tasks</h2>
          <div class="task-columns">
            <div>
              <h3>Completed</h3>
              <p v-if="!report.completed.length">None recorded.</p>
              <div v-for="row in report.completed" :key="row.id">
                <RouterLink v-if="row.ref" :to="itemLink(row)">{{ row.title }}</RouterLink
                ><span v-else>{{ row.title }}</span>
              </div>
            </div>
            <div>
              <h3>Outstanding</h3>
              <p v-if="!report.outstanding.length">None found.</p>
              <RouterLink v-for="row in report.outstanding" :key="row.key" :to="row.to"
                >{{ row.title }}{{ row.detail ? ' · ' + row.detail : '' }}</RouterLink
              >
            </div>
          </div>
        </section>
        <section>
          <h2>Resolved without you</h2>
          <details v-if="report.resolved.length">
            <summary>
              {{ report.resolved.length }}
              {{ report.resolved.length === 1 ? 'conversation' : 'conversations' }}
            </summary>
            <ul>
              <li v-for="row in report.resolved" :key="row.key">
                <div>
                  {{ row.title }}
                  <p>{{ row.detail }}</p>
                </div>
                <RouterLink :to="row.to">Read email</RouterLink>
              </li>
            </ul>
          </details>
          <p v-else>None confirmed.</p>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.away {
  flex: 1;
  overflow-y: auto;
  color: var(--text-primary);
  font-size: var(--font-body);
  line-height: 1.5;
  overflow-wrap: anywhere;
  padding: 40px var(--space-4) 64px;
}
.brief {
  max-width: 1056px;
  margin-inline: auto;
}
nav,
form,
li,
a,
button {
  display: flex;
  align-items: center;
}
nav,
form {
  gap: var(--space-1);
  flex-wrap: wrap;
}
nav {
  margin: 0 0 40px calc(-1 * var(--space-2));
}
button,
a,
input,
summary {
  font: inherit;
  font-size: 15px;
  min-height: var(--target-size);
  min-width: var(--target-size);
  color: var(--heading-accent);
  text-underline-offset: 4px;
  cursor: pointer;
}
button,
a {
  font-weight: 600;
}
button,
input {
  padding: 0 var(--space-2);
  border-radius: var(--radius-control);
  background: transparent;
  border: 0;
}
nav button {
  border-radius: var(--radius-pill);
  color: var(--text-secondary);
  font-size: var(--font-body);
}
nav button[aria-pressed='true'] {
  color: var(--text-primary);
  background: var(--sage);
}
nav button:hover {
  background: var(--light-sage);
}
form {
  align-items: end;
  margin-bottom: var(--space-4);
}
input {
  display: block;
  margin-top: var(--space-1);
  border: 1px solid var(--text-secondary);
  color: inherit;
  background: var(--bg-card);
}
h1 {
  font-size: var(--heading-large);
  line-height: 1.12;
  font-weight: 700;
  letter-spacing: var(--heading-tracking);
}
h1 span {
  display: block;
  color: var(--heading-accent);
}
h2 {
  font-weight: 600;
  font-size: 18px;
  line-height: 1.4;
}
h3,
summary,
p {
  font-size: 15px;
  color: var(--text-secondary);
}
h3 {
  font-weight: 600;
}
.period,
[role] {
  margin-top: var(--space-2);
}
.period {
  margin-bottom: var(--space-4);
  font-size: var(--font-body);
}
ul {
  list-style: none;
}
li {
  gap: var(--space-3);
  justify-content: space-between;
}
li > a,
li > button {
  flex-shrink: 0;
}
li + li {
  margin-top: var(--space-3);
}
.attention {
  border-radius: var(--radius-panel);
  background: var(--sage);
  padding: var(--space-1) var(--space-4);
  margin-bottom: var(--space-3);
}
.attention li {
  padding-block: var(--space-3);
}
.attention li + li {
  border-top: 1px solid color-mix(in srgb, var(--heading-accent) 38%, var(--sage));
  margin: 0;
}
.attention h2 {
  font-size: 20px;
  margin-bottom: 4px;
}
.attention p {
  color: var(--text-primary);
  font-size: var(--font-body);
}
.primary {
  font-size: 14px;
  text-decoration: none;
  background: var(--cookie-ink);
  color: var(--cookie-paper);
  border-radius: var(--radius-control);
  padding-inline: var(--space-2);
}
.primary:hover {
  background: var(--cookie-forest);
}
button:disabled {
  opacity: 0.7;
  cursor: default;
}
section,
.task-columns {
  display: grid;
  gap: var(--space-3);
}
section {
  grid-template-columns: 22% minmax(0, 1fr);
  padding-block: var(--space-4);
}
section + section {
  border-top: 1px solid var(--border-color);
}
.task-columns {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.task-columns a {
  color: inherit;
  font-size: 17px;
  font-weight: 400;
  width: fit-content;
  text-decoration: none;
}
.task-columns a:hover {
  text-decoration: underline;
}
summary {
  padding-block: var(--space-1);
  font-size: 17px;
}
:is(button, input, summary, a):focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
@media (max-width: 760px) {
  .away {
    padding: var(--space-3) var(--space-2);
  }
  nav {
    margin: 0 0 var(--space-3);
    gap: 4px;
  }
  nav button {
    padding-inline: var(--space-1);
  }
  section,
  .task-columns {
    grid-template-columns: 1fr;
    gap: var(--space-2);
  }
  li {
    align-items: flex-start;
    flex-direction: column;
    gap: var(--space-1);
  }
  .attention {
    padding-inline: var(--space-2);
  }
}
</style>
