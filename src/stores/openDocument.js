import { deepEqual } from '../lib/deepEqual'
import {
  CONTENT_FIELDS,
  scheduleContentSave,
  flushPendingSave,
  mergeDocumentBlocks,
  mergeDocumentTabs,
  adoptSavedDocument,
  latestOwnVersion,
  recordOwnWrite,
  discardPendingSave,
} from '../features/documents/documentSaves'
import {
  primaryTabBlocks,
  resolveDocumentTabs,
  updateDocumentTabBlocks,
  withoutMirroredBlocks,
} from '../features/documents/documentTabs'
import { isNetworkError } from '../lib/connectivity'
import {
  cacheDocumentUpdate,
  offlineOwner,
  readOfflineCache,
  writeRecentOfflineCache,
} from '../lib/offlineCache'
import { pendingOutboxEntries, stillQueued } from '../lib/outbox'
import { parseDailyNoteDate } from '../features/documents/documentDates'

function sameJsonValue(a, b) {
  if (a === b) return true
  if (a === null || b === null || Object(a) !== a || Object(b) !== b) return false
  const aIsArray = Array.isArray(a)
  if (aIsArray !== Array.isArray(b)) return false
  if (aIsArray) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!sameJsonValue(a[i] === undefined ? null : a[i], b[i] === undefined ? null : b[i])) {
        return false
      }
    }
    return true
  }
  let countA = 0
  for (const key in a) {
    if (!Object.hasOwn(a, key) || a[key] === undefined) continue
    countA++
    if (!Object.hasOwn(b, key) || b[key] === undefined) return false
    if (!sameJsonValue(a[key], b[key])) return false
  }
  let countB = 0
  for (const key in b) {
    if (Object.hasOwn(b, key) && b[key] !== undefined) countB++
  }
  return countA === countB
}

// The open document: its blocks, its save state and the edits on their way
// to the tasks Worker (features/documents/documentSaves queues them; the outbox holds them
// while offline). Part of the documents store rather than a store of its own:
// the open document is one of the workspace's rows, and a metadata edit, a
// delete, a replayed offline edit or a restored version changes the row and
// the open copy together.

// Outbox kind for document edits made while the tasks Worker was
// unreachable. The payload is the PATCH body ({ id, title?, blocks?, tags?,
// emoji?, updatedAt }), so later edits to the same document coalesce.
export const DOCUMENT_PATCH = 'document-patch'
const RECENT_DOCUMENTS_INDEX = 'documents:recent'
const MAX_CACHED_DOCUMENTS = 20
const documentCacheKey = (id) => `document:${id}`

export const openDocumentState = () => ({
  openDocId: null,
  // The open document including its blocks; list rows never carry blocks.
  openDoc: null,
  openBlocksUpdatedAt: null,
  editorRevision: 0,
  isOpenDocLoading: false,
  // null | 'saving' | 'saved' | 'error' — drives the editor's status line.
  saveState: null,
  saveConflict: false,
})

export const openDocumentGetters = {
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
}

let openDocSeq = 0

export const openDocument = {
  // Opening a new document flushes any edit still waiting on the debounce
  // timer so switching documents never drops the tail of the last one.
  async openDocument(id) {
    const seq = ++openDocSeq
    if (!(await this.flushPendingSave())) return false
    if (seq !== openDocSeq) return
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
      // Ignore a fetch that resolves after a newer openDocument() call.
      if (seq === openDocSeq && this.openDocId === id) {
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
      if (owner !== offlineOwner() || seq !== openDocSeq) return
      if (isNetworkError(error) && (await this.applyCachedDocument(id, seq))) return
      if (seq !== openDocSeq) return
      console.error('Failed to load document:', error)
      this.notify('Failed to load the document.', 'error')
      if (this.openDocId === id) this.openDocId = null
    } finally {
      if (seq === openDocSeq && (this.openDocId === id || this.openDocId === null)) {
        this.isOpenDocLoading = false
      }
    }
  },

  // The document as last opened, with edits queued offline laid over it,
  // in place of one the tasks Worker could not serve.
  async applyCachedDocument(id, seq = openDocSeq) {
    const cached = await readOfflineCache(documentCacheKey(id))
    if (!cached) return false
    const queued = await pendingOutboxEntries(DOCUMENT_PATCH)
    if (seq !== openDocSeq || this.openDocId !== id) return true
    const payload = queued.find((entry) => entry.key === id)?.payload ?? {}
    const edits = Object.fromEntries(
      CONTENT_FIELDS.filter((field) => payload[field] !== undefined).map((field) => [
        field,
        payload[field],
      ]),
    )
    this.openBlocksUpdatedAt = cached.blocksUpdatedAt ?? cached.value.updated_at
    // The version of the body on screen, not of a later star or move: the
    // next save's conflict check is about what this editor holds.
    this.openDoc = { ...cached.value, ...edits, updated_at: this.openBlocksUpdatedAt }
    return true
  },

  async replayDocumentPatch(payload, owner = offlineOwner(), entry) {
    if (entry && !(await stillQueued(entry))) return
    let body = payload
    let latestBlocks
    let tabs = payload.tabs
    let result
    try {
      result = await this.request('PATCH', { body: withoutMirroredBlocks(body), owner })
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
      if (payload.tabs) {
        tabs = mergeDocumentTabs(entry?.baseTabs, payload.tabs, resolveDocumentTabs(latest))
        body.tabs = tabs
        // `blocks` mirrors the first tab.
        body.blocks = primaryTabBlocks(tabs)
      } else if (latest.tabs?.length) {
        tabs = resolveDocumentTabs(latest)
        if (body.blocks) {
          // The Worker writes a body sent without tabs to the first root tab.
          const main = tabs.find((tab) => tab.parentId === null)
          tabs = updateDocumentTabBlocks(tabs, main.id, body.blocks)
        }
      }
      result = await this.request('PATCH', { body: withoutMirroredBlocks(body), owner })
    }
    if (entry && !(await stillQueued(entry))) return
    const { blocks: returnedBlocks, ...document } = result.document
    const blocks = body.blocks ?? returnedBlocks ?? latestBlocks
    recordOwnWrite(this, payload.id, body.updatedAt, document.updated_at)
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
      adoptSavedDocument(this, payload.id, document)
      // Metadata can be newer even when the editor still has the pre-merge
      // body. Editor.js reads blocks on mount, so refresh only changed bodies.
      if (blocks && !(this.openBlocksUpdatedAt > document.updated_at)) {
        this.openBlocksUpdatedAt = document.updated_at
        const tabsChanged = tabs && !deepEqual(this.openDoc.tabs, tabs)
        if (tabsChanged) this.openDoc.tabs = tabs
        const blocksChanged = !deepEqual(this.openDoc.blocks, blocks)
        if (blocksChanged) this.openDoc.blocks = blocks
        if (tabsChanged || blocksChanged) this.editorRevision++
      }
      if (this.saveState === 'offline') this.saveState = 'saved'
    }
    await cacheDocumentUpdate(payload.id, { ...document, blocks, tabs }, owner, (version) =>
      latestOwnVersion(this, payload.id, version),
    )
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
      const body = {
        id: copy.id,
        blocks: original.blocks,
        tags: original.tags ?? [],
        emoji: original.emoji,
        properties: original.properties ?? [],
        color: original.color ?? null,
      }
      if (Array.isArray(original.tabs) && original.tabs.length) body.tabs = original.tabs
      const { document } = await this.request('PATCH', { body: withoutMirroredBlocks(body) })
      Object.assign(copy, document)
      if (CONTENT_FIELDS.some((field) => !sameJsonValue(this.openDoc?.[field], original[field]))) {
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
}
