<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import DocumentIcon from './DocumentIcon.vue'
import FileThumbnail from './FileThumbnail.vue'
import { useDocumentsStore } from '../stores/documents'
import { useDocumentFilesStore } from '../stores/documentFiles'
import {
  confirmDocumentDelete,
  confirmFolderDelete,
} from '../features/documents/documentDeleteConfirmation'
import {
  fileKind,
  folderBreadcrumb,
  folderContents,
  formatBytes,
  hasDraggedFiles,
  isPreviewable,
} from '../features/documents/documentFiles'
import { getStoredLayout, saveLayout } from '../features/documents/documentsLayout'
import {
  EMAIL_ATTACHMENTS_ROUTE,
  EMAIL_ATTACHMENTS_TITLE,
  openSourceEmail,
} from '../features/mail/emailAttachments'
import { useInboxStore } from '../stores/inbox'

// One folder at a time: its subfolders, documents and uploaded files as
// cards or rows. Documents come from the store's existing per-folder page;
// files from the store's file pages. Starred, tag and search views are not
// this component's job — they keep the flat table in DocumentsView.
const props = defineProps({ folderId: { type: String, default: null } })
const store = useDocumentsStore()
const fileStore = useDocumentFilesStore()
const router = useRouter()

const layout = ref(getStoredLayout())
function setLayout(value) {
  layout.value = value
  saveLayout(value)
}

const pageScope = computed(() => ({ folder: props.folderId ?? 'root' }))
// A paged workspace keeps the DOM bounded the way the table did: 100
// documents at a time, Older/Newer moving through the folder's page.
const PAGE_SIZE = 100
const offset = ref(0)
// Bumped whenever the folder changes and the offset resets.
let pageGeneration = 0
const pagedIds = computed(() =>
  store.workspacePaged ? (store.pageFor(pageScope.value)?.ids ?? []) : [],
)
watch(
  () => pagedIds.value.length,
  (length) => {
    if (length > 0 && offset.value >= length) {
      offset.value = Math.floor((length - 1) / PAGE_SIZE) * PAGE_SIZE
    }
  },
)
const documents = computed(() =>
  store.workspacePaged
    ? store.documentsForPage(pageScope.value).slice(offset.value, offset.value + PAGE_SIZE)
    : store.documents.filter((doc) => (doc.folder_id ?? null) === (props.folderId ?? null)),
)
const hasOlder = computed(
  () =>
    store.workspacePaged &&
    (Boolean(store.pageFor(pageScope.value)?.nextCursor) ||
      offset.value + PAGE_SIZE < pagedIds.value.length),
)
async function olderDocuments() {
  if (offset.value + PAGE_SIZE >= pagedIds.value.length) {
    // A folder switch mid-load resets the offset for the new folder; don't
    // skip its first page by advancing it with this folder's result. A
    // generation counter also catches leaving and returning to this folder.
    const generation = pageGeneration
    await store.loadDocumentPage(pageScope.value, { more: true })
    if (generation !== pageGeneration) return
  }
  if (offset.value + PAGE_SIZE < pagedIds.value.length) offset.value += PAGE_SIZE
}
function newerDocuments() {
  offset.value = Math.max(0, offset.value - PAGE_SIZE)
}
const files = computed(() => fileStore.filesForFolder(props.folderId))
const items = computed(() =>
  folderContents(store.folders, documents.value, files.value, props.folderId),
)
const uploads = computed(() =>
  fileStore.uploads.filter((upload) => (upload.folder_id ?? null) === (props.folderId ?? null)),
)
const crumbs = computed(() => folderBreadcrumb(store.folders, props.folderId))
const filePage = computed(() => fileStore.filePages[props.folderId ?? 'root'])
const loading = computed(
  () => (store.pageFor(pageScope.value)?.loading ?? false) || (filePage.value?.loading ?? false),
)

function load(force = false) {
  void store.loadDocumentPage(pageScope.value, { force })
  void fileStore.loadFiles(props.folderId, { force })
}
watch(
  () => props.folderId,
  () => {
    pageGeneration += 1
    offset.value = 0
    load()
  },
  { immediate: true },
)

function folderRoute(id) {
  return id ? { path: '/documents', query: { folder: id } } : { path: '/documents' }
}

// The built-in Email attachments folder sits first in the root. It lists the
// mailbox's files rather than holding anything, so it has no menu, cannot be
// renamed or deleted and takes no drops.
const isRoot = computed(() => (props.folderId ?? null) === null)
const isEmpty = computed(() => !items.value.length && !uploads.value.length)
function openEmailAttachments() {
  return router.push(EMAIL_ATTACHMENTS_ROUTE)
}
function onEmailAttachmentsKeydown(event) {
  if (event.key !== 'Enter') return
  event.preventDefault()
  void openEmailAttachments()
}

async function download(file) {
  try {
    const blob = await fileStore.fetchFileBlob(file.id)
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = file.name
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch (error) {
    store.notify(error.message || 'Download failed.', 'error')
  }
}

// A document's background colour; folders and files have none.
function tintOf(entry) {
  return entry.kind === 'document' ? entry.item.color || null : null
}

function open(entry) {
  menuFor.value = null
  if (entry.kind === 'folder') return router.push(folderRoute(entry.id))
  if (entry.kind === 'document') return router.push(`/documents/${entry.id}`)
  if (isPreviewable(entry.item.mime_type)) return router.push(`/documents/file/${entry.id}`)
  return download(entry.item)
}

// Selection and keyboard: single click selects, Enter or double click opens.
const selectedId = ref(null)
function onItemKeydown(entry, event) {
  if (event.key === 'Enter' && renamingId.value !== entry.id) {
    event.preventDefault()
    void open(entry)
  }
}

// Kebab menu: one open at a time, closed by outside click or Escape.
const menuFor = ref(null)
const moveTargetsFor = ref(null)
function toggleMenu(entry) {
  moveTargetsFor.value = null
  menuFor.value = menuFor.value === entry.id ? null : entry.id
}
function onDocumentClick(event) {
  if (!event.composedPath().some((node) => node.classList?.contains('browser-menu-wrap'))) {
    menuFor.value = null
    moveTargetsFor.value = null
  }
}
function onKeydown(event) {
  if (event.key === 'Escape') {
    menuFor.value = null
    moveTargetsFor.value = null
  }
}
onMounted(() => {
  document.addEventListener('click', onDocumentClick)
  document.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => {
  document.removeEventListener('click', onDocumentClick)
  document.removeEventListener('keydown', onKeydown)
})

// Rename: inline input on the item, like the sidebar's folder rename.
const renamingId = ref(null)
const renameValue = ref('')
const renameInput = ref(null)
async function startRename(entry) {
  menuFor.value = null
  renamingId.value = entry.id
  renameValue.value = entry.name
  await nextTick()
  const element = Array.isArray(renameInput.value) ? renameInput.value[0] : renameInput.value
  element?.select?.()
}
function submitRename(entry) {
  if (renamingId.value !== entry.id) return
  renamingId.value = null
  const name = renameValue.value.trim()
  if (!name || name === entry.name) return
  if (entry.kind === 'folder') return store.renameFolder(entry.id, name)
  if (entry.kind === 'document') return store.updateDocumentMeta(entry.id, { title: name })
  return fileStore.renameFile(entry.id, name)
}

async function remove(entry) {
  menuFor.value = null
  if (entry.kind === 'folder') {
    if (!confirmFolderDelete(entry.item)) return
    return store.deleteFolder(entry.id)
  }
  if (entry.kind === 'document') {
    if (!confirmDocumentDelete(entry.item)) return
    return store.deleteDocument(entry.id)
  }
  if (!window.confirm(`Delete file "${entry.name}"?\n\nThis action cannot be undone.`)) return
  return fileStore.deleteFile(entry.id)
}

// Move to: every folder with its path, plus the root.
const folderPaths = computed(() =>
  store.folders
    .map((folder) => ({
      id: folder.id,
      path: folderBreadcrumb(store.folders, folder.id)
        .slice(1)
        .map((crumb) => crumb.title)
        .join(' / '),
    }))
    .sort((a, b) => a.path.localeCompare(b.path)),
)
function moveTo(entry, folderId) {
  moveTargetsFor.value = null
  menuFor.value = null
  if (entry.kind === 'document') return store.moveDocument(entry.id, folderId)
  return fileStore.moveFile(entry.id, folderId)
}
// The document opens with its Version history panel (DocumentsView reads
// and drops ?history=1).
function openHistory(entry) {
  menuFor.value = null
  return router.push(`/documents/${entry.id}?history=1`)
}

function toggleStar(entry) {
  menuFor.value = null
  return store.toggleStar(entry.id)
}
// A file saved from an email attachment: its email, opened in the reader.
function openEmail(entry) {
  menuFor.value = null
  return openSourceEmail({ files: fileStore, inbox: useInboxStore(), router }, entry.item)
}
function downloadFromMenu(entry) {
  menuFor.value = null
  return download(entry.item)
}

// Drag and drop: items carry "<kind>:<id>" so the sidebar tree can accept
// them too; folder cards accept document and file moves, and files dragged in
// from outside the page, which upload into that folder. A file dropped
// anywhere else is the view's: DocumentsView uploads it into the open folder
// and skips a drop a folder card has already taken (defaultPrevented), which
// is why file drags are left to bubble here.
const dropTargetId = ref(undefined)
function onDragStart(entry, event) {
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', `${entry.kind}:${entry.id}`)
}
function onFolderDragOver(entry, event) {
  if (entry.kind !== 'folder') return
  const files = hasDraggedFiles(event)
  event.preventDefault()
  if (!files) event.stopPropagation()
  event.dataTransfer.dropEffect = files ? 'copy' : 'move'
  dropTargetId.value = entry.id
}
function onFolderDrop(entry, event) {
  if (entry.kind !== 'folder') return
  event.preventDefault()
  dropTargetId.value = undefined
  if (hasDraggedFiles(event)) {
    void fileStore.uploadDropped(event.dataTransfer, entry.id)
    return
  }
  event.stopPropagation()
  const [kind, id] = String(event.dataTransfer.getData('text/plain')).split(':')
  if (kind === 'document' && id) void store.moveDocument(id, entry.id)
  else if (kind === 'file' && id) void fileStore.moveFile(id, entry.id)
}
const fileInput = ref(null)
function onFilesChosen(event) {
  const chosen = Array.from(event.target.files ?? [])
  event.target.value = ''
  if (chosen.length) void fileStore.uploadFiles(chosen, props.folderId)
}

function kindLabel(entry) {
  if (entry.kind === 'folder') return 'Folder'
  if (entry.kind === 'document') return 'Document'
  return fileKind(entry.item.mime_type)
}
const UPDATED_FMT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})
function detail(entry) {
  if (entry.kind === 'file') return formatBytes(entry.item.size_bytes)
  if (entry.kind === 'document' && entry.item.updated_at) {
    const updated = new Date(entry.item.updated_at)
    // Intl.DateTimeFormat throws on an invalid date, unlike toLocaleString.
    if (!Number.isNaN(updated.getTime())) return UPDATED_FMT.format(updated)
  }
  return ''
}
</script>

<template>
  <section class="documents-browser" :class="`layout-${layout}`" aria-label="Folder contents">
    <header class="browser-toolbar">
      <nav class="browser-breadcrumb" aria-label="Folder path">
        <button type="button" class="browser-refresh" aria-label="Refresh" @click="load(true)">
          <span class="material-symbols-outlined" aria-hidden="true">refresh</span>
        </button>
        <template v-for="(crumb, index) in crumbs" :key="crumb.id ?? 'root'">
          <span v-if="index" class="crumb-separator" aria-hidden="true">›</span>
          <router-link v-if="index < crumbs.length - 1" :to="folderRoute(crumb.id)">
            {{ crumb.title }}
          </router-link>
          <span v-else aria-current="location">{{ crumb.title }}</span>
        </template>
      </nav>
      <div class="browser-actions">
        <button
          type="button"
          class="btn btn-secondary browser-upload"
          aria-label="Upload files"
          @click="fileInput.click()"
        >
          <span class="material-symbols-outlined" aria-hidden="true">upload_file</span>
          <span>Upload</span>
        </button>
        <input ref="fileInput" type="file" multiple hidden @change="onFilesChosen" />
        <div class="layout-toggle segmented" role="group" aria-label="Layout">
          <button
            type="button"
            :class="{ active: layout === 'list' }"
            :aria-pressed="layout === 'list'"
            aria-label="List view"
            @click="setLayout('list')"
          >
            <span class="material-symbols-outlined" aria-hidden="true">view_list</span>
          </button>
          <button
            type="button"
            :class="{ active: layout === 'grid' }"
            :aria-pressed="layout === 'grid'"
            aria-label="Grid view"
            @click="setLayout('grid')"
          >
            <span class="material-symbols-outlined" aria-hidden="true">grid_view</span>
          </button>
        </div>
      </div>
    </header>

    <p v-if="filePage?.error" class="browser-error" role="alert">
      {{ filePage.error }}
      <button type="button" class="btn btn-secondary" @click="load(true)">Retry</button>
    </p>

    <ul v-if="isRoot || !isEmpty" class="browser-items" :aria-busy="loading">
      <li
        v-if="isRoot"
        class="browser-item"
        :class="{ selected: selectedId === 'email-attachments' }"
        data-kind="email-attachments"
        tabindex="0"
        @click="selectedId = 'email-attachments'"
        @dblclick="openEmailAttachments"
        @keydown="onEmailAttachmentsKeydown"
      >
        <span class="item-icon item-folder material-symbols-outlined" aria-hidden="true"
          >folder</span
        >
        <span class="item-name">{{ EMAIL_ATTACHMENTS_TITLE }}</span>
        <span class="item-kind">Folder</span>
        <span class="item-detail">From your email</span>
      </li>

      <li
        v-for="upload in uploads"
        :key="upload.id"
        class="browser-item upload-item"
        data-kind="upload"
        :class="`upload-${upload.status}`"
      >
        <span class="item-icon material-symbols-outlined" aria-hidden="true">upload_file</span>
        <span class="item-name">{{ upload.name }}</span>
        <span v-if="upload.status === 'uploading'" class="item-kind" role="status">Uploading…</span>
        <template v-else>
          <span class="item-kind item-error" role="alert">{{ upload.error }}</span>
          <button
            type="button"
            class="item-dismiss"
            aria-label="Dismiss"
            @click="fileStore.dismissUpload(upload.id)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">close</span>
          </button>
        </template>
      </li>

      <li
        v-for="entry in items"
        :key="`${entry.kind}:${entry.id}`"
        class="browser-item"
        :class="{
          selected: selectedId === entry.id,
          'drop-target': dropTargetId === entry.id,
          tinted: tintOf(entry),
        }"
        :style="tintOf(entry) ? { '--doc-tint': tintOf(entry) } : undefined"
        :data-kind="entry.kind"
        :data-id="entry.id"
        tabindex="0"
        :draggable="entry.kind !== 'folder'"
        @click="selectedId = entry.id"
        @dblclick="open(entry)"
        @keydown="onItemKeydown(entry, $event)"
        @dragstart="onDragStart(entry, $event)"
        @dragover="onFolderDragOver(entry, $event)"
        @dragleave="dropTargetId = undefined"
        @drop="onFolderDrop(entry, $event)"
      >
        <span
          v-if="entry.kind === 'folder'"
          class="item-icon item-folder material-symbols-outlined"
          aria-hidden="true"
          >folder</span
        >
        <DocumentIcon
          v-else-if="entry.kind === 'document'"
          class="item-icon item-emoji"
          :value="entry.item.emoji"
        />
        <FileThumbnail
          v-else
          class="item-icon"
          :file-id="entry.id"
          :mime-type="entry.item.mime_type"
        />

        <input
          v-if="renamingId === entry.id"
          ref="renameInput"
          v-model="renameValue"
          class="item-rename"
          :aria-label="`Rename ${entry.name}`"
          @click.stop
          @dblclick.stop
          @keydown.enter.prevent="submitRename(entry)"
          @keydown.escape="renamingId = null"
          @blur="submitRename(entry)"
        />
        <span v-else class="item-name">{{ entry.name }}</span>
        <span class="item-kind">{{ kindLabel(entry) }}</span>
        <span class="item-detail">{{ detail(entry) }}</span>

        <span class="browser-menu-wrap" @click.stop @dblclick.stop>
          <button
            type="button"
            class="item-menu-btn"
            :aria-label="`Actions for ${entry.name}`"
            :aria-expanded="menuFor === entry.id"
            @click="toggleMenu(entry)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">more_vert</span>
          </button>
          <div v-if="menuFor === entry.id" class="browser-menu" role="menu">
            <button type="button" role="menuitem" data-action="open" @click="open(entry)">
              Open
            </button>
            <button type="button" role="menuitem" data-action="rename" @click="startRename(entry)">
              Rename
            </button>
            <button
              v-if="entry.kind !== 'folder'"
              type="button"
              role="menuitem"
              data-action="move"
              @click="moveTargetsFor = moveTargetsFor === entry.id ? null : entry.id"
            >
              Move to…
            </button>
            <div v-if="moveTargetsFor === entry.id" class="browser-move-targets">
              <button
                type="button"
                role="menuitem"
                :disabled="(entry.item.folder_id ?? null) === null"
                @click="moveTo(entry, null)"
              >
                Documents (root)
              </button>
              <button
                v-for="target in folderPaths"
                :key="target.id"
                type="button"
                role="menuitem"
                :disabled="target.id === (entry.item.folder_id ?? null)"
                @click="moveTo(entry, target.id)"
              >
                {{ target.path }}
              </button>
            </div>
            <button
              v-if="entry.kind === 'document'"
              type="button"
              role="menuitem"
              data-action="history"
              @click="openHistory(entry)"
            >
              Version history
            </button>
            <button
              v-if="entry.kind === 'document'"
              type="button"
              role="menuitem"
              data-action="star"
              @click="toggleStar(entry)"
            >
              {{ entry.item.starred ? 'Unstar' : 'Star' }}
            </button>
            <button
              v-if="entry.kind === 'file' && entry.item.source_email"
              type="button"
              role="menuitem"
              data-action="open-email"
              :disabled="Boolean(entry.item.source_email.deleted)"
              @click="openEmail(entry)"
            >
              {{ entry.item.source_email.deleted ? 'Email deleted' : 'Open email' }}
            </button>
            <button
              v-if="entry.kind === 'file'"
              type="button"
              role="menuitem"
              data-action="download"
              @click="downloadFromMenu(entry)"
            >
              Download
            </button>
            <button
              type="button"
              role="menuitem"
              data-action="delete"
              class="danger"
              @click="remove(entry)"
            >
              Delete
            </button>
          </div>
        </span>
      </li>
    </ul>

    <div v-if="loading && isEmpty" class="documents-loading loading-state">
      <div class="spinner"></div>
    </div>
    <p v-else-if="isEmpty" class="browser-empty empty-state">
      {{
        isRoot
          ? 'No documents or files yet. Create a document or drop files here.'
          : 'This folder is empty. Create a document or drop files here.'
      }}
    </p>

    <div v-if="offset > 0 || hasOlder" class="browser-pagination">
      <button
        v-if="offset > 0"
        type="button"
        class="btn btn-secondary browser-page-newer"
        @click="newerDocuments"
      >
        Newer documents
      </button>
      <button
        v-if="hasOlder"
        type="button"
        class="btn btn-secondary browser-page-older"
        :disabled="store.pageFor(pageScope)?.loading"
        @click="olderDocuments"
      >
        Older documents
      </button>
    </div>
  </section>
</template>

<style scoped>
.documents-browser {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-height: 60vh;
  padding: 0 var(--page-gutter) 32px;
}

.browser-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
}
.browser-breadcrumb {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 14px;
  color: var(--text-primary);
}
.browser-breadcrumb a {
  color: var(--text-secondary);
  text-decoration: none;
}
.browser-breadcrumb a:hover {
  color: var(--text-primary);
  text-decoration: underline;
}
.crumb-separator {
  color: var(--text-secondary);
}
.browser-refresh,
.item-menu-btn,
.item-dismiss {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: none;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}
.browser-refresh:hover,
.item-menu-btn:hover,
.item-dismiss:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.browser-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.browser-error {
  margin: 0;
  padding: 24px;
  color: var(--text-secondary);
  text-align: center;
}
.browser-error button {
  margin-left: 8px;
}
.browser-items {
  list-style: none;
  margin: 0;
  padding: 0;
}
.layout-grid .browser-items {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 16px;
}
.browser-item {
  position: relative;
  display: grid;
  gap: 4px;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  cursor: default;
  outline: none;
  transition: box-shadow var(--transition-fast, 0.15s);
}
.browser-item:hover,
.browser-item:focus-visible {
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.08);
}
/* A document with a background colour: the colour mixed into the card, so
   it reads in light and dark. */
.browser-item.tinted {
  background: color-mix(in srgb, var(--doc-tint) 12%, var(--bg-card));
  border-color: color-mix(in srgb, var(--doc-tint) 28%, var(--border-color));
}
.browser-item.selected {
  border-color: var(--accent);
}
.browser-item.drop-target {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.layout-grid .browser-item {
  grid-template-columns: 1fr auto;
  grid-template-areas:
    'icon icon'
    'kind menu'
    'name menu'
    'detail detail';
  padding: 18px 14px 12px;
  min-height: 190px;
}
.layout-grid .item-icon {
  grid-area: icon;
  justify-self: center;
  font-size: 88px;
  line-height: 1;
  margin-bottom: 14px;
}
.layout-grid .item-emoji {
  font-size: 64px;
}
/* An image file shows its bytes in the icon area, edge to edge. */
.layout-grid .item-icon.has-image {
  justify-self: stretch;
  height: 96px;
  border-radius: var(--radius-control);
  overflow: hidden;
}
.layout-list .item-icon.has-image {
  width: 28px;
  height: 28px;
  border-radius: 4px;
  overflow: hidden;
}
.item-folder {
  color: var(--text-blue);
  font-variation-settings: 'FILL' 1;
}
.layout-grid .item-kind {
  grid-area: kind;
  font-size: 12px;
  color: var(--text-secondary);
}
.layout-grid .item-name,
.layout-grid .item-rename {
  grid-area: name;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.layout-grid .item-detail {
  grid-area: detail;
  font-size: 12px;
  color: var(--text-secondary);
}
.layout-grid .browser-menu-wrap {
  grid-area: menu;
  align-self: center;
}
.layout-list .browser-item {
  grid-template-columns: 32px minmax(0, 1fr) 120px 140px 40px;
  align-items: center;
  gap: 12px;
  padding: 8px 12px;
  border-radius: var(--radius-control);
  margin-bottom: 6px;
}
.layout-list .item-icon {
  font-size: 24px;
  text-align: center;
}
.layout-list .item-name,
.layout-list .item-rename {
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.layout-list .item-kind,
.layout-list .item-detail {
  font-size: 13px;
  color: var(--text-secondary);
}
.item-rename {
  font: inherit;
  padding: 2px 6px;
  border: 1px solid var(--accent);
  border-radius: 6px;
  background: var(--bg-primary);
  color: var(--text-primary);
}
.item-error {
  color: var(--danger);
}
.upload-item {
  opacity: 0.85;
}
.browser-menu-wrap {
  position: relative;
}
.browser-menu {
  position: absolute;
  right: 0;
  top: 100%;
  z-index: var(--z-header, 20);
  min-width: 160px;
  padding: 6px;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: 10px;
  box-shadow: var(--shadow-md);
}
.browser-menu button {
  display: block;
  width: 100%;
  padding: 8px 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-primary);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.browser-menu button:hover:not(:disabled) {
  background: var(--bg-hover);
}
.browser-menu button:disabled {
  opacity: 0.5;
}
.browser-menu button.danger {
  color: var(--danger);
}
.browser-pagination {
  display: flex;
  justify-content: center;
  gap: 12px;
  padding: 8px 0 16px;
}
.browser-move-targets {
  max-height: 220px;
  overflow: auto;
  margin: 4px 0;
  padding-left: 8px;
  border-left: 2px solid var(--border-color);
}
@media (max-width: 640px) {
  .layout-grid .browser-items {
    grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  }
  .layout-list .browser-item {
    grid-template-columns: 28px minmax(0, 1fr) 40px;
  }
  .layout-list .item-kind,
  .layout-list .item-detail {
    display: none;
  }
}
</style>
