<script setup>
import { useBucketPin } from '../composables/useBucketCandidate'
import { fileBucketItem } from '../lib/bucketItems'
import SaveToDocumentsButton from './SaveToDocumentsButton.vue'
import { attachmentIcon, formatFileSize } from '../features/mail/attachments'
import { useInboxStore } from '../stores/inbox'

// The files of an email, shown above its body so they are found without
// scrolling it. A stored file downloads when pressed and can be saved to
// Documents; one whose contents were not kept is only named.
defineProps({
  messageId: { type: String, default: '' },
  attachments: { type: Array, required: true },
})
const store = useInboxStore()
const pin = useBucketPin()
</script>

<template>
  <div v-if="attachments.length" class="ni-attachments ni-attachments-top" aria-label="Attachments">
    <span v-for="attachment in attachments" :key="attachment.id" class="ni-attachment-group">
      <component
        :is="attachment.downloadable ? 'button' : 'div'"
        class="ni-attachment"
        :type="attachment.downloadable ? 'button' : undefined"
        :title="
          attachment.downloadable
            ? `Download ${attachment.filename}`
            : `${attachment.filename} (download not yet available)`
        "
        @click="attachment.downloadable && store.downloadAttachment(attachment)"
      >
        <span class="material-symbols-outlined ni-attachment-icon" aria-hidden="true">
          {{ attachmentIcon(attachment.content_type) }}
        </span>
        <span class="ni-attachment-name">{{ attachment.filename || 'Attachment' }}</span>
        <span v-if="attachment.size_bytes != null" class="ni-attachment-size">{{
          formatFileSize(attachment.size_bytes)
        }}</span>
      </component>
      <button
        v-if="messageId && attachment.downloadable"
        type="button"
        class="btn btn-text btn-icon"
        :aria-label="`Toggle ${attachment.filename || 'attachment'} in Bucket`"
        title="Toggle in Bucket"
        @click="pin(fileBucketItem(attachment, messageId))"
      >
        <span class="material-symbols-outlined" aria-hidden="true">push_pin</span>
      </button>
      <SaveToDocumentsButton v-if="attachment.downloadable" :attachment="attachment" />
    </span>
  </div>
</template>
