<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { SEARCH_API_URL } from '../lib/apiWorkers'
import { authHeaders } from '../lib/authHeaders'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import {
  SAVED_VIEW_FOLDERS,
  SAVED_VIEW_SCOPES,
  savedViewRoute,
  savedViewSearchQuery,
} from '../features/mail/savedViews'
import { searchQueryError } from '../lib/searchQueryError'
import { useSavedViewsStore } from '../stores/savedViews'

// The one create/edit form for saved mail views. Opened from Search ("Save
// as view", "Edit view"), the sidebar ("+", a view's Edit) and the command
// palette ("New saved view") through store.openEditor. The Worker is the
// only validator; its messages show here unchanged.
const PREVIEW_LIMIT = 5

const store = useSavedViewsStore()
const route = useRoute()
const router = useRouter()
const dialog = ref(null)
const nameInput = ref(null)
const preview = ref(null)
let previewSeq = 0

const SCOPE_HINTS = {
  all: 'Searches mail, documents, open tasks, events and files together.',
  mail: 'Words, "phrases", from:, to:, tag:, has:attachment, is:starred, is:unread, is:read, before:/after:YYYY-MM-DD, larger:/smaller:5M and filename:pdf. Combine them with OR, NOT (or -) and brackets.',
  documents: 'Searches document titles and contents. Supports tag: and is:starred.',
  tasks: 'Searches open task titles and descriptions.',
  events:
    'Searches event titles, locations and descriptions. Supports before: and after:YYYY-MM-DD.',
  files: 'Searches text inside uploaded files and email attachments.',
}

const editor = computed(() => store.editor)
const isEdit = computed(() => editor.value?.mode === 'edit')
const isMail = computed(() => (editor.value?.scope ?? 'mail') === 'mail')
const dialogTitle = computed(() => {
  if (isEdit.value) return 'Edit saved view'
  return isMail.value ? 'Save mail view' : 'Pin search'
})
const scopeHint = computed(() => SCOPE_HINTS[editor.value?.scope ?? 'mail'] ?? SCOPE_HINTS.mail)

watch(
  () => Boolean(store.editor),
  async (open) => {
    preview.value = null
    previewSeq++
    if (!open) {
      if (dialog.value?.open) dialog.value.close()
      return
    }
    await nextTick()
    if (!dialog.value?.open) dialog.value?.showModal()
    nameInput.value?.focus()
  },
  { immediate: true },
)

// The query, scope and folder feed the preview, so an edit makes it stale.
watch(
  () => [editor.value?.query, editor.value?.scope, editor.value?.folder],
  () => {
    preview.value = null
    previewSeq++
  },
)

function close() {
  store.closeEditor()
}

function previewRowLabel(row) {
  if (row.type === 'email') return row.subject || '(no subject)'
  if (row.type === 'task') return row.content || '(untitled task)'
  return row.title || '(untitled)'
}

async function runPreview() {
  const fields = editor.value
  if (!fields?.query.trim()) return
  const seq = ++previewSeq
  const scope = fields.scope ?? 'mail'
  preview.value = { loading: true, rows: [], error: '', scope }
  try {
    const params =
      scope === 'mail'
        ? new URLSearchParams({
            q: savedViewSearchQuery(fields.query, fields.folder),
            scope: 'mail',
            mode: 'keyword',
            limit: String(PREVIEW_LIMIT),
            offset: '0',
          })
        : new URLSearchParams({
            q: fields.query.trim(),
            scope,
            limit: String(PREVIEW_LIMIT),
            offset: '0',
          })
    if (scope === 'all' || scope === 'events') {
      params.set('timeZone', Intl.DateTimeFormat().resolvedOptions().timeZone)
    }
    const data = await jsonRequest(`${SEARCH_API_URL}/search?${params}`, {
      ...UNTRACKED,
      headers: await authHeaders(),
    })
    if (seq !== previewSeq) return
    const results = data.results ?? []
    preview.value = {
      loading: false,
      error: '',
      scope,
      rows: (scope === 'mail' ? results.filter((row) => row.type === 'email') : results).slice(
        0,
        PREVIEW_LIMIT,
      ),
      total: data.estimatedTotalHits ?? 0,
    }
  } catch (error) {
    if (seq !== previewSeq) return
    const queryError = searchQueryError(error)
    if (!queryError) console.error('Saved view preview failed:', error)
    preview.value = {
      loading: false,
      rows: [],
      scope,
      error: queryError ?? 'Could not preview this search.',
    }
  }
}

async function save({ asNew = false } = {}) {
  const fields = editor.value
  if (!fields) return
  const { name, query, scope, folder } = fields
  const payload = scope === 'mail' ? { name, query, folder } : { name, query, scope }
  const editing = isEdit.value && !asNew
  const wasOpen = editing && route.query.view === fields.id
  const view = editing
    ? await store.updateView(fields.id, payload, fields.base)
    : await store.createView(payload)
  if (!view) return
  store.closeEditor()
  // A new view opens straight away; an edited one only refreshes if it is
  // the view on screen, so its results match the new definition.
  if (!editing) router.push(savedViewRoute(view))
  else if (wasOpen) router.replace(savedViewRoute(view))
}
</script>

<template>
  <dialog
    ref="dialog"
    class="saved-view-editor"
    :aria-label="dialogTitle"
    @cancel.prevent="close"
    @click.stop
    @keydown.stop
  >
    <form v-if="editor" method="dialog" @submit.prevent="save()">
      <h2>{{ dialogTitle }}</h2>
      <p>
        {{
          isMail
            ? 'Saved mail views use keyword search. Choose the folder explicitly.'
            : 'Pinned searches appear in Saved views and open straight to matching results.'
        }}
      </p>
      <label>
        Name
        <input ref="nameInput" v-model="editor.name" type="text" maxlength="60" required />
      </label>
      <label>
        Search query
        <input v-model="editor.query" type="text" maxlength="470" required />
      </label>
      <label>
        Search in
        <select v-model="editor.scope">
          <option v-for="scope in SAVED_VIEW_SCOPES" :key="scope.value" :value="scope.value">
            {{ scope.label }}
          </option>
        </select>
      </label>
      <label v-if="isMail">
        Folder
        <select v-model="editor.folder">
          <option v-for="folder in SAVED_VIEW_FOLDERS" :key="folder.value" :value="folder.value">
            {{ folder.label }}
          </option>
        </select>
      </label>
      <p class="saved-view-editor-hint">{{ scopeHint }}</p>

      <div class="saved-view-preview">
        <button
          type="button"
          :disabled="!editor.query.trim() || preview?.loading"
          @click="runPreview"
        >
          Preview
        </button>
        <p v-if="preview?.loading" class="saved-view-preview-status">Searching…</p>
        <p v-else-if="preview?.error" class="saved-view-preview-status" role="alert">
          {{ preview.error }}
        </p>
        <template v-else-if="preview">
          <p class="saved-view-preview-status" role="status">
            {{
              preview.rows.length
                ? `About ${preview.total} matching ${preview.scope === 'mail' ? 'emails' : 'items'}. First ${preview.rows.length}:`
                : `No matching ${preview.scope === 'mail' ? 'emails' : 'items'}.`
            }}
          </p>
          <ul v-if="preview.rows.length" class="saved-view-preview-list">
            <li v-for="row in preview.rows" :key="`${row.type ?? 'row'}-${row.id}`">
              {{ previewRowLabel(row) }}
            </li>
          </ul>
        </template>
      </div>

      <p v-if="store.error" class="saved-view-editor-error" role="alert">{{ store.error }}</p>
      <button v-if="!store.loaded && !store.loading" type="button" @click="store.load()">
        Retry loading views
      </button>
      <div class="saved-view-editor-actions">
        <button type="button" @click="close">Cancel</button>
        <button
          v-if="isEdit"
          type="button"
          :disabled="store.saving || !store.loaded"
          @click="save({ asNew: true })"
        >
          Save as new view
        </button>
        <button type="submit" :disabled="store.saving || !store.loaded">
          {{ isEdit ? 'Save changes' : 'Save view' }}
        </button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
.saved-view-editor {
  width: min(480px, calc(100vw - 32px));
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  padding: 20px;
  background: var(--bg-card);
  color: var(--text-primary);
}

.saved-view-editor::backdrop {
  background: var(--backdrop);
}

.saved-view-editor h2 {
  margin: 0;
}

.saved-view-editor label {
  display: block;
  margin-top: 14px;
}

.saved-view-editor input,
.saved-view-editor select {
  display: block;
  box-sizing: border-box;
  width: 100%;
  margin-top: 5px;
  padding: 8px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-input);
  color: var(--text-primary);
  font: inherit;
}

.saved-view-editor-hint,
.saved-view-editor form > p,
.saved-view-preview-status {
  color: var(--text-secondary);
  font-size: 13px;
}

.saved-view-preview {
  margin-top: 8px;
}

.saved-view-preview-list {
  margin: 4px 0 0;
  padding-left: 18px;
  font-size: 13px;
}

.saved-view-preview-list li {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.saved-view-editor-error {
  color: var(--danger);
}

.saved-view-editor-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 16px;
}
</style>
