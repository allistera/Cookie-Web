import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useDocumentsStore } from '../documents'
import { useToastStore } from '../toasts'
import { DOCS, FOLDERS, fail, ok, stubFetch } from './documentsFixtures'
import { AI_API_URL, TASKS_API_URL } from '../../lib/apiWorkers'
import { setOfflineOwner } from '../../lib/offlineCache'

let store

beforeEach(() => {
  setActivePinia(createPinia())
  store = useDocumentsStore()
  vi.spyOn(store, 'authHeaders').mockResolvedValue({})
  vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('documents store', () => {
  it('loads folders and documents together', async () => {
    stubFetch({ GET: () => ok({ folders: FOLDERS, documents: DOCS }) })

    await store.loadWorkspace()

    expect(store.folders).toHaveLength(1)
    expect(store.documents).toHaveLength(2)
    expect(store.starredDocuments.map((doc) => doc.id)).toEqual(['d-2'])
    expect(store.documentTags).toEqual([
      { name: 'home', count: 2 },
      { name: 'project', count: 1 },
    ])
  })

  it('shares one in-flight loadWorkspace GET across concurrent callers', async () => {
    let resolveGet
    const pending = new Promise((resolve) => {
      resolveGet = resolve
    })
    const fetchMock = stubFetch({ GET: () => pending })

    const first = store.loadWorkspace()
    const second = store.loadWorkspace()

    resolveGet(ok({ folders: FOLDERS, documents: DOCS }))
    await Promise.all([first, second])

    expect(store.documents).toHaveLength(2)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await store.loadWorkspace()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('creates a document and prepends it to the list', async () => {
    stubFetch({
      POST: (url, body) =>
        ok({ document: { id: 'd-new', folder_id: body.folderId, title: '', starred: false } }),
    })

    const doc = await store.createDocument({ folderId: 'f-1' })

    expect(doc.id).toBe('d-new')
    expect(store.documents[0].id).toBe('d-new')
  })

  it('creates an AI document from the generated title and fills its blocks', async () => {
    const blocks = [{ type: 'paragraph', data: { text: 'Hello' } }]
    const fetchMock = stubFetch({
      POST: (url, body) =>
        String(url).startsWith(AI_API_URL)
          ? ok({ document: { title: 'Kitchen plan', blocks } })
          : ok({ document: { id: 'd-ai', folder_id: body.folderId, title: body.title } }),
      PATCH: () => ok({ document: { id: 'd-ai', updated_at: 't1' } }),
    })

    const doc = await store.createAiDocument({ folderId: 'f-1', instruction: 'Plan a kitchen' })

    expect(doc.id).toBe('d-ai')
    expect(store.documents[0].id).toBe('d-ai')
    expect(fetchMock.mock.calls[0][0]).toBe(`${AI_API_URL}/document`)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ instruction: 'Plan a kitchen' })
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({
      kind: 'document',
      folderId: 'f-1',
      title: 'Kitchen plan',
    })
    // Version history labels the generated content as the AI's.
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({
      id: 'd-ai',
      blocks,
      source: 'ai',
    })
  })

  it('reports a failed AI generation without creating a document', async () => {
    const fetchMock = stubFetch({ POST: fail })

    const doc = await store.createAiDocument({ folderId: 'f-1', instruction: 'Plan a kitchen' })

    expect(doc).toBeNull()
    expect(store.documents).toHaveLength(0)
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(useToastStore().notify).toHaveBeenCalledWith(
      'AI document failed. Please try again.',
      'error',
    )
  })

  it('rolls an optimistic star back when the PATCH fails', async () => {
    store.documents = structuredClone(DOCS)
    stubFetch({ PATCH: fail })

    await store.toggleStar('d-1')

    expect(store.documents.find((doc) => doc.id === 'd-1').starred).toBe(false)
  })

  it('drops a deleted folder’s documents back to the root locally', async () => {
    store.folders = [
      ...structuredClone(FOLDERS),
      { id: 'f-2', parent_id: 'f-1', title: 'Nested', emoji: '📁' },
    ]
    store.documents = structuredClone(DOCS)
    stubFetch({ DELETE: () => ok({ ok: true }) })

    await store.deleteFolder('f-1')

    expect(store.folders).toHaveLength(0)
    expect(store.documents.find((doc) => doc.id === 'd-1').folder_id).toBe(null)
  })

  it('moves a deleted folder’s documents into the root page and drops its pages', async () => {
    store.folders = structuredClone(FOLDERS)
    store.documents = structuredClone(DOCS)
    store.workspacePaged = true
    store.isLoaded = true
    store.pages = {
      '["root",false,null]': { ids: ['d-2'], loaded: true },
      '["f-1",false,null]': { ids: ['d-1'], loaded: true },
    }
    const unloaded = { ...DOCS[0], id: 'd-3', folder_id: null }
    stubFetch({
      DELETE: () => ok({ ok: true }),
      GET: () => ok({ documents: [DOCS[1], { ...DOCS[0], folder_id: null }, unloaded] }),
    })

    await store.deleteFolder('f-1')

    expect(store.pageFor({ folder: 'f-1' })).toBeUndefined()
    expect(
      store
        .documentsForPage({ folder: 'root' })
        .map((doc) => doc.id)
        .sort(),
    ).toEqual(['d-1', 'd-2', 'd-3'])
  })

  it('refetches the root page even when a root load was already in flight', async () => {
    store.folders = structuredClone(FOLDERS)
    store.documents = structuredClone(DOCS)
    store.workspacePaged = true
    store.isLoaded = true
    store.pages = {
      '["root",false,null]': { ids: ['d-2'], loaded: true },
      '["f-1",false,null]': { ids: ['d-1'], loaded: true },
    }
    const gets = []
    stubFetch({
      DELETE: () => ok({ ok: true }),
      GET: () => new Promise((resolve) => gets.push(resolve)),
    })
    const stale = store.loadDocumentPage({ folder: 'root' }, { force: true })
    await vi.waitFor(() => expect(gets).toHaveLength(1))

    const deleting = store.deleteFolder('f-1')
    await vi.waitFor(() => expect(gets).toHaveLength(2))
    gets[1](ok({ documents: [DOCS[1], { ...DOCS[0], folder_id: null }] }))
    await deleting
    gets[0](ok({ documents: [DOCS[1]] }))
    await stale

    expect(
      store
        .documentsForPage({ folder: 'root' })
        .map((doc) => doc.id)
        .sort(),
    ).toEqual(['d-1', 'd-2'])
  })

  it('clears the open document when it is deleted', async () => {
    store.documents = structuredClone(DOCS)
    store.openDocId = 'd-1'
    store.openDoc = { id: 'd-1', blocks: [] }
    stubFetch({ DELETE: () => ok({ ok: true }) })

    await store.deleteDocument('d-1')

    expect(store.openDocId).toBe(null)
    expect(store.openDoc).toBe(null)
    expect(store.documents.map((doc) => doc.id)).toEqual(['d-2'])
  })

  it('drops a queued edit for a deleted document instead of PATCHing it later', async () => {
    vi.useFakeTimers()
    store.documents = structuredClone(DOCS)
    const fetchMock = stubFetch({ DELETE: () => ok({ ok: true }) })
    store.scheduleContentSave('d-1', { title: 'Unsaved' })

    expect(await store.deleteDocument('d-1')).toBe(true)
    await vi.runAllTimersAsync()

    expect(fetchMock.mock.calls.map(([, options]) => options.method)).toEqual(['DELETE'])
    expect(store.saveState).toBe('saved')
  })

  it('requeues the dropped edit when the delete fails', async () => {
    vi.useFakeTimers()
    store.documents = structuredClone(DOCS)
    const fetchMock = stubFetch({
      DELETE: fail,
      PATCH: (url, body) => ok({ document: { id: body.id, title: body.title, updated_at: 't1' } }),
    })
    store.scheduleContentSave('d-1', { title: 'Unsaved' })

    expect(await store.deleteDocument('d-1')).toBe(false)
    await vi.runAllTimersAsync()

    const patches = fetchMock.mock.calls.filter(([, options]) => options.method === 'PATCH')
    expect(patches).toHaveLength(1)
    expect(JSON.parse(patches[0][1].body)).toMatchObject({ id: 'd-1', title: 'Unsaved' })
    expect(store.saveState).toBe('saved')
  })

  it('ignores an older meta PATCH that resolves after a newer one', async () => {
    store.documents = structuredClone(DOCS)
    const responses = []
    stubFetch({
      PATCH: (url, body) =>
        new Promise((resolve) => responses.push(() => resolve(ok({ document: { ...body } })))),
    })

    const first = store.toggleStar('d-1')
    const second = store.toggleStar('d-1')
    await vi.waitFor(() => expect(responses).toHaveLength(2))
    responses[1]()
    await second
    responses[0]()
    await first

    expect(store.documents.find((doc) => doc.id === 'd-1').starred).toBe(false)
  })

  it('sends the open document its starred PATCH updated_at on the next content save', async () => {
    store.documents = structuredClone(DOCS)
    store.openDoc = { ...structuredClone(DOCS[0]), blocks: [] }
    const fetchMock = stubFetch({
      PATCH: (url, body) =>
        ok({ document: { ...DOCS[0], ...body, updated_at: body.starred ? 't1' : 't2' } }),
    })

    await store.toggleStar('d-1')
    expect(store.openDoc.updated_at).toBe('t1')

    store.scheduleContentSave('d-1', { blocks: [{ type: 'paragraph', data: { text: 'Hi' } }] })
    expect(await store.flushPendingSave()).toBe(true)

    const patches = fetchMock.mock.calls.filter(([, options]) => options.method === 'PATCH')
    expect(JSON.parse(patches[1][1].body).updatedAt).toBe('t1')
  })

  it('still conflicts after a star when the document was edited elsewhere', async () => {
    store.documents = structuredClone(DOCS)
    store.openDoc = { ...structuredClone(DOCS[0]), blocks: [] }
    const fetchMock = stubFetch({
      PATCH: (url, body) =>
        body.starred === undefined
          ? { ok: false, status: 409, json: async () => ({}) }
          : ok({
              document: { ...DOCS[0], starred: true, updated_at: 't2' },
              // Another device saved t1 on top of the t0 this one holds.
              previousUpdatedAt: 't1',
            }),
    })

    await store.toggleStar('d-1')
    expect(store.openDoc.starred).toBe(true)
    expect(store.openDoc.updated_at).toBe('t0')

    store.scheduleContentSave('d-1', { blocks: [] })
    expect(await store.flushPendingSave()).toBe(false)
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).updatedAt).toBe('t0')
    expect(store.saveConflict).toBe(true)
  })

  it('takes its own star and move as one chain, whichever answers first', async () => {
    store.documents = structuredClone(DOCS)
    store.openDoc = { ...structuredClone(DOCS[0]), blocks: [] }
    const star = Promise.withResolvers()
    const move = Promise.withResolvers()
    vi.spyOn(store, 'request').mockReturnValueOnce(star.promise).mockReturnValueOnce(move.promise)
    const starred = store.updateDocumentMeta('d-1', { starred: true })
    const moved = store.updateDocumentMeta('d-1', { folderId: null })
    move.resolve({
      document: { ...DOCS[0], starred: true, folder_id: null, updated_at: 't2' },
      previousUpdatedAt: 't1',
    })
    await moved
    expect(store.openDoc.updated_at).toBe('t0')
    star.resolve({
      document: { ...DOCS[0], starred: true, updated_at: 't1' },
      previousUpdatedAt: 't0',
    })
    await starred
    expect(store.openDoc).toMatchObject({ updated_at: 't2', starred: true, folder_id: null })
  })

  it('does not conflict with its own star when the save before it answers last', async () => {
    store.documents = structuredClone(DOCS)
    store.openDoc = { ...structuredClone(DOCS[0]), blocks: [] }
    const content = Promise.withResolvers()
    const star = Promise.withResolvers()
    vi.spyOn(store, 'request')
      .mockReturnValueOnce(content.promise)
      .mockReturnValueOnce(star.promise)
    store.scheduleContentSave('d-1', { title: 'Mine' })
    const saved = store.flushPendingSave()
    const starred = store.updateDocumentMeta('d-1', { starred: true })
    star.resolve({
      document: { ...DOCS[0], title: 'Mine', starred: true, updated_at: 't2' },
      previousUpdatedAt: 't1',
    })
    await starred
    content.resolve({
      document: { ...DOCS[0], title: 'Mine', starred: false, updated_at: 't1' },
      previousUpdatedAt: 't0',
    })
    await saved
    expect(store.openDoc).toMatchObject({ updated_at: 't2', starred: true, title: 'Mine' })
  })

  it('shows a renamed document title at once and keeps it after the PATCH', async () => {
    store.documents = structuredClone(DOCS)
    store.openDoc = { ...structuredClone(DOCS[0]), blocks: [] }
    let resolve
    stubFetch({
      PATCH: (url, body) =>
        new Promise((done) => (resolve = () => done(ok({ document: { ...DOCS[0], ...body } })))),
    })

    const rename = store.updateDocumentMeta('d-1', { title: 'Renamed' })
    expect(store.documents.find((doc) => doc.id === 'd-1').title).toBe('Renamed')
    await vi.waitFor(() => expect(resolve).toBeDefined())
    resolve()
    await rename

    expect(store.documents.find((doc) => doc.id === 'd-1').title).toBe('Renamed')
    expect(store.openDoc.title).toBe('Renamed')
  })

  it('rolls back a failed rename without touching a title saved from the editor', async () => {
    store.documents = structuredClone(DOCS)
    stubFetch({ PATCH: () => fail() })

    await store.updateDocumentMeta('d-1', { title: 'Renamed' })
    expect(store.documents.find((doc) => doc.id === 'd-1').title).toBe('Plan')

    let resolve
    stubFetch({
      PATCH: (url, body) =>
        new Promise((done) => (resolve = () => done(ok({ document: { ...DOCS[0], ...body } })))),
    })
    const star = store.toggleStar('d-1')
    store.documents.find((doc) => doc.id === 'd-1').title = 'Typed'
    await vi.waitFor(() => expect(resolve).toBeDefined())
    resolve()
    await star

    expect(store.documents.find((doc) => doc.id === 'd-1').title).toBe('Typed')
  })

  it('does not roll back a newer meta change when an older PATCH fails', async () => {
    store.documents = structuredClone(DOCS)
    const responses = []
    stubFetch({
      PATCH: (url, body) =>
        new Promise((resolve) =>
          responses.push((failed) => resolve(failed ? fail() : ok({ document: { ...body } }))),
        ),
    })

    const first = store.updateDocumentMeta('d-1', { emoji: 'A' })
    const second = store.updateDocumentMeta('d-1', { emoji: 'B' })
    await vi.waitFor(() => expect(responses).toHaveLength(2))
    responses[1](false)
    await second
    responses[0](true)
    await first

    expect(store.documents.find((doc) => doc.id === 'd-1').emoji).toBe('B')
  })

  it('files a moved document on its new pages even when a newer meta call fails', async () => {
    store.documents = structuredClone(DOCS)
    store.workspacePaged = true
    store.pages = {
      '["root",false,null]': { ids: ['d-2'], loaded: true },
      '["f-1",false,null]': { ids: ['d-1'], loaded: true },
    }
    const responses = []
    stubFetch({
      PATCH: () =>
        new Promise((resolve) =>
          responses.push((failed) =>
            resolve(failed ? fail() : ok({ document: { ...DOCS[0], folder_id: null } })),
          ),
        ),
    })

    const move = store.moveDocument('d-1', null)
    const star = store.toggleStar('d-1')
    await vi.waitFor(() => expect(responses).toHaveLength(2))
    responses[1](true)
    await star
    responses[0](false)
    await move

    expect(store.pageFor({ folder: 'root' }).ids).toContain('d-1')
    expect(store.pageFor({ folder: 'f-1' }).ids).toEqual([])
  })

  it('drops an in-flight edit that fails after its document was deleted', async () => {
    store.documents = structuredClone(DOCS)
    let failPatch
    const fetchMock = stubFetch({
      DELETE: () => ok({ ok: true }),
      PATCH: () =>
        failPatch ? fail() : new Promise((resolve) => (failPatch = () => resolve(fail()))),
    })
    store.scheduleContentSave('d-1', { title: 'Unsaved' })
    const flush = store.flushPendingSave()
    await vi.waitFor(() => expect(failPatch).toBeDefined())

    expect(await store.deleteDocument('d-1')).toBe(true)
    failPatch()
    await flush

    expect(await store.flushPendingSave()).toBe(true)
    expect(fetchMock.mock.calls.filter(([, options]) => options.method === 'PATCH')).toHaveLength(1)
    expect(store.saveState).toBe('saved')
  })
})

describe('paged document workspace', () => {
  it('keeps global metadata, deduplicates pages, and skips unchanged refreshes', async () => {
    const request = vi.spyOn(store, 'request').mockImplementation(async (_, { params }) => {
      const url = new URL(`https://fixture.invalid/${params}`)
      if (url.searchParams.get('view') === 'meta') {
        if (url.searchParams.has('version')) return { unchanged: true, version: '1' }
        return { folders: FOLDERS, tags: [{ name: 'unloaded', count: 200 }], version: '1' }
      }
      return { documents: DOCS, nextCursor: url.searchParams.has('before') ? null : 'next' }
    })
    await store.loadWorkspace()
    expect(store.documentTags).toEqual([{ name: 'unloaded', count: 200 }])
    expect(store.documentsForPage({})).toHaveLength(2)
    await store.loadDocumentPage({}, { more: true })
    expect(store.documentsForPage({})).toHaveLength(2)
    expect(store.pageFor({}).nextCursor).toBeNull()
    const calls = request.mock.calls.length
    await store.loadWorkspace({ force: true })
    expect(request.mock.calls.length).toBe(calls + 1)
    expect(store.documents).toHaveLength(2)
  })

  it('keeps the tag styles the metadata read returns, by tag name', async () => {
    vi.spyOn(store, 'request').mockImplementation(async (_, { params }) =>
      params.includes('view=meta')
        ? {
            folders: FOLDERS,
            tags: [{ name: 'project', count: 1 }],
            tagStyles: [
              { name: 'project', icon: 'ms:star', color: '#1a73e8' },
              { name: 'unused', icon: null, color: '#e5484d' },
            ],
            version: '1',
          }
        : { documents: DOCS, nextCursor: null },
    )
    await store.loadWorkspace()
    expect(store.tagStyles).toEqual({
      project: { icon: 'ms:star', color: '#1a73e8' },
      unused: { icon: null, color: '#e5484d' },
    })
  })

  it('has no tag styles when the Worker sends none', async () => {
    vi.spyOn(store, 'request').mockImplementation(async (_, { params }) =>
      params.includes('view=meta')
        ? { folders: FOLDERS, tags: [], version: '1' }
        : { documents: DOCS, nextCursor: null },
    )
    await store.loadWorkspace()
    expect(store.tagStyles).toEqual({})
  })

  it('reads tag styles from an answer that carries the whole workspace too', async () => {
    vi.spyOn(store, 'request').mockResolvedValue({
      folders: FOLDERS,
      documents: DOCS,
      tagStyles: [{ name: 'home', icon: '🏠', color: null }],
    })
    await store.loadWorkspace()
    expect(store.tagStyles).toEqual({ home: { icon: '🏠', color: null } })
  })

  it('drops the previous tag styles when a refreshed workspace has none', async () => {
    store.tagStyles = { stale: { icon: null, color: '#e5484d' } }
    vi.spyOn(store, 'request').mockResolvedValue({ folders: FOLDERS, documents: DOCS })
    await store.loadWorkspace({ force: true })
    expect(store.tagStyles).toEqual({})
  })

  it('saves a tag style through the tasks Worker', async () => {
    const fetchMock = stubFetch({
      PATCH: (url, body) => ok({ tag: { name: body.name, icon: null, color: body.color } }),
    })
    await store.setTagStyle('project', { color: '#1a73e8' })
    expect(fetchMock.mock.calls[0][0]).toBe(`${TASKS_API_URL}/documents`)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      kind: 'tag',
      name: 'project',
      color: '#1a73e8',
    })
    expect(store.tagStyles).toEqual({ project: { icon: null, color: '#1a73e8' } })
  })

  it('keeps a tag style being saved through a workspace read that answers with the old one', async () => {
    let finishSave
    vi.spyOn(store, 'request').mockImplementation(async (method, { params }) => {
      if (method === 'PATCH') {
        return new Promise(
          (resolve) =>
            (finishSave = () =>
              resolve({ tag: { name: 'project', icon: null, color: '#1a73e8' } })),
        )
      }
      return params.includes('view=meta')
        ? {
            folders: FOLDERS,
            tags: [],
            tagStyles: [{ name: 'project', icon: null, color: '#e5484d' }],
            version: '1',
          }
        : { documents: DOCS, nextCursor: null }
    })
    const save = store.setTagStyle('project', { color: '#1a73e8' })
    await store.loadWorkspace({ force: true })
    expect(store.tagStyles).toEqual({ project: { icon: null, color: '#1a73e8' } })
    // The code that sends the save loads on first use.
    await vi.waitFor(() => expect(finishSave).toBeInstanceOf(Function))
    finishSave()
    await save
    expect(store.tagStyles).toEqual({ project: { icon: null, color: '#1a73e8' } })
  })

  // The folder browser mounts beside the sidebar and asks for its folder's
  // page at once, while the sidebar's loadWorkspace is still in flight and
  // workspacePaged is still false. That request must not be lost.
  it('loads a folder page requested before the workspace finished loading', async () => {
    const request = vi.spyOn(store, 'request').mockImplementation(async (_, { params }) => {
      const url = new URL(`https://fixture.invalid/${params}`)
      if (url.searchParams.get('view') === 'meta') {
        return { folders: FOLDERS, tags: [], version: '1' }
      }
      return {
        documents: url.searchParams.get('folder') === 'f-1' ? [DOCS[1]] : [],
        nextCursor: null,
      }
    })

    const workspace = store.loadWorkspace()
    void store.loadDocumentPage({ folder: 'f-1' })
    await workspace

    expect(request.mock.calls.map(([, { params }]) => params)).toContain('?view=page&folder=f-1')
    expect(store.pageFor({ folder: 'f-1' })?.loaded).toBe(true)
    expect(store.documentsForPage({ folder: 'f-1' })).toHaveLength(1)
  })

  // A forced refresh after the workspace changed (an edit bumped the
  // revision, then the tab came back) rebuilds the pages. The folder on
  // screen must come back with them, not only the three default scopes.
  it('reloads the pages that were open when a changed workspace is refetched', async () => {
    let version = '1'
    const request = vi.spyOn(store, 'request').mockImplementation(async (_, { params }) => {
      const url = new URL(`https://fixture.invalid/${params}`)
      if (url.searchParams.get('view') === 'meta') {
        return { folders: FOLDERS, tags: [], version }
      }
      return {
        documents: url.searchParams.get('folder') === 'f-1' ? [DOCS[1]] : [],
        nextCursor: null,
      }
    })
    await store.loadWorkspace()
    await store.loadDocumentPage({ folder: 'f-1' })
    expect(store.documentsForPage({ folder: 'f-1' })).toHaveLength(1)

    version = '2'
    request.mockClear()
    await store.loadWorkspace({ force: true })

    expect(request.mock.calls.map(([, { params }]) => params)).toContain('?view=page&folder=f-1')
    expect(store.documentsForPage({ folder: 'f-1' })).toHaveLength(1)
  })

  it('updates paged membership and global tag counts after create, move and delete', async () => {
    store.workspacePaged = true
    store.workspaceTags = [{ name: 'home', count: 100 }]
    store.pages = {
      '[null,false,null]': { ids: [], loaded: true },
      '["root",false,null]': { ids: [], loaded: true },
      '["f-1",false,null]': { ids: [], loaded: true },
      '[null,true,null]': { ids: [], loaded: true },
    }
    const document = { ...DOCS[1], tags: ['home'] }
    store.documents = [document]
    store.syncDocumentPages(document)
    expect(store.documentsForPage({ folder: 'root' })).toHaveLength(1)
    expect(store.documentTags).toEqual([{ name: 'home', count: 101 }])
    const previous = { ...document }
    document.folder_id = 'f-1'
    document.starred = false
    store.syncDocumentPages(document, previous)
    expect(store.documentsForPage({ folder: 'root' })).toHaveLength(0)
    expect(store.documentsForPage({ folder: 'f-1' })).toHaveLength(1)
    expect(store.documentsForPage({ starred: true })).toHaveLength(0)
    store.syncDocumentPages(null, document)
    expect(store.documentsForPage({})).toHaveLength(0)
    expect(store.documentTags).toEqual([{ name: 'home', count: 100 }])
  })
})

describe('syncDocumentPages', () => {
  beforeEach(() => {
    store.workspacePaged = true
    store.workspaceTags = [{ name: 'home', count: 3 }]
    store.documents = DOCS.map((doc) => ({ ...doc }))
    store.pages = {
      '[null,false,null]': { ids: ['d-1', 'd-2'], loaded: true },
      '["root",false,null]': { ids: ['d-2'], loaded: true },
    }
  })

  it('leaves pages and tag counts alone for a content-only edit', () => {
    const pages = Object.values(store.pages).map((page) => page.ids)
    const tags = store.workspaceTags
    const row = store.documents[0]
    const previous = { ...row }
    row.title = 'Renamed'
    row.emoji = '📌'

    store.syncDocumentPages(row, previous)

    expect(Object.values(store.pages).map((page) => page.ids)).toEqual(pages)
    expect(Object.values(store.pages)[0].ids).toBe(pages[0])
    expect(store.workspaceTags).toBe(tags)
  })

  it('reorders pages when a save moves updated_at on', () => {
    const row = store.documents[1]
    const previous = { ...row }
    row.updated_at = 't9'

    store.syncDocumentPages(row, previous)

    expect(store.pageFor({}).ids).toEqual(['d-2', 'd-1'])
  })

  it('files every document of a deleted folder in one pass', async () => {
    store.documents.push({ ...DOCS[0], id: 'd-3', updated_at: 't1' })
    store.folders = [...FOLDERS]
    stubFetch({ DELETE: () => ok({}), GET: () => ok({ documents: [], nextCursor: null }) })
    const sync = vi.spyOn(store, 'syncDocumentPagesBatch')

    await store.deleteFolder('f-1')

    expect(sync).toHaveBeenCalledTimes(1)
    expect(sync.mock.calls[0][0].map(({ document }) => document.id)).toEqual(['d-1', 'd-3'])
  })
})

describe('overlapping metadata failures', () => {
  it.each([false, true])(
    'restores confirmed metadata in either response order (%s)',
    async (reverse) => {
      store.documents = structuredClone(DOCS)
      const before = { ...store.documents[0] }
      const responses = []
      stubFetch({ PATCH: () => new Promise((resolve) => responses.push(() => resolve(fail()))) })
      const star = store.updateDocumentMeta(before.id, { starred: !before.starred })
      const move = store.updateDocumentMeta(before.id, { folderId: 'new-folder' })
      await vi.waitFor(() => expect(responses).toHaveLength(2))
      responses[reverse ? 1 : 0]()
      await (reverse ? move : star)
      responses[reverse ? 0 : 1]()
      await Promise.all([star, move])
      expect(store.documents[0].starred).toBe(before.starred)
      expect(store.documents[0].folder_id).toBe(before.folder_id)
    },
  )
})

describe('documents across an account switch', () => {
  afterEach(() => setOfflineOwner(null))

  it('drops account A’s folders, documents, pages, tags and open document when B signs in', () => {
    setOfflineOwner('user-a')
    store.$patch({
      folders: FOLDERS,
      documents: DOCS,
      pages: { '[null,false,null]': { ids: ['d-1'], nextCursor: 'c', loaded: true } },
      workspaceVersion: 'v-a',
      workspacePaged: true,
      workspaceTags: [{ name: 'home', count: 2 }],
      tagStyles: { home: { icon: 'home', color: 'blue' } },
      isLoaded: true,
      openDocId: 'd-1',
      openDoc: { ...DOCS[0], blocks: [] },
      openBlocksUpdatedAt: DOCS[0].updated_at,
      saveState: 'saved',
      viewActionRequest: 'new-folder',
    })

    setOfflineOwner('user-b')

    expect(store.$state).toMatchObject({
      folders: [],
      documents: [],
      pages: {},
      workspaceVersion: null,
      workspacePaged: false,
      workspaceTags: [],
      tagStyles: {},
      isLoaded: false,
      isLoading: false,
      openDocId: null,
      openDoc: null,
      openBlocksUpdatedAt: null,
      saveState: null,
      saveConflict: false,
      viewActionRequest: null,
    })
  })

  it('loads B’s workspace rather than joining the load begun for A, and stays quiet about A’s', async () => {
    const answers = []
    stubFetch({ GET: () => new Promise((resolve) => answers.push(resolve)) })
    setOfflineOwner('user-a')
    const forA = store.loadWorkspace()
    await vi.waitFor(() => expect(answers).toHaveLength(1))

    setOfflineOwner('user-b')
    const forB = store.loadWorkspace()
    await vi.waitFor(() => expect(answers).toHaveLength(2))
    expect(store.isLoading).toBe(true)

    answers[0](ok({ folders: FOLDERS, documents: DOCS }))
    expect(await forA).toBe(false)
    expect(store.documents).toEqual([])
    expect(store.isLoaded).toBe(false)
    // B's load is still in flight: A's ending must not end its spinner.
    expect(store.isLoading).toBe(true)
    expect(useToastStore().notify).not.toHaveBeenCalled()

    answers[1](ok({ folders: [], documents: [{ id: 'd-b', title: 'B’s note' }] }))
    expect(await forB).toBe(true)
    expect(store.documents.map((doc) => doc.id)).toEqual(['d-b'])
    expect(store.isLoading).toBe(false)
  })

  it('stays quiet about a page of A’s that answers after B signed in', async () => {
    const answers = []
    stubFetch({ GET: () => new Promise((resolve) => answers.push(resolve)) })
    setOfflineOwner('user-a')
    store.$patch({ isLoaded: true, workspacePaged: true, workspaceVersion: 'v-a' })
    const page = store.loadDocumentPage({ folder: 'f-1' })
    await vi.waitFor(() => expect(answers).toHaveLength(1))

    setOfflineOwner('user-b')
    answers[0](ok({ documents: DOCS, nextCursor: null }))

    expect(await page).toBe(false)
    expect(store.documents).toEqual([])
    expect(store.pages).toEqual({})
    expect(useToastStore().notify).not.toHaveBeenCalled()
  })

  it('does not call B’s workspace loaded when A’s pages answer after B signed in', async () => {
    const answers = []
    stubFetch({ GET: () => new Promise((resolve) => answers.push(resolve)) })
    setOfflineOwner('user-a')
    const forA = store.loadWorkspace()
    await vi.waitFor(() => expect(answers).toHaveLength(1))
    // A's paged workspace answers and its three default pages go out.
    answers[0](ok({ folders: FOLDERS, version: 'v-a', tags: [], tagStyles: [] }))
    await vi.waitFor(() => expect(answers).toHaveLength(4))

    setOfflineOwner('user-b')
    for (const answer of answers.slice(1)) answer(ok({ documents: DOCS, nextCursor: null }))

    expect(await forA).toBe(false)
    expect(store.isLoaded).toBe(false)
    expect(store.documents).toEqual([])
    // B's own load asks the Worker; it does not take A's for done.
    const forB = store.loadWorkspace()
    await vi.waitFor(() => expect(answers).toHaveLength(5))
    answers[4](ok({ folders: [], documents: [{ id: 'd-b', title: 'B’s note' }] }))
    expect(await forB).toBe(true)
    expect(store.documents.map((doc) => doc.id)).toEqual(['d-b'])
  })
})
