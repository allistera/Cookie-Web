<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, toRaw, watch } from 'vue'

import { MAX_ATTACHMENT_BYTES } from '../features/mail/attachmentLimits'
import {
  folderPath,
  pickKey,
  pickProblem,
  pickerTreeRows,
  searchDocumentsByKeyword,
  searchUploadedFiles,
  selectionSummary,
  warmDocumentPdf,
} from '../features/mail/cookieAttachments'
import { fileIcon, formatBytes } from '../features/documents/documentFiles'
import {
  attachmentDate,
  attachmentSummary,
  fetchEmailAttachments,
} from '../features/mail/emailAttachments'
import { useDocumentsStore } from '../stores/documents'
import { useDocumentFilesStore } from '../stores/documentFiles'
import { useInboxStore } from '../stores/inbox'
import { useToastStore } from '../stores/toasts'
import DocumentIcon from './DocumentIcon.vue'

// Attach from Cookie: the picker a message's Attach menu opens. Three tabs
// over what is already in Cookie (files uploaded to Documents, attachments
// of earlier emails, documents), one search box, and a tick per item. It only
// chooses: what is ticked is handed to the message that opened it, which
// attaches it.
const props = defineProps({
  // What the message already carries: rows with an id and size_bytes.
  attached: { type: Array, default: () => [] },
})
const emit = defineEmits(['attach', 'close'])

const documents = useDocumentsStore()
const fileStore = useDocumentFilesStore()
const inbox = useInboxStore()
const toasts = useToastStore()

const TABS = [
  {
    id: 'files',
    kind: 'file',
    label: 'Files',
    noun: 'files',
    hint: 'A copy is attached. The file stays in Documents.',
  },
  {
    id: 'email',
    kind: 'email',
    label: 'Email attachments',
    noun: 'email attachments',
    hint: 'The file is attached again from the email it came with.',
  },
  {
    id: 'documents',
    kind: 'document',
    label: 'Documents',
    noun: 'documents',
    hint: 'Attached as a PDF of the document as it is now. Later edits do not change it.',
  },
]
const DIRECTIONS = [
  { id: 'all', label: 'All' },
  { id: 'received', label: 'Received' },
  { id: 'sent', label: 'Sent' },
]
const SEARCH_DELAY_MS = 250
const MAX_MB = MAX_ATTACHMENT_BYTES / 1024 / 1024

const dialog = ref(null)
const searchInput = ref(null)
const tab = ref('files')
const activeTab = computed(() => TABS.find((entry) => entry.id === tab.value))

// What is typed, and the words searched for: typing waits a moment before it
// asks the server, clearing the box goes back to the tree at once.
const query = ref('')
const searchWords = ref('')
let searchTimer = null
watch(query, (value) => {
  clearTimeout(searchTimer)
  const words = value.trim()
  if (!words) {
    searchWords.value = ''
    return
  }
  searchTimer = setTimeout(() => (searchWords.value = words), SEARCH_DELAY_MS)
})

// Folders are one tree for files and documents, so a folder opened under one
// tab is open under the other.
const expandedIds = ref(new Set())
const workspaceFailed = ref(false)

const fileItems = computed(() =>
  Object.keys(fileStore.filePages).flatMap((key) =>
    fileStore.filesForFolder(key === 'root' ? null : key),
  ),
)
function filePageFor(id) {
  const page = fileStore.filePages[id]
  return page ? { loaded: page.loaded, loading: page.loading } : { loaded: false, loading: false }
}
function documentPageFor(id) {
  // A workspace served whole has every document already; one served in pages
  // loads a folder when it is opened.
  return documents.workspacePaged ? (documents.pageFor({ folder: id }) ?? { loaded: false }) : null
}

function loadFolders(ids) {
  if (tab.value === 'files') {
    for (const id of ids) void fileStore.loadFiles(id === 'root' ? null : id)
  } else if (tab.value === 'documents' && documents.workspacePaged) {
    for (const id of ids) {
      if (!documents.pageFor({ folder: id })?.loaded)
        void documents.loadDocumentPage({ folder: id })
    }
  }
}

function toggleFolder(id) {
  const next = new Set(expandedIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expandedIds.value = next
  if (next.has(id)) loadFolders([id])
}

function loadMore(row) {
  const id = row.item.id
  if (tab.value === 'files') {
    return fileStore.loadFiles(id === 'root' ? null : id, { force: true })
  }
  return documents.pageFor({ folder: id })?.nextCursor
    ? documents.loadDocumentPage({ folder: id }, { more: true })
    : documents.loadDocumentPage({ folder: id })
}

// Email attachments: the list of the Email attachments folder, newest first.
const emailDirection = ref('all')
const emailItems = ref([])
const emailCursor = ref(null)
const emailLoading = ref(false)
const emailLoadingOlder = ref(false)
const emailError = ref('')
// Bumped by every fresh list, so a slower answer for the previous search or
// side is dropped instead of landing in the new one.
let emailGeneration = 0

async function loadEmail() {
  const generation = ++emailGeneration
  emailLoading.value = true
  emailError.value = ''
  try {
    const page = await fetchEmailAttachments({
      direction: emailDirection.value,
      q: searchWords.value,
    })
    if (generation !== emailGeneration) return
    emailItems.value = page.attachments
    emailCursor.value = page.nextCursor
  } catch (error) {
    if (generation !== emailGeneration) return
    console.error('Failed to load email attachments:', error)
    emailItems.value = []
    emailCursor.value = null
    emailError.value = 'Could not load your email attachments.'
  } finally {
    if (generation === emailGeneration) emailLoading.value = false
  }
}

async function loadOlderEmail() {
  if (!emailCursor.value || emailLoadingOlder.value) return
  const generation = emailGeneration
  emailLoadingOlder.value = true
  try {
    const page = await fetchEmailAttachments({
      direction: emailDirection.value,
      q: searchWords.value,
      before: emailCursor.value,
    })
    if (generation !== emailGeneration) return
    emailItems.value = [...emailItems.value, ...page.attachments]
    emailCursor.value = page.nextCursor
  } catch (error) {
    console.error('Failed to load older email attachments:', error)
    if (generation === emailGeneration) {
      toasts.notify('Could not load older attachments. Please try again.', 'error')
    }
  } finally {
    emailLoadingOlder.value = false
  }
}

// A search of files or documents: a flat list from every folder.
const searchResults = ref([])
const searchTruncated = ref(false)
const searchLoading = ref(false)
const searchError = ref('')
let searchGeneration = 0

async function runSearch() {
  const generation = ++searchGeneration
  const words = searchWords.value
  searchLoading.value = true
  searchError.value = ''
  searchResults.value = []
  searchTruncated.value = false
  try {
    if (tab.value === 'files') {
      const found = await searchUploadedFiles(words)
      if (generation !== searchGeneration) return
      searchResults.value = found.files
      searchTruncated.value = found.truncated
    } else {
      const found = await searchDocumentsByKeyword(words)
      if (generation !== searchGeneration) return
      searchResults.value = found
    }
  } catch (error) {
    if (generation !== searchGeneration) return
    console.error('Attach from Cookie search failed:', error)
    searchError.value = `Could not search your ${activeTab.value.noun}.`
  } finally {
    if (generation === searchGeneration) searchLoading.value = false
  }
}

function refresh() {
  // Whatever was being fetched for the previous tab or words is stale now.
  searchGeneration += 1
  searchLoading.value = false
  if (tab.value === 'email') return loadEmail()
  if (searchWords.value) return runSearch()
  loadFolders(['root', ...expandedIds.value])
}
watch([tab, searchWords, emailDirection], refresh)
// A document is attached as a PDF: fetch the code that makes one while the
// documents are on screen, not when Attach is pressed. A failure is left to
// the attach, which says why.
watch(tab, (value) => value === 'documents' && warmDocumentPdf())

async function loadWorkspace() {
  workspaceFailed.value = false
  workspaceFailed.value = !(await documents.loadWorkspace())
  if (!workspaceFailed.value) refresh()
}

// What is ticked, in the order it was ticked: key -> { kind, item }.
const picked = ref(new Map())
const attachedIds = computed(() => new Set(props.attached.map((attachment) => attachment.id)))

const DAY_FMT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
const DAY_YEAR_FMT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})
function formatDay(attachment) {
  const date = attachmentDate(attachment)
  if (!date) return ''
  return (date.getFullYear() === new Date().getFullYear() ? DAY_FMT : DAY_YEAR_FMT).format(date)
}

function itemRow(kind, item, depth, where = '') {
  const row = { kind: 'item', pick: kind, item, depth, key: pickKey(kind, item.id) }
  if (kind === 'file') {
    row.name = item.name
    row.icon = fileIcon(item.mime_type)
    row.meta = where
    row.size = formatBytes(item.size_bytes)
  } else if (kind === 'email') {
    row.name = item.filename || 'Untitled attachment'
    row.icon = fileIcon(item.contentType)
    row.meta = attachmentSummary(item)
    row.size = (item.sizeBytes ?? null) === null ? '' : formatBytes(item.sizeBytes)
    row.date = formatDay(item)
  } else {
    row.name = item.title || 'Untitled'
    row.meta = where
    row.size = 'PDF'
  }
  row.problem = pickProblem(kind, item, attachedIds.value)
  return row
}

const isSearching = computed(() => tab.value !== 'email' && Boolean(searchWords.value))

const rows = computed(() => {
  const kind = activeTab.value.kind
  if (tab.value === 'email') return emailItems.value.map((item) => itemRow(kind, item, 0))
  if (isSearching.value) {
    return searchResults.value.map((item) =>
      itemRow(kind, item, 0, folderPath(documents.folders, item.folder_id ?? null)),
    )
  }
  const tree =
    tab.value === 'files'
      ? pickerTreeRows(documents.folders, fileItems.value, expandedIds.value, filePageFor)
      : pickerTreeRows(documents.folders, documents.documents, expandedIds.value, documentPageFor)
  return tree.map((row) =>
    row.kind === 'item'
      ? itemRow(kind, row.item, row.depth)
      : { ...row, key: `${row.kind}:${row.item.id}` },
  )
})

const listError = computed(() => {
  if (tab.value === 'email') return emailError.value
  if (isSearching.value) return searchError.value
  return workspaceFailed.value ? 'Could not load Documents.' : ''
})
const listLoading = computed(() => {
  if (tab.value === 'email') return emailLoading.value
  if (isSearching.value) return searchLoading.value
  return !documents.isLoaded
})
const emptyText = computed(() => {
  if (searchWords.value) return `No ${activeTab.value.noun} match “${searchWords.value}”.`
  if (tab.value === 'files') {
    return 'No uploaded files yet. Files you upload to Documents can be attached from here.'
  }
  if (tab.value === 'documents') return 'No documents yet.'
  if (emailDirection.value === 'received') return 'No files received by email yet.'
  if (emailDirection.value === 'sent') return 'No files sent by email yet.'
  return 'No email attachments yet.'
})
const note = computed(() =>
  isSearching.value && searchTruncated.value
    ? 'Showing the first 100 matches. Add a word to narrow them down.'
    : '',
)

function moreLabel(row) {
  if (row.loading) return 'Loading…'
  return tab.value === 'files' ? 'Try again' : 'More documents'
}

function retry() {
  if (!isSearching.value && tab.value !== 'email') return loadWorkspace()
  return refresh()
}

function toggle(row, checked) {
  const next = new Map(picked.value)
  if (checked) next.set(row.key, { kind: row.pick, item: row.item })
  else next.delete(row.key)
  picked.value = next
}

const summary = computed(() => selectionSummary([...picked.value.values()], props.attached))
const summaryText = computed(() => {
  const { count, bytes, unsized, problem } = summary.value
  if (problem) return problem
  if (!count) return 'Choose what to attach.'
  const pdfs = unsized ? `, plus ${unsized} ${unsized === 1 ? 'PDF' : 'PDFs'}` : ''
  return `${count} selected · ${formatBytes(bytes)} of ${MAX_MB} MB${pdfs}`
})
const submitLabel = computed(() => {
  const { count } = summary.value
  if (!count) return 'Attach'
  return `Attach ${count} ${count === 1 ? 'file' : 'files'}`
})

function close() {
  dialog.value?.close()
  emit('close')
}

function submit() {
  if (!summary.value.count || summary.value.problem) return
  emit(
    'attach',
    [...picked.value.values()].map(({ kind, item }) => ({ kind, item: toRaw(item) })),
  )
  close()
}

// Someone else signing in on this browser leaves a list that is not theirs.
watch(() => inbox.composeOwnerSub, close, { flush: 'sync' })

onMounted(async () => {
  dialog.value?.showModal()
  await nextTick()
  searchInput.value?.focus()
  await loadWorkspace()
})
onBeforeUnmount(() => {
  clearTimeout(searchTimer)
  emailGeneration += 1
  searchGeneration += 1
})
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="attach-cookie-dialog"
      aria-label="Attach from Cookie"
      @cancel.prevent="close"
      @keydown.stop
    >
      <header class="attach-cookie-header">
        <h2>Attach from Cookie</h2>
        <button type="button" class="attach-cookie-close" aria-label="Close" @click="close">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>

      <div class="attach-cookie-tabs segmented" role="tablist" aria-label="Attach from">
        <button
          v-for="entry in TABS"
          :key="entry.id"
          type="button"
          role="tab"
          :aria-selected="tab === entry.id"
          :class="{ active: tab === entry.id }"
          @click="tab = entry.id"
        >
          {{ entry.label }}
        </button>
      </div>

      <div class="attach-cookie-controls">
        <label class="attach-cookie-search">
          <span class="material-symbols-outlined" aria-hidden="true">search</span>
          <input
            ref="searchInput"
            v-model="query"
            type="search"
            :placeholder="`Search ${activeTab.noun}`"
            :aria-label="`Search ${activeTab.noun}`"
            autocomplete="off"
          />
        </label>
        <div
          v-if="tab === 'email'"
          class="attach-cookie-directions segmented"
          role="group"
          aria-label="Show"
        >
          <button
            v-for="option in DIRECTIONS"
            :key="option.id"
            type="button"
            :class="{ active: emailDirection === option.id }"
            :aria-pressed="emailDirection === option.id"
            @click="emailDirection = option.id"
          >
            {{ option.label }}
          </button>
        </div>
      </div>
      <p class="attach-cookie-hint">{{ activeTab.hint }}</p>

      <div class="attach-cookie-list" role="tabpanel" :aria-label="activeTab.label">
        <div v-if="listError" class="attach-cookie-error" role="alert">
          <p>{{ listError }}</p>
          <button type="button" class="btn btn-secondary" @click="retry">Try again</button>
        </div>
        <p v-else-if="listLoading" class="attach-cookie-loading" role="status">Loading…</p>
        <p v-else-if="!rows.length" class="attach-cookie-none">{{ emptyText }}</p>
        <template v-else>
          <template v-for="row in rows" :key="row.key">
            <button
              v-if="row.kind === 'folder'"
              type="button"
              class="attach-cookie-row attach-cookie-folder"
              :data-depth="row.depth"
              :style="{ paddingLeft: `${10 + row.depth * 18}px` }"
              :aria-expanded="row.expanded"
              @click="toggleFolder(row.item.id)"
            >
              <span class="material-symbols-outlined attach-cookie-arrow" aria-hidden="true">
                {{ row.expanded ? 'keyboard_arrow_down' : 'keyboard_arrow_right' }}
              </span>
              <span v-if="row.item.emoji" class="attach-cookie-emoji" aria-hidden="true">{{
                row.item.emoji
              }}</span>
              <span v-else class="material-symbols-outlined attach-cookie-icon" aria-hidden="true"
                >folder</span
              >
              <span class="attach-cookie-name" :title="row.item.title">{{ row.item.title }}</span>
            </button>
            <button
              v-else-if="row.kind === 'more'"
              type="button"
              class="attach-cookie-row attach-cookie-more"
              :data-depth="row.depth"
              :style="{ paddingLeft: `${36 + row.depth * 18}px` }"
              :disabled="row.loading"
              @click="loadMore(row)"
            >
              {{ moreLabel(row) }}
            </button>
            <p
              v-else-if="row.kind === 'empty'"
              class="attach-cookie-row attach-cookie-empty"
              :data-depth="row.depth"
              :style="{ paddingLeft: `${36 + row.depth * 18}px` }"
            >
              Nothing in this folder
            </p>
            <label
              v-else
              class="attach-cookie-row attach-cookie-item"
              :class="{ 'is-disabled': row.problem, 'is-picked': picked.has(row.key) }"
              :data-depth="row.depth"
              :style="{ paddingLeft: `${10 + row.depth * 18}px` }"
            >
              <input
                type="checkbox"
                :checked="picked.has(row.key)"
                :disabled="Boolean(row.problem)"
                @change="toggle(row, $event.target.checked)"
              />
              <DocumentIcon
                v-if="row.pick === 'document'"
                class="attach-cookie-emoji"
                :value="row.item.emoji"
                fallback="📄"
              />
              <span
                v-else
                class="material-symbols-outlined attach-cookie-icon"
                aria-hidden="true"
                >{{ row.icon }}</span
              >
              <span class="attach-cookie-main">
                <span class="attach-cookie-name" :title="row.name">{{ row.name }}</span>
                <span v-if="row.meta" class="attach-cookie-meta" :title="row.meta">{{
                  row.meta
                }}</span>
              </span>
              <span v-if="row.problem" class="attach-cookie-problem">{{ row.problem }}</span>
              <span class="attach-cookie-size">{{ row.size }}</span>
              <span v-if="row.date" class="attach-cookie-date">{{ row.date }}</span>
            </label>
          </template>
          <button
            v-if="tab === 'email' && emailCursor"
            type="button"
            class="attach-cookie-row attach-cookie-more"
            :disabled="emailLoadingOlder"
            @click="loadOlderEmail"
          >
            {{ emailLoadingOlder ? 'Loading…' : 'Older attachments' }}
          </button>
        </template>
        <p v-if="note" class="attach-cookie-note">{{ note }}</p>
      </div>

      <footer class="attach-cookie-footer">
        <p class="attach-cookie-summary" :class="{ 'is-problem': summary.problem }" role="status">
          {{ summaryText }}
        </p>
        <button type="button" class="btn btn-secondary" @click="close">Cancel</button>
        <button
          type="button"
          class="btn btn-primary attach-cookie-submit"
          :disabled="!summary.count || Boolean(summary.problem)"
          @click="submit"
        >
          {{ submitLabel }}
        </button>
      </footer>
    </dialog>
  </Teleport>
</template>

<style scoped>
.attach-cookie-dialog {
  width: min(640px, calc(100vw - 32px));
  height: min(620px, calc(100dvh - 48px));
  box-sizing: border-box;
  /* The page's reset zeroes every margin, including the one that centres a
     modal dialog. */
  margin: auto;
  padding: 0;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background: var(--bg-dialog);
  color: var(--text-primary);
  box-shadow: var(--shadow-md);
}
.attach-cookie-dialog[open] {
  display: flex;
  flex-direction: column;
}
.attach-cookie-dialog::backdrop {
  background: var(--backdrop);
}
.attach-cookie-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 20px 12px;
}
.attach-cookie-header h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
}
.attach-cookie-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: 0;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}
.attach-cookie-close:hover,
.attach-cookie-close:focus-visible {
  outline: none;
  background: var(--bg-hover);
  color: var(--text-primary);
}
.attach-cookie-tabs {
  align-self: flex-start;
  margin: 0 20px;
}
.attach-cookie-controls {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 20px 0;
}
.attach-cookie-search {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  height: 34px;
  padding: 0 10px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  background: var(--bg-input);
  color: var(--text-secondary);
}
.attach-cookie-search:focus-within {
  border-color: var(--accent);
}
.attach-cookie-search .material-symbols-outlined {
  font-size: 18px;
}
.attach-cookie-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  font-size: 14px;
}
.attach-cookie-hint {
  margin: 0;
  padding: 8px 20px 10px;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.4;
}
.attach-cookie-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 6px 12px;
  border-top: 1px solid var(--border-color);
  border-bottom: 1px solid var(--border-color);
}
.attach-cookie-row {
  display: flex;
  align-items: center;
  gap: 8px;
  box-sizing: border-box;
  width: 100%;
  min-height: 36px;
  margin: 0;
  padding: 4px 10px;
  border: 0;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  font-size: 14px;
  text-align: left;
}
button.attach-cookie-row,
label.attach-cookie-row {
  cursor: pointer;
}
button.attach-cookie-row:hover:not(:disabled),
button.attach-cookie-row:focus-visible,
label.attach-cookie-row:hover,
label.attach-cookie-row:focus-within {
  outline: none;
  background: var(--bg-hover);
}
.attach-cookie-item.is-picked {
  background: color-mix(in srgb, var(--accent) 10%, transparent);
}
.attach-cookie-item.is-disabled {
  color: var(--text-secondary);
  cursor: default;
}
.attach-cookie-item.is-disabled:hover {
  background: transparent;
}
.attach-cookie-item input {
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  margin: 0 2px;
  accent-color: var(--accent);
}
.attach-cookie-arrow,
.attach-cookie-icon {
  flex-shrink: 0;
  color: var(--text-secondary);
  font-size: 20px;
}
.attach-cookie-emoji {
  flex-shrink: 0;
  width: 20px;
  font-size: 15px;
  text-align: center;
}
.attach-cookie-main {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.attach-cookie-name,
.attach-cookie-meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.attach-cookie-folder .attach-cookie-name {
  flex: 1;
  min-width: 0;
  font-weight: 500;
}
.attach-cookie-meta,
.attach-cookie-size,
.attach-cookie-date {
  color: var(--text-secondary);
  font-size: 12px;
}
.attach-cookie-size,
.attach-cookie-date,
.attach-cookie-problem {
  flex-shrink: 0;
  white-space: nowrap;
}
.attach-cookie-problem {
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--bg-hover);
  color: var(--text-secondary);
  font-size: 12px;
}
.attach-cookie-more {
  color: var(--text-blue);
  font-size: 13px;
  font-weight: 500;
}
.attach-cookie-more:disabled {
  color: var(--text-secondary);
  cursor: default;
}
.attach-cookie-empty,
.attach-cookie-none,
.attach-cookie-loading,
.attach-cookie-note,
.attach-cookie-error {
  color: var(--text-secondary);
  font-size: 13px;
}
.attach-cookie-none,
.attach-cookie-loading,
.attach-cookie-error {
  margin: 0;
  padding: 32px 16px;
  text-align: center;
}
.attach-cookie-error p {
  margin: 0 0 12px;
}
.attach-cookie-note {
  margin: 0;
  padding: 10px;
}
.attach-cookie-footer {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 20px;
}
.attach-cookie-summary {
  flex: 1;
  min-width: 0;
  margin: 0;
  color: var(--text-secondary);
  font-size: 13px;
}
.attach-cookie-summary.is-problem {
  color: var(--danger);
}
@media (max-width: 520px) {
  .attach-cookie-controls {
    flex-direction: column;
    align-items: stretch;
  }
  /* In a column the search box would shrink to nothing if it kept growing. */
  .attach-cookie-search {
    flex: none;
  }
  .attach-cookie-directions {
    align-self: flex-start;
  }
  .attach-cookie-date {
    display: none;
  }
  .attach-cookie-footer {
    flex-wrap: wrap;
  }
  .attach-cookie-summary {
    flex-basis: 100%;
  }
}
</style>
