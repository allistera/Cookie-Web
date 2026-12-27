<script setup>
import { computed, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'

import DocumentIcon from './DocumentIcon.vue'
import { cookieLinkHref, parseCookieLink } from '../features/documents/documentLinks'
import { api } from '../lib/api'
import { TASKS_API_URL } from '../lib/apiWorkers'
import { UNTRACKED } from '../lib/jsonRequest'
import { offlineOwner } from '../lib/offlineCache'

const props = defineProps({
  id: { type: String, required: true },
  holder: { type: Object, required: true },
  updatedAt: { type: String, required: true },
})
const emit = defineEmits(['append'])

// The parent keys this component by document. Remember only dismissed ids,
// on this device, so dismissing a suggestion never changes a document.
const storageKey = `cookie:wiki:${offlineOwner()}:${props.id}`
function readDismissed() {
  try {
    const ids = JSON.parse(localStorage.getItem(storageKey))
    if (Array.isArray(ids)) return ids
  } catch {
    // Storage can be disabled.
  }
  return []
}

const dismissed = ref(readDismissed())
const suggestions = ref([])
const visible = computed(() =>
  suggestions.value.filter((row) => !dismissed.value.includes(row.documentId)),
)
const hiddenCount = computed(() => suggestions.value.length - visible.value.length)

function saveDismissed(ids) {
  dismissed.value = ids.slice(-100)
  try {
    if (ids.length) localStorage.setItem(storageKey, JSON.stringify(dismissed.value))
    else localStorage.removeItem(storageKey)
  } catch {
    // Keep the choice for this visit.
  }
}

const href = (id) => cookieLinkHref({ type: 'document', id })
const linked = (id) => Boolean(props.holder.querySelector(`a[href="${href(id)}" i]`))

// Refresh on the saved revision, not on keystrokes or editor mutations.
// A slow request for an older revision must never reinstate an added link.
watch(
  () => props.updatedAt,
  (_, previous, onCleanup) => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      try {
        const { suggestions: rows } = await api(TASKS_API_URL).get('/documents/related', {
          ...UNTRACKED,
          params: { document: props.id },
          signal,
        })
        if (signal.aborted) return
        const seen = new Set([props.id.toLowerCase()])
        suggestions.value = rows.filter(({ documentId }) => {
          const id = parseCookieLink(href(documentId))?.id
          if (!id || seen.has(id) || linked(id)) return false
          seen.add(id)
          return true
        })
      } catch {
        // Suggestions are optional. Never interrupt editing or offline saves.
        if (!signal.aborted) suggestions.value = []
      }
    }
    let timer
    if (previous === undefined) load()
    else timer = setTimeout(load, 1200)
    onCleanup(() => {
      clearTimeout(timer)
      controller.abort()
    })
  },
  { immediate: true },
)

const list = new Intl.ListFormat('en')
function reason(row) {
  if (row.sharedTags.length) {
    const tags = list.format(row.sharedTags.map((tag) => '#' + tag))
    return row.sharedTags.length === 1 ? `Shared tag ${tags}` : `Shared tags ${tags}`
  }
  if (row.sharedTarget) return `Both link to the same ${row.sharedTarget}`
  if (row.sharedTerms.length) return 'Both mention ' + list.format(row.sharedTerms)
  return 'Similar content'
}

function connect(row) {
  // A manual [[ link may still be waiting for autosave.
  if (!linked(row.documentId)) {
    const anchor = document.createElement('a')
    anchor.setAttribute('href', href(row.documentId))
    anchor.textContent = row.title || 'Untitled'
    emit('append', [{ type: 'paragraph', data: { text: anchor.outerHTML } }])
  }
  suggestions.value = suggestions.value.filter((item) => item.documentId !== row.documentId)
}
</script>

<template>
  <section v-if="suggestions.length" class="wiki" aria-label="Suggested connections">
    <header>
      <h3>
        <span class="material-symbols-outlined" aria-hidden="true">link</span>
        Suggested connections
      </h3>
      <button v-if="hiddenCount" type="button" class="restore" @click="saveDismissed([])">
        Show dismissed ({{ hiddenCount }})
      </button>
    </header>
    <ul v-if="visible.length">
      <li v-for="row in visible" :key="row.documentId">
        <RouterLink :to="href(row.documentId)" class="open">
          <DocumentIcon :value="row.emoji" fallback="ms:description" />
          <span class="detail">
            <span class="name">{{ row.title || 'Untitled' }}</span>
            <span class="reason">{{ reason(row) }}</span>
          </span>
        </RouterLink>
        <button
          type="button"
          class="connect"
          :aria-label="`Add link to ${row.title || 'Untitled'}`"
          title="Add a link at the end of this document"
          @click="connect(row)"
        >
          <span class="material-symbols-outlined" aria-hidden="true">add</span>
          Add link
        </button>
        <button
          type="button"
          class="dismiss"
          :aria-label="`Dismiss ${row.title || 'Untitled'}`"
          title="Dismiss suggestion"
          @click="saveDismissed([...dismissed, row.documentId])"
        >
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.wiki {
  max-width: 720px;
  margin: 20px auto 0;
  padding-top: 16px;
  border-top: 1px solid var(--border-color);
  color: var(--text-secondary);
  font-size: 13px;
}
header,
h3,
li,
button,
.open {
  display: flex;
  align-items: center;
  gap: 6px;
}
header {
  justify-content: space-between;
  flex-wrap: wrap;
  margin-bottom: 6px;
}
h3 {
  color: var(--text-primary);
  font-size: 14px;
  font-weight: 600;
  margin: 0;
}
h3 .material-symbols-outlined {
  color: var(--text-blue);
  font-size: 19px;
}
.material-symbols-outlined {
  font-size: 17px;
}
ul {
  list-style: none;
  padding: 0;
  margin: 0;
}
.open {
  flex: 1;
  gap: 12px;
  min-width: 0;
  text-decoration: none;
  color: var(--text-primary);
  padding: 9px 5px;
  border-radius: 6px;
}
.open:hover,
button:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.document-icon {
  font-size: 18px;
}
.detail {
  display: grid;
  min-width: 0;
  gap: 2px;
}
.name,
.reason {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.name {
  font-weight: 500;
  font-size: 14px;
}
.reason,
.restore {
  font-size: 12px;
  color: var(--text-secondary);
}
button {
  background: none;
  border: none;
  border-radius: 6px;
  padding: 6px;
  font: inherit;
  color: inherit;
  cursor: pointer;
}
.connect {
  padding: 6px 10px;
  border: 1px solid var(--border-color);
  color: var(--text-primary);
  font-weight: 500;
}
.connect:hover {
  background: var(--accent-soft);
  border-color: var(--accent);
}
button:focus-visible,
.open:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
@media (max-width: 540px) {
  .connect .material-symbols-outlined {
    display: none;
  }
  .connect,
  .dismiss {
    min-height: 36px;
  }
  .open {
    gap: 8px;
  }
  .name,
  .reason {
    white-space: normal;
    overflow-wrap: anywhere;
  }
}
</style>
