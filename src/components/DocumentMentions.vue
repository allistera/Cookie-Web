<script setup>
import { onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import { fetchMentions } from '../features/documents/documentMentions'

// The documents that link to this email, task or event. Nothing renders while
// loading, when the list is empty or when the request fails.
const props = defineProps({
  type: { type: String, required: true },
  id: { type: String, default: '' },
  heading: { type: String, default: 'Mentioned in' },
})

const router = useRouter()
const mentions = ref([])
let controller = null

watch(
  () => [props.type, props.id],
  async ([type, id]) => {
    controller?.abort()
    mentions.value = []
    if (!id) return
    const current = new AbortController()
    controller = current
    const result = await fetchMentions(type, id, { signal: current.signal })
    if (!current.signal.aborted) mentions.value = result
  },
  { immediate: true },
)

onBeforeUnmount(() => controller?.abort())

function open(documentId) {
  router.push(`/documents/${documentId}`)
}
</script>

<template>
  <section v-if="mentions.length" class="document-mentions">
    <h3 class="document-mentions-heading">{{ heading }}</h3>
    <ul class="document-mentions-list">
      <li v-for="mention in mentions" :key="mention.documentId">
        <button type="button" class="document-mentions-row" @click="open(mention.documentId)">
          <span class="document-mentions-emoji" aria-hidden="true">{{ mention.emoji }}</span>
          <span class="document-mentions-title">{{ mention.title }}</span>
        </button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.document-mentions {
  margin: 12px 0;
}

.document-mentions-heading {
  margin: 0 0 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.document-mentions-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.document-mentions-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 4px 6px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.document-mentions-row:hover {
  background: var(--bg-hover);
}

.document-mentions-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
