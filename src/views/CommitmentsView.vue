<script setup>
import { computed, onBeforeMount, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { MESSAGES_API_URL } from '../lib/apiWorkers'
import { authHeaders } from '../lib/authHeaders'
import { jsonRequest } from '../lib/jsonRequest'
import { mapEmailRow, useInboxStore } from '../stores/inbox'
import { useToastStore } from '../stores/toasts'
import { draftCommitmentReply } from '../stores/commitmentReply'
import { commitmentsChanged } from '../composables/useDatedCommitments'
import CommitmentTaskAction from '../components/CommitmentTaskAction.vue'
import { commitmentPerson } from '../features/tasks/commitmentPerson'

const store = useInboxStore()
const toasts = useToastStore()
const router = useRouter()
const endpoint = `${MESSAGES_API_URL}/messages/commitments`
const controller = new AbortController()
const commitments = ref([])
const loading = ref(false)
const scanning = ref(false)
const saving = ref(false)
const creating = ref(false)
const busy = computed(() => loading.value || scanning.value || saving.value || creating.value)
const drafting = ref('')
const error = ref('')
const scanResult = ref('')
const history = ref(false)
const failedScan = ref(false)

const londonDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/London',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})
const dayLabel = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})
const today = ref(londonDay.format(new Date()))
const overdue = (item) => Boolean(item.dueOn && item.dueOn < today.value)
const open = computed(() => commitments.value.filter((item) => item.status === 'open'))
const groups = computed(() => {
  if (history.value)
    return [
      {
        title: 'Completed',
        items: commitments.value.filter((item) => item.status === 'completed'),
      },
      {
        title: 'Dismissed',
        items: commitments.value.filter((item) => item.status === 'dismissed'),
      },
    ]
  const current = open.value.filter((item) => !overdue(item))
  return [
    { title: 'Potentially overdue', items: open.value.filter(overdue), late: true },
    { title: 'You promised', items: current.filter((item) => item.message.is_sent) },
    { title: 'Waiting on others', items: current.filter((item) => !item.message.is_sent) },
  ]
})

function dateLabel(item) {
  if (!item.dueOn) return 'No deadline'
  if (item.dueOn === today.value) return 'Due today'
  return `Due ${dayLabel.format(new Date(item.dueOn))}`
}

function openMail(message) {
  store.openReader(store.emailById(message.id) ?? mapEmailRow(message), { linked: true })
  router.push('/inbox')
}

async function draftReply(item) {
  if (drafting.value) return
  drafting.value = item.id
  try {
    await draftCommitmentReply(store, item, controller.signal)
  } finally {
    drafting.value = ''
  }
}

async function request(method, body) {
  const headers = await authHeaders(body ? { 'Content-Type': 'application/json' } : {})
  return jsonRequest(endpoint, { method, headers, body, signal: controller.signal })
}

async function load(scan = false) {
  if (busy.value) return
  error.value = ''
  scanResult.value = ''
  if (scan) scanning.value = true
  else loading.value = true
  try {
    const result = scan ? await request('POST') : null
    const data = await request('GET')
    if (!Array.isArray(data?.commitments)) throw new Error('Invalid response')
    commitments.value = data.commitments
    if (scan) commitmentsChanged()
    if (result)
      scanResult.value = result.more
        ? 'More mail to check. Check again to continue.'
        : 'Up to date.'
  } catch (err) {
    failedScan.value = scan
    if (!controller.signal.aborted)
      error.value =
        err.userMessage ||
        (scan ? 'Could not check for new commitments.' : 'Could not load commitments.')
  } finally {
    loading.value = false
    scanning.value = false
  }
}

async function change(item, status) {
  if (busy.value) return
  saving.value = true
  try {
    await request('PATCH', { id: item.id, status })
    item.status = status
    item.autoCompleted = false
    commitmentsChanged()
  } catch {
    if (!controller.signal.aborted)
      toasts.notify('Could not update this commitment. Try again.', 'error')
  } finally {
    saving.value = false
  }
}

let timer
onBeforeMount(() => {
  void load()
  timer = setInterval(() => {
    if (document.visibilityState === 'visible') today.value = londonDay.format(new Date())
  }, 60000)
})
onUnmounted(() => {
  clearInterval(timer)
  controller.abort()
})
</script>

<template>
  <div class="commitments-view">
    <div class="page page-wide">
      <header class="page-header">
        <div class="ni-title">
          <span class="material-symbols-outlined ni-title-icon" aria-hidden="true">flag</span>
          <h1 class="page-title">Commitments</h1>
        </div>
        <p class="page-subtitle">
          Promises from your conversations. Cookie checks for new ones with AI Today.
        </p>
      </header>
      <div class="toolbar">
        <div class="segmented" role="group" aria-label="Commitment status">
          <button
            type="button"
            :class="{ active: !history }"
            :aria-pressed="!history"
            @click="history = false"
          >
            Open{{ loading ? '' : ' · ' + open.length }}
          </button>
          <button
            type="button"
            :class="{ active: history }"
            :aria-pressed="history"
            :disabled="creating"
            @click="history = true"
          >
            History
          </button>
        </div>
        <button type="button" class="btn btn-secondary" :disabled="busy" @click="load(true)">
          <span class="material-symbols-outlined" aria-hidden="true">refresh</span>
          {{ scanning ? 'Checking…' : 'Check mail' }}
        </button>
      </div>
      <p v-if="scanResult" role="status" class="notice">{{ scanResult }}</p>
      <p v-if="error" role="alert" class="notice">
        {{ error }}
        <button class="btn btn-text" type="button" :disabled="busy" @click="load(failedScan)">
          Try again
        </button>
      </p>
      <div v-if="loading" class="loading-state" role="status" aria-label="Loading commitments">
        <div class="spinner"></div>
      </div>
      <p v-else-if="!error && !groups.some((group) => group.items.length)" class="empty-state">
        {{
          history
            ? 'Completed and dismissed commitments will appear here.'
            : 'No open commitments. Check mail to look for promises in the last 30 days.'
        }}
      </p>
      <template v-else>
        <section
          v-for="group in groups.filter((group) => group.items.length)"
          :key="group.title"
          :aria-label="group.title"
        >
          <h2 class="section-title">
            {{ group.title }} <span class="count">{{ group.items.length }}</span>
          </h2>
          <ul>
            <li v-for="item in group.items" :key="item.id">
              <div class="meta">
                <span class="party">
                  <template v-if="group.late">{{
                    item.message.is_sent ? 'You promised' : 'Waiting on'
                  }}</template>
                  <template v-else>{{ item.message.is_sent ? 'To' : 'From' }}</template>
                  {{ commitmentPerson(item.message) }}
                </span>
                <span v-if="!history" class="deadline" :class="{ late: group.late }">{{
                  dateLabel(item)
                }}</span>
                <span v-else-if="item.autoCompleted">Completed in thread</span>
              </div>
              <p class="quote">{{ item.quote }}</p>
              <div class="row-footer">
                <button
                  class="source"
                  type="button"
                  @click="openMail(item.message)"
                  :title="item.message.subject"
                >
                  <span class="material-symbols-outlined" aria-hidden="true">mail</span>
                  <span>{{ item.message.subject || '(no subject)' }}</span>
                </button>
                <div class="actions">
                  <button
                    v-if="history"
                    type="button"
                    class="btn btn-secondary"
                    :disabled="busy"
                    @click="change(item, 'open')"
                  >
                    Reopen
                  </button>
                  <template v-else>
                    <CommitmentTaskAction
                      :item="item"
                      :disabled="busy"
                      @creating="creating = $event"
                      @created="item.taskId = $event.id"
                      @refresh="load()"
                    />
                    <button
                      v-if="group.late"
                      type="button"
                      class="btn btn-text"
                      :disabled="!!drafting"
                      @click="draftReply(item)"
                    >
                      <span class="material-symbols-outlined" aria-hidden="true">reply</span>
                      <template v-if="drafting === item.id">Preparing…</template>
                      <template v-else>{{
                        item.message.is_sent ? 'Write update' : 'Draft follow-up'
                      }}</template>
                    </button>
                    <button
                      type="button"
                      class="btn btn-secondary"
                      :disabled="busy"
                      @click="change(item, 'completed')"
                    >
                      <span class="material-symbols-outlined" aria-hidden="true">check</span>
                      Mark done
                    </button>
                    <button
                      type="button"
                      class="btn btn-text dismiss"
                      :disabled="busy"
                      @click="change(item, 'dismissed')"
                    >
                      Dismiss
                    </button>
                  </template>
                </div>
              </div>
            </li>
          </ul>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.commitments-view {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  container-type: inline-size;
}
.toolbar,
.meta,
.row-footer,
.actions,
.source {
  display: flex;
  align-items: center;
  gap: 8px;
}
.toolbar,
.meta,
.row-footer {
  justify-content: space-between;
  flex-wrap: wrap;
}
.notice,
.meta,
.count,
.source,
.dismiss {
  color: var(--text-secondary);
  font-size: 13px;
}
.notice {
  margin-top: 12px;
}
section {
  margin-top: 26px;
}
.count {
  font-weight: 400;
  margin-left: 4px;
}
ul {
  list-style: none;
  padding: 0;
  margin: 10px 0 0;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background: var(--bg-card);
}
li {
  padding: 16px 18px;
  overflow-wrap: anywhere;
}
li + li {
  border-top: 1px solid var(--border-color);
}
.party {
  flex: 1;
  min-width: 130px;
}
.quote {
  font-size: 15px;
  line-height: 1.55;
  font-weight: 500;
  margin: 6px 0 10px;
}
.deadline {
  white-space: nowrap;
}
.late {
  color: color-mix(in srgb, var(--danger) 68%, var(--text-primary));
  font-weight: 600;
}
.source {
  min-width: 0;
  max-width: 100%;
  flex: 1 1 180px;
  border: 0;
  background: none;
  cursor: pointer;
  text-align: left;
  padding: 5px 0;
}
.source .material-symbols-outlined {
  font-size: 17px;
}
.source span:last-child {
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
}
.source:hover {
  color: var(--text-primary);
  text-decoration: underline;
}
.actions {
  flex-wrap: wrap;
  gap: 4px;
}
.actions .btn {
  font-size: 13px;
  padding: 5px 9px;
}
@container (max-width:600px) {
  li {
    padding: 12px;
  }
  .actions {
    width: 100%;
    margin-top: 4px;
  }
  .actions .btn {
    padding: 6px;
  }
}
</style>
