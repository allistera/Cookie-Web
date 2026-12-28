<script setup>
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import CommitmentTaskAction from '../components/CommitmentTaskAction.vue'
import PersonDatesSection from '../components/PersonDatesSection.vue'
import PersonKeepInTouchCard from '../components/PersonKeepInTouchCard.vue'
import { fileIcon, formatBytes } from '../features/documents/documentFiles'
import { attachmentEmailRow } from '../features/mail/emailAttachments'
import { formatEmailDate, mapEmailRow, useInboxStore } from '../stores/inbox'
import { usePeopleStore } from '../stores/people'
import { useTaskItemsStore } from '../stores/taskItems'
import { useToastStore } from '../stores/toasts'

const route = useRoute()
const router = useRouter()
const peopleStore = usePeopleStore()
const inbox = useInboxStore()
const tasks = useTaskItemsStore()
const toasts = useToastStore()

// Directory UI state
const searchQuery = ref('')
const activeFilter = ref('all')
const showAddPerson = ref(false)
const newPersonEmail = ref('')
const addPersonError = ref('')

// Detail UI state
const conversationFilter = ref('all')
const fileDirection = ref('all')
const showAllPastEvents = ref(false)
const draft = reactive({ company: '', role: '', linkedinUrl: '', notes: '' })
const lastSavedProfile = ref('')
const profileDirty = ref(false)
let profileOwner = ''
let saveTimer
let saveChain = Promise.resolve(true)

const selectedAddress = computed(() => {
  const param = route.params.address
  const raw = Array.isArray(param) ? param[0] : param
  if (!raw) return ''
  try {
    return decodeURIComponent(String(raw)).trim().toLowerCase()
  } catch {
    return String(raw).trim().toLowerCase()
  }
})

const isDetailMode = computed(() => Boolean(selectedAddress.value))

// --- Formatting helpers ---
const DAY_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})
const SHORT_DAY_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
})

function initialsFor(name, address) {
  const source = name || String(address ?? '').split('@')[0] || ''
  return (
    source
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join('') || '?'
  )
}

function formatYmd(ymd) {
  if (!ymd) return ''
  return DAY_FMT.format(new Date(`${ymd}T00:00:00Z`))
}

function formatShortYmd(ymd) {
  if (!ymd) return ''
  return SHORT_DAY_FMT.format(new Date(`${ymd}T00:00:00Z`))
}

function formatDaysAgo(days) {
  if (days === null || days === undefined) return 'No emails yet'
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 30) return `${days}d ago`
  const months = Math.round(days / 30)
  if (months < 12) return months === 1 ? '1 month ago' : `${months} months ago`
  const years = Math.floor(days / 365)
  return years === 1 ? '1 year ago' : `${years} years ago`
}

function formatDuration(minutes) {
  const total = Number(minutes) || 0
  if (total < 60) return `${total}m`
  const h = Math.floor(total / 60)
  const m = total % 60
  return m ? `${h}h ${m}m` : `${h}h`
}

function safeLinkedinHref(raw) {
  if (!raw) return ''
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : ''
  } catch {
    return ''
  }
}

function upcomingDateIcon(kind) {
  if (kind === 'birthday') return 'favorite'
  if (kind === 'anniversary') return 'star'
  return 'calendar_month'
}

// --- Directory filtering ---
const filteredPeople = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  return peopleStore.people.filter((person) => {
    if (activeFilter.value === 'waiting' && !person.waitingOnReplyCount) return false
    if (activeFilter.value === 'keep_in_touch' && !person.keepInTouch?.days) return false
    if (
      activeFilter.value === 'upcoming_dates' &&
      !(person.nextDate && person.nextDate.daysUntil >= 0 && person.nextDate.daysUntil <= 30)
    ) {
      return false
    }
    if (!q) return true
    const haystack = [person.name, person.address, person.company, person.role]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
    return haystack.includes(q)
  })
})

const filterCounts = computed(() => {
  let waiting = 0
  let keepInTouch = 0
  let upcomingDates = 0
  for (const person of peopleStore.people) {
    if (person.waitingOnReplyCount) waiting += 1
    if (person.keepInTouch?.days) keepInTouch += 1
    if (person.nextDate && person.nextDate.daysUntil >= 0 && person.nextDate.daysUntil <= 30) {
      upcomingDates += 1
    }
  }
  return { all: peopleStore.people.length, waiting, keepInTouch, upcomingDates }
})

// --- Detail computed properties ---
const person = computed(() => peopleStore.detail?.person ?? null)
const displayName = computed(() => person.value?.name || person.value?.address || 'Person')
const detailLinkedinHref = computed(() => safeLinkedinHref(person.value?.linkedinUrl))

const waitingConversations = computed(() =>
  (peopleStore.detail?.conversations ?? []).filter((c) => Boolean(c.waitingState)),
)
const visibleConversations = computed(() => {
  const all = peopleStore.detail?.conversations ?? []
  return conversationFilter.value === 'waiting' ? waitingConversations.value : all
})

const visibleFiles = computed(() => {
  const all = peopleStore.detail?.files ?? []
  if (fileDirection.value === 'all') return all
  return all.filter((f) => f.direction === fileDirection.value)
})

const commitmentsFromYou = computed(() =>
  (peopleStore.detail?.commitments ?? []).filter((c) => c.direction === 'from_you'),
)
const commitmentsFromThem = computed(() =>
  (peopleStore.detail?.commitments ?? []).filter((c) => c.direction === 'from_them'),
)

const upcomingEvents = computed(() => peopleStore.detail?.events?.upcoming ?? [])
const pastEvents = computed(() => peopleStore.detail?.events?.past ?? [])
const visiblePastEvents = computed(() =>
  showAllPastEvents.value ? pastEvents.value : pastEvents.value.slice(0, 6),
)

// --- Profile autosave (mirrors ContactInsightsDrawer) ---
function profileSnapshot() {
  return JSON.stringify(draft)
}

function syncProfileDraft(value) {
  if (!value) return
  if (profileOwner && value.address === profileOwner && profileDirty.value) return
  profileOwner = value.address
  draft.company = value.company || ''
  draft.role = value.role || ''
  draft.linkedinUrl = value.linkedinUrl || ''
  draft.notes = value.notes || ''
  lastSavedProfile.value = profileSnapshot()
  profileDirty.value = false
}

watch(person, syncProfileDraft, { immediate: true })

function persistProfile() {
  window.clearTimeout(saveTimer)
  const address = profileOwner
  const fields = { ...draft }
  const serialized = JSON.stringify(fields)
  if (!address || !profileDirty.value || serialized === lastSavedProfile.value) {
    return Promise.resolve(true)
  }
  profileDirty.value = false
  saveChain = saveChain.then(async () => {
    if (await peopleStore.saveProfile(address, fields)) {
      lastSavedProfile.value = serialized
      return true
    }
    if (profileSnapshot() === serialized) profileDirty.value = true
    return false
  })
  return saveChain
}

function scheduleProfileSave() {
  profileDirty.value = true
  peopleStore.profileSaveState = 'saving'
  window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => void persistProfile(), 700)
}

// --- Route & account lifecycle ---
watch(
  () => inbox.composeOwnerSub,
  (sub) => {
    peopleStore.setOwner(sub)
  },
  { immediate: true },
)

watch(
  selectedAddress,
  async (address, prev) => {
    if (prev && prev !== address) {
      await persistProfile()
    }
    conversationFilter.value = 'all'
    fileDirection.value = 'all'
    showAllPastEvents.value = false
    if (address) {
      await peopleStore.loadPerson(address)
    } else {
      await peopleStore.loadDirectory()
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  window.clearTimeout(saveTimer)
  void persistProfile()
})

// --- Actions ---
function openPerson(address) {
  router.push({ name: 'person-detail', params: { address } })
}

function submitAddPerson() {
  addPersonError.value = ''
  const addr = newPersonEmail.value.trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) {
    addPersonError.value = 'Enter a valid email address.'
    return
  }
  showAddPerson.value = false
  newPersonEmail.value = ''
  openPerson(addr)
}

function composeTo(address, subject = '') {
  inbox.setComposerAside()
  inbox.openComposer()
  inbox.composerTo = address
  if (subject) inbox.composerSubject = subject
}

function openConversation(conversation) {
  const row = conversation.latestMessage
  if (!row) return
  inbox.openEmailFromSearch(row)
  router.push('/inbox')
}

function replyToConversation(conversation) {
  const row = conversation.latestMessage
  if (!row) return
  inbox.setComposerAside()
  inbox.openComposer()
  inbox.composerTo = selectedAddress.value
  const subject = String(row.subject ?? '').trim()
  inbox.composerSubject = subject && !/^re:/i.test(subject) ? `Re: ${subject}` : subject
  inbox.composerReplyToMessageId = row.id
}

function downloadFile(file) {
  return inbox.downloadAttachment({
    id: file.id,
    downloadable: file.downloadable,
    filename: file.filename || 'Untitled attachment',
  })
}

function openFileEmail(file) {
  const personInfo = { name: person.value?.name ?? null, address: selectedAddress.value }
  inbox.openEmailFromSearch(attachmentEmailRow({ ...file, correspondent: personInfo }))
  router.push('/inbox')
}

function openCommitmentMail(item) {
  if (!item?.message) return
  inbox.openReader(inbox.emailById(item.message.id) ?? mapEmailRow(item.message), { linked: true })
  router.push('/inbox')
}

async function createCheckInTask(targetName, dueDate = null) {
  const created = await tasks.createItem({
    content: `Check in with ${targetName}`,
    dueDate,
  })
  if (created) {
    toasts.notify('Task added to Inbox.', 'info')
  }
}

async function handleAddDate(payload, done) {
  const saved = await peopleStore.addDate(selectedAddress.value, payload)
  if (saved) done?.()
}

async function handleUpdateDate(id, payload, done) {
  const saved = await peopleStore.updateDate(id, payload)
  if (saved) done?.()
}

async function handleDeleteDate(id) {
  await peopleStore.deleteDate(id)
}

async function acceptSuggestion(address, days = 90) {
  const saved = await peopleStore.updateKeepInTouch(address, { action: 'set', days })
  if (saved) toasts.notify('Keep in touch reminder set.', 'info')
}

async function dismissSuggestion(address) {
  await peopleStore.updateKeepInTouch(address, { action: 'dismiss' })
}

async function markKeepInTouchDone(address) {
  const saved = await peopleStore.updateKeepInTouch(address, { action: 'done' })
  if (saved) toasts.notify('Marked checked in — next reminder scheduled.', 'info')
}

async function snoozeKeepInTouch(address, days = 14) {
  const saved = await peopleStore.updateKeepInTouch(address, { action: 'snooze', days })
  if (saved) toasts.notify(`Reminder snoozed ${days} days.`, 'info')
}

async function clearKeepInTouch(address) {
  const saved = await peopleStore.updateKeepInTouch(address, { action: 'clear' })
  if (saved) toasts.notify('Keep in touch reminder turned off.', 'info')
}
</script>

<template>
  <div class="people-view">
    <!-- ==================== PERSON DETAIL ==================== -->
    <div v-if="isDetailMode" class="page page-wide">
      <nav class="detail-nav" aria-label="People breadcrumb">
        <router-link to="/people" class="back-link">
          <span class="material-symbols-outlined" aria-hidden="true">arrow_back</span>
          All people
        </router-link>
        <button
          type="button"
          class="btn btn-text btn-sm"
          :disabled="peopleStore.isLoadingDetail"
          @click="peopleStore.loadPerson(selectedAddress)"
        >
          <span class="material-symbols-outlined" aria-hidden="true">refresh</span>
          Refresh
        </button>
      </nav>

      <div
        v-if="peopleStore.isLoadingDetail && !person"
        class="loading-state"
        role="status"
        aria-label="Loading person"
      >
        <div class="spinner"></div>
      </div>

      <p v-else-if="peopleStore.detailError" class="error-banner" role="alert">
        {{ peopleStore.detailError }}
        <button
          type="button"
          class="btn btn-text btn-sm"
          @click="peopleStore.loadPerson(selectedAddress)"
        >
          Try again
        </button>
      </p>

      <template v-else-if="person">
        <header class="person-hero">
          <div class="person-hero-id">
            <span class="person-avatar lg" aria-hidden="true">
              {{ initialsFor(person.name, person.address) }}
            </span>
            <div class="person-hero-copy">
              <h1>{{ displayName }}</h1>
              <p class="person-hero-sub">
                <span>{{ person.address }}</span>
                <template v-if="person.role || person.company">
                  <span aria-hidden="true">·</span>
                  <span>{{ [person.role, person.company].filter(Boolean).join(' at ') }}</span>
                </template>
                <a
                  v-if="detailLinkedinHref"
                  :href="detailLinkedinHref"
                  target="_blank"
                  rel="noreferrer"
                  class="hero-linkedin"
                >
                  LinkedIn
                  <span class="material-symbols-outlined" aria-hidden="true">open_in_new</span>
                </a>
              </p>
              <p class="person-hero-stats">
                <span>{{ person.stats.totalCount }} emails</span>
                <span aria-hidden="true">·</span>
                <span>{{ person.stats.sentCount }} sent</span>
                <span aria-hidden="true">·</span>
                <span>{{ person.stats.receivedCount }} received</span>
                <template v-if="person.stats.daysSinceContact !== null">
                  <span aria-hidden="true">·</span>
                  <span>Last contact {{ formatDaysAgo(person.stats.daysSinceContact) }}</span>
                </template>
              </p>
            </div>
          </div>

          <div class="person-hero-actions">
            <button type="button" class="btn btn-primary" @click="composeTo(person.address)">
              <span class="material-symbols-outlined" aria-hidden="true">edit</span>
              Write email
            </button>
            <router-link to="/calendar" class="btn btn-secondary">
              <span class="material-symbols-outlined" aria-hidden="true">calendar_month</span>
              Calendar
            </router-link>
            <button type="button" class="btn btn-secondary" @click="createCheckInTask(displayName)">
              <span class="material-symbols-outlined" aria-hidden="true">add_task</span>
              Add task
            </button>
          </div>
        </header>

        <p v-if="person.screening?.decision === 'blocked'" class="blocked-banner">
          <span class="material-symbols-outlined" aria-hidden="true">block</span>
          <span>This sender is currently blocked.</span>
          <router-link to="/settings/senders">Manage senders</router-link>
        </p>

        <PersonKeepInTouchCard
          :person="person"
          :busy="peopleStore.mutatingKey === `kit:${person.address}`"
          @set="({ days }) => acceptSuggestion(person.address, days)"
          @done="markKeepInTouchDone(person.address)"
          @snooze="({ days }) => snoozeKeepInTouch(person.address, days)"
          @dismiss="dismissSuggestion(person.address)"
          @clear="clearKeepInTouch(person.address)"
          @compose="composeTo(person.address, `Checking in`)"
          @create-task="createCheckInTask(displayName, person.keepInTouch?.nextAt || null)"
        />

        <div class="person-grid">
          <div class="person-main-col">
            <!-- CONVERSATIONS -->
            <section class="person-section" aria-label="Conversations">
              <div class="section-head">
                <div>
                  <h2>
                    Conversations
                    <span class="count">{{ peopleStore.detail.conversations.length }}</span>
                  </h2>
                  <small>Threads waiting on a reply appear first</small>
                </div>
                <div
                  v-if="waitingConversations.length"
                  class="segmented"
                  role="group"
                  aria-label="Conversation filter"
                >
                  <button
                    type="button"
                    :class="{ active: conversationFilter === 'all' }"
                    @click="conversationFilter = 'all'"
                  >
                    All
                  </button>
                  <button
                    type="button"
                    :class="{ active: conversationFilter === 'waiting' }"
                    @click="conversationFilter = 'waiting'"
                  >
                    Waiting · {{ waitingConversations.length }}
                  </button>
                </div>
              </div>

              <div v-if="visibleConversations.length" class="card-list">
                <div
                  v-for="conv in visibleConversations"
                  :key="conv.threadId"
                  class="conv-row"
                  :class="{ waiting: Boolean(conv.waitingState) }"
                >
                  <button type="button" class="conv-open" @click="openConversation(conv)">
                    <div class="conv-top">
                      <span class="conv-title-wrap">
                        <span v-if="conv.isUnread" class="unread-dot" aria-label="Unread"></span>
                        <strong class="conv-subject">{{ conv.subject }}</strong>
                        <span v-if="conv.messageCount > 1" class="conv-count">
                          {{ conv.messageCount }}
                        </span>
                        <span
                          v-if="conv.hasAttachments"
                          class="material-symbols-outlined conv-clip"
                          aria-label="Has attachments"
                        >
                          attach_file
                        </span>
                      </span>
                      <time :datetime="conv.lastMessageAt">
                        {{ formatEmailDate(conv.lastMessageAt) }}
                      </time>
                    </div>
                    <div class="conv-badges">
                      <span v-if="conv.waitingState === 'waiting_on_you'" class="badge badge-you">
                        Needs your reply
                      </span>
                      <span
                        v-else-if="conv.waitingState === 'waiting_on_them'"
                        class="badge badge-them"
                      >
                        Waiting on their reply
                      </span>
                      <span class="conv-dir">
                        {{
                          conv.lastDirection === 'sent'
                            ? 'You wrote last'
                            : `${displayName} wrote last`
                        }}
                      </span>
                    </div>
                    <p v-if="conv.snippet" class="conv-snippet">{{ conv.snippet }}</p>
                  </button>
                  <button
                    v-if="conv.waitingState === 'waiting_on_you'"
                    type="button"
                    class="btn btn-secondary btn-sm conv-reply"
                    @click="replyToConversation(conv)"
                  >
                    Reply
                  </button>
                </div>
              </div>
              <p v-else class="empty-card">No conversations with {{ displayName }} yet.</p>
            </section>

            <!-- COMMITMENTS -->
            <section class="person-section" aria-label="Open commitments">
              <div class="section-head">
                <div>
                  <h2>
                    Open commitments
                    <span class="count">{{ peopleStore.detail.commitments.length }}</span>
                  </h2>
                  <small>Promises in both directions</small>
                </div>
              </div>

              <template v-if="peopleStore.detail.commitments.length">
                <div
                  v-for="group in [
                    { key: 'from_you', label: 'You promised', items: commitmentsFromYou },
                    {
                      key: 'from_them',
                      label: `Waiting on ${displayName}`,
                      items: commitmentsFromThem,
                    },
                  ].filter((g) => g.items.length)"
                  :key="group.key"
                  class="commitment-group"
                >
                  <h3 class="sub-heading">{{ group.label }} ({{ group.items.length }})</h3>
                  <ul class="card-list">
                    <li v-for="item in group.items" :key="item.id" class="commitment-item">
                      <div class="commitment-top">
                        <p class="commitment-quote">{{ item.quote }}</p>
                        <span
                          class="commitment-due"
                          :class="{ late: item.dueOn && item.dueOn < peopleStore.today }"
                        >
                          {{ item.dueOn ? `Due ${formatYmd(item.dueOn)}` : 'No deadline' }}
                        </span>
                      </div>
                      <div class="commitment-foot">
                        <button type="button" class="source-link" @click="openCommitmentMail(item)">
                          <span class="material-symbols-outlined" aria-hidden="true">mail</span>
                          <span>{{ item.message?.subject || '(no subject)' }}</span>
                        </button>
                        <div class="commitment-actions">
                          <CommitmentTaskAction
                            :item="item"
                            :disabled="peopleStore.mutatingKey === `commitment:${item.id}`"
                            @created="item.taskId = $event.id"
                          />
                          <button
                            type="button"
                            class="btn btn-secondary btn-sm"
                            :disabled="peopleStore.mutatingKey === `commitment:${item.id}`"
                            @click="peopleStore.updateCommitmentStatus(item.id, 'completed')"
                          >
                            Mark done
                          </button>
                          <button
                            type="button"
                            class="btn btn-text btn-sm"
                            :disabled="peopleStore.mutatingKey === `commitment:${item.id}`"
                            @click="peopleStore.updateCommitmentStatus(item.id, 'dismissed')"
                          >
                            Dismiss
                          </button>
                        </div>
                      </div>
                    </li>
                  </ul>
                </div>
              </template>
              <p v-else class="empty-card">No open commitments with {{ displayName }}.</p>
            </section>

            <!-- SHARED FILES -->
            <section class="person-section" aria-label="Files you have sent each other">
              <div class="section-head">
                <div>
                  <h2>
                    Files
                    <span class="count">{{ peopleStore.detail.files.length }}</span>
                  </h2>
                  <small>Attachments sent between you and {{ displayName }}</small>
                </div>
                <div
                  v-if="peopleStore.detail.files.length"
                  class="segmented"
                  role="group"
                  aria-label="File direction"
                >
                  <button
                    type="button"
                    :class="{ active: fileDirection === 'all' }"
                    @click="fileDirection = 'all'"
                  >
                    All
                  </button>
                  <button
                    type="button"
                    :class="{ active: fileDirection === 'received' }"
                    @click="fileDirection = 'received'"
                  >
                    Received
                  </button>
                  <button
                    type="button"
                    :class="{ active: fileDirection === 'sent' }"
                    @click="fileDirection = 'sent'"
                  >
                    Sent
                  </button>
                </div>
              </div>

              <ul v-if="visibleFiles.length" class="card-list">
                <li v-for="file in visibleFiles" :key="file.id" class="file-row">
                  <span class="file-icon" aria-hidden="true">
                    <span class="material-symbols-outlined">
                      {{ fileIcon(file.contentType, file.filename) }}
                    </span>
                  </span>
                  <div class="file-copy">
                    <strong>{{ file.filename || 'Untitled attachment' }}</strong>
                    <small>
                      {{
                        file.direction === 'sent' ? `Sent to ${displayName}` : `From ${displayName}`
                      }}
                      <template v-if="file.sizeBytes">
                        · {{ formatBytes(file.sizeBytes) }}</template
                      >
                      <template v-if="file.date"> · {{ formatEmailDate(file.date) }}</template>
                    </small>
                    <small v-if="file.subject" class="file-subject">{{ file.subject }}</small>
                  </div>
                  <div class="file-actions">
                    <button
                      v-if="file.downloadable"
                      type="button"
                      class="btn btn-secondary btn-sm"
                      @click="downloadFile(file)"
                    >
                      Download
                    </button>
                    <button type="button" class="btn btn-text btn-sm" @click="openFileEmail(file)">
                      Open email
                    </button>
                  </div>
                </li>
              </ul>
              <p v-else class="empty-card">No files exchanged with {{ displayName }} yet.</p>
            </section>

            <!-- EVENTS -->
            <section class="person-section" aria-label="Past and upcoming events">
              <div class="section-head">
                <div>
                  <h2>
                    Events
                    <span class="count">{{ upcomingEvents.length + pastEvents.length }}</span>
                  </h2>
                  <small>Past and upcoming meetings with {{ displayName }}</small>
                </div>
              </div>

              <template v-if="upcomingEvents.length || pastEvents.length">
                <div v-if="upcomingEvents.length" class="events-group">
                  <h3 class="sub-heading">Upcoming ({{ upcomingEvents.length }})</h3>
                  <ul class="card-list">
                    <li v-for="event in upcomingEvents" :key="event.id" class="event-row">
                      <div class="event-date-box">
                        <strong>{{ formatShortYmd(event.date) }}</strong>
                        <span>{{ event.allDay ? 'All day' : event.start }}</span>
                      </div>
                      <div class="event-copy">
                        <strong>{{ event.title }}</strong>
                        <small>
                          <template v-if="!event.allDay">{{
                            formatDuration(event.duration)
                          }}</template>
                          <template v-if="event.location"> · {{ event.location }}</template>
                          <template v-if="event.calendarName"> · {{ event.calendarName }}</template>
                        </small>
                      </div>
                      <span v-if="event.response" class="event-rsvp" :data-rsvp="event.response">
                        {{ event.response }}
                      </span>
                      <router-link
                        :to="{ path: '/calendar', query: { date: event.date } }"
                        class="btn btn-text btn-sm"
                      >
                        View
                      </router-link>
                    </li>
                  </ul>
                </div>

                <div v-if="pastEvents.length" class="events-group">
                  <h3 class="sub-heading">Past ({{ pastEvents.length }})</h3>
                  <ul class="card-list">
                    <li v-for="event in visiblePastEvents" :key="event.id" class="event-row past">
                      <div class="event-date-box">
                        <strong>{{ formatShortYmd(event.date) }}</strong>
                        <span>{{ event.allDay ? 'All day' : event.start }}</span>
                      </div>
                      <div class="event-copy">
                        <strong>{{ event.title }}</strong>
                        <small>
                          {{ formatYmd(event.date) }}
                          <template v-if="!event.allDay">
                            · {{ formatDuration(event.duration) }}</template
                          >
                          <template v-if="event.location"> · {{ event.location }}</template>
                        </small>
                      </div>
                      <router-link
                        :to="{ path: '/calendar', query: { date: event.date } }"
                        class="btn btn-text btn-sm"
                      >
                        View
                      </router-link>
                    </li>
                  </ul>
                  <button
                    v-if="pastEvents.length > 6 && !showAllPastEvents"
                    type="button"
                    class="btn btn-text btn-sm show-more-btn"
                    @click="showAllPastEvents = true"
                  >
                    Show all {{ pastEvents.length }} past events
                  </button>
                </div>
              </template>
              <p v-else class="empty-card">No events found with {{ displayName }}.</p>
            </section>
          </div>

          <!-- SIDE COLUMN: PROFILE, NOTES & DATES -->
          <aside class="person-side-col" aria-label="Profile and important dates">
            <section class="person-card" aria-label="Profile and private notes">
              <div class="person-card-head">
                <div>
                  <h3>Profile &amp; notes</h3>
                  <small>Synced with Contact insights</small>
                </div>
                <small
                  class="save-indicator"
                  :class="{ error: peopleStore.profileSaveState === 'error' }"
                  role="status"
                >
                  {{
                    peopleStore.profileSaveState === 'saving'
                      ? 'Saving…'
                      : peopleStore.profileSaveState === 'saved'
                        ? 'Saved'
                        : peopleStore.profileSaveState === 'error'
                          ? 'Save failed'
                          : ''
                  }}
                </small>
              </div>

              <div class="profile-fields">
                <label>
                  <span>Company</span>
                  <input
                    v-model="draft.company"
                    maxlength="200"
                    placeholder="Add company"
                    @input="scheduleProfileSave"
                    @blur="persistProfile"
                  />
                </label>
                <label>
                  <span>Role</span>
                  <input
                    v-model="draft.role"
                    maxlength="200"
                    placeholder="Add role"
                    @input="scheduleProfileSave"
                    @blur="persistProfile"
                  />
                </label>
                <label>
                  <span>LinkedIn</span>
                  <input
                    v-model="draft.linkedinUrl"
                    type="url"
                    maxlength="500"
                    placeholder="https://linkedin.com/in/…"
                    @input="scheduleProfileSave"
                    @blur="persistProfile"
                  />
                </label>
                <label class="notes-field">
                  <span>Private notes</span>
                  <textarea
                    v-model="draft.notes"
                    rows="5"
                    maxlength="10000"
                    placeholder="Private notes about this person…"
                    @input="scheduleProfileSave"
                    @blur="persistProfile"
                  ></textarea>
                </label>
              </div>
            </section>

            <PersonDatesSection
              :address="person.address"
              :dates="peopleStore.detail.dates"
              :busy="peopleStore.mutatingKey.startsWith('date-')"
              @add="handleAddDate"
              @update="handleUpdateDate"
              @remove="handleDeleteDate"
            />
          </aside>
        </div>
      </template>
    </div>

    <!-- ==================== PEOPLE DIRECTORY ==================== -->
    <div v-else class="page page-wide">
      <header class="page-header directory-header">
        <div>
          <div class="ni-title">
            <span class="material-symbols-outlined ni-title-icon" aria-hidden="true">person</span>
            <h1 class="page-title">People</h1>
          </div>
          <p class="page-subtitle">
            Open anyone to see their conversations, shared files, meetings, commitments and dates.
          </p>
        </div>
        <button type="button" class="btn btn-secondary" @click="showAddPerson = !showAddPerson">
          <span class="material-symbols-outlined" aria-hidden="true">add</span>
          Open by email
        </button>
      </header>

      <form v-if="showAddPerson" class="add-person-bar" @submit.prevent="submitAddPerson">
        <input
          v-model="newPersonEmail"
          type="email"
          placeholder="name@example.com"
          aria-label="Person email address"
          required
        />
        <button type="submit" class="btn btn-primary btn-sm">Open person</button>
        <button type="button" class="btn btn-text btn-sm" @click="showAddPerson = false">
          Cancel
        </button>
        <p v-if="addPersonError" class="add-person-error" role="alert">{{ addPersonError }}</p>
      </form>

      <div class="directory-toolbar">
        <label class="search-wrap">
          <span class="material-symbols-outlined" aria-hidden="true">search</span>
          <input
            v-model="searchQuery"
            type="search"
            placeholder="Search people by name, email, company or role…"
            aria-label="Search people"
          />
        </label>
        <div class="segmented" role="group" aria-label="Filter people">
          <button
            type="button"
            :class="{ active: activeFilter === 'all' }"
            @click="activeFilter = 'all'"
          >
            All · {{ filterCounts.all }}
          </button>
          <button
            type="button"
            :class="{ active: activeFilter === 'waiting' }"
            @click="activeFilter = 'waiting'"
          >
            Waiting · {{ filterCounts.waiting }}
          </button>
          <button
            type="button"
            :class="{ active: activeFilter === 'keep_in_touch' }"
            @click="activeFilter = 'keep_in_touch'"
          >
            Keep in touch · {{ filterCounts.keepInTouch }}
          </button>
          <button
            type="button"
            :class="{ active: activeFilter === 'upcoming_dates' }"
            @click="activeFilter = 'upcoming_dates'"
          >
            Upcoming dates · {{ filterCounts.upcomingDates }}
          </button>
        </div>
      </div>

      <p v-if="peopleStore.listError" class="error-banner" role="alert">
        {{ peopleStore.listError }}
        <button type="button" class="btn btn-text btn-sm" @click="peopleStore.loadDirectory()">
          Try again
        </button>
      </p>

      <div
        v-if="peopleStore.isLoadingList && !peopleStore.listLoaded"
        class="loading-state"
        role="status"
        aria-label="Loading people"
      >
        <div class="spinner"></div>
      </div>

      <template v-else>
        <!-- DUE KEEP IN TOUCH REMINDERS -->
        <section
          v-if="
            peopleStore.dueReminders.length &&
            (activeFilter === 'all' || activeFilter === 'keep_in_touch') &&
            !searchQuery.trim()
          "
          class="highlight-section"
          aria-label="Keep in touch reminders due"
        >
          <h2 class="section-title">
            Time to check in <span class="count">{{ peopleStore.dueReminders.length }}</span>
          </h2>
          <ul class="card-list">
            <li v-for="item in peopleStore.dueReminders" :key="item.address" class="highlight-row">
              <button type="button" class="highlight-person" @click="openPerson(item.address)">
                <span class="person-avatar" aria-hidden="true">
                  {{ initialsFor(item.name, item.address) }}
                </span>
                <span class="highlight-copy">
                  <strong>{{ item.name || item.address }}</strong>
                  <small>
                    Due {{ formatYmd(item.keepInTouch.nextAt) }}
                    <template v-if="item.daysSinceContact !== null">
                      · Last contact {{ formatDaysAgo(item.daysSinceContact) }}
                    </template>
                  </small>
                </span>
              </button>
              <div class="highlight-actions">
                <button
                  type="button"
                  class="btn btn-primary btn-sm"
                  @click="composeTo(item.address, 'Checking in')"
                >
                  Write
                </button>
                <button
                  type="button"
                  class="btn btn-secondary btn-sm"
                  @click="markKeepInTouchDone(item.address)"
                >
                  Checked in
                </button>
                <button
                  type="button"
                  class="btn btn-text btn-sm"
                  @click="snoozeKeepInTouch(item.address, 14)"
                >
                  Snooze
                </button>
              </div>
            </li>
          </ul>
        </section>

        <!-- SUGGESTED KEEP IN TOUCH -->
        <section
          v-if="
            peopleStore.suggestions.length &&
            (activeFilter === 'all' || activeFilter === 'keep_in_touch') &&
            !searchQuery.trim()
          "
          class="highlight-section"
          aria-label="Suggested keep in touch reminders"
        >
          <h2 class="section-title">
            Keep in touch suggestions
            <span class="count">{{ peopleStore.suggestions.length }}</span>
          </h2>
          <p class="section-hint">
            People you used to write to often and have not heard from in months.
          </p>
          <ul class="card-list">
            <li v-for="item in peopleStore.suggestions" :key="item.address" class="highlight-row">
              <button type="button" class="highlight-person" @click="openPerson(item.address)">
                <span class="person-avatar" aria-hidden="true">
                  {{ initialsFor(item.name, item.address) }}
                </span>
                <span class="highlight-copy">
                  <strong>{{ item.name || item.address }}</strong>
                  <small>
                    {{ item.totalCount }} emails · Last heard
                    {{ formatDaysAgo(item.daysSinceContact) }}
                    <template v-if="item.company"> · {{ item.company }}</template>
                  </small>
                </span>
              </button>
              <div class="highlight-actions">
                <button
                  type="button"
                  class="btn btn-secondary btn-sm"
                  @click="acceptSuggestion(item.address, 90)"
                >
                  Remind every 3 months
                </button>
                <button
                  type="button"
                  class="btn btn-text btn-sm"
                  @click="composeTo(item.address, 'Catching up')"
                >
                  Write
                </button>
                <button
                  type="button"
                  class="btn btn-text btn-sm"
                  @click="dismissSuggestion(item.address)"
                >
                  Dismiss
                </button>
              </div>
            </li>
          </ul>
        </section>

        <!-- UPCOMING DATES -->
        <section
          v-if="
            peopleStore.upcomingDates.length &&
            (activeFilter === 'all' || activeFilter === 'upcoming_dates') &&
            !searchQuery.trim()
          "
          class="highlight-section"
          aria-label="Upcoming dates"
        >
          <h2 class="section-title">
            Upcoming dates <span class="count">{{ peopleStore.upcomingDates.length }}</span>
          </h2>
          <div class="upcoming-dates-grid">
            <button
              v-for="item in peopleStore.upcomingDates"
              :key="item.id"
              type="button"
              class="upcoming-date-chip"
              @click="openPerson(item.address)"
            >
              <span class="material-symbols-outlined" aria-hidden="true">
                {{ upcomingDateIcon(item.kind) }}
              </span>
              <span class="chip-copy">
                <strong>{{ item.personName || item.address }}</strong>
                <small>
                  {{ item.label }} · {{ formatShortYmd(item.nextOccurrence) }}
                  <template v-if="item.daysUntil === 0"> (Today)</template>
                  <template v-else-if="item.daysUntil === 1"> (Tomorrow)</template>
                  <template v-else> (In {{ item.daysUntil }} days)</template>
                </small>
              </span>
            </button>
          </div>
        </section>

        <!-- DIRECTORY LIST -->
        <section class="highlight-section" aria-label="People list">
          <h2 class="section-title">
            Directory <span class="count">{{ filteredPeople.length }}</span>
          </h2>
          <ul v-if="filteredPeople.length" class="card-list">
            <li v-for="entry in filteredPeople" :key="entry.address">
              <button type="button" class="directory-row" @click="openPerson(entry.address)">
                <span class="person-avatar" aria-hidden="true">
                  {{ initialsFor(entry.name, entry.address) }}
                </span>
                <span class="directory-main">
                  <span class="directory-name-line">
                    <strong>{{ entry.name || entry.address }}</strong>
                    <span v-if="entry.company || entry.role" class="directory-org">
                      {{ [entry.role, entry.company].filter(Boolean).join(' · ') }}
                    </span>
                  </span>
                  <small class="directory-email">{{ entry.address }}</small>
                  <span class="directory-pills">
                    <span v-if="entry.waitingOnYouCount" class="badge badge-you">
                      {{ entry.waitingOnYouCount }} needs your reply
                    </span>
                    <span v-else-if="entry.waitingOnThemCount" class="badge badge-them">
                      {{ entry.waitingOnThemCount }} waiting on reply
                    </span>
                    <span v-if="entry.openCommitmentsCount" class="badge badge-neutral">
                      {{ entry.openCommitmentsCount }}
                      {{ entry.openCommitmentsCount === 1 ? 'commitment' : 'commitments' }}
                    </span>
                    <span v-if="entry.keepInTouch?.days" class="badge badge-neutral">
                      Keep in touch · {{ entry.keepInTouch.days }}d
                    </span>
                    <span
                      v-if="entry.nextDate && entry.nextDate.daysUntil <= 30"
                      class="badge badge-date"
                    >
                      {{ entry.nextDate.label }} ·
                      {{
                        entry.nextDate.daysUntil === 0
                          ? 'Today'
                          : entry.nextDate.daysUntil === 1
                            ? 'Tomorrow'
                            : `In ${entry.nextDate.daysUntil}d`
                      }}
                    </span>
                  </span>
                </span>
                <span class="directory-meta">
                  <span>{{ formatDaysAgo(entry.daysSinceContact) }}</span>
                  <small v-if="entry.totalCount">{{ entry.totalCount }} emails</small>
                </span>
              </button>
            </li>
          </ul>
          <p v-else class="empty-card">
            {{
              searchQuery.trim() ? 'No people match your search.' : 'No people in this view yet.'
            }}
          </p>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.people-view {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.directory-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.add-person-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 16px;
  padding: 12px 14px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background: var(--bg-card);
}

.add-person-bar input {
  flex: 1 1 240px;
  padding: 7px 10px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  background: var(--bg-card);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
}

.add-person-error {
  width: 100%;
  margin: 0;
  color: var(--danger);
  font-size: 12px;
}

.directory-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 18px;
}

.search-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 260px;
  padding: 7px 12px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  background: var(--bg-card);
  color: var(--text-secondary);
}

.search-wrap input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  outline: none;
}

.highlight-section {
  margin-top: 22px;
}

.section-hint {
  margin: 4px 0 0;
  color: var(--text-secondary);
  font-size: 13px;
}

.count {
  color: var(--text-secondary);
  font-weight: 400;
  margin-left: 4px;
  font-size: 13px;
}

.card-list {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background: var(--bg-card);
  overflow: hidden;
}

.card-list > li + li,
.card-list > .conv-row + .conv-row {
  border-top: 1px solid var(--border-color);
}

.person-avatar {
  display: grid;
  width: 38px;
  height: 38px;
  flex-shrink: 0;
  place-items: center;
  border-radius: 50%;
  background: var(--accent-soft);
  color: var(--text-blue);
  font-size: 13px;
  font-weight: 700;
}

.person-avatar.lg {
  width: 54px;
  height: 54px;
  font-size: 18px;
}

.highlight-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  padding: 12px 16px;
}

.highlight-person {
  display: flex;
  align-items: center;
  gap: 12px;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  padding: 0;
  min-width: 0;
  flex: 1 1 220px;
}

.highlight-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.highlight-copy strong {
  font-size: 14px;
}

.highlight-copy small {
  color: var(--text-secondary);
  font-size: 12px;
}

.highlight-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.upcoming-dates-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 10px;
}

.upcoming-date-chip {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background: var(--bg-card);
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
}

.upcoming-date-chip:hover {
  background: var(--bg-hover);
}

.upcoming-date-chip .material-symbols-outlined {
  color: var(--text-blue);
  font-size: 20px;
}

.chip-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.chip-copy strong {
  font-size: 13px;
}

.chip-copy small {
  color: var(--text-secondary);
  font-size: 12px;
}

.directory-row {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 13px 16px;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.directory-row:hover {
  background: var(--bg-hover);
}

.directory-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.directory-name-line {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
}

.directory-name-line strong {
  font-size: 14px;
}

.directory-org,
.directory-email {
  color: var(--text-secondary);
  font-size: 12px;
}

.directory-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 2px;
}

.directory-meta {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  flex-shrink: 0;
  gap: 2px;
  font-size: 12px;
  color: var(--text-secondary);
}

.badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}

.badge-you {
  background: color-mix(in srgb, var(--danger) 13%, transparent);
  color: color-mix(in srgb, var(--danger) 85%, var(--text-primary));
}

.badge-them {
  background: var(--accent-soft);
  color: var(--text-blue);
}

.badge-neutral {
  background: var(--bg-hover);
  color: var(--text-secondary);
}

.badge-date {
  background: color-mix(in srgb, var(--text-blue) 12%, transparent);
  color: var(--text-blue);
}

/* ==================== DETAIL ==================== */
.detail-nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
}

.back-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text-secondary);
  text-decoration: none;
  font-size: 13px;
  font-weight: 500;
}

.back-link:hover {
  color: var(--text-primary);
}

.person-hero {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 16px;
  margin-bottom: 16px;
}

.person-hero-id {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
  flex: 1 1 280px;
}

.person-hero-copy {
  min-width: 0;
}

.person-hero-copy h1 {
  margin: 0;
  font-size: 22px;
  line-height: 1.2;
}

.person-hero-sub,
.person-hero-stats {
  margin: 4px 0 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  color: var(--text-secondary);
  font-size: 13px;
}

.person-hero-stats {
  font-size: 12px;
}

.hero-linkedin {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  color: var(--text-blue);
  text-decoration: none;
  font-weight: 500;
}

.hero-linkedin .material-symbols-outlined {
  font-size: 14px;
}

.person-hero-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.blocked-banner,
.error-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  margin: 0 0 14px;
  border-radius: var(--radius-control);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  color: var(--danger);
  font-size: 13px;
}

.blocked-banner a {
  margin-left: auto;
  color: inherit;
  font-weight: 600;
}

.person-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 340px;
  gap: 20px;
  margin-top: 20px;
  align-items: start;
}

.person-main-col,
.person-side-col {
  display: flex;
  flex-direction: column;
  gap: 22px;
  min-width: 0;
}

.person-section .section-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}

.person-section h2 {
  margin: 0;
  font-size: 16px;
}

.person-section .section-head small {
  color: var(--text-secondary);
  font-size: 12px;
}

.sub-heading {
  margin: 14px 0 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.conv-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
}

.conv-row.waiting {
  background: color-mix(in srgb, var(--accent-soft) 24%, transparent);
}

.conv-open {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  padding: 0;
  cursor: pointer;
}

.conv-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.conv-title-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.unread-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--text-blue);
  flex-shrink: 0;
}

.conv-subject {
  font-size: 14px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.conv-count {
  font-size: 11px;
  color: var(--text-secondary);
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--bg-hover);
}

.conv-clip {
  font-size: 15px;
  color: var(--text-secondary);
}

.conv-top time {
  color: var(--text-secondary);
  font-size: 12px;
  white-space: nowrap;
}

.conv-badges {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
}

.conv-dir {
  color: var(--text-secondary);
  font-size: 12px;
}

.conv-snippet {
  margin: 4px 0 0;
  color: var(--text-secondary);
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.conv-reply {
  flex-shrink: 0;
}

.commitment-item {
  padding: 14px 16px;
}

.commitment-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.commitment-quote {
  margin: 0;
  font-size: 14px;
  font-weight: 500;
  line-height: 1.45;
}

.commitment-due {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.commitment-due.late {
  color: var(--danger);
  font-weight: 600;
}

.commitment-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}

.source-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  padding: 0;
}

.source-link:hover {
  color: var(--text-primary);
  text-decoration: underline;
}

.source-link .material-symbols-outlined {
  font-size: 15px;
}

.commitment-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.file-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
}

.file-icon {
  display: grid;
  width: 34px;
  height: 34px;
  flex-shrink: 0;
  place-items: center;
  border-radius: 8px;
  background: var(--bg-hover);
  color: var(--text-secondary);
}

.file-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.file-copy strong {
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-copy small {
  color: var(--text-secondary);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-actions {
  display: flex;
  gap: 4px;
  flex-shrink: 0;
}

.event-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
}

.event-row.past {
  opacity: 0.85;
}

.event-date-box {
  display: flex;
  flex-direction: column;
  min-width: 68px;
  font-size: 12px;
}

.event-date-box strong {
  font-size: 13px;
}

.event-date-box span {
  color: var(--text-secondary);
}

.event-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.event-copy strong {
  font-size: 14px;
}

.event-copy small {
  color: var(--text-secondary);
  font-size: 12px;
}

.event-rsvp {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  text-transform: capitalize;
  background: var(--bg-hover);
  color: var(--text-secondary);
}

.show-more-btn {
  margin-top: 8px;
}

.person-card {
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background: var(--bg-card);
  padding: 16px 18px;
}

.person-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}

.person-card-head h3 {
  margin: 0;
  font-size: 14px;
}

.person-card-head small {
  color: var(--text-secondary);
  font-size: 12px;
}

.save-indicator.error {
  color: var(--danger);
}

.profile-fields {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.profile-fields label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--text-secondary);
}

.profile-fields input,
.profile-fields textarea {
  padding: 7px 9px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-card);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
}

.profile-fields textarea {
  resize: vertical;
  line-height: 1.5;
}

.empty-card {
  margin: 10px 0 0;
  padding: 18px 16px;
  border: 1px dashed var(--border-color);
  border-radius: var(--radius-card);
  color: var(--text-secondary);
  font-size: 13px;
  text-align: center;
}

.btn-sm {
  font-size: 12px;
  padding: 5px 10px;
}

@media (max-width: 960px) {
  .person-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
