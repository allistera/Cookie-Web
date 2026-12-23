import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  cacheDocumentUpdate,
  cacheMailSchedule,
  clearOfflineData,
  readOfflineCache,
  removeOfflineCache,
  setOfflineOwner,
  writeOfflineCache,
  writeRecentOfflineCache,
} from '../offlineCache'
import { CACHE_STORE, createOfflineDb, setOfflineDb } from '../offlineDb'

let db

beforeEach(() => {
  db = createOfflineDb({ indexedDB: new IDBFactory() })
  setOfflineDb(db)
  setOfflineOwner('auth0|alice')
})

afterEach(() => {
  setOfflineDb(null)
  setOfflineOwner(null)
  vi.restoreAllMocks()
})

describe('offline cache', () => {
  it('round-trips a value with the time it was saved', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000)

    await writeOfflineCache('labels', [{ name: 'Home' }])

    expect(await readOfflineCache('labels')).toEqual({ value: [{ name: 'Home' }], savedAt: 1_000 })
    expect(await readOfflineCache('categories')).toBeNull()
  })

  it('preserves a confirmed snooze over a slow fetch and restores it on Undo after refresh', async () => {
    const owner = 'auth0|alice'
    const page = { emails: [{ id: 'mail' }, { id: 'other' }], snoozedCount: 0 }
    const now = vi.spyOn(Date, 'now').mockReturnValue(100)
    await writeOfflineCache('inbox:page', page, owner, 50)
    const wait = {
      scheduled_for: '9999-01-01T00:00:00Z',
      smart_snooze: { kind: 'reply', target: 'ada@example.org' },
    }
    await cacheMailSchedule('mail', wait, owner)
    await writeOfflineCache('inbox:page', page, owner, 80)
    expect((await readOfflineCache('inbox:page')).value).toEqual({
      emails: [{ id: 'other' }],
      snoozedCount: 1,
    })
    expect(await readOfflineCache('folder:snoozed:')).toBeNull()
    now.mockReturnValue(200)
    await writeOfflineCache('inbox:page', { emails: [{ id: 'new' }] }, owner, 150)
    await cacheMailSchedule('mail', { scheduled_for: null }, owner)
    expect(await readOfflineCache('folder:snoozed:')).toBeNull()
    expect((await readOfflineCache('inbox:page')).value.emails).toEqual([
      { id: 'mail', scheduled_for: null, smart_snooze: null },
      { id: 'new' },
    ])
  })

  it('updates both cached counts for a wait outside the inbox page', async () => {
    const owner = 'auth0|alice'
    await writeOfflineCache('inbox:state', { snoozedCount: 1 })
    await writeOfflineCache('inbox:page', { emails: [], snoozedCount: 1 })
    await cacheMailSchedule('mail', { scheduled_for: '9999-01-01T00:00:00Z' }, owner, false)
    expect((await readOfflineCache('inbox:state')).value.snoozedCount).toBe(2)
    await writeOfflineCache('folder:snoozed:', { emails: [{ id: 'mail' }] })
    await cacheMailSchedule('mail', { scheduled_for: null }, owner, true)
    expect((await readOfflineCache('folder:snoozed:')).value.emails).toEqual([])
    expect((await readOfflineCache('inbox:page')).value.snoozedCount).toBe(1)
    expect((await readOfflineCache('inbox:state')).value.snoozedCount).toBe(1)
  })

  it('keeps each account to its own entries', async () => {
    await writeOfflineCache('labels', ['alice'])
    setOfflineOwner('auth0|bob')

    expect(await readOfflineCache('labels')).toBeNull()
    await writeOfflineCache('labels', ['bob'])
    expect((await db.getAll(CACHE_STORE)).map((entry) => entry.value)).toEqual([['alice'], ['bob']])
  })

  it('files a response under the account that asked for it, not the one now signed in', async () => {
    const owner = 'auth0|alice'
    setOfflineOwner('auth0|bob')

    await writeOfflineCache('inbox:page', { emails: ['alice mail'] }, owner)

    expect(await readOfflineCache('inbox:page')).toBeNull()
    expect((await readOfflineCache('inbox:page', owner)).value).toEqual({ emails: ['alice mail'] })
  })

  it('stores a plain copy, so reactive input and later mutation do not leak in', async () => {
    const value = { rows: [{ id: 1 }] }
    await writeOfflineCache('page', value)
    value.rows.push({ id: 2 })

    expect((await readOfflineCache('page')).value).toEqual({ rows: [{ id: 1 }] })
  })

  it('keeps the latest confirmed body and metadata across late full document reads', async () => {
    const name = 'document:d'
    const original = { id: 'd', blocks: [{ id: 'a' }], updated_at: 't0', starred: false }
    await writeOfflineCache(name, original)
    await cacheDocumentUpdate('d', { starred: true, updated_at: 't2' }, 'auth0|alice')
    await writeOfflineCache(name, original)
    const blocks = [{ id: 'b' }]
    await cacheDocumentUpdate('d', { blocks, updated_at: 't1' }, 'auth0|alice')
    await writeOfflineCache(name, original)
    expect((await readOfflineCache(name)).value).toEqual({
      id: 'd',
      blocks,
      updated_at: 't2',
      starred: true,
    })
    const latest = { ...original, blocks: [{ id: 'c' }], updated_at: 't3' }
    await writeOfflineCache(name, latest)
    await cacheDocumentUpdate('d', { blocks, updated_at: 't1' }, 'auth0|alice')
    expect((await readOfflineCache(name)).value).toEqual(latest)
  })

  it('never throws for a value that cannot be serialized', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const cyclic = {}
    cyclic.self = cyclic

    await expect(writeOfflineCache('page', cyclic)).resolves.toBeUndefined()
    expect(await readOfflineCache('page')).toBeNull()
  })

  it('bounds a recent-items cache, evicting the oldest', async () => {
    for (const id of ['a', 'b', 'c']) {
      await writeRecentOfflineCache('recent', `doc:${id}`, { id }, 2)
    }

    expect(await readOfflineCache('doc:a')).toBeNull()
    expect((await readOfflineCache('doc:b')).value).toEqual({ id: 'b' })
    expect((await readOfflineCache('doc:c')).value).toEqual({ id: 'c' })
    expect((await readOfflineCache('recent')).value).toEqual(['doc:b', 'doc:c'])

    // Re-caching an item moves it to the newest slot.
    await writeRecentOfflineCache('recent', 'doc:b', { id: 'b2' }, 2)
    await writeRecentOfflineCache('recent', 'doc:d', { id: 'd' }, 2)
    expect(await readOfflineCache('doc:c')).toBeNull()
    expect((await readOfflineCache('doc:b')).value).toEqual({ id: 'b2' })
  })

  it('removes one entry, or everything on sign-out', async () => {
    await writeOfflineCache('labels', [])
    await writeOfflineCache('page', {})

    await removeOfflineCache('labels')
    expect(await readOfflineCache('labels')).toBeNull()
    expect(await readOfflineCache('page')).not.toBeNull()

    await clearOfflineData()
    expect(await readOfflineCache('page')).toBeNull()
  })
})
