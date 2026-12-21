<script setup>
import { onBeforeUnmount, watch } from 'vue'
import { useRouter } from 'vue-router'

import DocumentMentions from './DocumentMentions.vue'
import SuggestedConnections from './SuggestedConnections.vue'
import { createLinkChips } from '../features/documents/documentLinkStatus'
import { useToastStore } from '../stores/toasts'

// The open document's link chips and its Linked from list, kept out of the
// editor's chunk. `holder` is the editor's block holder once Editor.js is
// ready (falsy before): each time it becomes ready, which is every document
// open, the chips' targets are checked again.
const props = defineProps({
  id: { type: String, required: true },
  updatedAt: { type: String, default: '' },
  holder: { type: null, default: null },
})
defineEmits(['append'])

const router = useRouter()
const toasts = useToastStore()
let chips = null

watch(
  () => [props.id, props.holder],
  ([documentId, holder]) => {
    chips?.dispose()
    chips = holder ? createLinkChips({ documentId, holder, router, notify: toasts.notify }) : null
  },
  { immediate: true },
)

onBeforeUnmount(() => chips?.dispose())
</script>

<template>
  <DocumentMentions class="document-linked-from" type="document" :id="id" heading="Linked from" />
  <SuggestedConnections
    v-if="holder"
    :key="id"
    :id="id"
    :holder="holder"
    :updated-at="updatedAt"
    @append="$emit('append', $event)"
  />
</template>

<style scoped>
.document-linked-from {
  max-width: 720px;
  margin-inline: auto;
}
</style>
