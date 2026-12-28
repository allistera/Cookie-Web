<script setup>
import { computed, ref, watch, onBeforeUnmount } from 'vue'
import { bucketItemKey } from '../lib/bucketStorage'
import { bucketItemIcon, bucketItemSubtitle } from '../lib/bucketItems'
import {
  findSpaceItems,
  spaceBody,
  spaceItemRoute,
  spaceRequest,
  suggestionTerm,
} from '../lib/spaces'
import { useBucketsStore } from '../stores/buckets'
import EmojiPicker from './EmojiPicker.vue'

const props = defineProps({ initial: { type: Object, required: true } })
const emit = defineEmits(['deleted', 'reload'])
const buckets = useBucketsStore()
const space = ref(props.initial)
const path = '/' + space.value.id
const busy = ref(false)
const asking = ref(false)
const error = ref('')
const editing = ref(false)
const deleting = ref(false)
const title = ref('')
const question = ref('')
const answer = ref(null)
const query = ref('')
const matches = ref([])
const searching = ref(false)
const searchError = ref(false)
const searchRetry = ref(0)
const saved = computed(() => new Set(space.value.items.map(bucketItemKey)))
const additions = computed(() =>
  buckets.items.filter((item) => !saved.value.has(bucketItemKey(item))),
)
const suggestions = computed(() =>
  matches.value
    .filter((item) => !saved.value.has(bucketItemKey(item)))
    .slice(0, query.value.trim() ? 24 : 5),
)
const term = computed(() => suggestionTerm(space.value))
const sources = computed(
  () => new Map(answer.value?.sources.map((item, index) => [bucketItemKey(item), index + 1])),
)
const lifetime = new AbortController()
onBeforeUnmount(() => lifetime.abort())

watch(
  [query, term, searchRetry],
  ([input, topic], _, onCleanup) => {
    matches.value = []
    searchError.value = false
    const q = input.trim() || topic
    searching.value = !!q
    if (!q) return
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(
      async () => {
        try {
          const items = await findSpaceItems(q, signal)
          if (!signal.aborted) matches.value = items
        } catch {
          if (!signal.aborted) searchError.value = true
        } finally {
          if (!signal.aborted) searching.value = false
        }
      },
      input.trim() ? 300 : 0,
    )
    onCleanup(() => {
      clearTimeout(timer)
      controller.abort()
    })
  },
  { immediate: true },
)

async function run(method, body, suffix = '') {
  if (busy.value) return
  busy.value = true
  asking.value = method === 'POST'
  error.value = ''
  answer.value = null
  try {
    const result = await spaceRequest(path + suffix, { method, body, signal: lifetime.signal })
    if (lifetime.signal.aborted) return
    if (method === 'DELETE') emit('deleted')
    else if (method === 'PUT') {
      space.value = result
      editing.value = false
    } else answer.value = result
  } catch (err) {
    if (!lifetime.signal.aborted)
      error.value = err.userMessage || 'Could not complete this request. Please try again.'
  } finally {
    asking.value = false
    busy.value = false
  }
}

function save(changes) {
  return run('PUT', spaceBody({ ...space.value, ...changes }))
}
function add(items) {
  return save({ items: [...space.value.items, ...items] })
}
function remove(item) {
  return save({
    items: space.value.items.filter((row) => bucketItemKey(row) !== bucketItemKey(item)),
  })
}
function ask() {
  if (!question.value.trim()) return
  return run('POST', { question: question.value.trim(), revision: space.value.revision }, '/ask')
}
</script>

<template>
  <section aria-label="Space">
    <header class="workspace-header">
      <EmojiPicker
        :emoji="space.icon"
        icons
        label="Change Space icon"
        @select="save({ icon: $event })"
      />
      <form v-if="editing" class="inline" @submit.prevent="save({ title })">
        <input
          v-model="title"
          class="field"
          maxlength="120"
          aria-label="Space name"
          @keydown.esc="editing = false"
        />
        <button class="btn btn-primary" :disabled="busy || !title.trim()">Save</button>
        <button type="button" class="btn btn-text" @click="editing = false">Cancel</button>
      </form>
      <template v-else>
        <h1 class="page-title">{{ space.title }}</h1>
        <button
          class="btn btn-text"
          :disabled="busy"
          @click="
            title = space.title;
            editing = true;
            deleting = false
          "
        >
          Rename
        </button>
        <button
          class="btn btn-text btn-icon"
          aria-label="Delete Space"
          title="Delete Space"
          :disabled="busy"
          @click="deleting = true"
        >
          <span class="material-symbols-outlined" aria-hidden="true">delete</span>
        </button>
      </template>
    </header>
    <div v-if="deleting" class="inline notice" role="alert">
      <p>Delete this Space? The original items will stay in Cookie.</p>
      <button
        class="btn btn-text btn-danger"
        :disabled="busy"
        @click="run('DELETE', { revision: space.revision })"
      >
        Delete permanently
      </button>
      <button class="btn btn-secondary" @click="deleting = false">Cancel</button>
    </div>
    <div v-if="error" role="alert" class="notice">
      {{ error }} <button class="btn btn-text" @click="emit('reload')">Reload Space</button>
    </div>
    <div class="columns">
      <div>
        <section class="ask">
          <h2 class="section-title">
            <span class="material-symbols-outlined" aria-hidden="true">auto_awesome</span> Ask this
            Space
          </h2>
          <p class="page-subtitle">
            Answers use only the saved items below. Add a suggestion to include it in answers.
          </p>
          <form class="inline" @submit.prevent="ask">
            <input
              v-model="question"
              class="field"
              placeholder="Ask a question…"
              aria-label="Ask this Space"
              maxlength="500"
              :disabled="busy"
            />
            <button
              class="btn btn-primary"
              :disabled="busy || !question.trim() || !space.items.length"
            >
              {{ asking ? 'Asking…' : 'Ask' }}
            </button>
          </form>
          <p v-if="answer" role="status" class="answer">{{ answer.answer }}</p>
        </section>
        <div class="items-heading">
          <h2 class="section-title">Saved items ({{ space.items.length }})</h2>
          <button
            v-if="additions.length"
            class="btn btn-secondary"
            :disabled="busy"
            @click="add(additions)"
          >
            Add from Bucket ({{ additions.length }})
          </button>
        </div>
        <p v-if="!space.items.length" class="page-subtitle">
          Search Cookie or add a suggestion to get started.
        </p>
        <ul aria-label="Saved items">
          <li v-for="item in space.items" :key="bucketItemKey(item)">
            <span v-if="item.unavailable" class="item">Unavailable {{ item.kind }}</span>
            <router-link v-else class="item" :to="spaceItemRoute(item)">
              <span class="tile material-symbols-outlined" aria-hidden="true">{{
                bucketItemIcon(item.kind)
              }}</span>
              <span class="text">
                <span v-if="sources.has(bucketItemKey(item))" class="number"
                  >[{{ sources.get(bucketItemKey(item)) }}]</span
                >
                {{ item.title }}
                <small>{{ bucketItemSubtitle(item) }}</small>
              </span>
            </router-link>
            <button
              class="btn btn-text btn-icon"
              :disabled="busy"
              :aria-label="`Remove ${item.title} from Space`"
              @click="remove(item)"
            >
              <span class="material-symbols-outlined" aria-hidden="true">close</span>
            </button>
          </li>
        </ul>
      </div>
      <section class="finder">
        <h2 class="section-title">Add items</h2>
        <input
          type="search"
          class="field"
          v-model="query"
          placeholder="Search Cookie…"
          aria-label="Search Cookie for items"
          maxlength="500"
        />
        <h3>{{ query.trim() ? 'Search results' : 'Suggested for this Space' }}</h3>
        <p v-if="searching" role="status" class="page-subtitle">Searching…</p>
        <p v-else-if="searchError" class="page-subtitle">
          Search unavailable. <button class="btn btn-text" @click="searchRetry++">Try again</button>
        </p>
        <p v-else-if="!suggestions.length" class="page-subtitle">
          {{ query.trim() ? 'No new matches.' : 'No suggestions right now.' }}
        </p>
        <ul v-else>
          <li v-for="item in suggestions" :key="bucketItemKey(item)">
            <router-link class="item" :to="spaceItemRoute(item)">
              <span class="material-symbols-outlined" aria-hidden="true">{{
                bucketItemIcon(item.kind)
              }}</span>
              <span class="text"
                >{{ item.title }}<small>{{ bucketItemSubtitle(item) }}</small></span
              >
            </router-link>
            <button
              class="btn btn-secondary btn-icon"
              :disabled="busy"
              :aria-label="`Add ${item.title} to Space`"
              @click="add([item])"
            >
              <span class="material-symbols-outlined" aria-hidden="true">add</span>
            </button>
          </li>
        </ul>
      </section>
    </div>
  </section>
</template>

<style scoped>
.workspace-header,
.items-heading,
.inline,
.item,
li,
.section-title {
  display: flex;
  align-items: center;
  gap: 10px;
}
.workspace-header,
.items-heading {
  flex-wrap: wrap;
  justify-content: space-between;
}
.workspace-header {
  margin-bottom: 24px;
}
.workspace-header :deep(.composer-emoji-btn) {
  font-size: 26px;
  width: 48px;
  height: 48px;
  background: var(--bg-input);
  border-radius: var(--radius-control);
}
.workspace-header :deep(.composer-emoji-popover) {
  top: 100%;
  bottom: auto;
  left: 0;
}
.page-title,
.inline,
.inline p {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.columns {
  display: grid;
  grid-template-columns: minmax(0, 1.8fr) minmax(260px, 1fr);
  gap: 32px;
  align-items: start;
}
.notice,
.ask,
.finder {
  padding: 20px;
  border-radius: var(--radius-card);
  background: var(--bg-card);
  border: 1px solid var(--border-color);
}
.notice,
.ask {
  margin-bottom: 24px;
}
.notice {
  flex-wrap: wrap;
}
.ask .material-symbols-outlined,
.number {
  color: var(--accent);
}
.ask .inline,
.finder .field,
.answer {
  margin-top: 14px;
}
.answer {
  font-size: 14px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.field {
  width: 100%;
  min-width: 0;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  font: inherit;
  font-size: 14px;
  color: var(--text-primary);
  background: var(--bg-input);
  padding: 9px 12px;
}
.field:focus {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
h3 {
  font-size: 14px;
  margin: 22px 0 8px;
}
ul {
  list-style: none;
  margin: 8px 0 0;
  padding: 0;
}
li {
  padding: 12px 0;
  border-bottom: 1px solid var(--border-color);
}
.item {
  flex: 1;
  min-width: 0;
  color: var(--text-primary);
  font-size: 14px;
  text-decoration: none;
}
.item:hover .text {
  color: var(--accent);
}
.item .material-symbols-outlined {
  font-size: 20px;
  color: var(--text-secondary);
}
.tile {
  padding: 10px;
  background: var(--bg-input);
  border-radius: var(--radius-control);
}
.text {
  overflow-wrap: anywhere;
  font-weight: 500;
}
small {
  display: block;
  margin-top: 4px;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 400;
}
@media (max-width: 1000px) {
  .columns {
    grid-template-columns: minmax(0, 1fr);
  }
  .workspace-header .inline {
    flex-wrap: wrap;
  }
  .finder {
    padding: 14px;
  }
}
</style>
