import { toRaw } from 'vue'
import { defineStore, getActivePinia } from 'pinia'
import { jsonRequest } from '../lib/jsonRequest'
import {
  restorePendingSave,
  discardPendingSave,
  forgetDeletedDocument,
  latestOwnVersion,
  recordOwnWrite,
} from '../features/documents/documentSaves'

import { authHeaders as buildAuthHeaders } from '../lib/authHeaders'
import { AI_API_URL, TASKS_API_URL } from '../lib/apiWorkers'
import { isNetworkError } from '../lib/connectivity'
import {
  readTagStyles,
  saveTagStyle,
  withPendingTagStyles,
} from '../features/documents/documentTagStyles'
import {
  cacheDocumentUpdate,
  offlineOwner,
  onOfflineOwnerChange,
  readOfflineCache,
  writeOfflineCache,
} from '../lib/offlineCache'
import { registerOutboxHandler } from '../lib/outbox'
import { createSharedLoad } from '../lib/sharedLoad'
import {
  DOCUMENT_PATCH,
  openDocument,
  openDocumentGetters,
  openDocumentState,
} from './openDocument'
import { useToastStore } from './toasts'

const workspaceLoads = createSharedLoad()
const pageLoads = new WeakMap()
// Latest updateDocumentMeta call per document id, per store; see there.
const metaRequests = new WeakMap()
/** @internal */
export const documentPageKey = (scope = {}) =>
  JSON.stringify([scope.folder ?? null, Boolean(scope.starred), scope.tag || null])

// Run when folders are deleted. The files store registers here to drop its
// cached folder pages rather than this store importing it, so the document
// editor, which loads this store, does not load the files store too.
const folderDeletionHandlers = new Set()
export function onFoldersDeleted(handler) {
  folderDeletionHandlers.add(handler)
}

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

// The Documents workspace (paper-style notes): nested folders plus Editor.js
// block documents, backed by /api/tasks?resource=documents. The sidebar tree
// and dashboard read the blockless list rows; opening a document fetches its
// blocks separately, like email bodies. The open document and its saves are
// in ./openDocument; uploaded files, and templates and daily notes, have
// stores of their own (documentFiles, documentTemplates).
export const useDocumentsStore = defineStore('documents', {
  state: () => ({
    folders: [],
    documents: [],
    pages: {},
    workspaceVersion: null,
    workspacePaged: false,
    workspaceTags: [],
    // Each styled tag's icon and colour, by tag name (features/documents/documentTagStyles).
    tagStyles: {},
    isLoaded: false,
    isLoading: false,
    ...openDocumentState(),
    // Action asked for by the command palette: 'new-folder' (the sidebar
    // owns the inline folder row) or 'export-markdown' / 'export-pdf' (the
    // editor owns the open document's blocks). The owner consumes it.
    viewActionRequest: null,
  }),

  getters: {
    starredDocuments(state) {
      return state.documents.filter((doc) => doc.starred)
    },
    documentsById(state) {
      return new Map(state.documents.map((doc) => [doc.id, doc]))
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
    ...openDocumentGetters,
  },

  actions: {
    ...openDocument,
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

    // Another account signed in: none of this one's folders, documents, tags
    // or open document may show for it, and it must not join a load begun
    // for this one. Loads still in flight notice the change themselves.
    resetForAccount() {
      const store = toRaw(this)
      workspaceLoads.reset(store)
      pageLoads.delete(store)
      metaRequests.delete(store)
      offlineWorkspace = null
      offlineWorkspaceOwner = null
      Object.assign(this, {
        folders: [],
        documents: [],
        pages: {},
        workspaceVersion: null,
        workspacePaged: false,
        workspaceTags: [],
        tagStyles: {},
        isLoaded: false,
        isLoading: false,
        ...openDocumentState(),
        viewActionRequest: null,
      })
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
          // Another account signed in while the pages were on their way: the
          // store is theirs now, and still unloaded.
          if (owner !== offlineOwner()) return false
        }
        this.isLoaded = true
        return true
      } catch (error) {
        // Another account signed in meanwhile: its own load reports for it.
        if (owner !== offlineOwner()) return false
        if (isNetworkError(error) && (await this.applyCachedWorkspace())) return true
        console.error('Failed to load documents:', error)
        this.notify('Failed to load documents.', 'error')
        return false
      } finally {
        if (owner === offlineOwner()) this.isLoading = false
      }
    },

    // The workspace as last served, in place of one the tasks Worker could
    // not serve. The version is left unset so the next load that reaches the
    // Worker is a full one rather than an "unchanged" answer against a
    // snapshot that may be days old.
    async applyCachedWorkspace() {
      const owner = offlineOwner()
      const cached = await readOfflineCache('documents:workspace')
      if (!cached || owner !== offlineOwner()) return false
      const workspace = cached.value
      // Later changes, such as a tag style, are written back into this copy.
      offlineWorkspace = workspace
      offlineWorkspaceOwner = owner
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
      const byId = this.documentsById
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
      const owner = offlineOwner()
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
          if (owner !== offlineOwner()) return false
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

    requestViewAction(action) {
      this.viewActionRequest = { id: (this.viewActionRequest?.id ?? 0) + 1, action }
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
        const { document, previousUpdatedAt } = await this.request('PATCH', {
          body: { id, ...patch },
        })
        // The open document's next content save sends its own updated_at as
        // the conflict check. It moves on to this PATCH's version only when
        // the PATCH landed on the version it holds; otherwise someone else
        // edited the document in between and that save must still conflict.
        // A Worker that predates previousUpdatedAt cannot say.
        const open = this.openDoc?.id === id ? this.openDoc : null
        const replaced = previousUpdatedAt ?? (open ?? row).updated_at
        recordOwnWrite(this, id, replaced, document.updated_at)
        if (open) open.updated_at = latestOwnVersion(this, id, open.updated_at)
        if (document.updated_at && String(document.updated_at) > String(row.updated_at ?? ''))
          row.updated_at = document.updated_at
        for (const key of Object.keys(fields)) {
          if (seq > (state.versions[key] ?? 0)) {
            state.confirmed[key] = Object.hasOwn(document, key) ? document[key] : fields[key]
            state.versions[key] = seq
          }
        }
        await cacheDocumentUpdate(id, document, owner, (version) =>
          latestOwnVersion(this, id, version),
        )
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
        for (const handler of folderDeletionHandlers) handler()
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

onOfflineOwnerChange(() => {
  const pinia = getActivePinia()
  if (pinia?.state.value.documents) useDocumentsStore(pinia).resetForAccount()
})
