import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setAuth0Client } from '../../auth0-client'
import { TASKS_API_URL } from '../../lib/apiWorkers'
import { useRecycleBinStore } from '../recycleBin'

const ok = (body) => ({ ok: true, status: 200, json: async () => body })
const failure = (status, body) => ({ ok: false, status, json: async () => body })

const emailItem = {
  id: 'm1',
  type: 'email',
  title: 'Invoice',
  subtitle: 'Alice · Inbox',
  deletedAt: '2026-12-28T10:00:00.000Z',
  expiresAt: '2027-01-27T10:00:00.000Z',
}
const docItem = {
  id: 'd1',
  type: 'document',
  title: 'Spec',
  subtitle: 'Work',
  deletedAt: '2026-12-29T08:00:00.000Z',
  expiresAt: '2027-01-28T08:00:00.000Z',
}

describe('recycle bin store', () => {
  let store

  beforeEach(() => {
    setActivePinia(createPinia())
    setAuth0Client({ getAccessTokenSilently: vi.fn().mockResolvedValue('token') })
    store = useRecycleBinStore()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    setAuth0Client(null)
  })

  it('loads items, counts and retentionDays from tasks-api', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      ok({
        items: [docItem, emailItem],
        counts: { all: 2, email: 1, document: 1, file: 0, task: 0, event: 0, project: 0 },
        retentionDays: 30,
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    expect(await store.load('all')).toBe(true)
    expect(fetchMock.mock.calls[0][0]).toBe(`${TASKS_API_URL}/recycle-bin?type=all`)
    expect(store.items).toEqual([docItem, emailItem])
    expect(store.counts).toEqual({
      all: 2,
      email: 1,
      document: 1,
      file: 0,
      task: 0,
      event: 0,
      project: 0,
    })
  })

  it('restores an item and removes it from the loaded list and counts', async () => {
    store.items = [docItem, emailItem]
    store.counts = { all: 2, email: 1, document: 1, file: 0, task: 0, event: 0, project: 0 }
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        ok({
          restored: {
            id: 'd1',
            type: 'document',
            title: 'Spec',
            destination: '/documents/d1',
            fallback: null,
          },
        }),
      ),
    )

    const restored = await store.restore(docItem)
    expect(restored).toMatchObject({ id: 'd1', destination: '/documents/d1' })
    expect(store.items).toEqual([emailItem])
    expect(store.counts.all).toBe(1)
    expect(store.counts.document).toBe(0)
  })

  it('permanently deletes one item and empties the active filter', async () => {
    store.items = [docItem, emailItem]
    store.counts = { all: 2, email: 1, document: 1, file: 0, task: 0, event: 0, project: 0 }
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(ok({ deleted: 1 }))
      .mockResolvedValueOnce(ok({ deleted: 1 }))
      .mockResolvedValueOnce(
        ok({
          items: [],
          counts: { all: 0, email: 0, document: 0, file: 0, task: 0, event: 0, project: 0 },
          retentionDays: 30,
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    expect(await store.deletePermanently(emailItem)).toBe(true)
    expect(store.items).toEqual([docItem])
    expect(await store.empty('all')).toBe(1)
    expect(store.items).toEqual([])
    expect(store.counts.all).toBe(0)
  })

  it('surfaces errors without losing state on failed restore', async () => {
    store.items = [docItem]
    store.counts = { all: 1, email: 0, document: 1, file: 0, task: 0, event: 0, project: 0 }
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(failure(500, { error: 'Database offline' })))

    expect(await store.restore(docItem)).toBeNull()
    expect(store.error).toBe('Database offline')
    expect(store.items).toEqual([docItem])
  })
})
