<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useCommands } from '../composables/useCommands'
import { useModalFocus } from '../composables/useModalFocus'
import { useOverlaySearchStore } from '../stores/search'
import { mapEmailRow } from '../stores/inbox'
import { eventRoute, eventWhen } from '../features/calendar/eventSearch'
import { fileOrigin, fileRoute } from '../features/documents/fileSearch'

const props = defineProps({ initialQuery: { type: String, default: '' } })
const emit = defineEmits(['close'])
const dialog = ref(null)
const input = ref(null)
const text = ref(props.initialQuery)
const query = computed(() => text.value.trim())
const router = useRouter()
const route = useRoute()
const search = useOverlaySearchStore()
const { commands, filterCommands } = useCommands()

// Keep the short labels in the overview and the original command names as
// search terms. The registry still owns the actions and their availability.
const groups = [
  {
    title: 'Create',
    items: [
      ['compose', 'Email'],
      ['new-task', 'Task'],
      ['calendar-create-event', 'Event'],
      ['create-automation', 'Automation'],
      ['new-document', 'Documents', 'Create Documents'],
    ],
  },
  {
    title: 'Go to',
    items: [
      ['go-starred', 'Starred'],
      ['go-commitments', 'Commitments'],
      ['go-people', 'People'],
      ['spaces-open', 'Spaces'],
      ['go-timeline', 'Timeline'],
      ['settings-labels', 'Labels'],
      ['go-sent', 'Sent'],
      ['go-all-mail', 'All mail'],
      ['go-documents', 'Documents', 'Go to Documents'],
      ['go-projects', 'Projects'],
    ],
  },
  { title: 'Do', items: [['pause-inbox'], ['open-settings', 'Settings']] },
]
const menu = computed(() => {
  const byId = new Map(commands.value.map((cmd) => [cmd.id, cmd]))
  return groups.map((group) => ({
    title: group.title,
    items: group.items.flatMap(([id, label, actionLabel]) => {
      const cmd = byId.get(id)
      return cmd ? [{ ...cmd, label: label ?? cmd.title, actionLabel, group: group.title }] : []
    }),
  }))
})
const matches = computed(() => {
  if (!query.value) return []
  const primary = menu.value.flatMap((group) => group.items)
  const other = commands.value.filter((cmd) => !primary.some((item) => item.id === cmd.id))
  const term = query.value.toLowerCase()
  const named = primary.filter((item) =>
    [item.group + ' ' + item.label, item.title].some((name) => name.toLowerCase().includes(term)),
  )
  const more = filterCommands(other, query.value).filter((cmd) =>
    cmd.title.toLowerCase().includes(term),
  )
  return [...named, ...more].slice(0, 8)
})

const canSearch = computed(() => query.value.length >= 2)
const scope = route.name === 'search' ? route.query.scope : undefined
const resultsPage = computed(() => {
  const params = { q: query.value }
  if (scope) params.scope = scope
  return { name: 'search', query: params }
})
const waiting = ref(false)
function load() {
  waiting.value = false
  search.search(query.value, { scope, limit: 8 })
}
watch(
  query,
  (_, __, onCleanup) => {
    search.clear()
    waiting.value = canSearch.value
    if (!waiting.value) return
    const timer = window.setTimeout(load, 300)
    onCleanup(() => window.clearTimeout(timer))
  },
  { immediate: true },
)

function resultLink(row) {
  switch (row.type) {
    case 'email': {
      const email = mapEmailRow(row)
      return {
        kind: 'Mail',
        title: email.subject || 'No subject',
        detail: email.isSent ? email.to || email.address : email.sender,
        to: { path: '/mail/inbox', query: { open: email.id, linked: '1' } },
      }
    }
    case 'task':
      return {
        kind: 'Task',
        title: row.content,
        detail: row.description,
        to: { path: '/plan/tasks', query: { project: row.projectId ?? 'inbox', task: row.id } },
      }
    case 'event':
      return {
        kind: 'Event',
        title: row.title || 'Untitled event',
        detail: eventWhen(row),
        to: eventRoute(row),
      }
    case 'file':
      return { kind: 'File', title: row.title, detail: fileOrigin(row), to: fileRoute(row) }
    default:
      return {
        kind: 'Document',
        title: row.title || 'Untitled',
        detail: row.snippet,
        to: '/documents/' + encodeURIComponent(row.id),
      }
  }
}
const results = computed(() =>
  search.results.map((row) => ({ key: row.type + '-' + row.id, ...resultLink(row) })),
)

function close() {
  emit('close')
}
function run(cmd) {
  close()
  cmd.run()
}
function submit() {
  // An unambiguous navigation or creation shortcut works directly. Never
  // guess at a message action or pause the inbox from a search submission.
  const term = query.value.toLowerCase()
  const exact = matches.value.find((item) => {
    // "Documents" opens the library. Creation needs an explicit verb.
    if (item.id === 'new-document') return /^(create|new) documents?$/.test(term)
    return item.label?.toLowerCase() === term || item.actionLabel?.toLowerCase() === term
  })
  if (exact && exact.id !== 'pause-inbox') return run(exact)
  if (!canSearch.value) return
  if (route.name === 'search') router.replace(resultsPage.value)
  else router.push(resultsPage.value)
  close()
}

function keydown(event) {
  if (event.isComposing) return
  const { key } = event
  if (key === 'Escape') {
    event.preventDefault()
    close()
    return
  }
  if ((event.metaKey || event.ctrlKey) && key.toLowerCase() === 'k') {
    event.preventDefault()
    input.value.focus()
    input.value.select()
    return
  }
  if (event.metaKey || event.ctrlKey || event.altKey) return
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    event.preventDefault()
    const targets = [input.value, ...dialog.value.querySelectorAll('.choices :is(button,a)')]
    const current = targets.indexOf(event.target)
    const next = current + (key === 'ArrowDown' ? 1 : -1)
    targets[(next + targets.length) % targets.length].focus()
  } else if (event.target === input.value && key === 'Enter') {
    event.preventDefault()
    submit()
  }
}

onBeforeUnmount(() => {
  search.clear()
  dialog.value?.close()
})
useModalFocus(dialog, { initialFocus: input })
onMounted(() => {
  dialog.value.showModal()
  input.value.select()
})
</script>

<template>
  <dialog
    ref="dialog"
    class="search-overlay"
    aria-label="Find or create anything"
    @keydown.stop="keydown"
    @cancel.prevent="close"
  >
    <div class="search-body">
      <header>
        <input
          ref="input"
          v-model="text"
          type="search"
          aria-label="Search"
          class="search-input"
          autocomplete="off"
          spellcheck="false"
          placeholder="Find or create anything"
        />
        <button type="button" class="close" @click="close">Close</button>
      </header>
      <div v-if="!query" class="choices groups">
        <section v-for="group in menu" :key="group.title" :aria-label="group.title">
          <h2>{{ group.title }}</h2>
          <div class="links">
            <button
              v-for="item in group.items"
              :key="item.id"
              type="button"
              :aria-label="item.actionLabel"
              @click="run(item)"
            >
              {{ item.label }}
            </button>
          </div>
        </section>
      </div>
      <div v-else class="choices filtered">
        <section v-if="matches.length" aria-label="Actions">
          <h2>Actions</h2>
          <div class="links">
            <button v-for="item in matches" :key="item.id" type="button" @click="run(item)">
              {{ item.actionLabel || item.label || item.title }}
            </button>
          </div>
        </section>
        <section aria-label="Results">
          <h2>Results</h2>
          <p v-if="!canSearch" role="status">Type at least two characters to search.</p>
          <p v-else-if="waiting || search.loading" role="status">Searching…</p>
          <div v-else-if="search.error" role="alert">
            <p>
              {{ search.error === 'query' ? search.queryError : 'Couldn’t load search results.' }}
            </p>
            <button v-if="search.error !== 'query'" type="button" @click="load">Try again</button>
          </div>
          <p v-else-if="!results.length" role="status">No results found.</p>
          <template v-else>
            <span class="visually-hidden" role="status">{{ results.length }} results shown</span>
            <RouterLink
              v-for="result in results"
              :key="result.key"
              class="result"
              :to="result.to"
              @click="close"
            >
              <span>{{ result.kind }}</span>
              <div>
                <strong>{{ result.title }}</strong>
                <span v-if="result.detail">{{ result.detail }}</span>
              </div>
            </RouterLink>
          </template>
          <RouterLink
            v-if="canSearch"
            class="all-results"
            :to="resultsPage"
            :replace="route.name === 'search'"
            @click="close"
            >View all results</RouterLink
          >
        </section>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.search-overlay {
  --muted: color-mix(in srgb, var(--cookie-paper) 75%, var(--cookie-ink));
  --hint: color-mix(in srgb, var(--cookie-paper) 62%, var(--cookie-ink));
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  max-width: none;
  max-height: none;
  border: 0;
  margin: 0;
  overflow: auto;
  overscroll-behavior: contain;
  background: var(--cookie-ink);
  color: var(--cookie-paper);
  font-size: var(--font-body);
}
.search-overlay::backdrop {
  background: var(--cookie-ink);
}
.search-body {
  max-width: 944px;
  margin: auto;
  padding: clamp(48px, 12.5vh, 100px) var(--space-4) 64px;
}
header {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding-bottom: 20px;
  border-bottom: 2px solid var(--hint);
}
.search-input {
  flex: 1;
  min-width: 0;
  min-height: var(--target-size);
  background: transparent;
  color: inherit;
  border: 0;
  font: inherit;
  font-size: clamp(32px, 4vw, 40px);
  line-height: 1.3;
  font-weight: 600;
  letter-spacing: var(--heading-tracking);
  border-radius: var(--radius-control);
  appearance: none;
}
.search-input::placeholder {
  color: var(--hint);
  opacity: 1;
}
.search-input::-webkit-search-cancel-button {
  display: none;
}
.search-input:focus {
  outline: none;
}
header:has(.search-input:focus-visible) {
  border-color: var(--focus-ring);
}

button,
a {
  display: flex;
  align-items: center;
  min-width: var(--target-size);
  min-height: var(--target-size);
  background: none;
  border: 0;
  border-radius: var(--radius-control);
  color: inherit;
  font: inherit;
  font-weight: 600;
  font-size: 20px;
  line-height: 1.3;
  text-decoration: none;
  text-align: left;
  overflow-wrap: anywhere;
  cursor: pointer;
}
button:hover,
a:hover {
  color: var(--muted);
  text-decoration: underline;
  text-underline-offset: 4px;
}
:is(a, button):focus-visible {
  outline: 2px solid var(--muted);
  outline-offset: 2px;
  background: var(--cookie-forest);
}
.close {
  font-size: 15px;
  background: var(--cookie-forest);
  padding: 0 var(--space-2);
  border-radius: var(--radius-pill);
}
.choices {
  margin-top: 40px;
}
.groups {
  display: grid;
  grid-template-columns: 27fr 53fr 20fr;
}
h2 {
  font: inherit;
  font-weight: 500;
  line-height: 1.5;
  color: var(--muted);
  margin-bottom: 10px;
}
.links {
  display: grid;
  gap: 4px var(--space-2);
  justify-items: start;
}
.groups section:nth-child(2) .links {
  grid-template-columns: 44fr 52fr;
}
.filtered section + section {
  margin-top: var(--space-4);
}
.filtered .links {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.filtered p {
  color: var(--muted);
  line-height: 1.5;
}
.result {
  display: grid;
  grid-template-columns: 112px minmax(0, 1fr);
  padding-block: var(--space-1);
}
.result span {
  display: block;
  font-size: 15px;
  color: var(--muted);
  font-weight: 400;
}
.result strong,
.result div span {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.result strong {
  font-weight: 600;
  font-size: 18px;
}
.all-results {
  margin-top: var(--space-2);
  font-size: var(--font-body);
  text-decoration: underline;
  text-underline-offset: 4px;
  width: fit-content;
}
@media (max-width: 760px) {
  .search-body {
    padding: var(--space-4) var(--space-2);
  }
  .choices {
    margin-top: var(--space-4);
  }
  .groups {
    grid-template-columns: 1fr;
    gap: var(--space-3);
  }
  .links,
  .groups section:nth-child(2) .links {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  button,
  a {
    font-size: 18px;
  }
  .search-input {
    font-size: clamp(20px, 4.8vw, 32px);
  }
  header {
    gap: var(--space-1);
    padding-bottom: var(--space-1);
  }
  .result {
    grid-template-columns: 72px minmax(0, 1fr);
  }
  .close {
    padding: 0 12px;
  }
}
@media (max-width: 480px) {
  .filtered .links {
    grid-template-columns: 1fr;
  }
}
</style>
