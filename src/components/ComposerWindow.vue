<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'

import { loadSendChecks, threadPeople, useSendChecks } from '../composables/useSendChecks'
import {
  forgetResume,
  offerReload,
  readResume,
  rememberResume,
  warmSending,
} from '../features/mail/appUpdated'
import { APP_UPDATED } from '../lib/staleChunkReload'
import { useInboxStore } from '../stores/inbox'
import { useToastStore } from '../stores/toasts'
import { formatFileSize } from '../features/mail/attachments'
import { isOnline } from '../lib/connectivity'
import { filterContacts } from '../features/mail/contactSuggest'
import { convertEmojiToEmoticons } from '../features/mail/emoticons'
import {
  appendRecipient,
  completedRecipients,
  currentRecipientToken,
  messageRecipientsValid,
} from '../features/mail/recipients'
import {
  snippetRecipientValues,
  unresolvedSnippetFields,
  unresolvedSnippetWarning,
} from '../features/mail/snippetVariables'
import { scheduleChoices } from '../utils/schedule'
import AttachMenu from './AttachMenu.vue'
import ComposerCopies from './ComposerCopies.vue'
import ComposerEditor from './ComposerEditor.vue'
import ScheduleMenu from './ScheduleMenu.vue'
import SendCheckWarnings from './SendCheckWarnings.vue'
import ShareAvailability from './ShareAvailability.vue'

// The signed-in address, so a copy to oneself is not taken for a stranger.
const props = defineProps({ self: { type: String, default: '' } })

const store = useInboxStore()
const toasts = useToastStore()

const composerSubject = computed({
  get: () => store.composerSubject,
  set: (value) => {
    store.composerSubject = convertEmojiToEmoticons(value)
  },
})

const contactSuggestOpen = ref(false)
const contactHighlight = ref(-1)
const contactSuggestions = computed(() => {
  if (!contactSuggestOpen.value) return []
  const already = new Set(completedRecipients(store.composerTo).map((a) => a.toLowerCase()))
  const pool = store.contacts.filter((contact) => !already.has(contact.address.toLowerCase()))
  return filterContacts(pool, currentRecipientToken(store.composerTo))
})

const composerRecipientsValid = computed(() =>
  messageRecipientsValid(store.composerTo, store.composerCc, store.composerBcc),
)
const recipientValues = computed(() => snippetRecipientValues(store.composerTo, store.contacts))
const unresolvedFields = computed(() =>
  unresolvedSnippetFields(store.composerHtml, store.composerTextArea),
)
// An upload still in flight has no attachment id yet, so sending now would
// quietly drop the file the user is watching upload. Offline, sending is
// not queued: mail going out later without anyone watching needs its own
// design, so the button waits for the connection instead.
const isSendDisabled = computed(
  () =>
    !isOnline.value ||
    store.isSendingEmail ||
    isChecking.value ||
    store.composerSnippetPreviewOpen ||
    store.composerAvailabilityPreviewOpen ||
    store.pendingAttachmentUploads > 0 ||
    !composerRecipientsValid.value ||
    !store.composerTextArea.trim(),
)

// The footer is one row: the send actions and their neighbours, or — once
// the AI icon at its right edge is pressed — the Cookie AI prompt alone at
// full width. The two never share the row, so neither is squeezed.
const aiPromptOpen = ref(false)
const aiPromptRef = ref(null)

async function openAiPrompt() {
  aiPromptOpen.value = true
  await nextTick()
  aiPromptRef.value?.focus()
}

function closeAiPrompt() {
  aiPromptOpen.value = false
}

// The editor's own Generate control opens the AI panel with the draft as
// the instruction; the prompt comes up with it so that instruction can be
// read and changed. Immediate, because the panel can already be open when
// this lazily-loaded window first mounts (a reply drafted from the inbox).
// A closed composer starts its next message on the plain footer, and so
// does one the window dock swaps in: the tab key changes then, which the
// active flag alone does not show.
watch(
  () => store.isAiDraftActive,
  (active) => {
    if (active) openAiPrompt()
  },
  { immediate: true },
)
watch(
  () => [store.isComposerActive, store.composerTabKey],
  ([active]) => {
    if (!active || !store.isAiDraftActive) closeAiPrompt()
  },
)

const scheduleSendOpen = ref(false)
const scheduleSendOptions = computed(() => (scheduleSendOpen.value ? scheduleChoices() : []))
const scheduledRetryAt = computed(() => store.composerSendIdentity?.outgoing?.sendAt)
const scheduledRetryLabel = computed(() =>
  scheduledRetryAt.value ? new Date(scheduledRetryAt.value).toLocaleString() : '',
)
const FOLLOW_UP_FMT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})

const followUpOpen = ref(false)
const followUpOptions = computed(() => (followUpOpen.value ? scheduleChoices() : []))
const followUpLabel = computed(() => {
  if (!store.composerFollowUpAt) return 'Remind me'
  const date = new Date(store.composerFollowUpAt)
  return Number.isNaN(date.getTime()) ? 'Remind me' : FOLLOW_UP_FMT.format(date)
})

function toggleScheduleSend() {
  scheduleSendOpen.value = !scheduleSendOpen.value
  if (scheduleSendOpen.value) followUpOpen.value = false
}

function toggleFollowUp() {
  followUpOpen.value = !followUpOpen.value
  if (followUpOpen.value) scheduleSendOpen.value = false
}

function selectScheduleSend(choice) {
  scheduleSendOpen.value = false
  if (
    store.composerFollowUpAt &&
    Date.parse(store.composerFollowUpAt) < choice.date.getTime() + 60_000
  ) {
    toasts.notify('Choose a reminder at least one minute after the scheduled send.', 'error')
    return
  }
  const sendAt = choice.date.toISOString()
  checkThenSend(() => store.sendEmailLater(sendAt, choice.label), { sendAt })
}

const {
  warnings: sendWarnings,
  isChecking,
  isScheduled: isScheduleHeld,
  checkThenSend,
  sendAnyway,
  keepEditing,
} = useSendChecks(
  () => {
    // Empty when the message being answered is not loaded.
    const thread = threadPeople(store.emailById(store.composerReplyToMessageId))
    return {
      to: store.composerTo,
      cc: store.composerCc,
      bcc: store.composerBcc,
      subject: store.composerSubject,
      html: store.composerHtml,
      text: store.composerTextArea,
      attachments: store.composerAttachments,
      contacts: [...thread, ...store.contacts],
      signatureHtml: store.signatureHtml,
      self: props.self,
      isReply: Boolean(store.composerReplyToMessageId),
      replyToMessageId: store.composerReplyToMessageId,
      participants: thread.map((person) => person.address),
    }
  },
  () => `${store.composerSessionId}:${store.composerTabKey}:${store.isComposerActive}`,
  {
    onAbandoned: () =>
      toasts.notify('Message not sent: it was closed before it was checked.', 'error'),
  },
)

function onSend() {
  // Retrying a schedule confirms the message already handed over, which has
  // to stay as it was, so there is nothing left to put right.
  if (scheduledRetryAt.value) return store.sendEmail()
  return checkThenSend(() => store.sendEmail())
}

function selectFollowUp(choice) {
  followUpOpen.value = false
  store.composerFollowUpAt = choice.date.toISOString()
}

function clearFollowUp() {
  followUpOpen.value = false
  store.composerFollowUpAt = null
}

// What was ticked in the Attach from Cookie picker. Its rules are loaded
// with the picker, so they are already here by the time something is chosen.
async function onAttachFromCookie(picked) {
  const { attachPickedToComposer } = await import('../features/mail/cookieAttachments')
  await attachPickedToComposer(store, picked)
}

function formatAttachmentSize(bytes) {
  return formatFileSize(bytes)
}

function openContactSuggest() {
  contactSuggestOpen.value = true
  contactHighlight.value = -1
}

function closeContactSuggest() {
  contactSuggestOpen.value = false
  contactHighlight.value = -1
}

function moveContactHighlight(delta) {
  const count = contactSuggestions.value.length
  if (!count) return
  contactHighlight.value = (contactHighlight.value + delta + count) % count
}

function selectContact(address) {
  store.composerTo = appendRecipient(store.composerTo, address)
  closeContactSuggest()
  composerToRef.value?.focus()
}

function onContactEnter(event) {
  const choice = contactSuggestions.value[contactHighlight.value]
  if (contactSuggestOpen.value && choice) {
    event.preventDefault()
    selectContact(choice.address)
  }
}

function onComposerEscape() {
  if (scheduleSendOpen.value || followUpOpen.value) {
    scheduleSendOpen.value = false
    followUpOpen.value = false
    return
  }
  if (contactSuggestions.value.length) {
    closeContactSuggest()
    return
  }
  if (store.isAiDraftActive) {
    store.isAiDraftActive = false
    return
  }
  store.closeComposer()
}

const composerToRef = ref(null)
const composerSubjectRef = ref(null)
const composerBodyRef = ref(null)
const composerCopiesRef = ref(null)
watch(
  () => [store.isComposerActive, store.composerTabKey],
  ([active]) => {
    if (active) nextTick(() => composerSubjectRef.value?.focus())
  },
  { immediate: true },
)

// "+ cc" and "+ bcc" are on offer while the subject or a recipient field has
// the focus, which it does when the window opens. Writing the message puts
// them away, along with a line that was added and left empty.
const headerFocused = ref(false)

function onHeaderFocusOut(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) headerFocused.value = false
}

// Tab runs subject, to, cc, bcc, body, skipping the lines that are not shown.
function focusAfterTo() {
  if (!composerCopiesRef.value?.focusFirst()) composerBodyRef.value?.focus()
}

function focusBeforeBody() {
  if (!composerCopiesRef.value?.focusLast()) composerToRef.value?.focus()
}

function onCopiesExit(direction) {
  if (direction === 'forward') composerBodyRef.value?.focus()
  else composerToRef.value?.focus()
}

function onDocumentClick(event) {
  const target = event.target instanceof Element ? event.target : null
  if (!target?.closest('.ni-schedule-wrap')) {
    scheduleSendOpen.value = false
    followUpOpen.value = false
  }
}

// Autosave: every composer field feeds the same debounced save. Attachments
// are watched too — adding or removing one changes the draft just as much as
// typing does.
watch(
  () => [
    store.composerTo,
    store.composerCc,
    store.composerBcc,
    store.composerSubject,
    store.composerTextArea,
    store.composerHtml,
    store.composerFollowUpAt,
    store.composerAttachments.map((attachment) => attachment.id).join(','),
  ],
  () => {
    if (store.isComposerActive) store.scheduleComposerDraftSave()
  },
)

// The editor ignores a new model value while focused (so typing is not
// clobbered), and a conflict usually lands mid-typing; replace it outright,
// as the reply box does, so the screen shows the body that will be sent.
watch(
  () => store.composerConflictAdoptions,
  () => composerBodyRef.value?.replaceContent(store.composerHtml),
)

// A closing tab never runs the pending debounce, and 'hidden' is the last
// event a mobile browser reliably delivers before backgrounding the page.
function onVisibilityChange() {
  if (document.visibilityState === 'hidden' && store.isComposerActive) {
    store.flushComposerDraft()
  }
}

// Typing writes the local recovery copy on a short debounce; leaving the
// window writes it at once.
function onComposerFocusOut(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) store.flushComposerRecovery()
}

// Saves the message to its draft row and marks it, with its recovery copy
// and send identity, to be taken up again when its dock tab reopens that row
// after the reload. Throws when the row could not be written: the Reload
// then does not happen.
async function keepComposerForReload() {
  if (!store.isComposerActive) return
  const saved = await store.flushComposerDraft()
  if (saved === false || !store.composerDraftId) throw new Error('The email could not be saved.')
  rememberResume('composer', {
    owner: store.composeOwnerSub,
    draftId: store.composerDraftId,
    recoveryId: store.composerRecoveryId,
    sendIdentity: store.composerSendIdentity,
  })
}

// The send code is fetched as the composer opens, not when Send is pressed.
// This window stays mounted once opened, so each opening asks. A message
// kept across a Reload takes back its recovery copy and send identity here,
// so sending it again is the same request.
watch(
  () => store.isComposerActive && store.composerDraftId,
  (draftId) => {
    const resume = draftId && readResume('composer', store.composeOwnerSub)
    if (resume?.draftId !== draftId) return
    forgetResume('composer')
    store.composerRecoveryId = resume.recoveryId ?? null
    store.composerSendIdentity = resume.sendIdentity ?? null
  },
  { immediate: true },
)
watch(
  () => store.isComposerActive,
  async (active) => {
    if (!active) return
    loadSendChecks()
    const error = await warmSending()
    if (error?.code === APP_UPDATED && store.isComposerActive) {
      offerReload(
        store,
        'Cookie was updated. Reload before sending — your email will be kept.',
        keepComposerForReload,
        { quiet: true },
      )
    }
  },
  { immediate: true },
)
// A send or schedule handed the message back because this Cookie is out of
// date (compose.commitPendingSend, scheduledEmails.sendEmailLater).
watch(
  () => store.composerAppUpdated,
  (what) => {
    if (!what) return
    store.composerAppUpdated = null
    offerReload(
      store,
      `Cookie was updated, so your email was not ${what}. Reload to try again — it is kept.`,
      keepComposerForReload,
    )
  },
  { immediate: true },
)

onMounted(() => {
  document.addEventListener('click', onDocumentClick)
  document.addEventListener('visibilitychange', onVisibilityChange)
})
onUnmounted(() => {
  document.removeEventListener('click', onDocumentClick)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>

<template>
  <div
    id="composerToast"
    class="composer-toast"
    :class="{ active: store.isComposerActive, 'ai-active': store.isAiDraftActive }"
    :data-save-state="store.composerSaveState"
    @keydown.esc.stop="onComposerEscape"
    @focusout="onComposerFocusOut"
  >
    <div class="composer-header" @focusin="headerFocused = true" @focusout="onHeaderFocusOut">
      <div class="composer-draft-row">
        <div class="composer-draft-title">
          <input
            ref="composerSubjectRef"
            v-model="composerSubject"
            class="composer-subject-inline"
            placeholder="Hello"
            @keydown.tab.exact.prevent="composerToRef?.focus()"
          />
          <span class="composer-draft-to">to</span>
          <span class="composer-to-wrap">
            <input
              ref="composerToRef"
              v-model="store.composerTo"
              class="composer-to-inline"
              type="email"
              multiple
              autocomplete="off"
              placeholder="name@example.com"
              title="Send to several people by separating addresses with commas"
              @focus="openContactSuggest"
              @input="openContactSuggest"
              @blur="closeContactSuggest"
              @keydown.tab.exact.prevent="focusAfterTo"
              @keydown.shift.tab.prevent="composerSubjectRef?.focus()"
              @keydown.down.prevent="moveContactHighlight(1)"
              @keydown.up.prevent="moveContactHighlight(-1)"
              @keydown.enter="onContactEnter"
            />
            <div v-if="contactSuggestions.length" class="composer-suggestions">
              <div
                v-for="(contact, i) in contactSuggestions"
                :key="contact.address"
                class="suggestion-item"
                :class="{ highlighted: i === contactHighlight }"
                @mousedown.prevent="selectContact(contact.address)"
                @mouseenter="contactHighlight = i"
              >
                <span class="material-symbols-outlined text-purple">person</span>
                <span class="composer-suggest-text">
                  <span v-if="contact.name" class="composer-suggest-name">{{ contact.name }}</span>
                  <span class="composer-suggest-address">{{ contact.address }}</span>
                </span>
              </div>
            </div>
          </span>
        </div>
        <div class="composer-window-actions">
          <button
            class="composer-icon-btn"
            title="Minimise to a tab"
            aria-label="Minimise composer"
            tabindex="-1"
            @click="store.minimizeComposer"
          >
            <span class="material-symbols-outlined">horizontal_rule</span>
          </button>
          <button
            class="composer-icon-btn"
            title="Close"
            aria-label="Close composer"
            tabindex="-1"
            @click="store.closeComposer"
          >
            <span class="material-symbols-outlined">close</span>
          </button>
        </div>
      </div>
      <div class="composer-copies">
        <!-- Keyed by the message: a line added for one and left empty does
             not carry over to the next one the window shows. -->
        <ComposerCopies
          ref="composerCopiesRef"
          :key="store.composerTabKey ?? ''"
          v-model:cc="store.composerCc"
          v-model:bcc="store.composerBcc"
          :contacts="store.contacts"
          :editing="headerFocused"
          @exit="onCopiesExit"
        />
      </div>
    </div>
    <!-- Saves that work stay silent. This warns only when neither the account
         nor this device holds the draft. -->
    <div v-if="store.composerSaveState === 'error'" class="composer-save-status" role="alert">
      Not saved. Keep this tab open and retry.
      <button type="button" @click="store.flushComposerDraft()">Retry save</button>
    </div>
    <div v-if="scheduledRetryAt" class="composer-save-status" role="status">
      Confirm the original request for {{ scheduledRetryLabel }} before changing its time.
    </div>
    <div class="composer-body">
      <div class="composer-main">
        <div
          v-if="store.composerAttachments.length"
          class="composer-attachments"
          aria-label="Attachments"
        >
          <div
            v-for="attachment in store.composerAttachments"
            :key="attachment.id"
            class="composer-attachment-chip"
          >
            <span class="material-symbols-outlined" aria-hidden="true">attach_file</span>
            <span class="composer-attachment-name">{{ attachment.filename || 'Attachment' }}</span>
            <span v-if="attachment.size_bytes != null" class="composer-attachment-size">
              {{ formatAttachmentSize(attachment.size_bytes) }}
            </span>
            <button
              type="button"
              class="composer-attachment-remove"
              :aria-label="`Remove ${attachment.filename || 'attachment'}`"
              @click="store.removeComposerAttachment(attachment.id)"
            >
              <span class="material-symbols-outlined" aria-hidden="true">close</span>
            </button>
          </div>
        </div>
        <ComposerEditor
          ref="composerBodyRef"
          v-model="store.composerHtml"
          :snippets="store.snippets"
          :recipient-values="recipientValues"
          :smart-compose="{
            subject: store.composerSubject,
            to: store.composerTo,
            replyToMessageId: store.composerReplyToMessageId,
          }"
          @update:text="store.composerTextArea = $event"
          @preview-state="store.composerSnippetPreviewOpen = $event"
          @generate="store.openAiDraft()"
          @focus-prev="focusBeforeBody"
        />
        <ShareAvailability
          @insert="composerBodyRef?.insertAvailability($event)"
          @preview-state="store.composerAvailabilityPreviewOpen = $event"
        />
      </div>

      <aside class="composer-ai-sidebar" :class="{ active: store.isAiDraftActive }">
        <div class="gemini-draft-header">
          <div class="gemini-badge">
            <span class="material-symbols-outlined gemini-color font-sm">auto_awesome</span>
            <span>Cookie AI</span>
          </div>
          <button
            class="composer-icon-btn"
            title="Close Cookie AI"
            aria-label="Close Cookie AI"
            @click="store.isAiDraftActive = false"
          >
            <span class="material-symbols-outlined">close</span>
          </button>
        </div>
        <div class="gemini-draft-preview" :class="{ 'typing-cursor': store.isAiDraftLoading }">
          {{
            store.isAiDraftLoading
              ? 'Drafting…'
              : store.aiDraftPreview || 'Your generated draft will appear here for review.'
          }}
        </div>
        <div class="gemini-draft-actions">
          <button
            class="btn btn-primary composer-send-btn"
            :class="{ highlighted: isSendDisabled }"
            :disabled="!store.aiDraftPreview"
            @click="store.insertAiDraft"
          >
            Insert
          </button>
        </div>
      </aside>
    </div>
    <p v-if="unresolvedFields.length" class="snippet-unresolved-warning" role="alert">
      {{ unresolvedSnippetWarning(unresolvedFields) }}
    </p>
    <SendCheckWarnings
      v-if="sendWarnings.length"
      :warnings="sendWarnings"
      :send-label="isScheduleHeld ? 'Schedule anyway' : 'Send anyway'"
      :disabled="isSendDisabled"
      @send="sendAnyway"
      @dismiss="keepEditing"
    />
    <div class="composer-footer">
      <div v-if="aiPromptOpen" class="composer-ai-inline">
        <span class="material-symbols-outlined gemini-color" aria-hidden="true">auto_fix_high</span>
        <input
          ref="aiPromptRef"
          v-model="store.composerAiInstruction"
          class="composer-ai-inline-input"
          maxlength="1000"
          placeholder="Describe your message"
          aria-label="Describe your message"
          @keydown.enter.prevent="store.requestAiDraft()"
          @keydown.escape.stop="closeAiPrompt"
        />
        <button
          type="button"
          class="composer-icon-btn composer-ai-close"
          title="Back to send options"
          aria-label="Close Cookie AI prompt"
          @click="closeAiPrompt"
        >
          <span class="material-symbols-outlined">close</span>
        </button>
      </div>
      <template v-else>
        <div class="composer-send-actions">
          <div class="composer-send-split">
            <button
              class="btn btn-primary composer-send-btn composer-send-btn-split"
              :disabled="isSendDisabled"
              :aria-busy="store.isSendingEmail"
              @click="onSend"
            >
              {{
                store.isSendingEmail
                  ? 'Sending…'
                  : isChecking
                    ? 'Checking…'
                    : scheduledRetryAt
                      ? 'Retry schedule'
                      : 'Send'
              }}
            </button>
            <div v-if="!scheduledRetryAt" class="ni-schedule-wrap ni-schedule-wrap-upward">
              <button
                type="button"
                class="btn btn-primary composer-schedule-caret"
                :disabled="isSendDisabled"
                aria-haspopup="menu"
                :aria-expanded="scheduleSendOpen"
                title="Schedule send"
                aria-label="Schedule send"
                @click="toggleScheduleSend"
              >
                <span class="material-symbols-outlined">expand_less</span>
              </button>
              <ScheduleMenu
                v-if="scheduleSendOpen"
                :choices="scheduleSendOptions"
                submit-label="Schedule"
                custom-label="Custom send time"
                @select="selectScheduleSend"
              />
            </div>
          </div>
          <AttachMenu
            button-class="composer-attach-btn"
            :disabled="store.pendingAttachmentUploads > 0"
            :busy="store.pendingAttachmentUploads > 0"
            :attached="store.composerAttachments"
            @files="store.attachComposerFiles($event)"
            @cookie="onAttachFromCookie"
          />
          <div class="ni-schedule-wrap ni-schedule-wrap-upward">
            <button
              type="button"
              class="btn btn-text composer-follow-up-btn"
              :class="{ active: store.composerFollowUpAt }"
              aria-haspopup="menu"
              :aria-expanded="followUpOpen"
              :title="
                store.composerFollowUpAt ? 'Change follow-up reminder' : 'Remind me if no reply'
              "
              @click="toggleFollowUp"
            >
              <span class="material-symbols-outlined">notification_add</span>
              <span>{{ followUpLabel }}</span>
            </button>
            <ScheduleMenu
              v-if="followUpOpen"
              :choices="followUpOptions"
              submit-label="Remind me"
              custom-label="Custom follow-up time"
              :clear-label="store.composerFollowUpAt ? 'Clear reminder' : ''"
              @select="selectFollowUp"
              @clear="clearFollowUp"
            />
          </div>
        </div>
        <button
          type="button"
          class="composer-ai-toggle"
          title="Write with Cookie AI"
          aria-label="Write with Cookie AI"
          @click="openAiPrompt"
        >
          <span class="material-symbols-outlined gemini-color" aria-hidden="true"
            >auto_fix_high</span
          >
        </button>
      </template>
    </div>
  </div>
</template>
