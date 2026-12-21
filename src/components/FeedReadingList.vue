<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'
import { articleUrl } from '../features/mail/articleLinks'
import { mapEmailRow, useInboxStore } from '../stores/inbox'
import { useToastStore } from '../stores/toasts'

const props = defineProps({
  items: { type: Array, required: true },
  busy: Boolean,
})
defineEmits(['remove'])

const store = useInboxStore()
const toasts = useToastStore()
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
const rows = computed(() =>
  props.items.map((item) => ({
    ...item,
    link: articleUrl(item.url),
    label: item.url ? item.title || item.url : item.subject || '(No subject)',
  })),
)

const opening = ref('')
const controller = new AbortController()
onBeforeUnmount(() => controller.abort())

// Older issues need not be in any loaded folder. Rehydrate the same row the
// reader opens from search, without inserting it into today's newsletters.
async function openIssue(id) {
  const { signal } = controller
  opening.value = id
  try {
    let email = store.emailById(id)
    if (!email) {
      const { loadListedEmails } = await import('../features/mail/assistantChat')
      const [row] = await loadListedEmails([id], await store.authHeaders(), signal)
      if (row?.id !== id) throw new Error('Newsletter unavailable')
      email = mapEmailRow(row)
    }
    if (!signal.aborted) store.openReader(email, { linked: true })
  } catch {
    if (!signal.aborted) toasts.notify('Could not open this newsletter. Try again.', 'error')
  } finally {
    opening.value = ''
  }
}
</script>

<template>
  <ul class="reading-list" aria-label="Saved articles and newsletters">
    <li v-for="entry in rows" :key="entry.id">
      <span class="material-symbols-outlined item-icon" aria-hidden="true">{{
        entry.url ? 'link' : 'mail'
      }}</span>
      <div class="details">
        <p>{{ entry.sender }} · {{ date.format(new Date(entry.savedAt)) }}</p>
        <a v-if="entry.link" :href="entry.link.href" target="_blank" rel="noopener noreferrer">
          {{ entry.label }}
          <span class="material-symbols-outlined" aria-hidden="true">open_in_new</span>
        </a>
        <button
          v-else-if="!entry.url"
          class="feed-post-open"
          type="button"
          :disabled="Boolean(opening)"
          @click="openIssue(entry.messageId)"
        >
          {{ entry.label }}
        </button>
        <span v-else>Invalid article link</span>
        <p v-if="entry.link" class="host">{{ entry.link.hostname }}</p>
      </div>
      <button
        type="button"
        class="ni-reader-btn"
        title="Remove from Read Later"
        :aria-label="`Remove ${entry.label} from Read Later`"
        :disabled="busy"
        @click="$emit('remove', entry.messageId, entry)"
      >
        <span class="material-symbols-outlined" aria-hidden="true">close</span>
      </button>
    </li>
  </ul>
</template>

<style scoped>
.reading-list {
  list-style: none;
  padding: 0;
  max-width: 720px;
  margin: 0 auto;
}
li {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 24px 0;
}
li + li {
  border-top: 1px solid var(--border-color);
}
.item-icon {
  color: var(--text-blue);
  font-size: 20px;
  margin-top: 1px;
}
.details {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
p {
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.5;
  margin: 0 0 4px;
}
.host {
  margin: 4px 0 0;
}
a,
.feed-post-open {
  font: inherit;
  font-size: 17px;
  font-weight: 600;
  color: var(--text-primary);
  text-align: left;
  line-height: 1.4;
  overflow-wrap: anywhere;
  cursor: pointer;
  text-decoration: none;
  background: none;
  border: none;
  padding: 0;
}
a:hover,
.feed-post-open:hover {
  color: var(--text-blue);
}
a .material-symbols-outlined {
  font-size: 15px;
  vertical-align: middle;
  color: var(--text-secondary);
}
</style>
