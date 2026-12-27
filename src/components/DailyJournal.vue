<script setup>
import { computed, inject, ref } from 'vue'
import { dailyEventsKey, useDailySection } from '../composables/useDailyNote'
import { useDocumentTasks } from '../features/documents/useDocumentTasks'
import { useInboxStore } from '../stores/inbox'
import { EMAILS_API_URL } from '../lib/apiWorkers'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { isContinuationSegment } from '../utils/calendarEventSegments'
import { dateKey } from '../utils/calendarDates'
import DailyJournalSection from './DailyJournalSection.vue'

const props = defineProps({
  date: { type: Date, required: true },
  ready: Boolean,
})
defineEmits(['reflect'])
const open = ref(true)
const day = computed(() => dateKey(props.date))
const dateLabel = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
})
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })

const agenda = inject(dailyEventsKey)
const inbox = useInboxStore()
const tasks = useDocumentTasks(() => due.refresh())
const due = useDailySection(day, async (key) => {
  // Unlike Today, the calendar window does not pull overdue tasks into every note.
  const { items } = await tasks.request('GET', {
    params: `?view=calendar&from=${key}&to=${key}&completed=1`,
  })
  return { rows: items }
})

const mail = useDailySection(day, async (key, current) => {
  // Consecutive local midnights can be 23 or 25 hours apart.
  const start = new Date(`${key}T00:00:00`)
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1)
  const headers = await inbox.authHeaders()
  if (!current()) return
  const body = await jsonRequest(`${EMAILS_API_URL}/emails/journal`, {
    ...UNTRACKED,
    params: { from: start.toISOString(), to: end.toISOString() },
    headers,
  })
  return { rows: body.emails, truncated: body.truncated }
})

function refresh() {
  due.refresh()
  agenda.refresh()
  mail.refresh()
}

function calendarLink(event) {
  const { date, id } = event.segmentOf ?? event
  return { path: '/calendar', query: { date, event: id } }
}
</script>

<template>
  <section class="daily-journal" aria-label="Daily journal">
    <header>
      <button type="button" :aria-expanded="open" @click="open = !open">
        <span class="material-symbols-outlined" aria-hidden="true">{{
          open ? 'expand_less' : 'expand_more'
        }}</span>
        Daily journal
      </button>
      <time :datetime="day">{{ dateLabel.format(date) }}</time>
      <button
        type="button"
        aria-label="Refresh journal"
        title="Refresh journal"
        :disabled="due.loading || agenda.loading || mail.loading"
        @click="refresh"
      >
        <span class="material-symbols-outlined" aria-hidden="true">refresh</span>
      </button>
    </header>
    <div v-if="open">
      <DailyJournalSection label="Tasks due" :source="due" empty="No tasks due" v-slot="{ row }">
        <button
          type="button"
          role="checkbox"
          :aria-checked="Boolean(row.completedAt)"
          :aria-label="row.content"
          :disabled="tasks.completingIds.includes(row.id)"
          @click="tasks.setCompleted(row.id, !row.completedAt, { row })"
        >
          <span class="material-symbols-outlined" aria-hidden="true">{{
            row.completedAt ? 'check_box' : 'check_box_outline_blank'
          }}</span>
        </button>
        <RouterLink
          :to="{ path: '/tasks', query: { project: row.projectId ?? 'inbox', task: row.id } }"
          :class="{ completed: row.completedAt }"
        >
          <span :title="row.content">{{ row.content }}</span>
          <time v-if="row.dueTime">{{ row.dueTime }}</time>
        </RouterLink>
      </DailyJournalSection>
      <DailyJournalSection
        label="Meetings"
        :source="agenda"
        empty="Nothing scheduled"
        v-slot="{ row }"
      >
        <RouterLink :to="calendarLink(row)">
          <span :title="row.title">{{ row.title || 'Untitled event' }}</span>
          <time>{{
            row.allDay ? 'All day' : isContinuationSegment(row) ? 'Overnight' : row.start
          }}</time>
        </RouterLink>
      </DailyJournalSection>
      <DailyJournalSection
        label="Significant emails"
        :source="mail"
        empty="No significant emails"
        v-slot="{ row }"
      >
        <RouterLink :to="{ path: '/inbox', query: { open: row.id } }">
          <span class="mail-heading" :title="row.subject">
            <strong>{{ row.from_name || row.from_address }}</strong>
            <span class="separator"> · </span>
            <span>{{ row.subject || '(No subject)' }}</span>
          </span>
          <time :datetime="row.sent_at">{{ clock.format(new Date(row.sent_at)) }}</time>
        </RouterLink>
      </DailyJournalSection>
      <footer>
        What stood out today?
        <button type="button" :disabled="!ready" @click="$emit('reflect')">
          <span class="material-symbols-outlined" aria-hidden="true">edit_note</span>
          Write a reflection
        </button>
      </footer>
    </div>
  </section>
</template>

<style scoped>
.daily-journal {
  container-type: inline-size;
  max-width: 720px;
  margin: 0 auto 24px;
  color: var(--text-primary);
  font-size: 14px;
}
header,
footer,
button,
a {
  display: flex;
  align-items: center;
  gap: 6px;
}
header,
footer {
  flex-wrap: wrap;
  padding: 6px 0;
}
header button:first-child {
  color: var(--text-primary);
  font-weight: 600;
  font-size: 16px;
  margin-right: auto;
}
button {
  background: transparent;
  border: none;
  padding: 3px 0;
  font: inherit;
  color: var(--text-secondary);
  cursor: pointer;
}
button:hover,
button[aria-checked='true'],
footer button {
  color: var(--text-blue);
}
button:disabled {
  opacity: 0.55;
  cursor: default;
}
.material-symbols-outlined {
  font-size: 19px;
}
a {
  flex: 1;
  min-width: 0;
  justify-content: space-between;
  color: inherit;
  text-decoration: none;
}
a span {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.completed span {
  color: var(--text-secondary);
  text-decoration: line-through;
}
strong {
  font-weight: 500;
}
a:hover span,
footer button:hover {
  text-decoration: underline;
}
time {
  color: var(--text-secondary);
  white-space: nowrap;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
@container (max-width: 470px) {
  .mail-heading {
    display: grid;
    line-height: 20px;
    padding: 4px 0;
  }
  .mail-heading .separator {
    display: none;
  }
  .mail-heading strong {
    overflow: hidden;
    text-overflow: ellipsis;
  }
}
footer {
  justify-content: space-between;
  background: var(--bg-hover);
  color: var(--text-secondary);
  border-radius: var(--radius-control);
  margin-top: 6px;
  padding: 8px 12px;
}
</style>
