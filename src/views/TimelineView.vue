<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import VirtualList from '../components/VirtualList.vue'
import { useInboxStore } from '../stores/inbox'
import { useProjectsStore } from '../stores/projects'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { browserTimeZone, calendarEventsUrl } from '../composables/useCalendars'
import { dateKey } from '../utils/calendarDates'
import {
  eventItems,
  groupByDay,
  itemLine,
  itemLink,
  mergeItems,
  timelineUrl,
} from '../features/timeline/timelineItems'

// Everything that happened across Cookie, a week at a time, newest first:
// mail, tasks and documents from GET /timeline, and meetings that have ended
// from the calendar (Google included). Scrolling down loads the week before.
const store = useInboxStore()
const projects = useProjectsStore()

const GROUPS = [
  { id: 'mail', label: 'Mail', kinds: ['mail_received', 'mail_sent'] },
  {
    id: 'tasks',
    label: 'Tasks',
    kinds: ['task_created', 'task_completed', 'task_reopened', 'task_deleted'],
  },
  { id: 'documents', label: 'Documents', kinds: ['document_created', 'document_edited'] },
  { id: 'meetings', label: 'Meetings', kinds: [] },
]
const ICONS = {
  mail_received: 'mail',
  mail_sent: 'send',
  task_created: 'add_task',
  task_completed: 'task_alt',
  task_reopened: 'undo',
  task_deleted: 'delete',
  document_created: 'note_add',
  document_edited: 'edit_document',
  event: 'event',
}
const TIME_FMT = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })

const enabled = ref(new Set(GROUPS.map((group) => group.id)))
const person = ref('')
const project = ref('')
const jumpTo = ref('')

// The Monday starting the newest week shown, and the weeks loaded so far
// (newest first), each with its items and whether it was cut short.
const mondayOf = (date) =>
  dateKey(new Date(date.getFullYear(), date.getMonth(), date.getDate() - ((date.getDay() + 6) % 7)))
const shiftDays = (key, days) => {
  const [year, month, day] = key.split('-').map(Number)
  return dateKey(new Date(year, month - 1, day + days))
}
const anchor = ref(mondayOf(new Date()))
const weeks = ref([])
const loading = ref(false)
const failed = ref(false)
let generation = 0

// The person in force: set on Enter or leaving the field, not while typing.
const appliedPerson = ref('')
const filterNote = computed(() => {
  if (appliedPerson.value) return 'Showing mail only: a person filter matches mail.'
  if (project.value) return 'Showing tasks only: a project filter matches tasks.'
  return ''
})
const serverKinds = computed(() =>
  GROUPS.filter((group) => enabled.value.has(group.id)).flatMap((group) => group.kinds),
)
const wantsMeetings = computed(
  () => enabled.value.has('meetings') && !appliedPerson.value && !project.value,
)

async function fetchWeek(monday) {
  const from = monday
  const to = shiftDays(monday, 7)
  const headers = await store.authHeaders()
  const kinds = serverKinds.value
  const [timeline, calendar] = await Promise.all([
    kinds.length
      ? jsonRequest(
          timelineUrl({
            from,
            to,
            timeZone: browserTimeZone(),
            kinds,
            person: appliedPerson.value,
            project: project.value,
          }),
          { ...UNTRACKED, headers },
        )
      : { items: [], truncated: false },
    wantsMeetings.value
      ? jsonRequest(calendarEventsUrl(from, shiftDays(to, -1)), { ...UNTRACKED, headers }).catch(
          (error) => {
            // Meetings alone failing fails the week; otherwise the rest
            // still shows, with a note that meetings may be missing.
            if (!kinds.length) throw error
            console.error('Failed to load meetings for the timeline:', error)
            return { events: [], failed: true }
          },
        )
      : { events: [] },
  ])
  const events = (calendar.events ?? []).filter((event) => event.date >= from && event.date < to)
  return {
    monday,
    items: mergeItems(timeline.items ?? [], eventItems(events, Date.now())),
    truncated: Boolean(timeline.truncated),
    meetingsIncomplete: Boolean(calendar.failed || calendar.truncated || calendar.googleError),
  }
}

async function loadWeek(monday, { reset = false } = {}) {
  const run = reset ? ++generation : generation
  loading.value = true
  failed.value = false
  try {
    const week = await fetchWeek(monday)
    if (run !== generation) return
    weeks.value = reset ? [week] : [...weeks.value, week]
    void nextTick(recheckEnd)
  } catch (error) {
    if (run !== generation) return
    console.error('Failed to load the timeline:', error)
    if (reset) weeks.value = []
    failed.value = true
  } finally {
    if (run === generation) loading.value = false
  }
}

const reload = () => loadWeek(anchor.value, { reset: true })
function loadEarlier() {
  if (loading.value) return
  const oldest = weeks.value.at(-1)?.monday ?? anchor.value
  void loadWeek(shiftDays(oldest, -7))
}
function retry() {
  if (weeks.value.length) loadEarlier()
  else void reload()
}

function toggle(group) {
  const next = new Set(enabled.value)
  if (next.has(group)) next.delete(group)
  else next.add(group)
  enabled.value = next
  void reload()
}
// Person matches mail and project matches tasks, so together they would
// match nothing: choosing one clears the other.
function applyPerson() {
  const next = person.value.trim().toLowerCase()
  if (next === appliedPerson.value) return
  appliedPerson.value = next
  if (next) project.value = ''
  void reload()
}
function applyProject() {
  if (project.value) {
    person.value = ''
    appliedPerson.value = ''
  }
  void reload()
}
function applyDate() {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(jumpTo.value)) return
  const [year, month, day] = jumpTo.value.split('-').map(Number)
  anchor.value = mondayOf(new Date(year, month - 1, day))
  void reload()
}

const items = computed(() => weeks.value.flatMap((week) => week.items))
const days = computed(() => groupByDay(items.value, new Date()))
const virtualDays = computed(() => days.value.map((day) => ({ key: day.key, day })))
const estimateDayHeight = (row) => 42 + row.day.items.length * 36
const truncated = computed(() => weeks.value.some((week) => week.truncated))
const meetingsIncomplete = computed(() => weeks.value.some((week) => week.meetingsIncomplete))
const empty = computed(
  () =>
    !loading.value &&
    !failed.value &&
    weeks.value.length > 0 &&
    !items.value.length &&
    // Not "nothing happened" when the meetings couldn't all be read.
    !meetingsIncomplete.value,
)
const rowTime = (entry) => TIME_FMT.format(new Date(entry.at))

// Scrolling near the end loads the week before; the button does the same.
const sentinel = ref(null)
let observer = null
// The observer reports only changes, so after a short or empty week leaves the
// end of the list in view, observe it afresh to hear about it again.
// Scrolling stops loading on its own after a run of empty weeks, so a quiet
// stretch can't request week after week; Show earlier still goes further.
const AUTO_EMPTY_WEEKS = 4
const emptyRun = () => {
  let run = 0
  for (const week of weeks.value.slice(1).reverse()) {
    if (week.items.length) break
    run++
  }
  return run
}
function recheckEnd() {
  if (!observer || !sentinel.value || emptyRun() >= AUTO_EMPTY_WEEKS) return
  observer.unobserve(sentinel.value)
  observer.observe(sentinel.value)
}
onMounted(() => {
  void projects.loadProjects()
  void reload()
  // jsdom and some embedded webviews have no observer; the button remains.
  const Observer = globalThis.IntersectionObserver
  if (!Observer || !sentinel.value) return
  observer = new Observer((entries) => {
    if (
      entries.some((entry) => entry.isIntersecting) &&
      weeks.value.length &&
      !failed.value &&
      emptyRun() < AUTO_EMPTY_WEEKS
    )
      loadEarlier()
  })
  observer.observe(sentinel.value)
})
onUnmounted(() => {
  generation++
  observer?.disconnect()
})
</script>

<template>
  <div class="timeline-view">
    <div class="page page-wide">
      <header class="page-header">
        <div class="ni-title">
          <span class="material-symbols-outlined ni-title-icon" aria-hidden="true">history</span>
          <h1 class="page-title">Timeline</h1>
        </div>
        <p class="page-subtitle">Everything you did across Cookie, newest first.</p>
      </header>

      <div class="filter-toolbar">
        <label class="search-field">
          <span class="material-symbols-outlined" aria-hidden="true">search</span>
          <input
            v-model="person"
            type="search"
            aria-label="Person"
            placeholder="Person's email address"
            @change="applyPerson"
          />
        </label>
        <label class="search-field timeline-project-field">
          <span class="material-symbols-outlined" aria-hidden="true">folder</span>
          <select v-model="project" aria-label="Project" @change="applyProject">
            <option value="">All projects</option>
            <option v-for="item in projects.projects" :key="item.id" :value="item.id">
              {{ item.name }}
            </option>
          </select>
        </label>
        <label class="search-field timeline-date-field">
          <input v-model="jumpTo" type="date" aria-label="Go to date" @change="applyDate" />
        </label>
        <div class="segmented" role="group" aria-label="Activity types">
          <button
            v-for="group in GROUPS"
            :key="group.id"
            type="button"
            :data-kind="group.id"
            :class="{ active: enabled.has(group.id) }"
            :aria-pressed="enabled.has(group.id)"
            @click="toggle(group.id)"
          >
            {{ group.label }}
          </button>
        </div>
      </div>

      <p v-if="filterNote" class="timeline-note" role="status">{{ filterNote }}</p>
      <p v-if="truncated" class="timeline-note">Some activity in this week isn't shown.</p>
      <p v-if="meetingsIncomplete" class="timeline-note">Some meetings may be missing.</p>

      <VirtualList :items="virtualDays" :estimate="estimateDayHeight" class="timeline-virtual-list">
        <template #default="{ item: { day } }">
          <section class="timeline-day">
            <h2>{{ day.label }}</h2>
            <ol>
              <li v-for="entry in day.items" :key="entry.id">
                <component
                  :is="itemLink(entry) ? RouterLink : 'div'"
                  class="timeline-row"
                  :class="{ 'timeline-row-static': !itemLink(entry) }"
                  v-bind="itemLink(entry) ? { to: itemLink(entry) } : {}"
                >
                  <time :datetime="entry.at">{{ rowTime(entry) }}</time>
                  <span class="material-symbols-outlined" aria-hidden="true">{{
                    ICONS[entry.kind]
                  }}</span>
                  <span class="timeline-line"
                    >{{ itemLine(entry).verb }} <strong>{{ itemLine(entry).title }}</strong
                    >{{ itemLine(entry).rest ? ` ${itemLine(entry).rest}` : '' }}</span
                  >
                  <span v-if="entry.project" class="timeline-project">{{
                    entry.project.name
                  }}</span>
                </component>
              </li>
            </ol>
          </section>
        </template>
        <template #footer>
          <p v-if="empty" class="timeline-empty">Nothing happened in Cookie this week.</p>
          <p v-if="failed" role="alert" class="timeline-note">
            Couldn't load your timeline.
            <button type="button" class="btn btn-text" @click="retry">Try again</button>
          </p>
          <p v-if="loading" class="timeline-note" role="status">Loading…</p>

          <div ref="sentinel" class="timeline-sentinel"></div>
          <button
            v-if="weeks.length && !loading"
            type="button"
            class="btn btn-secondary timeline-earlier"
            @click="loadEarlier"
          >
            Show earlier
          </button>
        </template>
      </VirtualList>
    </div>
  </div>
</template>

<style scoped>
.timeline-view {
  height: 100%;
  overflow-y: auto;
}

.timeline-view > .page {
  height: 100%;
  display: flex;
  flex-direction: column;
}

.timeline-virtual-list {
  flex: 1;
  min-height: 0;
}

.filter-toolbar .timeline-project-field {
  flex-basis: 180px;
}

.filter-toolbar .timeline-date-field {
  flex: 0 1 160px;
}

.timeline-note,
.timeline-empty {
  color: var(--text-secondary);
  font-size: 13px;
}

.timeline-day h2 {
  margin: 20px 0 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary);
}

.timeline-day ol {
  margin: 0;
  padding: 0;
  list-style: none;
}

.timeline-row {
  display: flex;
  gap: 12px;
  align-items: center;
  padding: 6px 8px;
  border-radius: 6px;
  color: var(--text-primary);
  text-decoration: none;
}

a.timeline-row:hover {
  background: var(--bg-hover);
}

.timeline-row time {
  width: 44px;
  flex: none;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}

.timeline-row .material-symbols-outlined {
  font-size: 18px;
  color: var(--text-secondary);
}

.timeline-line {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.timeline-project {
  flex: none;
  font-size: 12px;
  color: var(--text-secondary);
}

.timeline-earlier {
  margin: 16px 0;
}
</style>
