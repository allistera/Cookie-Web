<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import {
  folderChoices,
  rememberSavedFile,
  saveAttachmentToFolder,
  savedWhere,
} from '../features/documents/saveToDocuments'
import { useDocumentsStore } from '../stores/documents'
import { useDocumentFilesStore } from '../stores/documentFiles'
import { useInboxStore } from '../stores/inbox'
import { useToastStore } from '../stores/toasts'

// Save to Documents: picks the Documents folder an email attachment is filed
// in, then copies it there. The email keeps its attachment; the copy remembers
// its email, which the file's page links back to.
const props = defineProps({
  // The attachment as its email or the attachment library describes it.
  attachment: { type: Object, required: true },
})
const emit = defineEmits(['close'])

const documents = useDocumentsStore()
const fileStore = useDocumentFilesStore()
const inbox = useInboxStore()
const toasts = useToastStore()
const router = useRouter()

const dialog = ref(null)
const expandedIds = ref(new Set())
// null is the top of Documents.
const pickedId = ref(null)
const saving = ref(false)
const error = ref('')
let closed = false
// Set when someone else signed in: a copy that lands after that is not theirs.
let ownerChanged = false
// Closing stops a copy still being made.
const stopSave = new AbortController()

const rows = computed(() => folderChoices(documents.folders, expandedIds.value))

function toggle(id) {
  const next = new Set(expandedIds.value)
  if (!next.delete(id)) next.add(id)
  expandedIds.value = next
}

function close() {
  if (closed) return
  closed = true
  stopSave.abort()
  dialog.value?.close()
  emit('close')
}

async function save() {
  if (saving.value) return
  saving.value = true
  error.value = ''
  const folderId = pickedId.value
  try {
    const { saved, file } = await saveAttachmentToFolder(props.attachment, folderId, {
      signal: stopSave.signal,
    })
    // Someone else signed in meanwhile: the copy is not theirs to see. A copy
    // the Worker stored as the dialog was closed is still reported.
    if (ownerChanged) return
    rememberSavedFile(fileStore, file)
    const where = savedWhere(documents.folders, file.folder_id ?? null)
    toasts.notify(saved ? `Saved to ${where}` : `Already saved in ${where}`, 'info', {
      label: 'Open',
      // Not an undo, so the U shortcut leaves it alone.
      undo: false,
      run: () =>
        router.push(
          file.folder_id ? { path: '/documents', query: { folder: file.folder_id } } : '/documents',
        ),
    })
    close()
  } catch (failure) {
    if (!closed && failure?.name !== 'AbortError') {
      error.value = failure?.message || 'The file could not be saved.'
    }
  } finally {
    saving.value = false
  }
}

// Someone else signing in on this browser leaves folders that are not theirs.
watch(
  () => inbox.composeOwnerSub,
  () => {
    ownerChanged = true
    close()
  },
  { flush: 'sync' },
)

onMounted(() => {
  dialog.value?.showModal()
  if (!documents.isLoaded) void documents.loadWorkspace()
})
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="save-documents-dialog"
      aria-label="Save to Documents"
      @cancel.prevent="close"
      @keydown.stop
    >
      <header class="save-documents-header">
        <div>
          <h2>Save to Documents</h2>
          <p class="save-documents-file" :title="attachment.filename">
            {{ attachment.filename || 'Attachment' }}
          </p>
        </div>
        <button type="button" class="save-documents-close" aria-label="Close" @click="close">
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>

      <div class="save-documents-list" role="radiogroup" aria-label="Folder">
        <div
          v-for="row in rows"
          :key="row.id ?? 'root'"
          class="save-documents-row"
          :class="{ 'is-picked': pickedId === row.id }"
          :style="{ paddingLeft: `${4 + row.depth * 18}px` }"
        >
          <button
            v-if="row.hasChildren"
            type="button"
            class="save-documents-arrow"
            :aria-label="`${row.expanded ? 'Close' : 'Open'} ${row.title}`"
            :aria-expanded="row.expanded"
            @click="toggle(row.id)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">{{
              row.expanded ? 'keyboard_arrow_down' : 'keyboard_arrow_right'
            }}</span>
          </button>
          <span v-else class="save-documents-arrow" aria-hidden="true"></span>
          <button
            type="button"
            role="radio"
            class="save-documents-choice"
            :aria-checked="pickedId === row.id"
            @click="pickedId = row.id"
          >
            <span class="material-symbols-outlined save-documents-icon" aria-hidden="true"
              >folder</span
            ><span class="save-documents-name">{{ row.title }}</span>
          </button>
        </div>
      </div>

      <footer class="save-documents-footer">
        <p v-if="error" class="save-documents-error" role="alert">{{ error }}</p>
        <p v-else class="save-documents-hint">A copy is saved. The email keeps its file.</p>
        <button type="button" class="btn btn-secondary save-documents-cancel" @click="close">
          Cancel
        </button>
        <button
          type="button"
          class="btn btn-primary save-documents-save"
          :disabled="saving"
          @click="save"
        >
          {{ saving ? 'Saving…' : 'Save' }}
        </button>
      </footer>
    </dialog>
  </Teleport>
</template>

<style scoped>
.save-documents-dialog {
  width: min(440px, calc(100vw - 32px));
  max-height: min(560px, calc(100dvh - 48px));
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
.save-documents-dialog[open] {
  display: flex;
  flex-direction: column;
}
.save-documents-dialog::backdrop {
  background: var(--backdrop);
}
.save-documents-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 20px 12px;
}
.save-documents-header > div {
  min-width: 0;
}
.save-documents-header h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
}
.save-documents-file {
  margin: 4px 0 0;
  overflow: hidden;
  color: var(--text-secondary);
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.save-documents-close {
  display: inline-flex;
  flex: none;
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
.save-documents-close:hover,
.save-documents-close:focus-visible {
  outline: none;
  background: var(--bg-hover);
  color: var(--text-primary);
}
.save-documents-list {
  flex: 1;
  min-height: 120px;
  overflow-y: auto;
  padding: 6px 12px;
  border-top: 1px solid var(--border-color);
  border-bottom: 1px solid var(--border-color);
}
.save-documents-row {
  display: flex;
  align-items: center;
  border-radius: var(--radius-control);
}
.save-documents-row:hover,
.save-documents-row:focus-within {
  background: var(--bg-hover);
}
.save-documents-row.is-picked {
  background: color-mix(in srgb, var(--accent) 14%, transparent);
}
.save-documents-arrow {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 36px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-secondary);
}
button.save-documents-arrow {
  cursor: pointer;
}
button.save-documents-arrow:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
  border-radius: 6px;
}
.save-documents-arrow .material-symbols-outlined {
  font-size: 20px;
}
.save-documents-choice {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 8px;
  min-width: 0;
  min-height: 36px;
  padding: 4px 10px 4px 2px;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  font-size: 14px;
  text-align: left;
  cursor: pointer;
}
.save-documents-choice:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
  border-radius: var(--radius-control);
}
.save-documents-icon {
  flex: none;
  color: var(--text-secondary);
  font-size: 20px;
}
.save-documents-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.save-documents-footer {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 20px 16px;
}
.save-documents-hint,
.save-documents-error {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: 12px;
  line-height: 1.4;
}
.save-documents-hint {
  color: var(--text-secondary);
}
.save-documents-error {
  color: var(--danger);
}
</style>
