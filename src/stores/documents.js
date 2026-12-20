import { toRaw } from 'vue'
import { defineStore } from 'pinia'
import { deepEqual } from '../lib/deepEqual'
import { jsonRequest } from '../lib/jsonRequest'
import {
  CONTENT_FIELDS,
  scheduleContentSave,
  flushPendingSave,
  mergeDocumentBlocks,
  discardPendingSave,
  restorePendingSave,
  forgetDeletedDocument,
} from '../lib/documentSaves'

import { authHeaders as buildAuthHeaders } from '../lib/authHeaders'
import { AI_API_URL, TASKS_API_URL } from '../lib/apiWorkers'
import { isNetworkError } from '../lib/connectivity'
import { MAX_UPLOAD_BYTES, droppedFiles, fileFolderKey } from '../lib/documentFiles'
import { readTagStyles, saveTagStyle, withPendingTagStyles } from '../lib/documentTagStyles'
import {
  cacheDocumentUpdate,
  offlineOwner,
  readOfflineCache,
  writeOfflineCache,
  writeRecentOfflineCache,
} from '../lib/offlineCache'
import { pendingOutboxEntries, registerOutboxHandler, stillQueued } from '../lib/outbox'
import {
  formatDailyMonthFolder,
  formatDailyNoteTitle,
  formatDailyYearFolder,
  parseDailyNoteDate,
} from '../lib/documentDates'
import { createSharedLoad } from '../lib/sharedLoad'
import { useToastStore } from './toasts'

const workspaceLoads = createSharedLoad()
const dailyNoteSeedLoads = createSharedLoad()
const pageLoads = new WeakMap()
// The in-flight openTodayNote per store: the palette and the sidebar can both
// ask at once, and two runs would each create the Daily folders and the note.
const todayNoteOpens = new WeakMap()
// Latest updateDocumentMeta call per document id, per store; see there.
const metaRequests = new WeakMap()
/** @internal */
export const documentPageKey = (scope = {}) =>
  JSON.stringify([scope.folder ?? null, Boolean(scope.starred), scope.tag || null])

// Outbox kind for document edits made while the tasks Worker was
// unreachable. The payload is the PATCH body ({ id, title?, blocks?, tags?,
// emoji?, updatedAt }), so later edits to the same document coalesce.
/** @internal */
export const DOCUMENT_PATCH = 'document-patch'
const RECENT_DOCUMENTS_INDEX = 'documents:recent'
const MAX_CACHED_DOCUMENTS = 20
const documentCacheKey = (id) => `document:${id}`

// The workspace as last served, kept in memory so concurrent page loads
// write one coherent snapshot rather than racing read-modify-writes. It
// remembers the account it was fetched for, so a page landing after an
// account change is filed under the right one.
let offlineWorkspace = null
let offlineWorkspaceOwner = null
function persistOfflineWorkspace() {
  if (offlineWorkspace) {
    writeOfflineCache('documents:workspace', offlineWorkspace, offlineWorkspaceOwner)
  }
}

// Whether a row's page membership and order (folder, star, tag, updated_at)
// are unchanged, so a content-only edit need not touch the pages.
function samePageFields(document, previous) {
  return Boolean(
    document &&
    previous &&
    document.id === previous.id &&
    (document.folder_id ?? null) === (previous.folder_id ?? null) &&
    Boolean(document.starred) === Boolean(previous.starred) &&
    document.updated_at === previous.updated_at &&
    JSON.stringify(document.tags ?? []) === JSON.stringify(previous.tags ?? []),
  )
}

// Search: mirrors inbox.js's searchAbortController, kept at module scope for
// the same reason (an AbortController isn't reactive state).
let documentSearchAbortController = null

// The built-in seed for a brand-new daily note, used whenever the user
// hasn't customized one (Settings > Documents > Time Management). Exported
// so the settings pane can show/reset to the same content the store falls
// back to in openTodayNote().
export const DEFAULT_DAILY_NOTE_SEED_BLOCKS = [
  { type: 'header', data: { text: 'Tasks', level: 2 } },
]

// The Documents workspace (paper-style notes): nested folders plus Editor.js
// block documents, backed by /api/tasks?resource=documents. The sidebar tree
// and dashboard read the blockless list rows; opening a document fetches its
// blocks separately, like email bodies.
export const useDocumentsStore = defineStore('documents', {
  state: () => ({
    folders: [],
    documents: [],
    pages: {},
    workspaceVersion: null,
    workspacePaged: false,
    workspaceTags: [],
    // Each styled tag's icon and colour, by tag name (lib/documentTagStyles).
    tagStyles: {},
    templates: [],
    templatesLoaded: false,
    templatesLoading: false,
    isLoaded: false,
    isLoading: false,
    openDocId: null,
    // The open document including its blocks; list rows never carry blocks.
    openDoc: null,
    openBlocksUpdatedAt: null,
    editorRevision: 0,
    isOpenDocLoading: false,
    // null | 'saving' | 'saved' | 'error' — drives the editor's status line.
    saveState: null,
    saveConflict: false,
    newDocumentDialogOpen: false,
    newDocumentFolderId: null,
    // Action asked for by the command palette: 'new-folder' (the sidebar
    // owns the inline folder row) or 'export-markdown' / 'export-pdf' (the
    // editor owns the open document's blocks). The owner consumes it.
    viewActionRequest: null,
    // Search: unlike email's searchEmails (which overwrites the flat inbox
    // list), search results live in their own array — DocumentsSidebar
    // builds its persistent folder tree from `documents` continuously while
    // the Documents app is open, and overwriting it during a search would
    // collapse that tree to just the matched rows.
    activeSearchQuery: '',
    searchResults: [],
    // Out-of-order guard for searchDocuments, mirroring inbox.js's listSeq.
    searchSeq: 0,
    // The user's customized daily-note seed, [] when not customized (use
    // DEFAULT_DAILY_NOTE_SEED_BLOCKS instead — see openTodayNote).
    dailyNoteSeed: [],
    dailyNoteSeedLoaded: false,
    dailyNoteSeedLoading: false,
    // Uploaded files (document_files rows) by id, and per-folder pages keyed
    // by fileFolderKey. They share the folder tree with documents but none of
    // the document machinery (search, tags, revisions, AI).
    files: {},
    filePages: {},
    // In-flight or failed uploads shown as placeholders in the browser.
    uploads: [],
  }),

  getters: {
    starredDocuments(state) {
      return state.documents.filter((doc) => doc.starred)
    },
    documentTags(state) {
      if (state.workspacePaged) return state.workspaceTags
      const counts = new Map()
      for (const document of state.documents) {
        for (const tag of document.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1)
      }
      return [...counts.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, count]) => ({ name, count }))
    },
    // The date a daily note (Daily/<year>/<month>/DD-MM-YY, seeded by
    // openTodayNote) represents, or null for any other open document - both
    // the title shape and living under the root "Daily" folder must hold, so
    // a regular note someone happens to title like a date doesn't match.
    openDocDailyDate(state) {
      const doc = state.openDoc
      if (!doc) return null
      const date = parseDailyNoteDate(doc.title)
      if (!date) return null
      const byId = new Map(state.folders.map((folder) => [folder.id, folder]))
      let folder = byId.get(doc.folder_id)
      while (folder?.parent_id) folder = byId.get(folder.parent_id)
      return folder?.title === 'Daily' ? date : null
    },
  },

  actions: {
    // Bearer-token headers for API calls; Auth0 is absent in e2e/fixture mode.
    // Delegates so a dead session is recognised in one place: it sends the
    // person to sign in rather than letting each store report a generic
    // failure against a session that will never work again.
    authHeaders(extra = {}) {
      return buildAuthHeaders(extra)
    },

    notify(message, kind = 'info') {
      useToastStore().notify(message, kind)
    },

    async request(method, { params = '', body, owner = offlineOwner() } = {}) {
      const headers = await this.authHeaders(
        body !== undefined ? { 'Content-Type': 'application/json' } : {},
      )
      if (owner !== offlineOwner()) throw new Error('The signed-in account changed')
      const result = await jsonRequest(`${TASKS_API_URL}/documents${params}`, {
        method,
        headers,
        body,
      })
      if (owner !== offlineOwner()) throw new Error('The signed-in account changed')
      return result
    },

    async filesRequest(method, path = '', { body } = {}) {
      const headers = await this.authHeaders(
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
      const { file } = await this.filesRequest('GET', `/${encodeURIComponent(id)}`)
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
      const where = this.folders.find((folder) => folder.id === folderId)?.title ?? 'Documents'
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
        const headers = await this.authHeaders()
        if (owner !== offlineOwner()) {
          this.uploads = this.uploads.filter((upload) => upload.id !== placeholder.id)
          return null
        }
        const response = await fetch(`${TASKS_API_URL}/files`, {
          method: 'POST',
          headers,
          body: form,
        })
        if (!response.ok) {
          const data = await response.json().catch(() => ({}))
          throw new Error(data.error || `Upload failed (${response.status})`)
        }
        const { file: stored } = await response.json()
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
        place(folderId, previousFolder)
        this.notify(error.userMessage || 'Failed to move the file.', 'error')
      }
    },

    async deleteFile(id) {
      const file = this.files[id]
      if (!file) return
      const page = this.filePages[fileFolderKey(file.folder_id)]
      const index = page?.ids.indexOf(id) ?? -1
      if (page) page.ids = page.ids.filter((existing) => existing !== id)
      delete this.files[id]
      try {
        await this.filesRequest('DELETE', `/${encodeURIComponent(id)}`)
        this.notify('File deleted.')
      } catch (error) {
        this.files[id] = file
        if (page && index >= 0) page.ids.splice(index, 0, id)
        this.notify(error.userMessage || 'Failed to delete the file.', 'error')
      }
    },

    async fetchFileBlob(id) {
      const headers = await this.authHeaders()
      const response = await fetch(`${TASKS_API_URL}/files/${encodeURIComponent(id)}/content`, {
        headers,
      })
      if (!response.ok) throw new Error(`Download failed (${response.status})`)
      return response.blob()
    },

    // Resolves true once the folders and the default pages are loaded, false
    // when the load failed (it has already told the person). Callers that
    // build on the workspace, like openTodayNote, must check it.
    loadWorkspace({ force = false } = {}) {
      if (this.isLoaded && !force) return Promise.resolve(true)
      return workspaceLoads(toRaw(this), () => this.fetchWorkspace(), { force })
    },

    async fetchWorkspace() {
      const owner = offlineOwner()
      this.isLoading = true
      try {
        const version = this.workspaceVersion
          ? `&version=${encodeURIComponent(this.workspaceVersion)}`
          : ''
        const metadata = await this.request('GET', { params: `?view=meta${version}` })
        if (metadata.unchanged) {
          await Promise.all(
            Object.entries(this.pages)
              .filter(([, page]) => !page.loaded)
              .map(([key]) => {
                const [folder, starred, tag] = JSON.parse(key)
                return this.loadDocumentPage({ folder, starred, tag })
              }),
          )
          return true
        }
        this.folders = metadata.folders
        this.tagStyles = withPendingTagStyles(this, readTagStyles(metadata.tagStyles))
        const tagStyles = metadata.tagStyles ?? []
        if (Array.isArray(metadata.documents)) {
          // Older Workers and local fixtures still return the full workspace.
          this.workspacePaged = false
          this.workspaceVersion = null
          this.pages = {}
          this.documents = metadata.documents
          offlineWorkspace = {
            folders: metadata.folders,
            documents: metadata.documents,
            tagStyles,
          }
          offlineWorkspaceOwner = owner
          persistOfflineWorkspace()
        } else {
          this.workspacePaged = true
          this.workspaceVersion = metadata.version
          this.workspaceTags = metadata.tags ?? []
          offlineWorkspace = {
            folders: metadata.folders,
            tags: this.workspaceTags,
            tagStyles,
            pages: {},
          }
          offlineWorkspaceOwner = owner
          // Whatever was on screen (or asked for before this load landed)
          // comes back alongside the defaults; a reset that reloaded only
          // the defaults left the open folder empty until the next visit.
          const wanted = Object.keys(this.pages).map((key) => {
            const [folder, starred, tag] = JSON.parse(key)
            return { folder, starred, tag }
          })
          this.pages = {}
          pageLoads.delete(toRaw(this))
          this.documents = []
          const scopes = new Map(
            [{}, { folder: 'root' }, { starred: true }, ...wanted].map((scope) => [
              documentPageKey(scope),
              scope,
            ]),
          )
          await Promise.all([...scopes.values()].map((scope) => this.loadDocumentPage(scope)))
        }
        this.isLoaded = true
        return true
      } catch (error) {
        if (isNetworkError(error) && (await this.applyCachedWorkspace())) return true
        console.error('Failed to load documents:', error)
        this.notify('Failed to load documents.', 'error')
        return false
      } finally {
        this.isLoading = false
      }
    },

    // The workspace as last served, in place of one the tasks Worker could
    // not serve. The version is left unset so the next load that reaches the
    // Worker is a full one rather than an "unchanged" answer against a
    // snapshot that may be days old.
    async applyCachedWorkspace() {
      const cached = await readOfflineCache('documents:workspace')
      if (!cached) return false
      const workspace = cached.value
      // Later changes, such as a tag style, are written back into this copy.
      offlineWorkspace = workspace
      offlineWorkspaceOwner = offlineOwner()
      this.folders = workspace.folders
      this.tagStyles = readTagStyles(workspace.tagStyles)
      this.workspaceVersion = null
      if (Array.isArray(workspace.documents)) {
        this.workspacePaged = false
        this.pages = {}
        this.documents = workspace.documents
      } else {
        this.workspacePaged = true
        this.workspaceTags = workspace.tags ?? []
        pageLoads.delete(toRaw(this))
        const byId = new Map()
        const pages = {}
        for (const [key, page] of Object.entries(workspace.pages ?? {})) {
          const docs = page?.documents ?? []
          for (const doc of docs) byId.set(doc.id, doc)
          pages[key] = {
            ids: docs.map((doc) => doc.id),
            nextCursor: null,
            loaded: true,
            loading: false,
          }
        }
        this.documents = [...byId.values()]
        this.pages = pages
      }
      this.isLoaded = true
      return true
    },

    pageFor(scope = {}) {
      return this.pages[documentPageKey(scope)]
    },

    documentsForPage(scope = {}) {
      const ids = this.pageFor(scope)?.ids
      if (!ids) return this.documents
      const byId = new Map(this.documents.map((doc) => [doc.id, doc]))
      return ids.map((id) => byId.get(id)).filter(Boolean)
    },

    // Resolves true when the page's rows are in `documents`, false when they
    // are not (the load failed and said so, or the workspace isn't loaded).
    async loadDocumentPage(scope = {}, { more = false, force = false } = {}) {
      const key = documentPageKey(scope)
      if (!this.workspacePaged) {
        // Asked before loadWorkspace has answered (the folder browser mounts
        // beside the sidebar that loads it): leave a placeholder so that load
        // fetches this page with the defaults. A legacy, unpaged workspace
        // has nothing to fetch.
        if (!this.isLoaded) {
          this.pages[key] ??= { ids: [], nextCursor: null, loaded: false, loading: false }
        }
        return this.isLoaded
      }
      const old = this.pages[key]
      if (old?.loaded && !more && !force) return true
      if (more && !old?.nextCursor) return Boolean(old?.loaded)
      const pending = pageLoads.get(toRaw(this)) ?? new Map()
      pageLoads.set(toRaw(this), pending)
      if (pending.has(key)) return pending.get(key)
      const version = this.workspaceVersion
      this.pages[key] ??= { ids: [], nextCursor: null, loaded: false, loading: false }
      const page = this.pages[key]
      page.loading = true
      const params = new URLSearchParams({ view: 'page' })
      if (scope.folder) params.set('folder', scope.folder)
      if (scope.starred) params.set('starred', '1')
      if (scope.tag) params.set('tag', scope.tag)
      if (more) params.set('before', old.nextCursor)
      const request = (async () => {
        try {
          const { documents, nextCursor } = await this.request('GET', { params: `?${params}` })
          if (version !== this.workspaceVersion || this.pages[key] !== page) {
            // Superseded by a workspace reload or a reset page: answer with
            // whatever replaced this load rather than this stale result.
            const next = pageLoads.get(toRaw(this))?.get(key)
            if (next && next !== request) return next
            return Boolean(this.pages[key]?.loaded)
          }
          const byId = new Map(this.documents.map((doc) => [doc.id, doc]))
          for (const doc of documents) byId.set(doc.id, doc)
          this.documents = [...byId.values()]
          page.ids = [...new Set([...(more ? page.ids : []), ...documents.map((doc) => doc.id)])]
          page.nextCursor = nextCursor ?? null
          page.loaded = true
          if (!more && offlineWorkspace?.pages) {
            offlineWorkspace.pages[key] = { documents }
            persistOfflineWorkspace()
          }
          return true
        } catch (error) {
          this.notify(error.userMessage || 'Failed to load documents.', 'error')
          return false
        } finally {
          page.loading = false
          if (pending.get(key) === request) pending.delete(key)
        }
      })()
      pending.set(key, request)
      return request
    },

    // Opening a new document flushes any edit still waiting on the debounce
    // timer so switching documents never drops the tail of the last one.
    syncDocumentPages(document, previous = null) {
      this.syncDocumentPagesBatch([{ document, previous }])
    },

    // Files changed rows on the cached pages (and the tag counts) in one pass:
    // each change is { document, previous }, where either may be null for a
    // created or deleted row. Changes that leave a row's folder, star, tags
    // and updated_at alone (title, emoji or block edits) touch nothing.
    syncDocumentPagesBatch(changes) {
      if (!this.workspacePaged) return
      changes = changes.filter(({ document, previous }) => !samePageFields(document, previous))
      if (!changes.length) return
      const tagsChanged = changes.some(
        ({ document, previous }) =>
          JSON.stringify(document?.tags ?? []) !== JSON.stringify(previous?.tags ?? []),
      )
      if (tagsChanged) {
        const counts = new Map(this.workspaceTags.map(({ name, count }) => [name, count]))
        for (const { document, previous } of changes) {
          for (const tag of previous?.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) - 1)
          for (const tag of document?.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1)
        }
        this.workspaceTags = [...counts]
          .filter(([, count]) => count > 0)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([name, count]) => ({ name, count }))
      }
      const ids = new Set(changes.map(({ document, previous }) => document?.id ?? previous?.id))
      let byId = null
      for (const [key, page] of Object.entries(this.pages)) {
        const [folder, starred, tag] = JSON.parse(key)
        const kept = page.ids.filter((existing) => !ids.has(existing))
        const added = changes
          .map(({ document }) => document)
          .filter(
            (document) =>
              document &&
              (!folder ||
                (folder === 'root' ? !document.folder_id : document.folder_id === folder)) &&
              (!starred || document.starred) &&
              (!tag || document.tags?.includes(tag)),
          )
        if (!added.length) {
          if (kept.length !== page.ids.length) page.ids = kept
          continue
        }
        if (!byId) {
          byId = new Map(this.documents.map((row) => [row.id, row]))
          for (const { document } of changes) if (document) byId.set(document.id, document)
        }
        page.ids = [...new Set([...added.map((document) => document.id), ...kept])].sort(
          (a, b) =>
            String(byId.get(b)?.updated_at ?? '').localeCompare(
              String(byId.get(a)?.updated_at ?? ''),
            ) || b.localeCompare(a),
        )
      }
    },

    async openDocument(id) {
      if (!(await this.flushPendingSave())) return false
      this.openDocId = id
      this.openDoc = null
      this.openBlocksUpdatedAt = null
      this.saveState = null
      this.saveConflict = false
      if (!id) return
      const owner = offlineOwner()
      this.isOpenDocLoading = true
      try {
        const { document } = await this.request('GET', {
          params: `?id=${encodeURIComponent(id)}`,
          owner,
        })
        if (owner !== offlineOwner()) return
        // Ignore a fetch that resolves after the user has moved on.
        if (this.openDocId === id) {
          this.openDoc = document
          this.openBlocksUpdatedAt = document.updated_at
        }
        writeRecentOfflineCache(
          RECENT_DOCUMENTS_INDEX,
          documentCacheKey(id),
          document,
          MAX_CACHED_DOCUMENTS,
          owner,
        )
      } catch (error) {
        if (owner !== offlineOwner()) return
        if (isNetworkError(error) && (await this.applyCachedDocument(id))) return
        console.error('Failed to load document:', error)
        this.notify('Failed to load the document.', 'error')
        if (this.openDocId === id) this.openDocId = null
      } finally {
        if (this.openDocId === id || this.openDocId === null) this.isOpenDocLoading = false
      }
    },

    // The document as last opened, with edits queued offline laid over it,
    // in place of one the tasks Worker could not serve.
    async applyCachedDocument(id) {
      const cached = await readOfflineCache(documentCacheKey(id))
      if (!cached) return false
      const queued = await pendingOutboxEntries(DOCUMENT_PATCH)
      if (this.openDocId !== id) return true
      const payload = queued.find((entry) => entry.key === id)?.payload ?? {}
      const edits = Object.fromEntries(
        CONTENT_FIELDS.filter((field) => payload[field] !== undefined).map((field) => [
          field,
          payload[field],
        ]),
      )
      this.openDoc = { ...cached.value, ...edits }
      this.openBlocksUpdatedAt = cached.blocksUpdatedAt ?? cached.value.updated_at
      return true
    },

    async replayDocumentPatch(payload, owner = offlineOwner(), entry) {
      if (entry && !(await stillQueued(entry))) return
      let body = payload
      let latestBlocks
      let result
      try {
        result = await this.request('PATCH', { body, owner })
      } catch (error) {
        if (error?.status !== 409 || !payload.updatedAt) throw error
        // Rebase only the queued fields. Keep the version guard so another
        // concurrent edit sends us through reconciliation again on retry.
        const { document: latest } = await this.request('GET', {
          params: `?id=${encodeURIComponent(payload.id)}`,
          owner,
        })
        if (!latest?.updated_at) throw error
        if (entry && !(await stillQueued(entry))) return
        latestBlocks = latest.blocks
        body = { ...payload, updatedAt: latest.updated_at }
        if (payload.blocks)
          body.blocks = mergeDocumentBlocks(entry?.baseBlocks, payload.blocks, latest.blocks)
        result = await this.request('PATCH', { body, owner })
      }
      if (entry && !(await stillQueued(entry))) return
      const { blocks: returnedBlocks, ...document } = result.document
      const blocks = body.blocks ?? returnedBlocks ?? latestBlocks
      const row = this.documents.find((doc) => doc.id === payload.id)
      if (row && !(row.updated_at > document.updated_at)) {
        const previous = { ...row }
        Object.assign(row, document)
        this.syncDocumentPages(row, previous)
      }
      if (
        this.openDoc?.id === payload.id &&
        this.saveState !== 'saving' &&
        this.saveState !== 'error'
      ) {
        if (!(this.openDoc.updated_at > document.updated_at)) Object.assign(this.openDoc, document)
        // Metadata can be newer even when the editor still has the pre-merge
        // body. Editor.js reads blocks on mount, so refresh only changed bodies.
        if (blocks && !(this.openBlocksUpdatedAt > document.updated_at)) {
          this.openBlocksUpdatedAt = document.updated_at
          if (!deepEqual(this.openDoc.blocks, blocks)) {
            this.openDoc.blocks = blocks
            this.editorRevision++
          }
        }
        if (this.saveState === 'offline') this.saveState = 'saved'
      }
      await cacheDocumentUpdate(payload.id, { ...document, blocks }, owner)
    },

    async createDocument({
      folderId = null,
      title,
      templateId = null,
      owner = offlineOwner(),
    } = {}) {
      try {
        const body = { kind: 'document', folderId, templateId }
        if (title !== undefined) body.title = title
        const { document } = await this.request('POST', {
          body,
          owner,
        })
        this.documents.unshift(document)
        this.syncDocumentPages(document)
        return document
      } catch (error) {
        console.error('Failed to create document:', error)
        this.notify('Failed to create the document.', 'error')
        return null
      }
    },

    // "AI document" in the new-document dialog: the ai Worker turns the
    // prompt into a title plus Editor.js blocks, and the row is then created
    // and filled the same way openTodayNote seeds a daily note (create, then
    // PATCH blocks) — POST /documents only takes content from a template.
    async createAiDocument({ folderId = null, instruction }) {
      let generated
      try {
        const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
        ;({ document: generated } = await jsonRequest(`${AI_API_URL}/document`, {
          method: 'POST',
          headers,
          body: { instruction },
        }))
      } catch (error) {
        console.error('AI document failed:', error)
        this.notify('AI document failed. Please try again.', 'error')
        return null
      }
      const document = await this.createDocument({ folderId, title: generated.title })
      if (!document) return null
      try {
        await this.request('PATCH', {
          body: { id: document.id, blocks: generated.blocks, source: 'ai' },
        })
      } catch (error) {
        console.error('Failed to fill the AI document:', error)
        this.notify('The document was created but its content could not be saved.', 'error')
      }
      return document
    },

    async loadTemplates({ force = false } = {}) {
      if ((this.templatesLoaded && !force) || this.templatesLoading) return
      this.templatesLoading = true
      try {
        const { templates } = await this.request('GET', { params: '?templates' })
        this.templates = templates ?? []
        this.templatesLoaded = true
      } catch (error) {
        console.error('Failed to load document templates:', error)
        this.notify('Failed to load document templates.', 'error')
      } finally {
        this.templatesLoading = false
      }
    },

    async loadTemplate(id) {
      try {
        const { template } = await this.request('GET', {
          params: `?templateId=${encodeURIComponent(id)}`,
        })
        return template
      } catch (error) {
        console.error('Failed to load document template:', error)
        this.notify('Failed to load the document template.', 'error')
        return null
      }
    },

    async createTemplate({ title, blocks }) {
      try {
        const { template } = await this.request('POST', {
          body: { kind: 'template', title, blocks },
        })
        const { blocks: _blocks, ...row } = template
        this.templates.unshift(row)
        this.templatesLoaded = true
        return template
      } catch (error) {
        console.error('Failed to create document template:', error)
        this.notify('Failed to create the document template.', 'error')
        return null
      }
    },

    async updateTemplate(id, { title, blocks }) {
      try {
        const { template } = await this.request('PATCH', {
          body: { kind: 'template', id, title, blocks },
        })
        const index = this.templates.findIndex((item) => item.id === id)
        if (index !== -1) {
          const { blocks: _blocks, ...row } = template
          this.templates[index] = row
        }
        return template
      } catch (error) {
        console.error('Failed to update document template:', error)
        this.notify('Failed to update the document template.', 'error')
        return null
      }
    },

    async deleteTemplate(id) {
      try {
        await this.request('DELETE', { body: { kind: 'template', id } })
        this.templates = this.templates.filter((template) => template.id !== id)
        return true
      } catch (error) {
        console.error('Failed to delete document template:', error)
        this.notify('Failed to delete the document template.', 'error')
        return false
      }
    },

    // The user's customized default content for new daily notes (Settings >
    // Documents > Time Management). [] means "not customized" — callers fall
    // back to DEFAULT_DAILY_NOTE_SEED_BLOCKS themselves.
    // Resolves true once the seed is known, false when the load failed (it
    // has already told the person). Concurrent calls share one request, so
    // openTodayNote never reads the seed while the settings pane loads it.
    loadDailyNoteSeed({ force = false } = {}) {
      if (this.dailyNoteSeedLoaded && !force) return Promise.resolve(true)
      return dailyNoteSeedLoads(
        toRaw(this),
        async () => {
          this.dailyNoteSeedLoading = true
          const owner = offlineOwner()
          try {
            const headers = await this.authHeaders()
            if (owner !== offlineOwner()) return false
            const response = await fetch(`${TASKS_API_URL}/tasks/daily-note-seed`, { headers })
            if (!response.ok) {
              throw new Error(`GET daily-note-seed responded ${response.status}`)
            }
            const { blocks } = await response.json()
            if (owner !== offlineOwner()) return false
            this.dailyNoteSeed = blocks
            this.dailyNoteSeedLoaded = true
            return true
          } catch (error) {
            console.error('Failed to load the daily note default:', error)
            this.notify('Failed to load the daily note default.', 'error')
            return false
          } finally {
            this.dailyNoteSeedLoading = false
          }
        },
        { force },
      )
    },

    async saveDailyNoteSeed(blocks) {
      try {
        const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
        const response = await fetch(`${TASKS_API_URL}/tasks/daily-note-seed`, {
          method: 'PUT',
          headers,
          body: JSON.stringify({ blocks }),
        })
        if (!response.ok) {
          throw new Error(`PUT daily-note-seed responded ${response.status}`)
        }
        const { blocks: saved } = await response.json()
        this.dailyNoteSeed = saved
        this.dailyNoteSeedLoaded = true
        return true
      } catch (error) {
        console.error('Failed to save the daily note default:', error)
        this.notify('Failed to save the daily note default.', 'error')
        return false
      }
    },

    requestViewAction(action) {
      this.viewActionRequest = { id: (this.viewActionRequest?.id ?? 0) + 1, action }
    },

    openNewDocumentDialog(folderId = null) {
      this.newDocumentFolderId = folderId
      this.newDocumentDialogOpen = true
      this.loadTemplates()
    },

    closeNewDocumentDialog() {
      this.newDocumentDialogOpen = false
      this.newDocumentFolderId = null
    },

    async createFolder({ title, parentId = null }) {
      try {
        const { folder } = await this.request('POST', { body: { kind: 'folder', title, parentId } })
        this.folders.push(folder)
        return folder
      } catch (error) {
        console.error('Failed to create folder:', error)
        this.notify('Failed to create the folder.', 'error')
        return null
      }
    },

    async renameFolder(id, title) {
      try {
        const { folder } = await this.request('PATCH', { body: { kind: 'folder', id, title } })
        const index = this.folders.findIndex((item) => item.id === id)
        if (index !== -1) this.folders[index] = folder
      } catch (error) {
        console.error('Failed to rename folder:', error)
        this.notify('Failed to rename the folder.', 'error')
      }
    },

    // Looks up a folder by parent + title among already-loaded folders,
    // creating it if missing — used to lazily build the Daily/Year/Month tree.
    // Refuses while the folders aren't loaded: "missing" would only mean
    // "not fetched", and creating it would duplicate the folder.
    async findOrCreateFolder(title, parentId) {
      if (!this.isLoaded) {
        this.notify('Documents are not loaded yet. Please try again.', 'error')
        return null
      }
      const existing = this.folders.find((f) => f.parent_id === parentId && f.title === title)
      if (existing) return existing
      return await this.createFolder({ title, parentId })
    },

    // The "Today" sidebar shortcut: finds (or creates) today's note inside
    // Daily/<year>/<month> (e.g. Daily/2026/Aug), seeding a fresh note with
    // the user's customized daily-note default (or DEFAULT_DAILY_NOTE_SEED_BLOCKS
    // if they haven't customized one) so it isn't blank the first time it's
    // opened. Concurrent calls share one run.
    openTodayNote() {
      const store = toRaw(this)
      const inFlight = todayNoteOpens.get(store)
      if (inFlight) return inFlight
      const open = this.findOrCreateTodayNote().finally(() => {
        if (todayNoteOpens.get(store) === open) todayNoteOpens.delete(store)
      })
      todayNoteOpens.set(store, open)
      return open
    },

    async findOrCreateTodayNote() {
      // loadWorkspace and loadDailyNoteSeed are independent — run them
      // concurrently instead of sequentially to halve the waterfall depth.
      // Either failing stops here (each has already said so): without the
      // folders every Daily folder looks missing and gets created again, and
      // without the seed the note would be filled with the wrong content.
      const [workspaceLoaded, seedLoaded] = await Promise.all([
        this.loadWorkspace(),
        this.loadDailyNoteSeed(),
      ])
      if (!workspaceLoaded || !seedLoaded) return null
      const now = new Date()
      const title = formatDailyNoteTitle(now)

      const daily = await this.findOrCreateFolder('Daily', null)
      if (!daily) return null
      const year = await this.findOrCreateFolder(formatDailyYearFolder(now), daily.id)
      if (!year) return null
      const month = await this.findOrCreateFolder(formatDailyMonthFolder(now), year.id)
      if (!month) return null
      // Likewise today's note only counts as missing once the month's page
      // has really loaded.
      if (!(await this.loadDocumentPage({ folder: month.id }))) return null

      const existing = this.documents.find((d) => d.folder_id === month.id && d.title === title)
      if (existing) return existing

      const document = await this.createDocument({ folderId: month.id, title })
      if (!document) return null
      const seedBlocks = this.dailyNoteSeed.length
        ? this.dailyNoteSeed
        : DEFAULT_DAILY_NOTE_SEED_BLOCKS
      try {
        await this.request('PATCH', {
          body: { id: document.id, blocks: seedBlocks },
        })
      } catch (error) {
        console.error('Failed to seed the daily note:', error)
        this.notify(
          'The daily note was created but its default content could not be saved.',
          'error',
        )
      }
      return document
    },

    // Keep a confirmed baseline separate from pending optimistic patches.
    // Only successful fields advance it; a failed edit can never become a
    // later edit's rollback snapshot.
    async updateDocumentMeta(id, patch) {
      const owner = offlineOwner()
      const row = this.documents.find((doc) => doc.id === id)
      if (!row) return
      const requests = metaRequests.get(toRaw(this)) ?? new Map()
      metaRequests.set(toRaw(this), requests)
      let state = requests.get(id)
      if (!state) {
        state = { confirmed: {}, pending: new Map(), versions: {}, seq: 0 }
        requests.set(id, state)
      }
      const seq = ++state.seq
      const fields = {}
      if (patch.starred !== undefined) fields.starred = patch.starred
      if (patch.folderId !== undefined) fields.folder_id = patch.folderId
      if (patch.emoji !== undefined) fields.emoji = patch.emoji
      if (patch.title !== undefined) fields.title = patch.title
      // Only fields this method changes are rolled back or reapplied, so a
      // title typed in the editor meanwhile is never overwritten by a star.
      for (const key of Object.keys(fields)) {
        if (!Object.hasOwn(state.confirmed, key)) state.confirmed[key] = row[key]
      }
      state.pending.set(seq, fields)
      const beforeOptimistic = { ...row }
      Object.assign(row, fields)
      this.syncDocumentPages(row, beforeOptimistic)
      try {
        const { document } = await this.request('PATCH', { body: { id, ...patch } })
        if (document.updated_at && String(document.updated_at) > String(row.updated_at ?? ''))
          row.updated_at = document.updated_at
        // The open document's next content save sends its own updated_at as
        // the conflict check, so it must see this PATCH's newer one too.
        const open = this.openDoc?.id === id ? this.openDoc : null
        if (
          open &&
          document.updated_at &&
          String(document.updated_at) > String(open.updated_at ?? '')
        )
          open.updated_at = document.updated_at
        for (const key of Object.keys(fields)) {
          if (seq > (state.versions[key] ?? 0)) {
            state.confirmed[key] = Object.hasOwn(document, key) ? document[key] : fields[key]
            state.versions[key] = seq
          }
        }
        await cacheDocumentUpdate(id, document, owner)
      } catch (error) {
        console.error('Failed to update document:', error)
        this.notify('Failed to update the document.', 'error')
      } finally {
        state.pending.delete(seq)
        if (!this.documents.some((doc) => doc.id === id)) {
          requests.delete(id)
        } else {
          const before = { ...row }
          const next = { ...state.confirmed }
          for (const [pendingSeq, pending] of state.pending) {
            for (const [key, value] of Object.entries(pending)) {
              if (pendingSeq > (state.versions[key] ?? 0)) next[key] = value
            }
          }
          Object.assign(row, next)
          if (this.openDoc?.id === id) Object.assign(this.openDoc, next)
          this.syncDocumentPages(row, before)
          if (!state.pending.size) requests.delete(id)
        }
      }
    },

    // Writes the stored tag styles into the offline copy of the workspace,
    // so a style saved since the last workspace read is there offline too.
    cacheTagStyles(styles) {
      if (!offlineWorkspace) return
      offlineWorkspace.tagStyles = Object.entries(styles).map(([name, style]) => ({
        name,
        ...style,
      }))
      persistOfflineWorkspace()
    },
    setTagStyle(name, patch) {
      return saveTagStyle(this, name, patch)
    },

    toggleStar(id) {
      const row = this.documents.find((doc) => doc.id === id)
      if (!row) return
      return this.updateDocumentMeta(id, { starred: !row.starred })
    },

    moveDocument(id, folderId) {
      return this.updateDocumentMeta(id, { folderId })
    },

    // The editor debounces block serialization before it hands anything to
    // scheduleContentSave, so between an edit and that handoff the store still
    // holds the previous save's state. Called on every editor change to close
    // that window — otherwise the status line claims "All changes saved" while
    // an edit is still queued upstream.
    markContentDirty() {
      this.saveState = 'saving'
    },

    scheduleContentSave,
    flushPendingSave,

    async saveConflictAsCopy() {
      if (!this.openDoc) return null
      const original = JSON.parse(JSON.stringify(this.openDoc))
      const copy = await this.createDocument({
        folderId: original.folder_id,
        title: `${original.title || 'Untitled'} (copy)`,
      })
      if (!copy) return null
      try {
        const { document } = await this.request('PATCH', {
          body: {
            id: copy.id,
            blocks: original.blocks,
            tags: original.tags ?? [],
            emoji: original.emoji,
            properties: original.properties ?? [],
            color: original.color ?? null,
          },
        })
        Object.assign(copy, document)
        if (
          CONTENT_FIELDS.some(
            (field) => JSON.stringify(this.openDoc?.[field]) !== JSON.stringify(original[field]),
          )
        ) {
          this.notify('Copy saved. Your newer edits are still open.')
          return null
        }
        discardPendingSave.call(this, original.id)
        this.saveState = 'saved'
        this.saveConflict = false
        return copy
      } catch {
        this.notify('Could not save the copy. Your edits are still open.', 'error')
        return null
      }
    },

    // A queued edit for the document is dropped first so a later flush does
    // not PATCH a deleted row; it goes back to the queue if the delete fails.
    async deleteDocument(id) {
      const pending = discardPendingSave.call(this, id)
      try {
        await this.request('DELETE', { body: { kind: 'document', id } })
        // Edits queued, or a PATCH still in flight, target the deleted row.
        forgetDeletedDocument.call(this, id)
        this.syncDocumentPages(
          null,
          this.documents.find((doc) => doc.id === id),
        )
        this.documents = this.documents.filter((doc) => doc.id !== id)
        if (this.openDocId === id) {
          this.openDocId = null
          this.openDoc = null
        }
        this.notify('Document deleted.')
        return true
      } catch (error) {
        console.error('Failed to delete document:', error)
        restorePendingSave.call(this, id, pending)
        this.notify('Failed to delete the document.', 'error')
        return false
      }
    },

    // Search results populate a separate array from the sidebar's `documents`
    // — see the activeSearchQuery/searchResults state comment. Mirrors
    // inbox.js's searchEmails: AbortController cancellation plus searchSeq as
    // an ordering backstop for the runtime that doesn't honor cancellation.
    async searchDocuments(query, { semantic = true } = {}) {
      const q = query.trim()
      if (!q) return
      documentSearchAbortController?.abort()
      const controller = new AbortController()
      documentSearchAbortController = controller
      const seq = ++this.searchSeq
      try {
        const headers = await this.authHeaders()
        const mode = semantic ? '' : '&mode=keyword'
        const response = await fetch(
          `${TASKS_API_URL}/documents?q=${encodeURIComponent(q)}${mode}`,
          { headers, signal: controller.signal },
        )
        if (!response.ok) {
          throw new Error(`GET documents search responded ${response.status}`)
        }
        const { documents } = await response.json()
        if (seq !== this.searchSeq) return
        this.activeSearchQuery = q
        this.searchResults = documents
      } catch (error) {
        if (seq !== this.searchSeq) return
        if (error?.name === 'AbortError') return
        console.error('Document search failed:', error)
        this.notify('Search failed. Please try again.', 'error')
      } finally {
        if (documentSearchAbortController === controller) documentSearchAbortController = null
      }
    },

    // Leaves search mode. Cheaper than email's clearSearch: `documents` was
    // never touched by the search, so there's nothing to reload.
    clearSearch() {
      documentSearchAbortController?.abort()
      documentSearchAbortController = null
      this.searchSeq++
      this.activeSearchQuery = ''
      this.searchResults = []
    },

    // Matches the schema's behavior so the tree is correct without a refetch:
    // sub-folders go with the folder, their documents drop back to the root.
    async deleteFolder(id) {
      try {
        await this.request('DELETE', { body: { kind: 'folder', id } })
        const doomed = new Set([id])
        let grew = true
        while (grew) {
          grew = false
          for (const folder of this.folders) {
            if (folder.parent_id && doomed.has(folder.parent_id) && !doomed.has(folder.id)) {
              doomed.add(folder.id)
              grew = true
            }
          }
        }
        this.folders = this.folders.filter((folder) => !doomed.has(folder.id))
        // Files in a deleted folder fall back to the root on the server; drop
        // the cached pages so the next visit reloads them.
        this.filePages = {}
        const moved = []
        for (const doc of this.documents) {
          if (!doomed.has(doc.folder_id)) continue
          const previous = { ...doc }
          doc.folder_id = null
          moved.push({ document: doc, previous })
        }
        this.syncDocumentPagesBatch(moved)
        // The deleted folders' pages are gone, and the root page gains
        // documents that were never loaded here, so refetch it.
        for (const key of Object.keys(this.pages)) {
          if (doomed.has(JSON.parse(key)[0])) delete this.pages[key]
        }
        // A root load already in flight predates the delete: detach it (a new
        // page object makes it discard its result) so the reload really runs.
        const rootKey = documentPageKey({ folder: 'root' })
        if (this.pages[rootKey]) {
          this.pages[rootKey] = { ...this.pages[rootKey], loading: false }
          pageLoads.get(toRaw(this))?.delete(rootKey)
          await this.loadDocumentPage({ folder: 'root' }, { force: true })
        }
        this.notify('Folder deleted.')
      } catch (error) {
        console.error('Failed to delete folder:', error)
        this.notify('Failed to delete the folder.', 'error')
      }
    },
  },
})

registerOutboxHandler(DOCUMENT_PATCH, (payload, { owner, entry } = {}) =>
  useDocumentsStore().replayDocumentPatch(payload, owner, entry),
)
