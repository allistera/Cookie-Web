<script setup>
// The reader's inline reply box. Its state is the reader's (useReplyDraft),
// which outlives the box: an autosaved draft or the command palette can open
// it, and moving to another email resets it.
import { computed } from 'vue'

import { useInboxStore } from '../stores/inbox'
import { injectReplyDraft } from '../composables/useReplyDraft'
import { formatFileSize } from '../features/mail/attachments'
import { unresolvedSnippetWarning } from '../features/mail/snippetVariables'
import { scheduleChoices } from '../utils/schedule'
import { lazyInPlace } from '../router/chunkReload'
import AttachMenu from './AttachMenu.vue'
import ComposerEditor from './ComposerEditor.vue'
import EmojiPicker from './EmojiPicker.vue'
import ScheduleMenu from './ScheduleMenu.vue'
// Shown when Send is pressed, so it is here already: fetched at that moment,
// a tab left open across a deploy would reload and the reply would not go.
import SendCheckWarnings from './SendCheckWarnings.vue'

// Opened while a reply is being written: a chunk that is gone must not
// reload the page under it (lazyInPlace).
const ComposerCopies = lazyInPlace(() => import('./ComposerCopies.vue'))
const ShareAvailability = lazyInPlace(() => import('./ShareAvailability.vue'))

// The send checks' "show" asks the reader to point at an unanswered question
// in the open email's body.
defineEmits(['show-question'])

const store = useInboxStore()
const {
  isReplyOpen,
  isReplyAll,
  isAiReply,
  replyHeading,
  replyCc,
  replyBcc,
  replyHtml,
  replyTextPlain,
  replyTo,
  replySubject,
  replyRecipientValues,
  replySnippetPreviewOpen,
  replyAvailabilityPreviewOpen,
  unresolvedReplyFields,
  replyAttachments,
  replyFollowUpAt,
  replyFollowUpOpen,
  replyFollowUpLabel,
  includeReplySignature,
  setIncludeReplySignature,
  isSendingReply,
  isGeneratingReply,
  isReplySendDisabled,
  replyEditorRef,
  discardReply,
  onReplyAttachFiles,
  onReplyAttachFromCookie,
  removeReplyAttachment,
  selectReplyFollowUp,
  clearReplyFollowUp,
  generateInlineReply,
  generateReplyDraft,
  replyWarnings,
  isCheckingReply,
  checkThenSendReply,
  sendReplyAnyway,
  keepEditingReply,
  sendReply,
  onReplyBoxFocusOut,
} = injectReplyDraft()

// Depends on the menu's open flag so the presets recompute from the current
// clock each time it opens.
const scheduleOptions = computed(() => (replyFollowUpOpen.value ? scheduleChoices() : []))
</script>

<template>
  <!-- Inline reply box: above the conversation, which runs latest first,
       so the reply sits next to the newest message rather than under the
       oldest. -->
  <Transition name="ni-reply">
    <div class="ni-reply-box" v-if="isReplyOpen" @focusout="onReplyBoxFocusOut">
      <div class="ni-reply-header">
        <span class="material-symbols-outlined">{{ isReplyAll ? 'reply_all' : 'reply' }}</span>
        <span>{{ replyHeading }}</span>
        <small v-if="isAiReply" class="ni-ai-reply-label">AI draft · Review before sending</small>
      </div>
      <div
        class="ni-reply-copies"
        :inert="isSendingReply || isCheckingReply || undefined"
        @focusin="store.loadContacts()"
      >
        <ComposerCopies
          v-model:cc="replyCc"
          v-model:bcc="replyBcc"
          :contacts="store.contacts"
          @exit="replyEditorRef?.focus()"
        />
      </div>
      <!-- Locked while sending: the mail carries what was there when Send
           was pressed, so later edits would silently go nowhere. -->
      <div class="ni-reply-compose" :inert="isSendingReply || isCheckingReply || undefined">
        <ComposerEditor
          ref="replyEditorRef"
          v-model="replyHtml"
          placeholder="Write your reply, or type “/” for commands…"
          :snippets="store.snippets"
          :recipient-values="replyRecipientValues"
          :smart-compose="{
            subject: replySubject,
            to: replyTo,
            replyToMessageId: store.openEmail?.id,
          }"
          @update:text="replyTextPlain = $event"
          @preview-state="replySnippetPreviewOpen = $event"
          @generate="generateReplyDraft"
        />
        <ShareAvailability
          @insert="replyEditorRef?.insertAvailability($event)"
          @preview-state="replyAvailabilityPreviewOpen = $event"
        />
      </div>
      <p v-if="unresolvedReplyFields.length" class="snippet-unresolved-warning" role="alert">
        {{ unresolvedSnippetWarning(unresolvedReplyFields) }}
      </p>
      <div v-if="replyAttachments.length" class="composer-attachments" aria-label="Attachments">
        <div
          v-for="attachment in replyAttachments"
          :key="attachment.id"
          class="composer-attachment-chip"
        >
          <span class="material-symbols-outlined" aria-hidden="true">attach_file</span>
          <span class="composer-attachment-name">
            {{ attachment.filename || 'Attachment' }}
          </span>
          <span v-if="attachment.size_bytes != null" class="composer-attachment-size">
            {{ formatFileSize(attachment.size_bytes) }}
          </span>
          <button
            type="button"
            class="composer-attachment-remove"
            :aria-label="`Remove ${attachment.filename || 'attachment'}`"
            :disabled="isSendingReply"
            @click="removeReplyAttachment(attachment.id)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">close</span>
          </button>
        </div>
      </div>
      <SendCheckWarnings
        v-if="replyWarnings.length && !isSendingReply"
        :warnings="replyWarnings"
        :disabled="isReplySendDisabled"
        shows-questions
        @send="sendReplyAnyway"
        @dismiss="keepEditingReply"
        @show="$emit('show-question', $event)"
      />
      <div class="ni-reply-footer">
        <button
          class="btn btn-primary"
          :disabled="isReplySendDisabled || isCheckingReply"
          :aria-busy="isSendingReply || isCheckingReply"
          @click="checkThenSendReply(sendReply)"
        >
          {{ isSendingReply ? 'Sending…' : isCheckingReply ? 'Checking…' : 'Send' }}
        </button>
        <button
          type="button"
          class="btn btn-text ni-reply-ai-btn"
          :disabled="isGeneratingReply || isSendingReply || isCheckingReply"
          :aria-busy="isGeneratingReply"
          title="Generate a reply with AI"
          @click="generateInlineReply"
        >
          <span class="material-symbols-outlined" aria-hidden="true">auto_awesome</span>
          <span>{{ isGeneratingReply ? 'Generating…' : 'AI' }}</span>
        </button>
        <AttachMenu
          button-class="ni-reply-attach-btn"
          :disabled="isSendingReply || isCheckingReply || store.pendingAttachmentUploads > 0"
          :busy="store.pendingAttachmentUploads > 0"
          :attached="replyAttachments"
          @files="onReplyAttachFiles"
          @cookie="onReplyAttachFromCookie"
        />
        <div class="ni-schedule-wrap ni-schedule-wrap-upward">
          <button
            type="button"
            class="btn btn-text ni-follow-up-btn"
            :class="{ active: replyFollowUpAt }"
            :disabled="isSendingReply"
            aria-haspopup="menu"
            :aria-expanded="replyFollowUpOpen"
            @click="replyFollowUpOpen = !replyFollowUpOpen"
          >
            <span class="material-symbols-outlined">notification_add</span>
            <span>{{ replyFollowUpLabel }}</span>
          </button>
          <ScheduleMenu
            v-if="replyFollowUpOpen && !isSendingReply"
            :choices="scheduleOptions"
            submit-label="Remind me"
            custom-label="Custom follow-up time"
            :clear-label="replyFollowUpAt ? 'Clear reminder' : ''"
            @select="selectReplyFollowUp"
            @clear="clearReplyFollowUp"
          />
        </div>
        <EmojiPicker :disabled="isSendingReply" @select="replyEditorRef?.insertText($event)" />
        <button class="btn btn-text" :disabled="isSendingReply" @click="discardReply">
          Discard
        </button>
        <label v-if="store.signatureHtml" class="ni-reply-signature">
          <input
            type="checkbox"
            :checked="includeReplySignature"
            :disabled="isSendingReply"
            @change="setIncludeReplySignature"
          />
          <span>Include signature</span>
        </label>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
/* Groups the reply editor so it can be made inert as one, without adding
   a box to the reply's flex layout. */
.ni-reply-compose {
  display: contents;
}
</style>
