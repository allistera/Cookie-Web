import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useDocumentsStore } from '../documents'
import { useToastStore } from '../toasts'
import { DOCS, fail, ok, stubFetch } from './documentsFixtures'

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

describe('open document', () => {
  it('resolves openDocDailyDate only for a title-and-folder daily note', () => {
    store.folders = [
      { id: 'daily', parent_id: null, title: 'Daily' },
      { id: 'year', parent_id: 'daily', title: '2026' },
      { id: 'month', parent_id: 'year', title: 'Aug' },
      { id: 'projects', parent_id: null, title: 'Projects' },
    ]

    store.openDoc = null
    expect(store.openDocDailyDate).toBeNull()

    store.openDoc = { folder_id: 'month', title: 'Not a date' }
    expect(store.openDocDailyDate).toBeNull()

    store.openDoc = { folder_id: 'projects', title: '13-08-26' }
    expect(store.openDocDailyDate).toBeNull()

    store.openDoc = { folder_id: 'month', title: '13-08-26' }
    expect(store.openDocDailyDate).toEqual(new Date(2026, 7, 13))
  })

  it('debounces content saves and PATCHes title, blocks, and tags together', async () => {
    vi.useFakeTimers()
    store.documents = structuredClone(DOCS)
    const fetchMock = stubFetch({
      PATCH: (url, body) => ok({ document: { id: body.id, updated_at: 't1' } }),
    })

    store.scheduleContentSave('d-1', { title: 'Plan v2' })
    store.scheduleContentSave('d-1', { blocks: [{ type: 'paragraph' }] })
    store.scheduleContentSave('d-1', { tags: ['project', 'urgent'] })
    expect(store.saveState).toBe('saving')
    expect(fetchMock).not.toHaveBeenCalled()

    await vi.runAllTimersAsync()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(sent).toEqual({
      id: 'd-1',
      title: 'Plan v2',
      blocks: [{ type: 'paragraph' }],
      tags: ['project', 'urgent'],
      updatedAt: 't0',
    })
    expect(store.saveState).toBe('saved')
    expect(store.documents.find((doc) => doc.id === 'd-1').updated_at).toBe('t1')
    expect(store.documents.find((doc) => doc.id === 'd-1').tags).toEqual(['project', 'urgent'])
  })

  it('an AI proposal save sends source ai once', async () => {
    store.documents = structuredClone(DOCS)
    const fetchMock = stubFetch({
      PATCH: (url, body) => ok({ document: { id: body.id, updated_at: 't1' } }),
    })

    store.scheduleContentSave('d-1', { title: 'Revised', blocks: [], source: 'ai' })
    await store.flushPendingSave()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(JSON.parse(fetchMock.mock.calls.at(-1)[1].body)).toMatchObject({
      id: 'd-1',
      title: 'Revised',
      source: 'ai',
    })

    // The next ordinary save is the user's again.
    store.scheduleContentSave('d-1', { title: 'Typed' })
    await store.flushPendingSave()
    expect(JSON.parse(fetchMock.mock.calls.at(-1)[1].body)).not.toHaveProperty('source')
  })

  it('an ordinary save sends no source', async () => {
    store.documents = structuredClone(DOCS)
    const fetchMock = stubFetch({
      PATCH: (url, body) => ok({ document: { id: body.id, updated_at: 't1' } }),
    })

    store.scheduleContentSave('d-1', { title: 'Plan v2', source: 'you' })
    await store.flushPendingSave()

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).not.toHaveProperty('source')
  })

  it('saves properties and a background colour in the same PATCH as the title', async () => {
    vi.useFakeTimers()
    store.documents = structuredClone(DOCS)
    store.openDoc = { ...structuredClone(DOCS[0]), blocks: [] }
    const fetchMock = stubFetch({
      PATCH: (url, body) => ok({ document: { id: body.id, updated_at: 't1' } }),
    })
    const properties = [{ id: 'p1', name: 'Owner', type: 'text', value: 'Sam' }]

    store.scheduleContentSave('d-1', { title: 'Plan v2' })
    store.scheduleContentSave('d-1', { properties })
    store.scheduleContentSave('d-1', { color: '#1a73e8' })
    // The browser tints the note's entry from its list row, at once.
    expect(store.documents.find((doc) => doc.id === 'd-1').color).toBe('#1a73e8')
    expect(store.openDoc.properties).toEqual(properties)
    expect(fetchMock).not.toHaveBeenCalled()

    await vi.runAllTimersAsync()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      id: 'd-1',
      title: 'Plan v2',
      properties,
      color: '#1a73e8',
      updatedAt: 't0',
    })
    expect(store.saveState).toBe('saved')
  })

  it('sends null to clear a background colour', async () => {
    vi.useFakeTimers()
    store.documents = [{ ...structuredClone(DOCS[0]), color: '#1a73e8' }]
    const fetchMock = stubFetch({
      PATCH: (url, body) => ok({ document: { id: body.id, color: null, updated_at: 't1' } }),
    })

    store.scheduleContentSave('d-1', { color: null })
    expect(store.documents[0].color).toBeNull()
    await vi.runAllTimersAsync()

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      id: 'd-1',
      color: null,
      updatedAt: 't0',
    })
  })

  it('keeps refused properties queued and sends them with the next edit', async () => {
    vi.useFakeTimers()
    store.documents = structuredClone(DOCS)
    const properties = [{ id: 'p1', name: 'Owner', type: 'text', value: 'Sam' }]
    let refuse = true
    const fetchMock = stubFetch({
      PATCH: (url, body) => (refuse ? fail() : ok({ document: { id: body.id, updated_at: 't1' } })),
    })

    store.scheduleContentSave('d-1', { properties })
    await vi.runAllTimersAsync()
    expect(store.saveState).toBe('error')

    refuse = false
    store.scheduleContentSave('d-1', { title: 'Plan v2' })
    await vi.runAllTimersAsync()

    expect(JSON.parse(fetchMock.mock.calls.at(-1)[1].body)).toEqual({
      id: 'd-1',
      title: 'Plan v2',
      properties,
      updatedAt: 't0',
    })
    expect(store.saveState).toBe('saved')
  })

  it('leaves the saved state as soon as the editor reports an edit', async () => {
    vi.useFakeTimers()
    store.documents = structuredClone(DOCS)
    const fetchMock = stubFetch({
      PATCH: (url, body) => ok({ document: { id: body.id, updated_at: 't1' } }),
    })

    store.scheduleContentSave('d-1', { blocks: [{ type: 'paragraph' }] })
    await vi.runAllTimersAsync()
    expect(store.saveState).toBe('saved')

    // The editor debounces serialization, so this lands well before any
    // payload does. The status must not still read "saved" in that window.
    store.markContentDirty()
    expect(store.saveState).toBe('saving')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    store.scheduleContentSave('d-1', { blocks: [{ type: 'paragraph' }, { type: 'header' }] })
    await vi.runAllTimersAsync()
    expect(store.saveState).toBe('saved')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('sends openDoc updatedAt on a content PATCH', async () => {
    vi.useFakeTimers()
    store.documents = structuredClone(DOCS)
    store.openDoc = { ...structuredClone(DOCS[0]), updated_at: 'open-t', blocks: [] }
    const fetchMock = stubFetch({
      PATCH: (url, body) => ok({ document: { id: body.id, updated_at: 't1' } }),
    })

    store.scheduleContentSave('d-1', { title: 'Plan v2' })
    await vi.runAllTimersAsync()

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      id: 'd-1',
      title: 'Plan v2',
      updatedAt: 'open-t',
    })
  })

  it('restores the pending save when content PATCH conflicts', async () => {
    vi.useFakeTimers()
    store.documents = structuredClone(DOCS)
    store.openDoc = { ...structuredClone(DOCS[0]), blocks: [] }
    const fetchMock = stubFetch({
      PATCH: () => ({ ok: false, status: 409, json: async () => ({}) }),
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})

    store.scheduleContentSave('d-1', { title: 'Conflicted' })
    await vi.runAllTimersAsync()

    // A genuine conflict must retain the original version and draft.
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(store.saveConflict).toBe(true)
    expect(store.saveState).toBe('error')

    await store.flushPendingSave()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).title).toBe('Conflicted')
    expect(store.saveState).toBe('error')
  })

  it('marks the save state on a failed flush', async () => {
    vi.useFakeTimers()
    store.documents = structuredClone(DOCS)
    stubFetch({ PATCH: fail })

    store.scheduleContentSave('d-1', { title: 'Doomed' })
    await vi.runAllTimersAsync()

    expect(store.saveState).toBe('error')
  })

  it('serializes overlapping saves and keeps the newer local content', async () => {
    store.documents = structuredClone(DOCS)
    store.openDoc = { ...structuredClone(DOCS[0]), blocks: [] }
    let resolveFirst
    const firstResponse = new Promise((resolve) => {
      resolveFirst = resolve
    })
    const fetchMock = stubFetch({
      PATCH: (url, body) =>
        body.title === 'First'
          ? firstResponse
          : ok({ document: { id: body.id, title: body.title, updated_at: 't2' } }),
    })

    store.scheduleContentSave('d-1', { title: 'First' })
    const firstFlush = store.flushPendingSave()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))

    store.scheduleContentSave('d-1', { title: 'Second' })
    const secondFlush = store.flushPendingSave()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(store.openDoc.title).toBe('Second')

    resolveFirst(ok({ document: { id: 'd-1', title: 'First', updated_at: 't1' } }))
    await Promise.all([firstFlush, secondFlush])

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).title).toBe('Second')
    expect(store.documents[0].title).toBe('Second')
    expect(store.openDoc.title).toBe('Second')
    expect(store.saveState).toBe('saved')
  })
})

describe('draft recovery', () => {
  it('blocks navigation after failure and saves the retained draft on retry', async () => {
    vi.useFakeTimers()
    store.documents = structuredClone(DOCS)
    store.openDoc = { ...structuredClone(DOCS[0]), blocks: [] }
    store.openDocId = 'd-1'
    let unavailable = true
    const fetchMock = stubFetch({
      PATCH: (_, body) =>
        unavailable
          ? fail()
          : ok({ document: { id: body.id, title: body.title, updated_at: 't1' } }),
    })
    store.scheduleContentSave('d-1', { title: 'Keep this draft' })
    expect(await store.flushPendingSave()).toBe(false)
    expect(await store.openDocument('d-2')).toBe(false)
    expect(store.openDoc.title).toBe('Keep this draft')
    expect(store.openDocId).toBe('d-1')
    expect(fetchMock.mock.calls.every(([, options]) => options.method === 'PATCH')).toBe(true)
    unavailable = false
    expect(await store.flushPendingSave()).toBe(true)
    expect(store.openDoc.title).toBe('Keep this draft')
    expect(store.saveState).toBe('saved')
  })

  it('saves a conflicted draft to a new document without updating the original version', async () => {
    vi.useFakeTimers()
    store.documents = structuredClone(DOCS)
    store.openDoc = {
      ...structuredClone(DOCS[0]),
      blocks: [{ type: 'paragraph', data: { text: 'Local work' } }],
    }
    store.scheduleContentSave('d-1', { title: 'Local title' })
    const requests = []
    vi.spyOn(store, 'request').mockImplementation(async (method, { body } = {}) => {
      requests.push({ method, body })
      if (body.id === 'd-1') throw Object.assign(new Error('Conflict'), { status: 409 })
      return { document: { id: 'copy-1', title: body.title, updated_at: 't2' } }
    })
    await store.flushPendingSave()
    const copy = await store.saveConflictAsCopy()
    expect(copy.id).toBe('copy-1')
    expect(requests.filter(({ body }) => body.id === 'd-1')).toHaveLength(1)
    expect(requests.at(-1).body.blocks[0].data.text).toBe('Local work')
    expect(await store.flushPendingSave()).toBe(true)
    expect(store.saveConflict).toBe(false)
  })
  it('carries the properties and the colour of a conflicted draft into its copy', async () => {
    vi.useFakeTimers()
    store.documents = structuredClone(DOCS)
    store.openDoc = { ...structuredClone(DOCS[0]), blocks: [] }
    const properties = [{ id: 'p1', name: 'Owner', type: 'text', value: 'Sam' }]
    store.scheduleContentSave('d-1', { properties, color: '#1a73e8' })
    const requests = []
    vi.spyOn(store, 'request').mockImplementation(async (method, { body } = {}) => {
      requests.push({ method, body })
      if (body.id === 'd-1') throw Object.assign(new Error('Conflict'), { status: 409 })
      return { document: { id: 'copy-1', title: body.title, updated_at: 't2' } }
    })
    await store.flushPendingSave()
    const copy = await store.saveConflictAsCopy()
    expect(copy.id).toBe('copy-1')
    expect(requests.at(-1).body).toMatchObject({ id: 'copy-1', properties, color: '#1a73e8' })
  })

  it('copies a conflicted draft that has no properties or colour', async () => {
    vi.useFakeTimers()
    store.documents = structuredClone(DOCS)
    store.openDoc = { ...structuredClone(DOCS[0]), blocks: [] }
    store.scheduleContentSave('d-1', { title: 'Local title' })
    const requests = []
    vi.spyOn(store, 'request').mockImplementation(async (method, { body } = {}) => {
      requests.push({ method, body })
      if (body.id === 'd-1') throw Object.assign(new Error('Conflict'), { status: 409 })
      return { document: { id: 'copy-1', title: body.title, updated_at: 't2' } }
    })
    await store.flushPendingSave()
    await store.saveConflictAsCopy()
    expect(requests.at(-1).body).toMatchObject({ properties: [], color: null })
  })
})
