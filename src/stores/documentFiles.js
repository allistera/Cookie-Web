import { defineStore, getActivePinia } from 'pinia'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { TASKS_API_URL } from '../lib/apiWorkers'
import { offlineOwner, onOfflineOwnerChange } from '../lib/offlineCache'
import { MAX_UPLOAD_BYTES, droppedFiles, fileFolderKey } from '../features/documents/documentFiles'
import { onFoldersDeleted, useDocumentsStore } from './documents'
import { useToastStore } from './toasts'

// Uploaded files in the Documents workspace (document_files rows), backed by
// /api/tasks/files. They share the folder tree with documents but none of
// the document machinery (search, tags, revisions, AI), and the editor never
// needs them, so they live apart from the documents store.
export const useDocumentFilesStore = defineStore('documentFiles', {
  state: () => ({
    // Files by id, and per-folder pages keyed by fileFolderKey.
    files: {},
    filePages: {},
    // In-flight or failed uploads shown as placeholders in the browser.
    uploads: [],
  }),

  actions: {
    notify(message, kind = 'info') {
      useToastStore().notify(message, kind)
    },

    // Another account signed in: none of this one's files may show for it.
    resetForAccount() {
      this.files = {}
      this.filePages = {}
      this.uploads = []
    },

    async filesRequest(method, path = '', { body } = {}) {
      const headers = await useDocumentsStore().authHeaders(
        body !== undefined ? { 'Content-Type': 'application/json' } : {},
      )
      return jsonRequest(`${TASKS_API_URL}/files${path}`, { method, headers, body })
    },

    filesForFolder(folderId) {
      const page = this.filePages[fileFolderKey(folderId)]
      if (!page) return []
      return page.ids.map((id) => this.files[id]).filter(Boolean)
    },

    async loadFiles(folderId = null, { force = false } = {}) {
      const key = fileFolderKey(folderId)
      this.filePages[key] ??= { ids: [], loaded: false, loading: false, error: null }
      const page = this.filePages[key]
      if ((page.loaded && !force) || page.loading) return
      const owner = offlineOwner()
      page.loading = true
      page.error = null
      try {
        const { files } = await this.filesRequest('GET', `?folder=${encodeURIComponent(key)}`)
        if (owner !== offlineOwner() || this.filePages[key] !== page) return
        for (const file of files) this.files[file.id] = file
        page.ids = files.map((file) => file.id)
        page.loaded = true
      } catch (error) {
        if (owner !== offlineOwner()) return
        page.error = error.userMessage || 'Failed to load files.'
        this.notify(page.error, 'error')
      } finally {
        page.loading = false
      }
    },

    async loadFile(id) {
      if (this.files[id]) return this.files[id]
      const owner = offlineOwner()
      const { file } = await this.filesRequest('GET', `/${encodeURIComponent(id)}`)
      if (owner !== offlineOwner()) throw new Error('The signed-in account changed')
      this.files[file.id] = file
      return file
    },

    // The target can be a folder that is not on screen (a drop onto a folder
    // card or the sidebar), so the outcome is announced as well as shown.
    async uploadFiles(fileList, folderId = null) {
      const stored = await Promise.all(
        Array.from(fileList).map((file) => this.uploadFile(file, folderId)),
      )
      const failed = stored.filter((file) => !file).length
      const count = (n) => `${n} ${n === 1 ? 'file' : 'files'}`
      const where =
        useDocumentsStore().folders.find((folder) => folder.id === folderId)?.title ?? 'Documents'
      if (failed) {
        this.notify(
          `${failed} of ${count(stored.length)} could not be uploaded to ${where}.`,
          'error',
        )
      } else if (stored.length) {
        this.notify(`Uploaded ${count(stored.length)} to ${where}.`)
      }
    },

    // Files dropped from outside the page. Folders in the drop are skipped.
    async uploadDropped(dataTransfer, folderId = null) {
      const { files, folders } = droppedFiles(dataTransfer)
      if (folders) {
        this.notify('Folders cannot be uploaded. Drop the files inside them instead.', 'error')
      }
      await this.uploadFiles(files, folderId)
    },

    // One request per file so a single failure cannot sink the batch; the
    // placeholder stays visible with its error until dismissed.
    async uploadFile(file, folderId = null) {
      this.uploads.push({
        id: `upload-${crypto.randomUUID()}`,
        name: file.name,
        folder_id: folderId,
        size_bytes: file.size,
        status: 'uploading',
        error: null,
      })
      // Work with the reactive entry, not the raw literal, so status changes
      // render and the identity check below holds.
      const placeholder = this.uploads[this.uploads.length - 1]
      if (file.size > MAX_UPLOAD_BYTES) {
        placeholder.status = 'error'
        placeholder.error = 'File is larger than 25 MB.'
        return null
      }
      try {
        const owner = offlineOwner()
        const form = new FormData()
        form.append('file', file)
        if (folderId) form.append('folder', folderId)
        const headers = await useDocumentsStore().authHeaders()
        if (owner !== offlineOwner()) {
          this.uploads = this.uploads.filter((upload) => upload.id !== placeholder.id)
          return null
        }
        const { file: stored } = await jsonRequest(`${TASKS_API_URL}/files`, {
          ...UNTRACKED,
          method: 'POST',
          headers,
          body: form,
        }).catch((error) => {
          if (!error.status) throw error
          throw new Error(error.userMessage || `Upload failed (${error.status})`)
        })
        if (owner !== offlineOwner()) {
          this.uploads = this.uploads.filter((upload) => upload.id !== placeholder.id)
          return null
        }
        this.files[stored.id] = stored
        const page = this.filePages[fileFolderKey(stored.folder_id)]
        if (page?.loaded && !page.ids.includes(stored.id)) page.ids.unshift(stored.id)
        this.uploads = this.uploads.filter((upload) => upload.id !== placeholder.id)
        return stored
      } catch (error) {
        placeholder.status = 'error'
        placeholder.error = error.message || 'Upload failed.'
        return null
      }
    },

    dismissUpload(id) {
      this.uploads = this.uploads.filter((upload) => upload.id !== id)
    },

    async renameFile(id, name) {
      const file = this.files[id]
      if (!file) return
      const previous = file.name
      file.name = name
      try {
        const { file: updated } = await this.filesRequest('PATCH', `/${encodeURIComponent(id)}`, {
          body: { name },
        })
        Object.assign(file, updated)
      } catch (error) {
        file.name = previous
        this.notify(error.userMessage || 'Failed to rename the file.', 'error')
      }
    },

    async moveFile(id, folderId) {
      const file = this.files[id]
      if (!file || (file.folder_id ?? null) === (folderId ?? null)) return
      const previousFolder = file.folder_id ?? null
      const owner = offlineOwner()
      const place = (from, to) => {
        const fromPage = this.filePages[fileFolderKey(from)]
        if (fromPage) fromPage.ids = fromPage.ids.filter((existing) => existing !== id)
        const toPage = this.filePages[fileFolderKey(to)]
        if (toPage?.loaded && !toPage.ids.includes(id)) toPage.ids.unshift(id)
        file.folder_id = to
      }
      place(previousFolder, folderId)
      try {
        const { file: updated } = await this.filesRequest('PATCH', `/${encodeURIComponent(id)}`, {
          body: { folder: folderId },
        })
        Object.assign(file, updated)
      } catch (error) {
        if (owner !== offlineOwner()) return
        place(folderId, previousFolder)
        this.notify(error.userMessage || 'Failed to move the file.', 'error')
      }
    },

    async deleteFile(id) {
      const file = this.files[id]
      if (!file) return
      const page = this.filePages[fileFolderKey(file.folder_id)]
      const index = page?.ids.indexOf(id) ?? -1
      const owner = offlineOwner()
      if (page) page.ids = page.ids.filter((existing) => existing !== id)
      delete this.files[id]
      try {
        await this.filesRequest('DELETE', `/${encodeURIComponent(id)}`)
        this.notify('File deleted.')
      } catch (error) {
        if (owner !== offlineOwner()) return
        this.files[id] = file
        if (page && index >= 0) page.ids.splice(index, 0, id)
        this.notify(error.userMessage || 'Failed to delete the file.', 'error')
      }
    },

    async fetchFileBlob(id, { thumbnail = false } = {}) {
      const headers = await useDocumentsStore().authHeaders()
      const query = thumbnail ? '?thumbnail=1' : ''
      return jsonRequest(`${TASKS_API_URL}/files/${encodeURIComponent(id)}/content${query}`, {
        ...UNTRACKED,
        headers,
        responseType: 'blob',
      })
    },
  },
})

// Files in a deleted folder fall back to the root on the server; drop the
// cached pages so the next visit reloads them.
onFoldersDeleted(() => {
  useDocumentFilesStore().filePages = {}
})

onOfflineOwnerChange(() => {
  const pinia = getActivePinia()
  if (pinia?.state.value.documentFiles) useDocumentFilesStore(pinia).resetForAccount()
})
