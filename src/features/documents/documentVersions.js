import { TASKS_API_URL } from '../../lib/apiWorkers'
import { jsonRequest } from '../../lib/jsonRequest'
import { cacheDocumentUpdate, offlineOwner } from '../../lib/offlineCache'

// Version history's calls to the tasks Worker, and applying a restore to the
// documents store. Loaded only with the Version history panel, so it takes
// the store as an argument rather than living in it (the store is in every
// Documents route's bundle).

// What each version's `source` column means to the person reading the list.
export const SOURCE_LABELS = {
  you: 'You',
  ai: 'AI suggestion',
  connector: 'Cookie connector',
  restore: 'Restored',
}

async function versionsRequest(store, method, { path = '', params = '', body } = {}) {
  const headers = await store.authHeaders(
    body !== undefined ? { 'Content-Type': 'application/json' } : {},
  )
  return jsonRequest(`${TASKS_API_URL}/documents/versions${path}${params}`, {
    method,
    headers,
    body,
  })
}

// The document's versions, newest first, without their blocks.
export async function listVersions(store, documentId) {
  const { versions } = await versionsRequest(store, 'GET', {
    params: `?document=${encodeURIComponent(documentId)}`,
  })
  return versions
}

// One version with its blocks.
export async function getVersion(store, id) {
  const { version } = await versionsRequest(store, 'GET', {
    params: `?id=${encodeURIComponent(id)}`,
  })
  return version
}

// Keeps the document's current (saved) state as a named version. The caller
// flushes pending edits first so the name covers what the person sees.
export async function nameCurrentVersion(store, documentId, name) {
  const { version } = await versionsRequest(store, 'POST', {
    body: { document: documentId, name },
  })
  return version
}

// null or '' clears the name, which lets retention prune the version again.
export async function renameVersion(store, id, name) {
  const { version } = await versionsRequest(store, 'PATCH', { body: { id, name } })
  return version
}

// The server keeps the current state as a version first, then writes the
// version's content; it answers the restored document, blocks included.
export async function restoreVersion(store, id) {
  const { document } = await versionsRequest(store, 'POST', { path: '/restore', body: { id } })
  return document
}

// Lays a restored document over the list row and, when it is open, reloads
// the editor with it (the editor is keyed by editorRevision).
export async function applyRestoredDocument(store, document) {
  const { blocks: _blocks, ...metadata } = document
  const row = store.documents.find((doc) => doc.id === document.id)
  if (row) {
    const previous = { ...row }
    Object.assign(row, metadata)
    store.syncDocumentPages(row, previous)
  }
  if (store.openDoc?.id === document.id) {
    store.openDoc = { ...store.openDoc, ...document }
    store.openBlocksUpdatedAt = document.updated_at
    store.saveState = 'saved'
    store.saveConflict = false
    store.editorRevision++
  }
  await cacheDocumentUpdate(document.id, document, offlineOwner())
}
