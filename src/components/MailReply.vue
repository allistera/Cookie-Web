<script setup>
import { computed } from 'vue'
import { injectReplyDraft } from '../composables/useReplyDraft'
import { useInboxStore } from '../stores/inbox'
import ComposerEditor from './ComposerEditor.vue'
import SendCheckWarnings from './SendCheckWarnings.vue'

const store = useInboxStore()
const {
  replyEditorRef,
  replyHtml,
  replyTextPlain,
  replyTo,
  replyCc,
  replyBcc,
  replyAttachments,
  replySubject,
  replyFollowUpAt,
  replyFollowUpLabel,
  replyRecipientValues,
  replySnippetPreviewOpen,
  isSendingReply,
  isCheckingReply,
  isReplySendDisabled,
  checkThenSendReply,
  sendReply,
  replyWarnings,
  sendReplyAnyway,
  keepEditingReply,
  onReplyBoxFocusOut,
  includeReplySignature,
  setIncludeReplySignature,
} = injectReplyDraft()
const busy = computed(() => isSendingReply.value || isCheckingReply.value)
</script>

<template>
  <section class="mail-reply" aria-labelledby="reply-heading" @focusout="onReplyBoxFocusOut">
    <h2 id="reply-heading">Reply ready for you to check</h2>
    <p v-if="replyTo !== store.openEmail.address">To {{ replyTo }}</p>
    <p v-if="replyCc">Cc {{ replyCc }}</p>
    <p v-if="replyBcc">Bcc {{ replyBcc }}</p>
    <p v-if="replyAttachments.length">
      Attachments · {{ replyAttachments.map((file) => file.filename || file.name).join(', ') }}
    </p>
    <p v-if="replyFollowUpAt">{{ replyFollowUpLabel }}</p>
    <ComposerEditor
      ref="replyEditorRef"
      v-model="replyHtml"
      aria-label="Reply"
      :inert="busy || undefined"
      :snippets="store.snippets"
      :recipient-values="replyRecipientValues"
      :smart-compose="{ subject: replySubject, to: replyTo, replyToMessageId: store.openEmail.id }"
      hide-generate
      placeholder="Write your reply"
      @update:text="replyTextPlain = $event"
      @preview-state="replySnippetPreviewOpen = $event"
    />
    <label v-if="store.signatureHtml">
      <input
        type="checkbox"
        :checked="includeReplySignature"
        :disabled="busy"
        @change="setIncludeReplySignature"
      />
      Include signature
    </label>
    <SendCheckWarnings
      v-if="replyWarnings.length && !isSendingReply"
      :warnings="replyWarnings"
      :disabled="isReplySendDisabled"
      @send="sendReplyAnyway"
      @dismiss="keepEditingReply"
    />
    <div class="mail-actions">
      <button
        type="button"
        class="primary"
        :disabled="isReplySendDisabled || busy || !!replyWarnings.length"
        @click="checkThenSendReply(sendReply)"
      >
        {{ isSendingReply ? 'Sending…' : isCheckingReply ? 'Checking…' : 'Send reply' }}
      </button>
      <slot />
    </div>
  </section>
</template>

<style scoped>
.mail-reply {
  background: var(--light-sage);
  border-radius: var(--radius-row);
  padding: var(--space-3);
  margin-top: var(--space-2);
}
h2 {
  font-size: 15px;
  line-height: 1.5;
  font-weight: 600;
}
p {
  margin-top: var(--space-1);
  font-size: 14px;
}
label {
  display: flex;
  gap: var(--space-1);
  align-items: center;
  min-height: var(--target-size);
  font-size: 14px;
}
:deep(.composer-editor) {
  margin-top: var(--space-2);
  background: var(--bg-card);
  padding: var(--space-2);
  border: 1px solid color-mix(in srgb, var(--text-secondary) 50%, var(--bg-card));
  border-radius: var(--radius-control);
  min-height: 196px;
  max-height: 50vh;
  font-size: var(--font-body);
  line-height: 1.5;
  resize: vertical;
}
:deep(.composer-editor:focus-visible) {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
:deep(.composer-editor p + p) {
  margin-top: 1.5em;
}
:deep(.send-checks) {
  margin-top: var(--space-2);
}
:deep(.send-checks button) {
  min-height: var(--target-size);
}
@media (max-width: 760px) {
  .mail-reply {
    padding: var(--space-2);
  }
}
</style>
