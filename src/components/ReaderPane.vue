<script setup>
// The inbox view's reading panel: the open email's actions, its conversation
// and the inline reply. The open email is the store's, so the command palette
// and other pages (readerOnly) can open one here. Actions that take the email
// out of the list and move on to the next one are the view's, raised as
// events: they need the list the reader steps through.
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'

import { useInboxStore } from '../stores/inbox'
import { useSendersStore } from '../stores/senders'
import { buildChatGptPrompt, chatGptUrl } from '../lib/askChatGpt'
import { buildForwardDraft, forwardSubject } from '../features/mail/forwardEmail'
import { emailBucketItem } from '../lib/bucketItems'
import { emailDockTab } from '../features/mail/dockTabs'
import { scheduleChoices } from '../utils/schedule'
import { useBucketCandidate } from '../composables/useBucketCandidate'
import { useThreadChanges } from '../composables/useThreadChanges'
import { useCalendarSuggestion } from '../composables/useCalendarSuggestion'
import { useOpenEmailUnsubscribe } from '../composables/useOpenEmailUnsubscribe'
import { useReplyDraft } from '../composables/useReplyDraft'
import {
  FOLLOW_UP_FMT,
  forwardEmailKeydown,
  readReceiptTitle,
  useEmailDisplay,
} from '../composables/useEmailDisplay'
import { lazyComponent } from '../router/chunkReload'
import { scheduleIdleTask } from '../lib/scheduleIdleTask'
import ContactAddress from './ContactAddress.vue'
import EmailBody from './EmailBody.vue'
import MessageAttachments from './MessageAttachments.vue'
import ScheduleMenu from './ScheduleMenu.vue'
import ThreadMessage from './ThreadMessage.vue'

const loadReplyComposer = () => import('./ReplyComposer.vue')
const ReplyComposer = shallowRef(lazyComponent(loadReplyComposer))
function prefetchReplyComposer() {
  loadReplyComposer().then(
    (module) => module && (ReplyComposer.value = module.default),
    () => {},
  )
}

const SmartSnoozeDialog = lazyComponent(() => import('./SmartSnoozeDialog.vue'))
const smartOpen = ref(false)
const ExpiryNotice = lazyComponent(() => import('./ExpiryNotice.vue'))
const DocumentMentions = lazyComponent(() => import('./DocumentMentions.vue'))
const PrivateNotes = lazyComponent(() => import('./PrivateNotes.vue'))
const InvitationCard = lazyComponent(() => import('./InvitationCard.vue'))

const props = defineProps({
  // Mounted for its reading panel alone (see TraditionalInboxView's readerOnly).
  readerOnly: { type: Boolean, default: false },
  // The folder the email is open in (the view's ?filter), or null.
  activeFilter: { type: String, default: null },
  // The New senders decision in flight for the open email, and for the list's
  // selection: either one disables the reader's Accept and Block.
  decidingOpenSender: { type: String, default: null },
  decidingSenders: { type: String, default: null },
})

// archive (Done), toggle-spam, snooze (a schedule choice) and decide-sender
// ('accept' or 'block') take the open email out of the list.
const emit = defineEmits(['archive', 'toggle-spam', 'snooze', 'decide-sender'])

const store = useInboxStore()
const senders = useSendersStore()
const route = useRoute()
const { showsRemoteImages, threadMessageShowsImages, emailHasAiSummary } = useEmailDisplay()

const openEmail = computed(() => store.openEmail)
const threadMuteBody = computed(() => store.messageBodies.get(store.openEmailId))
const threadMutePending = computed(() => store.mutingThreadIds.has(threadMuteBody.value?.threadId))

// The open email is what 'b' pins to the bucket, with the folder it is open
// in so the bucket's row can load that folder and find it again.
const openEmailItem = computed(() =>
  emailBucketItem(openEmail.value, {
    folder: props.activeFilter ?? '',
    label: props.activeFilter === 'label' ? String(route.query.label ?? '') : '',
  }),
)
useBucketCandidate(() => openEmailItem.value)

// The reader no longer renders sender controls, but still needs the sender
// decision so accepted mail can reveal remote images.
watch(
  [() => openEmail.value?.address, () => senders.ownerSub],
  ([address]) => {
    if (address) void senders.lookup(address)
  },
  { immediate: true },
)

const {
  openEmailCalendarSuggestionLabel,
  openEmailInvitation,
  showCalendarSuggestion,
  invitationSending,
  invitationError,
  respondToOpenInvitation,
  goToInvitationEvent,
  suggestionDayChecking,
  openEmailCalendarEvent,
  addOpenEmailToCalendar,
  goToOpenEmailCalendarEvent,
} = useCalendarSuggestion()

// Sanitized-and-sandboxed HTML rendering is driven by the on-demand body
// fetch; null until it lands (reader shows body_text meanwhile) or when the
// message has no HTML body (permanent text fallback).
const openEmailHtml = computed(() => store.openEmailHtml)
// The open email's conversation, latest first: the open message is the
// always-expanded anchor and every other message is a collapsed card that
// expands in place to its full body (ThreadMessage.vue). Until the body fetch
// lands, or when the message is alone in its thread, only the open card
// renders. Expanded state resets per open so a previous conversation's
// never leaks.
const conversation = computed(() => store.openEmailConversation)
const expandedThreadIds = ref(new Set())
watch(
  () => store.openEmailId,
  () => {
    expandedThreadIds.value = new Set()
  },
)
// New messages open expanded, up to a handful: each loads its full body.
const MAX_CHANGES_EXPANDED = 5
const { changedMessages, changesOnly } = useThreadChanges({
  onOpen(changed) {
    const ids = changed.map((message) => message.id).filter((id) => id !== store.openEmailId)
    expandedThreadIds.value = new Set(ids.slice(0, MAX_CHANGES_EXPANDED))
  },
})
// The changes plus the open message, which always shows.
const changedItems = computed(() =>
  conversation.value.filter(
    (message) => message.id === store.openEmailId || changedMessages.value.includes(message),
  ),
)
const hasUnchangedMessages = computed(
  () => changedMessages.value.length > 0 && changedItems.value.length < conversation.value.length,
)
const conversationItems = computed(() => {
  if (!conversation.value.length) return [{ id: store.openEmailId }]
  return hasUnchangedMessages.value && changesOnly.value ? changedItems.value : conversation.value
})
const threadCountLabel = computed(() => {
  const changed = changedMessages.value.length
  if (!changed) return `${conversation.value.length} messages`
  return `${changed} new ${changed === 1 ? 'message' : 'messages'} since you last read this`
})
const collapsibleThreadIds = computed(() =>
  conversationItems.value.map((message) => message.id).filter((id) => id !== store.openEmailId),
)
const allThreadExpanded = computed(
  () =>
    collapsibleThreadIds.value.length > 0 &&
    collapsibleThreadIds.value.every((id) => expandedThreadIds.value.has(id)),
)
function toggleThreadMessage(id) {
  const next = new Set(expandedThreadIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expandedThreadIds.value = next
}
function toggleAllThreadMessages() {
  expandedThreadIds.value = allThreadExpanded.value
    ? new Set()
    : new Set(collapsibleThreadIds.value)
}

// The open email's attachments. Private Blob URLs stay server-side; legacy
// metadata-only rows remain inert while stored attachments become buttons.
const openEmailAttachments = computed(() => store.openEmailAttachments)

const {
  openEmailUnsubscribe,
  isUnsubscribed,
  isUnsubscribing,
  hasUnsubscribeFailed,
  unsubscribeMenuLabel,
  unsubscribeOpenEmail,
  unsubscribeFromContent,
  setContentUnsubscribe,
} = useOpenEmailUnsubscribe()
const openEmailSummary = computed(() => store.openEmailSummary)
const isSummarizing = computed(() => store.isOpenSummaryLoading)

const readerScheduleOpen = ref(false)
const readerFollowUpOpen = ref(false)
const readerTagOpen = ref(false)
const readerCategoryOpen = ref(false)
// The reader's overflow ("More") menu. Its "Remind me", "Add label" and "Set
// category" items hand off to the follow-up, label and category menus, which
// open in its place.
const readerMoreOpen = ref(false)

function openReaderCategoryMenu() {
  readerMoreOpen.value = false
  readerTagOpen.value = false
  readerCategoryOpen.value = true
}

function toggleReaderMoreMenu() {
  readerTagOpen.value = false
  readerCategoryOpen.value = false
  readerFollowUpOpen.value = false
  readerMoreOpen.value = !readerMoreOpen.value
}

function openReaderTagMenu() {
  readerMoreOpen.value = false
  readerCategoryOpen.value = false
  readerTagOpen.value = true
}

function openReaderFollowUpMenu() {
  readerMoreOpen.value = false
  readerFollowUpOpen.value = true
}
// Depends on the menus' open flags so the presets recompute from the current
// clock each time a menu opens — with no reactive deps this cached its
// "Later today"/"Tomorrow" dates once at mount for the whole session.
const scheduleOptions = computed(() =>
  readerScheduleOpen.value || readerFollowUpOpen.value ? scheduleChoices() : [],
)

// Reader tag menu: whether a palette label is already on the open email (matched
// by name, since the email's labels carry name/color/kind but not id).
function isLabelApplied(label) {
  return openEmail.value?.labels?.some((l) => l.name === label.name) ?? false
}

function toggleTag(label) {
  store.toggleMessageLabel(openEmail.value, label)
}

function chooseOpenCategory(category) {
  readerCategoryOpen.value = false
  store.setMessageCategory(openEmail.value, category)
}

const openEmailRecipientAddresses = computed(() =>
  (openEmail.value?.recipients?.to ?? [])
    .map((recipient) => recipient.address)
    .filter(Boolean)
    .join(', '),
)

// Snoozing moves the reader on to the next email (the view's 'snooze').
function snoozeOpenEmail(choice) {
  readerScheduleOpen.value = false
  emit('snooze', choice)
}

const { isReplyOpen, canReplyAll, openReply, replyUnanswered, replyFollowUpOpen } = useReplyDraft({
  forward: forwardOpenEmail,
  snooze: snoozeOpenEmail,
})

function replyToOpenEmail() {
  openReply(false)
}

function replyAllToOpenEmail() {
  openReply(true)
}

// Puts the open email away as a tab in the window dock, to come back to
// while reading or writing something else.
function minimizeReader() {
  if (!openEmailItem.value) return
  const tab = emailDockTab(openEmailItem.value)
  const existing = store.dockTabs.find((entry) => entry.key === tab.key)
  if (store.linkedEmail) {
    tab.item.meta.linked = true
    tab.linkedEmail = openEmail.value
  }
  if (existing) Object.assign(existing, tab)
  else store.dockTabs.push(tab)
  store.closeReader()
}

// Menus close and the body is fetched whenever the open email changes,
// including changes made from outside this view (e.g. the command palette).
watch(
  () => store.openEmailId,
  (id) => {
    smartOpen.value = false
    readerScheduleOpen.value = false
    readerFollowUpOpen.value = false
    readerTagOpen.value = false
    readerMoreOpen.value = false
    // Fetch the full body on demand (cached) for any open path, including
    // the command palette.
    if (id) {
      store.fetchMessageBody(id).then(() => {
        if (store.openEmailId === id) store.ensureThreadSummary(store.openEmail)
      })
      store.loadDrafts({ silent: true })
    }
  },
)

// Offered while classification put the open email in Important: a high
// priority or a category named Important (mail due now is Important because
// of its date, which "Not important" cannot change).
const canMarkNotImportant = computed(() => {
  const email = openEmail.value
  if (!email || email.isSent) return false
  return Boolean(email.isPriority) || store.importantCategoryIds.has(email.category?.id)
})

function markOpenEmailNotImportant() {
  readerMoreOpen.value = false
  if (openEmail.value) store.markNotImportant(openEmail.value)
}

function starOpenEmail() {
  if (!openEmail.value) return
  store.toggleStar(openEmail.value)
}

async function setOpenEmailFollowUp(choice) {
  if (!openEmail.value) return
  readerFollowUpOpen.value = false
  try {
    await store.setMessageFollowUp(openEmail.value, choice.date.toISOString())
    store.notify(`Reminder set for ${choice.label}.`)
  } catch (error) {
    console.error('Failed to set follow-up reminder:', error)
    store.notify('Failed to set reminder. The thread may already have a reply.', 'error')
  }
}

async function clearOpenEmailFollowUp() {
  if (!openEmail.value) return
  readerFollowUpOpen.value = false
  try {
    await store.setMessageFollowUp(openEmail.value, null)
    store.notify('Reminder cleared.')
  } catch (error) {
    console.error('Failed to clear follow-up reminder:', error)
    store.notify('Failed to clear reminder.', 'error')
  }
}

// Opens ChatGPT in a new tab with the open email prefilled. Built from the
// body the reader already holds (no await) so the browser treats the new tab
// as a direct result of the click and does not block it as a popup. The
// buttons stay disabled until that body has resolved, so the list preview is
// never sent in place of the full message.
const askChatGptTitle = computed(() =>
  store.isOpenBodyResolved ? 'Ask ChatGPT' : 'Ask ChatGPT (loading the email)',
)

function askChatGptAboutOpenEmail() {
  const email = openEmail.value
  if (!email || !store.isOpenBodyResolved) return
  const prompt = buildChatGptPrompt({
    ...email,
    text: store.openEmailText,
    html: openEmailHtml.value,
  })
  window.open(chatGptUrl(prompt), '_blank', 'noopener')
}

async function forwardOpenEmail() {
  const email = openEmail.value
  if (!email) return
  const body = await store.fetchMessageBody(email.id)
  if (openEmail.value?.id !== email.id) return
  if (!body) {
    store.notify('Could not load the original email to forward.', 'error')
    return
  }
  const draft = buildForwardDraft({
    ...email,
    text: body.text ?? '',
    html: body.html ?? null,
  })

  // A message already being written stays as a tab in the window dock.
  store.setComposerAside()
  store.composerTo = ''
  store.composerSubject = forwardSubject(email.subject)
  store.composerHtml = draft.html
  store.composerTextArea = draft.text
  store.composerAttachments = (body.attachments ?? []).filter(
    (attachment) => attachment.downloadable,
  )
  store.openComposer()
}

// One array for "nothing", so the body is not told again at every render.
const NO_HIGHLIGHTS = []
// The open email's body sits inside the conversation's v-for, so the ref
// arrives as a list of one.
const openBodyRef = ref(null)
function showUnansweredQuestion(index) {
  ;[openBodyRef.value].flat()[0]?.showHighlight(index)
}

// A click outside a menu closes it. Resolved from the event's composed path,
// captured at dispatch: a menu item that closes its own menu is detached by
// the time this document listener runs, so target.closest() would no longer
// find its wrapper. (The view's own listener closes the reader itself.)
function onDocumentClick(e) {
  const path = e.composedPath()
  const within = (className) => path.some((node) => node?.classList?.contains(className))
  const inScheduleWrap = within('ni-schedule-wrap')
  // The reader's follow-up, label and category menus open from the More
  // menu, so they sit inside its wrapper.
  const inMoreWrap = within('ni-more-wrap')
  if (!inScheduleWrap) {
    readerScheduleOpen.value = false
    replyFollowUpOpen.value = false
  }
  if (!inScheduleWrap && !inMoreWrap) readerFollowUpOpen.value = false
  if (!inMoreWrap) {
    readerCategoryOpen.value = false
    readerTagOpen.value = false
    readerMoreOpen.value = false
  }
}

let cancelReplyPrefetch = () => {}
onMounted(() => {
  document.addEventListener('click', onDocumentClick)
  cancelReplyPrefetch = scheduleIdleTask(prefetchReplyComposer)
})
onUnmounted(() => {
  cancelReplyPrefetch()
  document.removeEventListener('click', onDocumentClick)
})
</script>

<template>
  <!-- Reading panel. Reader-only, the view is first mounted by the email
       being opened, so the panel slides in on that mount as well. -->
  <Transition name="ni-slide" :appear="readerOnly">
    <div class="ni-reader" v-if="openEmail">
      <div class="ni-reader-topbar">
        <div class="ni-reader-nav">
          <button
            class="ni-reader-btn"
            title="Minimise to a tab"
            aria-label="Minimise to a tab"
            @click="minimizeReader"
          >
            <span class="material-symbols-outlined">horizontal_rule</span>
          </button>
        </div>
        <div class="ni-reader-nav">
          <!-- Mail waiting in New senders: decide its sender without
               going back to the list. -->
          <template v-if="openEmail.screeningStatus === 'held'">
            <button
              type="button"
              class="ni-reader-pill ni-reader-pill--primary"
              title="Accept sender"
              :disabled="Boolean(decidingOpenSender || decidingSenders)"
              :aria-busy="decidingOpenSender === 'accept'"
              @click="emit('decide-sender', 'accept')"
            >
              <span
                v-if="decidingOpenSender === 'accept'"
                class="ni-bulk-spinner"
                aria-hidden="true"
              ></span>
              <span v-else class="material-symbols-outlined" aria-hidden="true">how_to_reg</span>
              <span>{{ decidingOpenSender === 'accept' ? 'Accepting…' : 'Accept' }}</span>
            </button>
            <button
              type="button"
              class="ni-reader-pill ni-reader-pill--danger"
              title="Block sender"
              :disabled="Boolean(decidingOpenSender || decidingSenders)"
              :aria-busy="decidingOpenSender === 'block'"
              @click="emit('decide-sender', 'block')"
            >
              <span
                v-if="decidingOpenSender === 'block'"
                class="ni-bulk-spinner"
                aria-hidden="true"
              ></span>
              <span v-else class="material-symbols-outlined" aria-hidden="true">block</span>
              <span>{{ decidingOpenSender === 'block' ? 'Blocking…' : 'Block' }}</span>
            </button>
            <span class="ni-reader-divider" role="separator" aria-orientation="vertical"></span>
          </template>
          <button
            v-if="activeFilter !== 'done'"
            class="ni-reader-btn"
            title="Done"
            aria-label="Done"
            @click="emit('archive')"
          >
            <span class="material-symbols-outlined">check_box</span>
          </button>
          <div v-if="!openEmail.isSent && activeFilter !== 'done'" class="ni-schedule-wrap">
            <button
              class="ni-reader-btn"
              title="Snooze"
              aria-label="Snooze"
              aria-haspopup="menu"
              :aria-expanded="readerScheduleOpen"
              @click="readerScheduleOpen = !readerScheduleOpen"
            >
              <span class="material-symbols-outlined">schedule</span>
            </button>
            <ScheduleMenu
              v-if="readerScheduleOpen"
              :choices="scheduleOptions"
              @select="snoozeOpenEmail"
              :clear-label="activeFilter === 'snoozed' ? 'Unsnooze' : ''"
              @clear="snoozeOpenEmail({ clear: true })"
            >
              <button
                v-if="
                  !openEmail.isSpam &&
                  !openEmail.isArchived &&
                  !['held', 'blocked'].includes(openEmail.screeningStatus)
                "
                type="button"
                role="menuitem"
                aria-haspopup="dialog"
                @click="
                  readerScheduleOpen = false;
                  smartOpen = true
                "
              >
                <span>Smart Snooze</span>
                <span class="material-symbols-outlined" aria-hidden="true">bolt</span>
              </button>
            </ScheduleMenu>
            <SmartSnoozeDialog
              v-if="smartOpen"
              :key="openEmail.id"
              :email="openEmail"
              @close="smartOpen = false"
              @select="snoozeOpenEmail"
            />
          </div>
          <button
            class="ni-reader-btn"
            :class="{ starred: openEmail.starred }"
            :title="openEmail.starred ? 'Unstar' : 'Star'"
            :aria-label="openEmail.starred ? 'Unstar' : 'Star'"
            :aria-pressed="openEmail.starred"
            @click="starOpenEmail"
          >
            <span class="material-symbols-outlined">{{
              openEmail.starred ? 'star' : 'star_border'
            }}</span>
          </button>
          <span class="ni-reader-divider" role="separator" aria-orientation="vertical"></span>
          <!-- Overflow: everything that is not a daily triage action lives
               here, with a label so nothing depends on guessing an icon. -->
          <div class="ni-more-wrap">
            <button
              class="ni-reader-btn"
              title="More"
              aria-label="More actions"
              aria-haspopup="menu"
              :aria-expanded="readerMoreOpen"
              @click="toggleReaderMoreMenu"
            >
              <span class="material-symbols-outlined">more_horiz</span>
            </button>
            <div v-if="readerMoreOpen" class="ni-more-menu" role="menu">
              <button
                v-if="openEmail.isSent"
                type="button"
                role="menuitem"
                class="ni-more-item"
                :class="{ active: openEmail.followUpAt }"
                :title="
                  openEmail.followUpAt
                    ? `Follow-up reminder: ${FOLLOW_UP_FMT.format(new Date(openEmail.followUpAt))}`
                    : 'Remind me if no reply'
                "
                aria-haspopup="menu"
                @click="openReaderFollowUpMenu"
              >
                <span class="material-symbols-outlined" aria-hidden="true">{{
                  openEmail.followUpAt ? 'notifications_active' : 'notifications'
                }}</span>
                <span class="ni-more-label">Remind me</span>
                <span v-if="openEmail.followUpAt" class="ni-more-detail">{{
                  FOLLOW_UP_FMT.format(new Date(openEmail.followUpAt))
                }}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                class="ni-more-item"
                title="Tag"
                aria-haspopup="menu"
                @click="openReaderTagMenu"
              >
                <span class="material-symbols-outlined" aria-hidden="true">sell</span>
                <span class="ni-more-label">Add label</span>
              </button>
              <button
                type="button"
                role="menuitem"
                class="ni-more-item"
                title="Category"
                aria-label="Set category"
                aria-haspopup="menu"
                @click="openReaderCategoryMenu"
              >
                <span class="material-symbols-outlined" aria-hidden="true">folder</span>
                <span class="ni-more-label">Set category</span>
              </button>
              <button
                type="button"
                role="menuitemcheckbox"
                class="ni-more-item"
                :title="threadMuteBody?.threadMuted ? 'Unmute thread' : 'Mute thread'"
                :aria-label="threadMuteBody?.threadMuted ? 'Unmute thread' : 'Mute thread'"
                :aria-checked="Boolean(threadMuteBody?.threadMuted)"
                :disabled="!threadMuteBody?.threadId || threadMutePending"
                :aria-busy="threadMutePending"
                @click="store.setThreadMuted(openEmail.id, !threadMuteBody.threadMuted)"
              >
                <span class="material-symbols-outlined" aria-hidden="true">{{
                  threadMuteBody?.threadMuted ? 'notifications' : 'notifications_off'
                }}</span>
                <span class="ni-more-label">{{
                  threadMuteBody?.threadMuted ? 'Unmute thread' : 'Mute thread'
                }}</span>
              </button>
              <button
                v-if="canMarkNotImportant"
                type="button"
                role="menuitem"
                class="ni-more-item"
                title="Not important: future mail from this sender won't be marked important"
                @click="markOpenEmailNotImportant"
              >
                <span class="material-symbols-outlined" aria-hidden="true">low_priority</span>
                <span class="ni-more-label">Not important</span>
              </button>
              <button
                v-if="!openEmail.isSent"
                type="button"
                role="menuitemcheckbox"
                class="ni-more-item"
                :title="openEmail.isSpam ? 'Not spam' : 'Report spam'"
                :aria-label="openEmail.isSpam ? 'Not spam' : 'Report spam'"
                :aria-checked="Boolean(openEmail.isSpam)"
                @click="emit('toggle-spam')"
              >
                <span class="material-symbols-outlined" aria-hidden="true">{{
                  openEmail.isSpam ? 'report_off' : 'report'
                }}</span>
                <span class="ni-more-label">{{
                  openEmail.isSpam ? 'Not spam' : 'Report spam'
                }}</span>
              </button>
              <template v-if="openEmailUnsubscribe">
                <div class="ni-more-sep" role="separator"></div>
                <a
                  v-if="openEmailUnsubscribe.source === 'content'"
                  role="menuitem"
                  class="ni-more-item"
                  title="Unsubscribe"
                  :href="openEmailUnsubscribe.href"
                  target="_blank"
                  rel="noopener noreferrer"
                  @click="unsubscribeFromContent"
                >
                  <span class="material-symbols-outlined" aria-hidden="true">mail</span>
                  <span class="ni-more-label">Unsubscribe from sender</span>
                </a>
                <button
                  v-else
                  type="button"
                  role="menuitem"
                  class="ni-more-item"
                  :class="{ failed: hasUnsubscribeFailed }"
                  title="Unsubscribe"
                  :disabled="isUnsubscribing || isUnsubscribed || hasUnsubscribeFailed"
                  @click="unsubscribeOpenEmail"
                >
                  <span v-if="isUnsubscribing" class="ni-unsub-spinner" aria-hidden="true"></span>
                  <span v-else class="material-symbols-outlined" aria-hidden="true">mail</span>
                  <span class="ni-more-label">{{ unsubscribeMenuLabel }}</span>
                </button>
              </template>
            </div>
            <ScheduleMenu
              v-if="readerFollowUpOpen"
              :choices="scheduleOptions"
              submit-label="Remind me"
              custom-label="Custom follow-up time"
              :clear-label="openEmail.followUpAt ? 'Clear reminder' : ''"
              @select="setOpenEmailFollowUp"
              @clear="clearOpenEmailFollowUp"
            />
            <div v-if="readerCategoryOpen" class="ni-tag-menu" role="menu">
              <button
                role="menuitemradio"
                :aria-checked="!openEmail.category"
                class="ni-tag-item"
                :class="{ applied: !openEmail.category }"
                @click="chooseOpenCategory(null)"
              >
                <span class="material-symbols-outlined ni-menu-leading-icon">close</span>
                <span class="ni-tag-name">No category</span>
                <span
                  v-if="!openEmail.category"
                  class="material-symbols-outlined ni-tag-check"
                  aria-hidden="true"
                  >check</span
                >
              </button>
              <button
                v-for="category in store.allCategories"
                :key="category.id"
                role="menuitemradio"
                :aria-checked="openEmail.category?.id === category.id"
                class="ni-tag-item"
                :class="{ applied: openEmail.category?.id === category.id }"
                @click="chooseOpenCategory(category)"
              >
                <span class="ni-tag-dot" :style="{ backgroundColor: category.color }"></span>
                <span class="ni-tag-name">{{ category.name }}</span>
                <span
                  v-if="openEmail.category?.id === category.id"
                  class="material-symbols-outlined ni-tag-check"
                  aria-hidden="true"
                  >check</span
                >
              </button>
              <p v-if="!store.allCategories.length" class="ni-tag-empty">
                No categories yet. Create them in Settings → Categories.
              </p>
            </div>
            <div v-if="readerTagOpen" class="ni-tag-menu" role="menu">
              <button
                v-for="label in store.allLabels"
                :key="label.id"
                role="menuitemcheckbox"
                :aria-checked="isLabelApplied(label)"
                class="ni-tag-item"
                :class="{ applied: isLabelApplied(label) }"
                @click="toggleTag(label)"
              >
                <span class="ni-tag-dot" :style="{ backgroundColor: label.color }"></span>
                <span class="ni-tag-name">{{ label.name }}</span>
                <span
                  v-if="isLabelApplied(label)"
                  class="material-symbols-outlined ni-tag-check"
                  aria-hidden="true"
                  >check</span
                >
              </button>
              <p v-if="!store.allLabels.length" class="ni-tag-empty">
                No labels yet. Create them in Settings → Labels.
              </p>
            </div>
          </div>
        </div>
      </div>

      <h2 class="ni-reader-subject">
        <span
          v-if="emailHasAiSummary(openEmail)"
          class="material-symbols-outlined ni-ai-generated-icon"
          aria-hidden="true"
          >auto_awesome</span
        >
        <span class="ni-reader-subject-text">{{ openEmail.subject }}</span>
      </h2>

      <div
        v-if="isSummarizing || openEmailSummary"
        class="ni-thread-summary"
        role="status"
        aria-live="polite"
        :title="openEmailSummary || 'Summarizing thread'"
      >
        <span v-if="isSummarizing" class="ni-summary-spinner" aria-hidden="true"></span>
        <span v-else class="material-symbols-outlined" aria-hidden="true">auto_awesome</span>
        <span class="ni-thread-summary-text">{{ openEmailSummary || 'Summarizing thread…' }}</span>
      </div>

      <div class="ni-reader-labels" v-if="openEmail.labels?.length">
        <span
          v-for="label in openEmail.labels"
          :key="label.name"
          class="ni-label-pill"
          :style="{ color: label.color, backgroundColor: label.color + '1f' }"
        >
          {{ label.name }}
        </span>
      </div>

      <ExpiryNotice :message-id="openEmail.id" :starred="Boolean(openEmail.starred)" />

      <InvitationCard
        v-if="openEmailInvitation"
        :payload="openEmailInvitation"
        :sending="invitationSending"
        :error="invitationError"
        @respond="respondToOpenInvitation"
        @open-event="goToInvitationEvent"
      />

      <section
        v-if="showCalendarSuggestion"
        class="ni-calendar-suggestion"
        :class="{ 'ni-calendar-suggestion-added': openEmailCalendarEvent }"
        aria-label="Calendar suggestion"
      >
        <span class="material-symbols-outlined ni-calendar-suggestion-icon" aria-hidden="true">
          event_available
        </span>
        <div class="ni-calendar-suggestion-copy">
          <strong>{{
            openEmailCalendarEvent ? 'Already on your calendar' : 'Event detected'
          }}</strong>
          <span>{{ openEmailCalendarSuggestionLabel }}</span>
        </div>
        <button
          v-if="openEmailCalendarEvent"
          type="button"
          class="ni-calendar-suggestion-action"
          @click="goToOpenEmailCalendarEvent"
        >
          Go to event
        </button>
        <button
          v-else
          type="button"
          class="ni-calendar-suggestion-action"
          :disabled="suggestionDayChecking"
          @click="addOpenEmailToCalendar"
        >
          Add to calendar
        </button>
      </section>

      <!-- The open email's files sit above the conversation, under the
           invitation box, so they are found without scrolling its body. -->
      <MessageAttachments :attachments="openEmailAttachments" />

      <DocumentMentions type="email" :id="openEmail.id" />

      <PrivateNotes :key="openEmail.id" :message-id="openEmail.id" :messages="conversation" />

      <ReplyComposer @show-question="showUnansweredQuestion" />

      <div v-if="conversation.length" class="ni-thread-toolbar">
        <span>{{ threadCountLabel }}</span>
        <div class="ni-thread-toolbar-actions">
          <button
            v-if="hasUnchangedMessages"
            type="button"
            class="ni-thread-changes-toggle"
            @click="changesOnly = !changesOnly"
          >
            {{ changesOnly ? `Show all ${conversation.length} messages` : 'Show only changes' }}
          </button>
          <button
            v-if="collapsibleThreadIds.length"
            type="button"
            class="ni-thread-toggle-all"
            @click="toggleAllThreadMessages"
          >
            {{ allThreadExpanded ? 'Collapse all' : 'Expand all' }}
          </button>
        </div>
      </div>

      <div class="ni-conversation" aria-label="Conversation">
        <template v-for="message in conversationItems" :key="message.id">
          <div v-if="message.id === openEmail.id" class="ni-email-card">
            <div class="ni-email-card-header">
              <div class="ni-email-meta">
                <div>
                  <span class="ni-email-sender">{{ openEmail.sender }}</span>
                  <ContactAddress
                    class="ni-email-address"
                    :address="openEmail.address"
                    :name="openEmail.sender"
                  />
                </div>
                <div class="ni-email-to" :title="openEmailRecipientAddresses">
                  <template v-if="openEmail.isSent && openEmail.recipients?.to?.[0]">
                    <span>To&nbsp;</span>
                    <ContactAddress
                      :address="openEmail.recipients.to[0].address"
                      :name="openEmail.recipients.to[0].name || ''"
                    />
                    <span v-if="openEmail.recipients.to.length > 1">
                      &nbsp;+{{ openEmail.recipients.to.length - 1 }}
                    </span>
                  </template>
                  <template v-else>To me</template>
                  <span class="material-symbols-outlined">unfold_more</span>
                </div>
              </div>
              <div class="ni-email-header-right">
                <button
                  class="ni-reader-btn"
                  title="Reply"
                  aria-label="Reply"
                  @click="replyToOpenEmail"
                >
                  <span class="material-symbols-outlined">reply</span>
                </button>
                <button
                  v-if="canReplyAll"
                  class="ni-reader-btn"
                  title="Reply all"
                  aria-label="Reply all"
                  @click="replyAllToOpenEmail"
                >
                  <span class="material-symbols-outlined">reply_all</span>
                </button>
                <button
                  class="ni-reader-btn"
                  title="Forward"
                  aria-label="Forward"
                  @click="forwardOpenEmail"
                >
                  <span class="material-symbols-outlined">forward</span>
                </button>
                <button
                  class="ni-reader-btn"
                  :title="askChatGptTitle"
                  aria-label="Ask ChatGPT"
                  :disabled="!store.isOpenBodyResolved"
                  @click="askChatGptAboutOpenEmail"
                >
                  <span class="material-symbols-outlined">smart_toy</span>
                </button>
                <span class="ni-email-time">{{ openEmail.date }}</span>
                <span
                  v-if="openEmail.isSent"
                  class="ni-read-status ni-read-status-reader"
                  :class="{ opened: openEmail.readAt }"
                  :title="readReceiptTitle(openEmail)"
                >
                  <span class="material-symbols-outlined" aria-hidden="true">{{
                    openEmail.readAt ? 'done_all' : 'check'
                  }}</span>
                  {{ openEmail.readAt ? readReceiptTitle(openEmail) : 'Not opened' }}
                </span>
              </div>
            </div>
            <EmailBody
              ref="openBodyRef"
              :key="openEmail.id"
              :highlights="isReplyOpen ? replyUnanswered : NO_HIGHLIGHTS"
              :html="openEmailHtml"
              :text="store.openEmailText"
              :sender="openEmail.sender"
              :from-address="openEmail.isSent ? null : openEmail.address || ''"
              :has-html-body="openEmail.hasHtml"
              :loading="store.isOpenBodyLoading"
              :body-resolved="store.isOpenBodyResolved"
              :show-images="showsRemoteImages(openEmail)"
              @keydown="forwardEmailKeydown"
              @unsubscribe-link="setContentUnsubscribe"
            />
          </div>
          <ThreadMessage
            v-else
            :message="message"
            :expanded="expandedThreadIds.has(message.id)"
            :show-images="threadMessageShowsImages(message)"
            @toggle="toggleThreadMessage(message.id)"
            @keydown="forwardEmailKeydown"
          />
        </template>
      </div>

      <div class="ni-reader-footer">
        <button class="ni-pill-btn" @click="replyToOpenEmail">
          <span class="material-symbols-outlined">reply</span>
          <span>Reply</span>
        </button>
        <button class="ni-pill-btn" @click="forwardOpenEmail">
          <span class="material-symbols-outlined">forward</span>
          <span>Forward</span>
        </button>
        <button
          class="ni-pill-btn"
          :title="askChatGptTitle"
          :disabled="!store.isOpenBodyResolved"
          @click="askChatGptAboutOpenEmail"
        >
          <span class="material-symbols-outlined">smart_toy</span>
          <span>Ask ChatGPT</span>
        </button>
      </div>
    </div>
  </Transition>
</template>
