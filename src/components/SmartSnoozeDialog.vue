<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { useInboxStore } from '../stores/inbox'
import { MESSAGES_API_URL } from '../lib/apiWorkers'
import { jsonRequest } from '../lib/jsonRequest'
import { browserTimeZone, calendarEventsUrl } from '../composables/useCalendars'
import { localToday } from '../lib/localDate'
import { addDays } from '../features/tasks/taskSchedule'
import { meetingOptions } from '../features/mail/smartSnooze'

const props = defineProps({ email: { type: Object, required: true } })
const emit = defineEmits(['select', 'close'])
const store = useInboxStore()
const dialog = ref(null)
const kind = ref('reply')
const address = ref(props.email.address)
const today = localToday()
const from = ref(today)
const query = ref('')
const options = ref([])
const selected = ref('')
const loading = ref(false)
const error = ref('')
const people = computed(() => [
  ...new Set(
    [
      props.email.address,
      ...store.openEmailConversation
        .filter((item) => !item.is_sent)
        .map((item) => item.from_address),
      ...(props.email.recipients?.cc ?? []).map((item) => item.address),
      ...(props.email.recipients?.to ?? []).map((item) => item.address),
    ].filter(Boolean),
  ),
])
const target = computed(() => options.value.find((option) => option.id === selected.value))
const time = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})

onMounted(() => dialog.value.showModal())
watch([kind, from, query], ([type, date, search], _, onCleanup) => {
  options.value = []
  selected.value = ''
  error.value = ''
  loading.value = false
  if (type === 'reply' || (type === 'event' && (!date || date < today))) return
  loading.value = true
  const controller = new AbortController()
  const { signal } = controller
  const timer = setTimeout(
    async () => {
      try {
        const headers = await store.authHeaders()
        if (signal.aborted) return
        if (type === 'task') {
          const result = await jsonRequest(`${MESSAGES_API_URL}/messages/snooze-tasks`, {
            headers,
            signal,
            params: { message: props.email.id, q: search },
          })
          if (!signal.aborted) options.value = result.tasks
        } else {
          // Include a meeting already under way, even across midnight.
          const start = date === today ? addDays(today, -30) : date
          const result = await jsonRequest(calendarEventsUrl(start, addDays(date, 13)), {
            headers,
            signal,
          })
          if (!signal.aborted) options.value = meetingOptions(result.events)
        }
      } catch {
        if (!signal.aborted)
          error.value = type === 'task' ? 'Could not load tasks.' : 'Could not load meetings.'
      } finally {
        if (!signal.aborted) loading.value = false
      }
    },
    type === 'task' && search ? 200 : 0,
  )
  onCleanup(() => {
    clearTimeout(timer)
    controller.abort()
  })
})

function submit() {
  const condition = { kind: kind.value, target: address.value.trim().toLowerCase() }
  if (kind.value !== 'reply') {
    if (!target.value) return
    condition.target = target.value.id
    condition.title = target.value.title
    if (kind.value === 'event') condition.timeZone = browserTimeZone()
  }
  emit('select', { smartSnooze: condition })
  dialog.value.close()
}
</script>

<template>
  <dialog ref="dialog" aria-label="Smart Snooze" @close="emit('close')" @click.stop @keydown.stop>
    <form @submit.prevent="submit">
      <h2>Smart Snooze</h2>
      <p class="subject">{{ email.subject || '(No subject)' }}</p>
      <label
        >Return to Inbox when
        <select v-model="kind">
          <option value="reply">Someone replies</option>
          <option value="event">A meeting ends</option>
          <option value="task">A task is completed</option>
        </select>
      </label>
      <template v-if="kind === 'reply'">
        <label
          >Email address
          <input
            v-model.trim="address"
            type="email"
            list="snooze-people"
            required
            maxlength="320"
          />
        </label>
        <datalist id="snooze-people">
          <option v-for="person in people" :key="person" :value="person" />
        </datalist>
        <p>Only a new reply from this address in this conversation will bring the email back.</p>
      </template>
      <template v-else>
        <template v-if="kind === 'event'">
          <label
            >Show meetings from<input type="date" v-model="from" :min="today" required
          /></label>
          <p>
            Timed meetings over the next two weeks, including any already in progress. Google
            Calendar is unavailable.
          </p>
        </template>
        <label v-else
          >Find an open task<input
            v-model="query"
            type="search"
            maxlength="160"
            placeholder="Search tasks"
        /></label>
        <p v-if="error" role="alert">{{ error }}</p>
        <p v-else-if="loading" role="status">Loading…</p>
        <p v-else-if="!options.length" role="status">
          {{ kind === 'task' ? 'No matching open tasks.' : 'No upcoming meetings in this range.' }}
        </p>
        <label v-else
          >{{ kind === 'task' ? 'Task' : 'Meeting' }}
          <select v-model="selected" required>
            <option disabled value="">Choose one</option>
            <option v-for="option in options" :key="option.id" :value="option.id">
              {{ option.related ? 'Linked · ' : '' }}{{ option.title
              }}{{
                option.end
                  ? ' · ends ' + time.format(option.end)
                  : option.dueDate
                    ? ' · ' + option.dueDate
                    : ''
              }}
            </option>
          </select>
        </label>
      </template>
      <footer>
        <button type="button" class="btn btn-secondary" @click="dialog.close()">Cancel</button>
        <button
          type="submit"
          class="btn btn-primary"
          :disabled="kind === 'reply' ? !address : !target"
        >
          Snooze
        </button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
dialog {
  margin: auto;
  width: min(420px, calc(100vw - 24px));
  max-height: calc(100dvh - 32px);
  border: 1px solid var(--border-color);
  background: var(--bg-dialog);
  color: var(--text-primary);
  border-radius: var(--radius-card);
  padding: 20px;
  text-align: left;
  white-space: normal;
}
dialog::backdrop {
  background: var(--backdrop);
}
form,
label {
  display: grid;
  gap: 12px;
  grid-template-columns: minmax(0, 1fr);
}
label {
  gap: 6px;
  font-size: 13px;
  font-weight: 500;
}
h2 {
  font-size: 18px;
}
p {
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.45;
}
.subject {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin-top: -8px;
}
select,
input {
  width: 100%;
  min-width: 0;
  padding: 9px;
  font: inherit;
  color: inherit;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
}
footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 6px;
}
</style>
