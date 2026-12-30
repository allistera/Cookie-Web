<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import EveningReview from '../components/EveningReview.vue'
import TodayTimeline from '../components/TodayTimeline.vue'
import { useDatedCommitments } from '../composables/useDatedCommitments'
import { useTodayCalendarEvents } from '../composables/useTodayCalendarEvents'
import { useVisibleInterval } from '../composables/useVisibleInterval'
import { pauseInbox, resumeInbox } from '../features/mail/inboxPause'
import { attentionHeading, dueLabel, todayRows, todayTimeline } from '../features/mail/today'
import { addDays, toIso } from '../features/tasks/taskSchedule'
import { draftCommitmentReply } from '../stores/commitmentReply'
import { useInboxStore } from '../stores/inbox'
import { useTodayCompletion } from '../stores/todayCompletion'
import { useToastStore } from '../stores/toasts'
import { tomorrowMorning } from '../utils/schedule'

const inbox = useInboxStore()
const toasts = useToastStore()
const completion = useTodayCompletion()
const {
  now,
  todayEvents,
  loading: calendarLoading,
  failed: calendarFailed,
  incomplete,
  refresh: retryCalendar,
} = useTodayCalendarEvents()
const {
  open: commitments,
  loading: commitmentsLoading,
  loaded: commitmentsLoaded,
  failed: commitmentsFailed,
  refresh: loadCommitments,
} = useDatedCommitments()
const day = computed(() => toIso(now.value))
const date = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
const schedule = computed(() => todayTimeline(todayEvents.value, now.value))
const calendarUnavailable = computed(() => calendarFailed.value || incomplete.value)
const availability = computed(() => {
  if (calendarUnavailable.value) return 'Check your calendar.'
  if (calendarLoading.value) return 'Checking your calendar…'
  return schedule.value.heading
})
const loading = computed(
  () =>
    (!inbox.tasksLoaded && inbox.isTasksLoading) ||
    (!commitmentsLoaded.value && commitmentsLoading.value),
)
const error = computed(() => {
  if (inbox.tasksError && commitmentsFailed.value) return 'Couldn’t load your day.'
  if (inbox.tasksError) return 'Couldn’t load mail and tasks.'
  if (commitmentsFailed.value) return 'Couldn’t load commitments.'
  return ''
})

const deferred = ref(new Set())
const rows = computed(() =>
  todayRows(inbox.tasks, commitments.value, inbox.digest).filter(
    (row) =>
      !completion.pending.has(row.key) &&
      !deferred.value.has(row.key) &&
      !(row.item && completion.handledMessages.has(row.messageId)),
  ),
)
const count = computed(() => {
  if (loading.value && !rows.value.length) return 'Checking your list…'
  if (error.value && !rows.value.length) return 'Your list is incomplete.'
  return attentionHeading(rows.value.length)
})

const inEvening = computed(() => now.value.getHours() >= 18)
const editionChoice = ref(null)
const showReview = computed(() => inEvening.value && (editionChoice.value ?? true))
watch([day, inEvening], () => {
  editionChoice.value = null
})

const expanded = ref(null)
const reply = computed(() => {
  const messageId = rows.value.find((row) => row.key === expanded.value)?.messageId
  return messageId && inbox.drafts.find((draft) => draft.replyToMessageId === messageId)
})
const list = ref(null)
const title = ref(null)
const busy = ref('')
const controller = new AbortController()
onBeforeUnmount(() => controller.abort())

function refresh() {
  if (!inbox.isTasksLoading && !completion.pending.size) void inbox.loadTasks({ force: true })
  if (!commitmentsLoading.value) void loadCommitments()
}
watch(day, () => {
  deferred.value.clear()
  expanded.value = null
  refresh()
})
useVisibleInterval(refresh, 300000, { minVisibleGapMs: 30_000 })
void inbox.loadTasks({ force: true })

// Only auto-open the first row on initial load, never after a user closes it.
watch(
  [loading, rows],
  ([waiting, items]) => {
    if (!waiting && expanded.value === null && items.length) expanded.value = items[0].key
  },
  { immediate: true },
)

async function done(row, index) {
  completion.complete(row)
  await nextTick()
  const buttons = list.value?.querySelectorAll('.done')
  const next = buttons?.[index] || buttons?.[index - 1] || title.value
  next?.focus({ preventScroll: true })
}

async function remind(row) {
  if (busy.value) return
  busy.value = row.key
  try {
    const tomorrow = tomorrowMorning(new Date())
    if (row.task) await inbox.rescheduleTask(row.task.id, toIso(tomorrow))
    else await inbox.rescheduleDigestItem(row.item, tomorrow.toISOString())
    if (controller.signal.aborted) return
    deferred.value.add(row.key)
    toasts.notify('Moved to tomorrow.')
  } catch {
    if (!controller.signal.aborted)
      toasts.notify('Couldn’t move this to tomorrow. Please try again.', 'error')
  } finally {
    busy.value = ''
  }
}

const inboxPaused = computed(() => inbox.inboxPause !== null)

function togglePause() {
  if (!inbox.userId) return
  if (inboxPaused.value) resumeInbox(inbox.userId)
  else pauseInbox(inbox.userId)
}

async function draft(row) {
  if (busy.value) return
  busy.value = row.key
  try {
    if (reply.value) await inbox.openDraft(reply.value)
    else if (row.commitment) await draftCommitmentReply(inbox, row.commitment, controller.signal)
    else await inbox.draftFollowUp(row.task)
  } catch {
    if (!controller.signal.aborted)
      toasts.notify('Couldn’t prepare a reply. Open the email to try again.', 'error')
  } finally {
    busy.value = ''
  }
}
</script>

<template>
  <div class="today-view">
    <div class="today-grid">
      <section aria-labelledby="today-heading">
        <div class="date-row">
          <time class="today-date" :datetime="day">{{ date.format(now) }}</time>
          <div class="date-actions">
            <RouterLink to="/today/away">Catch up on time away</RouterLink>
            <button
              type="button"
              class="pause-button"
              :class="{ paused: inboxPaused }"
              :disabled="!inbox.userId"
              :title="inboxPaused ? 'Resume inbox' : 'Pause inbox'"
              :aria-label="inboxPaused ? 'Resume inbox' : 'Pause inbox'"
              @click="togglePause"
            >
              <svg
                v-if="inboxPaused"
                aria-hidden="true"
                width="16"
                height="16"
                viewBox="0 0 20 20"
                fill="currentColor"
              >
                <path
                  d="M6.4 4.2a.9.9 0 0 1 1.37-.77l8.6 5.3a.9.9 0 0 1 0 1.54l-8.6 5.3a.9.9 0 0 1-1.37-.77V4.2Z"
                />
              </svg>
              <svg
                v-else
                aria-hidden="true"
                width="16"
                height="16"
                viewBox="0 0 20 20"
                fill="currentColor"
              >
                <rect x="5.25" y="3.5" width="3.25" height="13" rx="1.2" />
                <rect x="11.5" y="3.5" width="3.25" height="13" rx="1.2" />
              </svg>
            </button>
          </div>
        </div>
        <h1
          id="today-heading"
          ref="title"
          tabindex="-1"
          aria-live="polite"
          :class="{ 'has-paused-note': inboxPaused }"
        >
          {{ availability }}
          <span>{{ count }}</span>
        </h1>
        <p v-if="inboxPaused" class="paused-note" role="status">
          Your inbox is paused. Only important mail and notifications will appear until you resume.
        </p>

        <div v-if="error" class="notice" role="alert">
          {{ error }} <button type="button" @click="refresh">Try again</button>
        </div>
        <p v-else-if="loading && !rows.length" class="notice" role="status">
          Loading mail, tasks and commitments…
        </p>
        <ul ref="list" class="action-list" aria-label="Needs your attention">
          <li v-for="(row, index) in rows" :key="row.key">
            <div class="row-top">
              <button
                type="button"
                class="done"
                :aria-label="`Mark ${row.title} done`"
                :disabled="busy === row.key"
                @click="done(row, index)"
              ></button>
              <button
                type="button"
                class="row-toggle"
                :aria-expanded="expanded === row.key"
                :aria-controls="expanded === row.key ? `today-detail-${index}` : undefined"
                @click="expanded = expanded === row.key ? '' : row.key"
              >
                <span>{{ row.title }}</span>
                <time
                  v-if="row.due"
                  :class="{ urgent: row.due <= addDays(day, 2) }"
                  :datetime="row.due"
                  :title="date.format(new Date(row.due + 'T12:00:00'))"
                  >{{ dueLabel(row.due, day) }}</time
                >
                <span v-else class="undated">No due date</span>
              </button>
            </div>
            <div v-if="expanded === row.key" :id="`today-detail-${index}`" class="detail">
              <p>
                {{
                  row.summary ||
                  (row.task
                    ? 'Open the task to see its details.'
                    : 'Open the email to see its details.')
                }}
              </p>
              <div class="actions">
                <button
                  v-if="reply || row.commitment || (row.task && row.messageId)"
                  type="button"
                  class="primary"
                  :disabled="Boolean(busy || inbox.followUpDraftTaskId)"
                  @click="draft(row)"
                >
                  {{ reply ? 'Review reply' : 'Draft a reply' }}
                </button>
                <RouterLink
                  v-if="row.task?.source === 'task'"
                  class="primary"
                  :to="{ path: '/tasks', query: { project: 'today', task: row.task.id } }"
                  >Open task</RouterLink
                >
                <RouterLink
                  v-if="row.messageId"
                  :class="{ primary: row.item && !reply }"
                  :to="{ path: '/inbox', query: { open: row.messageId, linked: '1' } }"
                  >Open email</RouterLink
                >
                <button
                  v-if="!row.commitment"
                  type="button"
                  :disabled="Boolean(busy)"
                  @click="remind(row)"
                >
                  {{ row.task && row.due ? 'Move to tomorrow' : 'Remind me tomorrow' }}
                </button>
                <RouterLink v-else to="/commitments">View commitments</RouterLink>
              </div>
            </div>
          </li>
        </ul>

        <p v-if="inbox.digest?.noise?.count" class="filing">
          Cookie filtered out
          {{
            inbox.digest.noise.count === 1
              ? 'one other email'
              : `${inbox.digest.noise.count} other emails`
          }}.
        </p>
        <div class="more">
          <RouterLink to="/today/briefing">Daily briefing</RouterLink>
          <RouterLink to="/commitments">Commitments</RouterLink>
          <button
            v-if="inEvening"
            type="button"
            :aria-expanded="showReview"
            @click="editionChoice = !showReview"
          >
            Evening edition
          </button>
        </div>
        <EveningReview v-if="showReview" :key="day" :now="now" :version="completion.version" />
      </section>
      <TodayTimeline
        :schedule="schedule"
        :loading="calendarLoading"
        :failed="calendarUnavailable"
        @retry="retryCalendar"
      />
    </div>
  </div>
</template>

<style scoped>
.today-view {
  flex: 1;
  overflow-y: auto;
  padding: 56px var(--space-4) 64px;
  color: var(--text-primary);
}
.today-grid {
  max-width: 1056px;
  margin-inline: auto;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 264px;
  gap: clamp(40px, 7.5vw, 96px);
  align-items: start;
}
.date-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  column-gap: var(--space-2);
  margin-block: -10px;
}
.date-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}
.date-row a {
  font-size: 15px;
  color: var(--heading-accent);
}
.pause-button {
  width: var(--target-size);
  height: var(--target-size);
  justify-content: center;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--sage);
  color: var(--cookie-ink);
  transition:
    background var(--transition-fast),
    color var(--transition-fast);
}
.pause-button:hover:not(:disabled) {
  background: color-mix(in srgb, var(--sage) 86%, var(--cookie-ink));
}
.pause-button.paused {
  background: var(--cookie-ink);
  color: var(--cookie-paper);
}
.pause-button.paused:hover:not(:disabled) {
  background: var(--cookie-forest);
}
.pause-button:disabled {
  opacity: 0.55;
  cursor: default;
}
@media (prefers-reduced-motion: reduce) {
  .pause-button {
    transition: none;
  }
}
.today-date,
.paused-note,
.notice,
.filing,
.detail p,
.more {
  color: var(--text-secondary);
  line-height: 1.55;
}
h1 {
  margin: var(--space-2) 0 48px;
  font-size: var(--heading-large);
  font-weight: 700;
  letter-spacing: var(--heading-tracking);
  line-height: 1.12;
  text-wrap: balance;
}
h1.has-paused-note {
  margin-bottom: var(--space-2);
}
.paused-note {
  margin: 0 0 36px;
  font-size: 15px;
}
h1 span {
  display: block;
  color: var(--heading-accent);
}
.action-list {
  list-style: none;
}
li {
  border-top: 1px solid var(--border-color);
  padding-block: var(--space-2);
}
li:last-child {
  border-bottom: 1px solid var(--border-color);
}
button,
a {
  font: inherit;
  font-weight: 600;
  color: inherit;
  background: none;
  border: 0;
  cursor: pointer;
  min-height: var(--target-size);
  min-width: var(--target-size);
  border-radius: var(--radius-control);
  display: inline-flex;
  align-items: center;
  text-decoration: none;
}
button:disabled {
  cursor: wait;
}
:is(button, a):focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.row-top {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}
.done {
  justify-content: center;
}
.done::before {
  content: '';
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 2px solid var(--heading-accent);
}
.done:hover::before {
  background: var(--sage);
}
.row-toggle {
  flex: 1;
  justify-content: space-between;
  gap: var(--space-2);
  font-size: 20px;
  text-align: left;
  overflow-wrap: anywhere;
}
.row-toggle:hover span:first-child {
  color: var(--heading-accent);
}
.row-toggle time,
.undated {
  font-size: 15px;
  color: var(--text-secondary);
  flex-shrink: 0;
}
.row-toggle time.urgent {
  color: var(--urgent);
}
.detail {
  margin-left: 56px;
  padding-top: var(--space-1);
  padding-bottom: 12px;
}
.detail p {
  max-width: 510px;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 4;
  line-clamp: 4;
  overflow: hidden;
}
.actions,
.more,
.notice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1);
  font-size: 14px;
}
.actions {
  margin-top: var(--space-3);
}
.actions :is(a, button),
.notice button {
  padding: 0 var(--space-2);
}
.actions :is(a, button):hover,
.notice button:hover {
  background: var(--light-sage);
}
.actions .primary {
  background: var(--cookie-ink);
  color: var(--cookie-paper);
}
.actions .primary:hover {
  background: var(--cookie-forest);
}
.filing {
  margin-top: 20px;
  font-size: 15px;
}
.more {
  gap: var(--space-3);
  margin-top: var(--space-2);
}
.more :is(a, button):hover {
  text-decoration: underline;
  text-underline-offset: 4px;
}
.today-view :deep(.evening-review) {
  box-shadow: none;
  margin-top: var(--space-2);
  font-size: var(--font-body);
  border-radius: var(--radius-panel);
}
.today-view :deep(.evening-review .btn) {
  min-height: var(--target-size);
}
@media (max-width: 1000px) {
  .today-grid {
    gap: var(--space-4);
    grid-template-columns: minmax(0, 1fr) 240px;
  }
  .row-toggle {
    align-items: flex-start;
    flex-direction: column;
    gap: 4px;
  }
}
@media (max-width: 800px) {
  .today-view {
    padding: var(--space-4) var(--space-2);
  }
  .today-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  h1 {
    margin-bottom: var(--space-4);
  }
  h1.has-paused-note {
    margin-bottom: var(--space-2);
  }
  .paused-note {
    margin-bottom: var(--space-3);
  }
  .row-top {
    gap: var(--space-1);
  }
  .row-toggle {
    font-size: 18px;
  }
  .detail {
    margin-left: 52px;
  }
  .actions {
    margin-top: var(--space-2);
  }
  .more {
    gap: var(--space-2);
  }
}
</style>
