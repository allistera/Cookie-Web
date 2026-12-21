import { IDBFactory } from 'fake-indexeddb'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TASKS_API_URL } from '../../../lib/apiWorkers'
import {
  SOURCE_LABELS,
  applyRestoredDocument,
  getVersion,
  listVersions,
  nameCurrentVersion,
  renameVersion,
  restoreVersion,
} from '../documentVersions'
import { readOfflineCache, setOfflineOwner, writeOfflineCache } from '../../../lib/offlineCache'
import { createOfflineDb, setOfflineDb } from '../../../lib/offlineDb'
import { useDocumentsStore } from '../../../stores/documents'

const DOC = '11111111-1111-4111-8111-111111111111'
const VERSION = '22222222-2222-4222-8222-222222222222'
const ROW = {
  id: VERSION,
  document_id: DOC,
  title: 'Plan',
  emoji: '',
  color: null,
  source: 'you',
  name: null,
  edited_at: '2026-12-20T10:00:00.000Z',
}

let store
let fetchMock

function respond(payload, status = 200) {
  fetchMock.mockResolvedValueOnce(Response.json(payload, { status }))
}

beforeEach(() => {
  setOfflineDb(createOfflineDb({ indexedDB: new IDBFactory() }))
  setOfflineOwner('auth0|alice')
  setActivePinia(createPinia())
  store = useDocumentsStore()
  vi.spyOn(store, 'authHeaders').mockImplementation(async (extra = {}) => ({
    Authorization: 'Bearer t',
    ...extra,
  }))
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  setOfflineDb(null)
  setOfflineOwner(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('documentVersions', () => {
  it('labels every source', () => {
    expect(SOURCE_LABELS).toEqual({
      you: 'You',
      ai: 'AI suggestion',
      connector: 'Cookie connector',
      restore: 'Restored',
    })
  })

  it('lists versions for a document', async () => {
    respond({ versions: [ROW] })
    await expect(listVersions(store, DOC)).resolves.toEqual([ROW])
    expect(fetchMock).toHaveBeenCalledWith(
      `${TASKS_API_URL}/documents/versions?document=${DOC}`,
      expect.objectContaining({ headers: { Authorization: 'Bearer t' } }),
    )
  })

  it('gets one version with its blocks', async () => {
    const version = { ...ROW, blocks: [{ id: 'b1', type: 'paragraph', data: { text: 'Hi' } }] }
    respond({ version })
    await expect(getVersion(store, VERSION)).resolves.toEqual(version)
    expect(fetchMock.mock.calls[0][0]).toBe(`${TASKS_API_URL}/documents/versions?id=${VERSION}`)
  })

  it('names the current state, renames and clears a name', async () => {
    respond({ version: { ...ROW, name: 'Before rewrite' } }, 201)
    await expect(nameCurrentVersion(store, DOC, 'Before rewrite')).resolves.toMatchObject({
      name: 'Before rewrite',
    })
    let [url, options] = fetchMock.mock.calls[0]
    expect(url).toBe(`${TASKS_API_URL}/documents/versions`)
    expect(options.method).toBe('POST')
    expect(options.headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(options.body)).toEqual({ document: DOC, name: 'Before rewrite' })

    respond({ version: { ...ROW, name: null } })
    await renameVersion(store, VERSION, null)
    ;[url, options] = fetchMock.mock.calls[1]
    expect(url).toBe(`${TASKS_API_URL}/documents/versions`)
    expect(options.method).toBe('PATCH')
    expect(JSON.parse(options.body)).toEqual({ id: VERSION, name: null })
  })

  it('surfaces the server error message', async () => {
    respond({ error: 'Version not found' }, 404)
    await expect(getVersion(store, VERSION)).rejects.toMatchObject({
      status: 404,
      message: 'Version not found',
    })
  })

  it('restores a version and answers the restored document', async () => {
    const document = { id: DOC, title: 'Plan', blocks: [], updated_at: 't2' }
    respond({ document })
    await expect(restoreVersion(store, VERSION)).resolves.toEqual(document)
    const [url, options] = fetchMock.mock.calls[0]
    expect(url).toBe(`${TASKS_API_URL}/documents/versions/restore`)
    expect(options.method).toBe('POST')
    expect(JSON.parse(options.body)).toEqual({ id: VERSION })
  })

  it('restores, then reloads the open editor with the restored blocks', async () => {
    await writeOfflineCache(`document:${DOC}`, {
      id: DOC,
      title: 'Now',
      blocks: [{ type: 'paragraph' }],
      updated_at: 't1',
    })
    store.documents = [{ id: DOC, title: 'Now', emoji: '', tags: [], updated_at: 't1' }]
    store.openDocId = DOC
    store.openDoc = { id: DOC, title: 'Now', blocks: [{ type: 'paragraph' }], updated_at: 't1' }
    store.openBlocksUpdatedAt = 't1'
    store.saveState = 'saving'
    const before = store.editorRevision
    const restored = {
      id: DOC,
      title: 'Then',
      emoji: '📄',
      color: null,
      blocks: [{ id: 'b1', type: 'paragraph', data: { text: 'Old' } }],
      updated_at: 't2',
    }

    await applyRestoredDocument(store, restored)

    expect(store.openDoc.blocks).toEqual(restored.blocks)
    expect(store.openDoc.title).toBe('Then')
    expect(store.editorRevision).toBe(before + 1)
    expect(store.openBlocksUpdatedAt).toBe(restored.updated_at)
    expect(store.saveState).toBe('saved')
    const row = store.documents.find((d) => d.id === DOC)
    expect(row.title).toBe(restored.title)
    // List rows never carry blocks.
    expect(row).not.toHaveProperty('blocks')
    // A reopen offline shows the restored content, not the overwritten one.
    const cached = await readOfflineCache(`document:${DOC}`)
    expect(cached.value).toMatchObject({ title: 'Then', blocks: restored.blocks, updated_at: 't2' })
  })

  it('leaves another open document alone', async () => {
    store.openDocId = 'other'
    store.openDoc = { id: 'other', title: 'Other', blocks: [], updated_at: 't1' }
    const before = store.editorRevision

    await applyRestoredDocument(store, { id: DOC, title: 'Then', blocks: [], updated_at: 't2' })

    expect(store.editorRevision).toBe(before)
    expect(store.openDoc.title).toBe('Other')
  })
})
