<script setup>
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import SidebarLayout from './SidebarLayout.vue'
import DocumentIcon from './DocumentIcon.vue'
import VirtualList from './VirtualList.vue'
import { useDocumentsStore } from '../stores/documents'
import { useDocumentTemplatesStore } from '../stores/documentTemplates'
import { useDocumentFilesStore } from '../stores/documentFiles'
import {
  confirmDocumentDelete,
  confirmFolderDelete,
} from '../features/documents/documentDeleteConfirmation'
import { folderBreadcrumb, hasDraggedFiles } from '../features/documents/documentFiles'
import { flattenDocumentsTree } from '../features/documents/documentsTree'
import {
  EMAIL_ATTACHMENTS_FOLDER,
  EMAIL_ATTACHMENTS_ROUTE,
  EMAIL_ATTACHMENTS_TITLE,
} from '../features/mail/emailAttachments'
import {
  getStoredExpandedFolderIds,
  saveExpandedFolderIds,
} from '../features/documents/documentsSidebarFolders'

const documentSections = [
  { id: 'starred', label: 'Starred' },
  { id: 'time', label: 'Time management' },
  { id: 'documents', label: 'Documents' },
  { id: 'tags', label: 'Tags' },
]

const store = useDocumentsStore()
const templates = useDocumentTemplatesStore()
const fileStore = useDocumentFilesStore()
const route = useRoute()
const router = useRouter()

// Which folders are open, persisted to localStorage so a reload restores it.
// Folders start closed for anyone with nothing stored yet.
const expandedIds = ref(new Set(getStoredExpandedFolderIds()))
watch(expandedIds, (ids) => saveExpandedFolderIds(ids))

onMounted(async () => {
  await store.loadWorkspace()
})

const starredRows = computed(() => store.starredDocuments.map((doc) => ({ ...doc, key: doc.id })))

const treeRows = computed(() =>
  flattenDocumentsTree(store.folders, store.documents, expandedIds.value, (id) =>
    store.workspacePaged ? (store.pageFor({ folder: id }) ?? { loaded: false }) : null,
  ).map((row) => ({ ...row, key: `${row.kind}:${row.item.id}` })),
)

// The tree follows the browser pane: the folder it shows (or the folder
// holding the open document) and every ancestor open up so the current
// location is always visible. This only ever adds to the set, so folders the
// user closed elsewhere stay closed. Recomputed once folders load, since the
// chain is empty until the workspace is known.
const currentFolderChain = computed(() => {
  const query = Array.isArray(route.query.folder) ? route.query.folder[0] : route.query.folder
  const openDoc = route.params.id ? store.documents.find((doc) => doc.id === route.params.id) : null
  const folderId = query || openDoc?.folder_id || null
  return folderBreadcrumb(store.folders, folderId)
    .map((crumb) => crumb.id)
    .filter(Boolean)
})
watch(
  () => currentFolderChain.value.join('/'),
  () => {
    const ids = currentFolderChain.value
    if (ids.every((id) => expandedIds.value.has(id))) return
    expandedIds.value = new Set([...expandedIds.value, ...ids])
  },
  { immediate: true },
)

watch(
  () => [expandedIds.value, store.workspaceVersion],
  () => {
    if (store.workspacePaged)
      for (const id of expandedIds.value) void store.loadDocumentPage({ folder: id })
  },
)
function refreshVisibleWorkspace() {
  if (!document.hidden) void store.loadWorkspace({ force: true })
}
onMounted(() => document.addEventListener('visibilitychange', refreshVisibleWorkspace))
onBeforeUnmount(() => document.removeEventListener('visibilitychange', refreshVisibleWorkspace))

function toggleFolder(id) {
  const next = new Set(expandedIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expandedIds.value = next
  // The browser pane follows the tree: clicking a folder shows its contents.
  router.push({ path: '/documents', query: { folder: id } })
}

function newDocument(folderId = null) {
  templates.openNewDocumentDialog(folderId)
}

const openingToday = ref(false)

async function openToday() {
  if (openingToday.value) return
  openingToday.value = true
  const document = await templates.openTodayNote()
  openingToday.value = false
  if (document) router.push(`/documents/${document.id}`)
}

async function deleteDocument(doc) {
  if (!confirmDocumentDelete(doc)) return
  const wasOpen = route.params.id === doc.id
  if (await store.deleteDocument(doc.id)) {
    if (wasOpen) router.push('/documents')
  }
}

async function deleteFolder(folder) {
  if (!confirmFolderDelete(folder)) return
  await store.deleteFolder(folder.id)
}

// Inline "New folder" row: openNewFolderFor is null when hidden, '' for a
// root folder, or a folder id for a subfolder of it.
const openNewFolderFor = ref(null)
const newFolderTitle = ref('')
const newFolderInput = ref(null)

async function showNewFolder(parentId) {
  openNewFolderFor.value = parentId ?? ''
  newFolderTitle.value = ''
  await nextTick()
  newFolderInput.value?.focus()
}

// The palette's "New Folder" lands here; immediate so a request raised just
// before the tools mounted (palette on another app) still opens the row.
watch(
  () => store.viewActionRequest,
  (request) => {
    if (request?.action !== 'new-folder') return
    store.viewActionRequest = null
    showNewFolder(null)
  },
  { immediate: true },
)

async function submitNewFolder() {
  // Enter submits and unmounts the input, which fires blur; the second call
  // must be a no-op or every Enter would create the folder twice.
  if (openNewFolderFor.value === null) return
  const title = newFolderTitle.value.trim()
  const parentId = openNewFolderFor.value === '' ? null : openNewFolderFor.value
  openNewFolderFor.value = null
  if (!title) return
  const folder = await store.createFolder({ title, parentId })
  if (folder) {
    const next = new Set(expandedIds.value)
    next.add(folder.id)
    if (parentId) next.add(parentId)
    expandedIds.value = next
  }
}

// Inline folder rename on double-click.
const renamingFolderId = ref(null)
const renameTitle = ref('')
const renameInput = ref(null)

async function startRename(folder) {
  renamingFolderId.value = folder.id
  renameTitle.value = folder.title
  await nextTick()
  const element = Array.isArray(renameInput.value) ? renameInput.value[0] : renameInput.value
  element?.focus?.()
  element?.select?.()
}

async function submitRename(folder) {
  // Same Enter-then-blur double-fire as submitNewFolder.
  if (renamingFolderId.value !== folder.id) return
  const title = renameTitle.value.trim()
  renamingFolderId.value = null
  if (title && title !== folder.title) await store.renameFolder(folder.id, title)
}

// Drag a document row onto a folder row to move it into that folder,
// mirroring paper's move-to-section. The rest of the tree - its empty space,
// the "Documents" label and root-level document rows - is one drop zone for
// the root, so a document can leave a folder without aiming at the label.
// Dropping onto a document that sits inside a folder targets that folder.
// Files dragged in from outside the page use the same targets and upload
// into the folder they land on.
const dragDocId = ref(null)
const dropFolderId = ref(undefined)

function onDragStart(doc, event) {
  dragDocId.value = doc.id
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', doc.id)
}

function onDragOver(folderId, event) {
  const files = hasDraggedFiles(event)
  const external = Array.from(event.dataTransfer?.types ?? []).includes('text/plain')
  if (!dragDocId.value && !external && !files) return
  event.preventDefault()
  event.dataTransfer.dropEffect = files ? 'copy' : 'move'
  dropFolderId.value = folderId
}

// Folder rows handle their own dragover/drop and stop it here, so anything
// else reaching the tree resolves to a root-level target or a document row's
// own folder.
function treeDropTarget(event) {
  const docRow = event.target.closest?.('.doc-item')
  return docRow?.dataset.folderId || null
}

function onTreeDragOver(event) {
  onDragOver(treeDropTarget(event), event)
}

// dragleave fires on every child boundary; only clear the highlight once the
// pointer has left the zone itself.
function onDragLeave(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) dropFolderId.value = undefined
}

function onDrop(folderId, event) {
  const ownDocId = dragDocId.value
  dragDocId.value = null
  dropFolderId.value = undefined
  if (hasDraggedFiles(event)) {
    // Without this the browser opens the dropped file in place of the app.
    event.preventDefault()
    void fileStore.uploadDropped(event.dataTransfer, folderId)
    return
  }
  // Items dragged in from the browser pane carry "<kind>:<id>"; the tree's
  // own rows only set dragDocId.
  const data = ownDocId ? '' : String(event?.dataTransfer?.getData?.('text/plain') ?? '')
  const [kind, draggedId] = data.includes(':') ? data.split(':') : ['document', data]
  if (kind === 'file' && draggedId) {
    void fileStore.moveFile(draggedId, folderId)
    return
  }
  const docId = ownDocId || (kind === 'document' ? draggedId : null)
  if (!docId) return
  const doc = store.documents.find((candidate) => candidate.id === docId)
  if ((doc?.folder_id ?? null) === folderId) return
  store.moveDocument(docId, folderId)
}

function onDragEnd() {
  dragDocId.value = null
  dropFolderId.value = undefined
}
</script>

<template>
  <section class="page-tools documents-sidebar" aria-label="Document tools">
    <button class="compose-btn" @click="newDocument()">
      <span class="material-symbols-outlined" aria-hidden="true">note_add</span>
      <span>New doc</span>
    </button>

    <SidebarLayout app="documents" :sections="documentSections" :reveal="openNewFolderFor !== null">
      <template #starred>
        <template v-if="store.starredDocuments.length">
          <div class="sb-section-label documents-starred-label">Starred</div>
          <nav class="sidebar-nav documents-starred-nav" aria-label="Starred documents">
            <VirtualList
              :items="starredRows"
              :style="{ height: `${Math.min(starredRows.length * 44, 264)}px` }"
            >
              <template #default="{ item: doc }">
                <router-link
                  :to="`/documents/${doc.id}`"
                  class="nav-item doc-item"
                  :class="{ active: route.params.id === doc.id }"
                >
                  <DocumentIcon class="doc-emoji" :value="doc.emoji" />
                  <span class="nav-text">{{ doc.title || 'Untitled' }}</span>
                </router-link>
              </template>
            </VirtualList>
            <button
              v-if="store.pageFor({ starred: true })?.nextCursor"
              class="nav-item"
              :disabled="store.pageFor({ starred: true })?.loading"
              @click="store.loadDocumentPage({ starred: true }, { more: true })"
            >
              More starred documents
            </button>
          </nav>
        </template>
      </template>
      <template #time>
        <div class="sb-section-label time-management-label">Time management</div>
        <nav class="sidebar-nav time-management-nav" aria-label="Time management">
          <button type="button" class="nav-item" :disabled="openingToday" @click="openToday">
            <span class="material-symbols-outlined" aria-hidden="true">today</span>
            <span class="nav-text">Today</span>
          </button>
        </nav>
      </template>
      <template #documents>
        <div
          class="sb-section-label documents-root-label"
          :class="{ 'drop-target': dropFolderId === null }"
          @dragover="onDragOver(null, $event)"
          @dragleave="onDragLeave"
          @drop="onDrop(null, $event)"
        >
          <span>Documents</span>
          <button
            class="new-folder-btn"
            title="New folder"
            aria-label="New folder"
            @click.stop="showNewFolder(null)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">create_new_folder</span>
          </button>
        </div>
        <nav
          class="sidebar-nav documents-tree"
          :class="{ 'drop-target': dropFolderId === null }"
          aria-label="Documents"
          @dragover="onTreeDragOver"
          @dragleave="onDragLeave"
          @drop="onDrop(treeDropTarget($event), $event)"
        >
          <!-- The built-in folder of the mailbox's files, ahead of the person's own. -->
          <router-link
            :to="EMAIL_ATTACHMENTS_ROUTE"
            class="nav-item email-attachments-item"
            :class="{ active: !route.params.id && route.query.folder === EMAIL_ATTACHMENTS_FOLDER }"
          >
            <span class="material-symbols-outlined" aria-hidden="true">attach_file</span>
            <span class="nav-text">{{ EMAIL_ATTACHMENTS_TITLE }}</span>
          </router-link>
          <VirtualList class="document-tree-window" :items="treeRows">
            <template #default="{ item: row }">
              <div
                v-if="row.kind === 'folder'"
                class="nav-item folder-item"
                :class="{ 'drop-target': dropFolderId === row.item.id }"
                :style="{ paddingLeft: `${10 + row.depth * 14}px` }"
                role="button"
                tabindex="0"
                :aria-expanded="row.expanded"
                @click="toggleFolder(row.item.id)"
                @keydown.enter.self.prevent="toggleFolder(row.item.id)"
                @keydown.space.self.prevent="toggleFolder(row.item.id)"
                @dblclick="startRename(row.item)"
                @dragover.stop="onDragOver(row.item.id, $event)"
                @dragleave="onDragLeave"
                @drop.stop="onDrop(row.item.id, $event)"
              >
                <span class="material-symbols-outlined folder-arrow" aria-hidden="true">
                  {{ row.expanded ? 'keyboard_arrow_down' : 'keyboard_arrow_right' }}
                </span>
                <span class="doc-emoji" aria-hidden="true">{{ row.item.emoji }}</span>
                <input
                  v-if="renamingFolderId === row.item.id"
                  ref="renameInput"
                  v-model="renameTitle"
                  class="folder-rename-input"
                  :aria-label="`Rename ${row.item.title}`"
                  @click.stop
                  @keydown.enter.prevent="submitRename(row.item)"
                  @keydown.escape="renamingFolderId = null"
                  @blur="submitRename(row.item)"
                />
                <span v-else class="nav-text" :title="row.item.title">{{ row.item.title }}</span>
                <span class="row-actions" @click.stop>
                  <button
                    class="row-action-btn"
                    :title="`New document in ${row.item.title}`"
                    :aria-label="`New document in ${row.item.title}`"
                    @click="newDocument(row.item.id)"
                  >
                    <span class="material-symbols-outlined">note_add</span>
                  </button>
                  <button
                    class="row-action-btn"
                    :title="`New folder in ${row.item.title}`"
                    :aria-label="`New folder in ${row.item.title}`"
                    @click="showNewFolder(row.item.id)"
                  >
                    <span class="material-symbols-outlined">create_new_folder</span>
                  </button>
                  <button
                    class="row-action-btn"
                    :title="`Delete ${row.item.title}`"
                    :aria-label="`Delete ${row.item.title}`"
                    @click="deleteFolder(row.item)"
                  >
                    <span class="material-symbols-outlined">delete</span>
                  </button>
                </span>
              </div>
              <button
                v-else-if="row.kind === 'more'"
                class="nav-item"
                :disabled="row.loading"
                :style="{ paddingLeft: `${10 + row.depth * 14}px` }"
                @click="
                  store.loadDocumentPage(
                    { folder: row.item.id },
                    { more: Boolean(store.pageFor({ folder: row.item.id })?.nextCursor) },
                  )
                "
              >
                {{ row.loading ? 'Loading…' : 'More documents' }}
              </button>
              <router-link
                v-else
                :to="`/documents/${row.item.id}`"
                class="nav-item doc-item"
                :class="{
                  active: route.params.id === row.item.id,
                  dragging: dragDocId === row.item.id,
                }"
                :style="{ paddingLeft: `${10 + row.depth * 14}px` }"
                :data-folder-id="row.item.folder_id ?? ''"
                draggable="true"
                @dragstart="onDragStart(row.item, $event)"
                @dragend="onDragEnd"
              >
                <DocumentIcon class="doc-emoji" :value="row.item.emoji" />
                <span class="nav-text" :title="row.item.title || 'Untitled'">{{
                  row.item.title || 'Untitled'
                }}</span>
                <span class="row-actions" @click.prevent.stop>
                  <button
                    class="row-action-btn"
                    :class="{ 'is-starred': row.item.starred }"
                    :title="row.item.starred ? 'Unstar document' : 'Star document'"
                    :aria-label="`${row.item.starred ? 'Unstar' : 'Star'} ${row.item.title || 'Untitled'}`"
                    @click="store.toggleStar(row.item.id)"
                  >
                    <span class="material-symbols-outlined">star</span>
                  </button>
                  <button
                    class="row-action-btn"
                    :title="`Delete ${row.item.title || 'Untitled'}`"
                    :aria-label="`Delete ${row.item.title || 'Untitled'}`"
                    @click="deleteDocument(row.item)"
                  >
                    <span class="material-symbols-outlined">delete</span>
                  </button>
                </span>
              </router-link>
            </template>
          </VirtualList>

          <form
            v-if="openNewFolderFor !== null"
            class="new-folder-row"
            @submit.prevent="submitNewFolder"
          >
            <span class="material-symbols-outlined" aria-hidden="true">folder</span>
            <input
              ref="newFolderInput"
              v-model="newFolderTitle"
              class="folder-rename-input"
              placeholder="Folder name"
              aria-label="New folder name"
              @keydown.escape="openNewFolderFor = null"
              @blur="submitNewFolder"
            />
          </form>
        </nav>
      </template>
      <template #tags>
        <template v-if="store.documentTags.length">
          <div class="sb-section-label document-tags-label">Tags</div>
          <nav class="sidebar-nav document-tags-nav" aria-label="Document tags">
            <router-link
              v-for="tag in store.documentTags"
              :key="tag.name"
              :to="{ path: '/documents', query: { tag: tag.name } }"
              class="nav-item document-tag-item"
              :class="{ active: !route.params.id && route.query.tag === tag.name }"
              :aria-label="`#${tag.name}, ${tag.count} document${tag.count === 1 ? '' : 's'}`"
            >
              <span
                class="document-tag-symbol"
                aria-hidden="true"
                :style="
                  store.tagStyles[tag.name]?.color
                    ? { color: store.tagStyles[tag.name].color }
                    : undefined
                "
              >
                <DocumentIcon
                  v-if="store.tagStyles[tag.name]?.icon"
                  :value="store.tagStyles[tag.name].icon"
                />
                <template v-else>#</template>
              </span>
              <span class="nav-text">{{ tag.name }}</span>
              <span class="nav-badge">{{ tag.count }}</span>
            </router-link>
          </nav>
        </template>
      </template>
    </SidebarLayout>
  </section>
</template>

<style scoped>
.document-tree-window {
  /* Leave the root drop zone visible below the scrolling folder list. */
  height: clamp(132px, calc(var(--tools-max-height) - 136px), 440px);
}
.documents-sidebar .doc-emoji {
  width: 18px;
  text-align: center;
  font-size: 13px;
  flex-shrink: 0;
}

.folder-item {
  cursor: pointer;
  user-select: none;
}

.time-management-nav .nav-item {
  width: 100%;
  border: none;
  background: none;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}

.time-management-nav .nav-item:disabled {
  cursor: default;
  opacity: 0.6;
}

/* Long titles truncate so the hover actions never overflow the sidebar
   (an overflowing button lands under the main panel and can't be clicked). */
.documents-sidebar .nav-item {
  min-width: 0;
}

.documents-sidebar .nav-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.folder-arrow {
  margin-left: -4px;
}

/* Hidden by opacity, not display, so the buttons keep their geometry and
   accessibility-tree entry (display:none rows made them unreachable to
   assistive tech and to WebKit's hit testing until a hover re-rendered).
   They float over the end of the row instead of taking space in it, so a
   title (however deeply nested) uses the full row width until the row is
   hovered or focused; the background is the row's own colour on the app
   canvas, so the buttons cleanly cover the end of the title beneath them. */
.nav-item .row-actions {
  position: absolute;
  top: 50%;
  right: 4px;
  transform: translateY(-50%);
  display: inline-flex;
  gap: 2px;
  padding-left: 4px;
  opacity: 0;
  pointer-events: none;
  background: var(--bg-hover);
  border-radius: 4px;
}

.nav-item.active .row-actions {
  background: var(--sage);
}

.nav-item:hover .row-actions,
.nav-item:focus-within .row-actions {
  opacity: 1;
  pointer-events: auto;
}

.row-action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  /* Fixed and clipped so the row's width never depends on the icon font:
     before it loads, the ligature text ("create_new_folder") would otherwise
     stretch the actions past the sidebar edge. */
  width: 20px;
  height: 20px;
  overflow: hidden;
  flex-shrink: 0;
  border: none;
  background: none;
  padding: 1px;
  cursor: pointer;
  color: inherit;
  opacity: 1;
  border-radius: 4px;
}

.row-action-btn:hover {
  opacity: 1;
}

.row-action-btn .material-symbols-outlined {
  font-size: 15px;
}

.row-action-btn.is-starred {
  opacity: 1;
  color: var(--ni-star);
}

.doc-item.dragging {
  opacity: 0.5;
}

.drop-target {
  outline: 1.5px dashed currentColor;
  outline-offset: -1.5px;
  border-radius: 6px;
}

/* The tree is the root drop zone; give it a floor of empty space so there
   is always somewhere to drop a document out of its folder. */
.documents-tree {
  min-height: 72px;
  padding-bottom: 28px;
}

.documents-tree.drop-target {
  background: var(--bg-hover);
}

.documents-root-label {
  padding-block: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.new-folder-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
}

.folder-rename-input {
  flex: 1;
  min-width: 0;
  font: inherit;
  color: inherit;
  background: transparent;
  border: 1px solid currentColor;
  border-radius: 4px;
  padding: 1px 4px;
}

.new-folder-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin: 0;
  flex: 0 0 auto;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-secondary);
  padding: 0;
  cursor: pointer;
  transition:
    background-color var(--transition-fast),
    color var(--transition-fast);
}

.new-folder-btn:hover,
.new-folder-btn:focus-visible {
  background-color: var(--bg-hover);
  color: var(--text-primary);
  outline: none;
}

.new-folder-btn .material-symbols-outlined {
  font-size: 17px;
}

.document-tag-symbol {
  width: 18px;
  color: var(--text-secondary);
  font-size: 15px;
  text-align: center;
}

/* A tag's own icon takes the tag's colour, like the # it replaces. */
.document-tag-symbol :deep(.material-symbols-outlined) {
  color: inherit;
}
@media (hover: none) {
  .nav-item .row-actions {
    opacity: 1;
    pointer-events: auto;
    position: static;
    transform: none;
    background: none;
  }
}
</style>
