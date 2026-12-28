<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useBucketCandidate } from '../composables/useBucketCandidate'
import { fileBucketItem } from '../lib/bucketItems'
import { useRouter } from 'vue-router'
import { useDocumentFilesStore } from '../stores/documentFiles'
import { useInboxStore } from '../stores/inbox'
import { isPreviewable } from '../features/documents/documentFiles'
import {
  openSourceEmail,
  refreshSavedFile,
  sourceEmailSummary,
} from '../features/mail/emailAttachments'

// The content route needs the bearer header, so the bytes are fetched and
// shown through an object URL rather than pointing the element at the API.
const props = defineProps({ fileId: { type: String, required: true } })
const store = useDocumentFilesStore()
const router = useRouter()

const file = ref(null)
useBucketCandidate(() => (file.value?.id === props.fileId ? fileBucketItem(file.value) : null))
const objectUrl = ref('')
const pdfUrl = computed(() => {
  const page = String(router.currentRoute.value.query.page ?? '')
  return /^[1-9]\d{0,7}$/.test(page) ? `${objectUrl.value}#page=${page}` : objectUrl.value
})
const error = ref('')
const loading = ref(false)
let loadedBlob = null

function normalizedMimeType(mimeType) {
  return String(mimeType || '').toLowerCase()
}

function release() {
  if (objectUrl.value) URL.revokeObjectURL(objectUrl.value)
  objectUrl.value = ''
  loadedBlob = null
}

function download(blob) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = file.value?.name || 'download'
  // Attached first, as in DocumentsBrowser: some browsers ignore a click on
  // an anchor that is not in the document.
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// Each load takes a token so a slower, stale load (the file changed or the
// component unmounted) never overwrites the current preview, triggers a
// download, or leaks an object URL.
let loadToken = 0

async function load() {
  const token = ++loadToken
  const fileId = props.fileId
  release()
  error.value = ''
  loading.value = true
  try {
    const known = Boolean(store.files[fileId])
    const meta = await store.loadFile(fileId)
    if (token !== loadToken) return
    file.value = meta
    // A file loaded earlier, with its folder, may name an email that has
    // gone to Trash since: ask again, without holding up the preview.
    if (known && meta.source_email && !meta.source_email.deleted) {
      refreshSavedFile(store, meta).then((fresh) => {
        if (token === loadToken) file.value = fresh
      })
    }
    const blob = await store.fetchFileBlob(fileId)
    if (token !== loadToken) return
    loadedBlob = blob
    if (isPreviewable(meta.mime_type)) {
      // Pin the blob's MIME type to the allowlisted metadata type so a
      // mislabelled response can never execute HTML/SVG inside the same-origin
      // preview iframe.
      const safeBlob = new Blob([blob], { type: normalizedMimeType(meta.mime_type) })
      objectUrl.value = URL.createObjectURL(safeBlob)
    } else {
      download(blob)
    }
  } catch {
    if (token === loadToken) error.value = 'This file could not be loaded.'
  } finally {
    if (token === loadToken) loading.value = false
  }
}

async function downloadCurrent() {
  try {
    download(loadedBlob ?? (await store.fetchFileBlob(props.fileId)))
  } catch {
    store.notify('Download failed.', 'error')
  }
}

// A file saved from an email attachment links back to its email. The reader
// has no route of its own: the inbox store opens the email and the inbox view
// shows it.
async function openEmail() {
  const token = loadToken
  const fresh = await openSourceEmail({ files: store, inbox: useInboxStore(), router }, file.value)
  if (token === loadToken) file.value = fresh
}

function close() {
  const folder = file.value?.folder_id
  router.push(folder ? { path: '/documents', query: { folder } } : '/documents')
}

watch(() => props.fileId, load, { immediate: true })
onBeforeUnmount(() => {
  loadToken++
  release()
})
</script>

<template>
  <section class="file-preview" aria-label="File preview">
    <header class="file-preview-header">
      <button
        type="button"
        class="btn btn-secondary btn-icon back-link"
        aria-label="Back to folder"
        @click="close"
      >
        <span class="material-symbols-outlined" aria-hidden="true">arrow_back</span>
      </button>
      <h1 class="page-title">{{ file?.name || 'File' }}</h1>
      <button
        type="button"
        class="btn btn-secondary file-preview-download"
        :disabled="!file"
        @click="downloadCurrent"
      >
        <span class="material-symbols-outlined" aria-hidden="true">download</span>
        <span>Download</span>
      </button>
    </header>
    <template v-if="file?.source_email">
      <p v-if="file.source_email.deleted" class="file-preview-source">
        The email this came from has been deleted.
      </p>
      <button v-else type="button" class="file-preview-source" @click="openEmail">
        <span class="material-symbols-outlined" aria-hidden="true">mail</span>
        <span>From email: {{ sourceEmailSummary(file.source_email) }}</span>
      </button>
    </template>
    <p v-if="error" role="alert" class="file-preview-error">{{ error }}</p>
    <div v-else-if="loading" class="documents-loading loading-state">
      <div class="spinner"></div>
    </div>
    <div v-else-if="objectUrl" class="file-preview-body">
      <img
        v-if="normalizedMimeType(file?.mime_type).startsWith('image/')"
        :src="objectUrl"
        :alt="file.name"
      />
      <iframe v-else :src="pdfUrl" :title="file.name"></iframe>
    </div>
    <p v-else class="file-preview-error">
      This file type has no preview. Its download has started.
    </p>
  </section>
</template>

<style scoped>
.file-preview {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 70vh;
  padding: var(--page-top) var(--page-gutter) 32px;
}
.file-preview-header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 0 20px;
}
.file-preview-source {
  display: flex;
  align-items: center;
  align-self: flex-start;
  gap: 6px;
  max-width: 100%;
  margin: -8px 0 16px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
  text-align: left;
}
button.file-preview-source {
  cursor: pointer;
}
button.file-preview-source:hover,
button.file-preview-source:focus-visible {
  color: var(--text-primary);
  text-decoration: underline;
}
.file-preview-source .material-symbols-outlined {
  flex: none;
  font-size: 18px;
}
.file-preview-header h1 {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.file-preview-body {
  flex: 1;
  display: flex;
  justify-content: center;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  overflow: hidden;
}
.file-preview-body img {
  max-width: 100%;
  max-height: 80vh;
  object-fit: contain;
  align-self: center;
}
.file-preview-body iframe {
  width: 100%;
  min-height: 75vh;
  border: none;
}
.file-preview-error {
  padding: 24px;
  color: var(--text-secondary);
  text-align: center;
}
</style>
