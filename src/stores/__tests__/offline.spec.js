import { mount } from '@vue/test-utils'
import { IDBFactory } from 'fake-indexeddb'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import DocumentEditor from '../../components/DocumentEditor.vue'
import { isOnline, resetConnectivityForTests } from '../../lib/connectivity'
import { localToday } from '../../lib/localDate'
import { readOfflineCache, setOfflineOwner } from '../../lib/offlineCache'
import { OUTBOX_STORE, createOfflineDb, setOfflineDb } from '../../lib/offlineDb'
import {
  enqueueOutbox,
  flushOutbox,
  refreshOutboxPending,
  registerOutboxHandler,
} from '../../lib/outbox'
import { useDocumentsStore } from '../documents'
import { DOCUMENT_PATCH } from '../openDocument'
import { MESSAGE_PATCH, applyQueuedMessageChanges, useInboxStore } from '../inbox'
import { useProjectsStore } from '../projects'
import {
  TASK_PATCH,
  applyQueuedTaskChanges,
  overlayQueuedTaskChanges,
  splitConflictingEdit,
  useTaskItemsStore,
} from '../taskItems'
import { useToastStore } from '../toasts'
import { taskOccurrence } from '../../../scripts/localApi/taskRecurrence.js'

// The stores cache what the Workers last served and queue what they could
// not send, both in one IndexedDB (fake-indexeddb here); a fresh Pinia with
// the same database stands in for a reload.
let db
let indexedDB
// Every store's notify delegates to the toast store's, so one spy sees them all.
let notify

const offline = () => Promise.reject(new TypeError('Failed to fetch'))
const ok = (payload) => ({ ok: true, status: 200, json: async () => payload })

function freshPinia() {
  setActivePinia(createPinia())
}

function prepare(store) {
  vi.spyOn(store, 'authHeaders').mockResolvedValue({})
  notify = vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})
  return store
}

function registerHandlers() {
  registerOutboxHandler(MESSAGE_PATCH, (payload, context) =>
    useInboxStore().replayMessagePatch(payload, context),
  )
  registerOutboxHandler(TASK_PATCH, (payload, { owner, entry, acknowledge }) =>
    useTaskItemsStore().replayTaskPatch(payload, owner, entry, acknowledge),
  )
  registerOutboxHandler(DOCUMENT_PATCH, (payload, { owner, entry }) =>
    useDocumentsStore().replayDocumentPatch(payload, owner, entry),
  )
}

const outboxPayloads = async () => (await db.getAll(OUTBOX_STORE)).map((entry) => entry.payload)

beforeEach(() => {
  indexedDB = new IDBFactory()
  db = createOfflineDb({ indexedDB })
  setOfflineDb(db)
  setOfflineOwner('auth0|alice')
  resetConnectivityForTests()
  registerHandlers()
  freshPinia()
})

afterEach(() => {
  setOfflineDb(null)
  setOfflineOwner(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const SENT_AT = '2026-10-13T09:00:00Z'
const EMAIL_ROWS = [
  {
    id: 'a',
    from_address: 'ann@example.com',
    sent_at: SENT_AT,
    is_unread: true,
    is_starred: false,
  },
  {
    id: 'b',
    from_address: 'bob@example.com',
    sent_at: SENT_AT,
    is_unread: false,
    is_starred: true,
  },
]
const INBOX_PAGE = { emails: EMAIL_ROWS, nextCursor: 'more', unreadCount: 7, userId: 'user-1' }

it('does not dispatch a queued edit using credentials resolved after an account change', async () => {
  const store = prepare(useTaskItemsStore())
  let authorize
  store.authHeaders.mockImplementation(
    () =>
      new Promise((resolve) => {
        authorize = resolve
      }),
  )
  const fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  await enqueueOutbox({ kind: TASK_PATCH, key: 't1', payload: { id: 't1', content: 'Alice edit' } })
  const sync = flushOutbox()
  await vi.waitFor(() => expect(authorize).toBeDefined())
  setOfflineOwner('auth0|bob')
  authorize({})
  await sync
  expect(fetchMock).not.toHaveBeenCalled()
  expect(await outboxPayloads()).toEqual([{ id: 't1', content: 'Alice edit' }])
})

describe('inbox store offline', () => {
  it('keeps the latest inbox refresh when responses arrive in reverse order', async () => {
    const store = prepare(useInboxStore())
    let finish
    vi.spyOn(store, 'fetchEmailPage')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          }),
      )
      .mockResolvedValueOnce({ emails: [], unreadCount: 2 })
    const older = store.refreshInboxEmails()
    await store.refreshInboxEmails()
    finish({ emails: [], unreadCount: 9 })
    await older
    expect(store.unreadInboxCount).toBe(2)
  })
  it('shows the last inbox page when the emails Worker cannot be reached', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ok(INBOX_PAGE)),
    )
    await prepare(useInboxStore()).loadEmails()
    await vi.waitFor(async () => expect(await db.getAll('cache')).not.toHaveLength(0))

    freshPinia()
    vi.stubGlobal('fetch', vi.fn(offline))
    const store = prepare(useInboxStore())
    await store.loadEmails()

    expect(store.traditionalEmails.map((email) => email.id)).toEqual(['a', 'b'])
    expect(store.hasMoreEmails).toBe(false)
    expect(store.unreadInboxCount).toBe(1)
    expect(store.userId).toBe('user-1')
    expect(store.isInboxLoaded).toBe(true)
    expect(store.isRefreshing).toBe(false)
    expect(notify).not.toHaveBeenCalled()
    expect(isOnline.value).toBe(false)
  })

  it('still reports a failure when nothing is cached', async () => {
    vi.stubGlobal('fetch', vi.fn(offline))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const store = prepare(useInboxStore())

    await store.loadEmails()

    expect(store.traditionalEmails).toEqual([])
    expect(store.isInboxLoaded).toBe(false)
    expect(notify).toHaveBeenCalledWith('Failed to load inbox.', 'error')
  })

  it('drops a flag change waiting for its turn if the account changes', async () => {
    const store = prepare(useInboxStore())
    const send = vi.spyOn(store, 'updateMessage').mockResolvedValue({})
    const saving = store.setUnread({ id: 'msg', unread: true }, false)
    setOfflineOwner('auth0|bob')
    await saving
    expect(send).not.toHaveBeenCalled()
    expect(await outboxPayloads()).toEqual([])
  })

  it('keeps a queued read over a live inbox page until the outbox replays it', async () => {
    const store = prepare(useInboxStore())
    vi.spyOn(store, 'fetchEmailPage').mockResolvedValue(INBOX_PAGE)
    await store.loadEmails()
    vi.stubGlobal('fetch', vi.fn(offline))
    await store.setUnread(store.traditionalEmails[0], false)
    expect(await outboxPayloads()).toEqual([{ id: 'a', is_unread: false }])

    await store.loadEmails()
    expect(store.traditionalEmails[0].unread).toBe(false)
    expect(store.unreadInboxCount).toBe(6)

    await store.refreshInboxEmails()
    await store.refreshInboxEmails()
    expect(store.traditionalEmails[0].unread).toBe(false)
    expect(store.unreadInboxCount).toBe(6)

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ok({ message: {} })),
    )
    expect(await flushOutbox()).toMatchObject({ replayed: 1, remaining: 0 })
    // A subsequent change on another device now takes precedence.
    await store.loadEmails()
    expect(store.traditionalEmails[0].unread).toBe(true)
    expect(store.unreadInboxCount).toBe(7)
  })

  it('counts queued reads on later pages once, even after the server catches up', async () => {
    await enqueueOutbox({ kind: MESSAGE_PATCH, key: 'a', payload: { id: 'a', is_unread: false } })
    const store = prepare(useInboxStore())
    const first = { ...INBOX_PAGE, emails: [EMAIL_ROWS[1]] }
    const later = { emails: [{ ...EMAIL_ROWS[0] }] }
    vi.spyOn(store, 'fetchEmailPage')
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(INBOX_PAGE)
      .mockResolvedValueOnce(INBOX_PAGE)
      .mockImplementation(async ({ before } = {}) => (before ? later : first))
    await store.loadEmails()
    expect(store.unreadInboxCount).toBe(7)
    await store.loadMoreEmails()
    expect(store.traditionalEmails[1]).toMatchObject({ id: 'a', unread: false })
    expect(store.unreadInboxCount).toBe(6)
    await store.loadMoreEmails()
    expect(store.unreadInboxCount).toBe(6)
    await store.refreshInboxEmails()
    expect(store.traditionalEmails[1]).toMatchObject({ id: 'a', unread: false })
    expect(store.unreadInboxCount).toBe(6)
    later.emails[0].is_unread = false
    first.unreadCount = 6
    await store.refreshInboxEmails()
    expect(store.unreadInboxCount).toBe(6)
    // Other unread mail still affects the total while the read remains queued.
    first.unreadCount = 8
    await store.refreshInboxEmails()
    expect(store.unreadInboxCount).toBe(8)
    expect(await outboxPayloads()).toEqual([{ id: 'a', is_unread: false }])
  })

  it.each([
    { unread: false, queued: false },
    { unread: true, queued: true },
  ])(
    'reconciles an overlapping later-page edit (unread=$unread, queued=$queued)',
    async ({ unread, queued }) => {
      const store = prepare(useInboxStore())
      const first = { ...INBOX_PAGE, emails: [EMAIL_ROWS[1]] }
      const later = { emails: [{ ...EMAIL_ROWS[0], is_unread: !unread }] }
      const pending = Promise.withResolvers()
      const fetch = vi
        .spyOn(store, 'fetchEmailPage')
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(later)
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValue(later)
      await store.loadEmails()
      await store.loadMoreEmails()
      vi.spyOn(store, 'sendMessagePatch').mockImplementation(queued ? offline : async () => ({}))
      const refresh = store.refreshInboxEmails()
      await store.setUnread(store.traditionalEmails[1], unread)
      // The total includes other new mail, but predates this edit.
      pending.resolve({ ...first, unreadCount: 8 })
      await refresh
      expect(store.traditionalEmails[1].unread).toBe(unread)
      expect(store.unreadInboxCount).toBe(unread ? 9 : 7)
      expect(fetch).toHaveBeenLastCalledWith({ before: 'more' })
    },
  )

  it('refreshes an older total when the later page already reflects an overlapping edit', async () => {
    const store = prepare(useInboxStore())
    const first = { ...INBOX_PAGE, emails: [EMAIL_ROWS[1]] }
    const pending = Promise.withResolvers()
    vi.spyOn(store, 'fetchEmailPage')
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce({ emails: [EMAIL_ROWS[0]] })
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ emails: [{ ...EMAIL_ROWS[0], is_unread: false }] })
      .mockResolvedValueOnce({ ...first, unreadCount: 8 })
    await store.loadEmails()
    await store.loadMoreEmails()
    vi.spyOn(store, 'sendMessagePatch').mockResolvedValue({})
    const refresh = store.refreshInboxEmails()
    await store.setUnread(store.traditionalEmails[1], false)
    pending.resolve({ ...first, unreadCount: 9 })
    await refresh
    expect(store.traditionalEmails[1].unread).toBe(false)
    expect(store.unreadInboxCount).toBe(8)
  })

  it.each(['live edit', 'queued replay', 'replay after the count'])(
    'counts a %s during a total retry only once',
    async (scenario) => {
      const queued = scenario !== 'live edit'
      if (queued) {
        await enqueueOutbox({
          kind: MESSAGE_PATCH,
          key: 'c',
          payload: { id: 'c', is_unread: false },
        })
      }
      const store = prepare(useInboxStore())
      const first = { ...INBOX_PAGE, unreadCount: 9, emails: [EMAIL_ROWS[1]] }
      const a = EMAIL_ROWS[0]
      const c = { ...a, id: 'c' }
      const readA = { ...a, is_unread: false }
      const readC = { ...c, is_unread: false }
      const pending = Promise.withResolvers()
      const retry = Promise.withResolvers()
      const flags = Promise.withResolvers()
      const checkingFlags = Promise.withResolvers()
      const fetch = vi
        .spyOn(store, 'fetchEmailPage')
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce({ emails: [a, c] })
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValueOnce({ emails: [readA, c] })
        .mockReturnValueOnce(retry.promise)
        .mockImplementationOnce(() => {
          checkingFlags.resolve()
          return flags.promise
        })
      await store.loadEmails()
      await store.loadMoreEmails()
      vi.spyOn(store, 'sendMessagePatch').mockResolvedValue({})
      const refresh = store.refreshInboxEmails()
      await store.setUnread(store.traditionalEmails[1], false)
      if (!queued) await store.setUnread(store.traditionalEmails[2], false)
      pending.resolve(first)
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(5))
      if (scenario === 'replay after the count') {
        retry.resolve({ ...first, unreadCount: 8 })
        await checkingFlags.promise
      }
      if (queued) await flushOutbox()
      else {
        await store.setUnread(store.traditionalEmails[2], true)
        await store.setUnread(store.traditionalEmails[2], false)
      }
      if (scenario !== 'replay after the count') retry.resolve({ ...first, unreadCount: 7 })
      flags.resolve({ emails: [readA, readC] })
      await refresh
      expect(store.traditionalEmails.slice(1).map((row) => row.unread)).toEqual([false, false])
      expect(store.unreadInboxCount).toBe(7)
    },
  )

  it('keeps a first-page read acknowledged before the retry outbox lookup completes', async () => {
    await enqueueOutbox({ kind: MESSAGE_PATCH, key: 'b', payload: { id: 'b', is_unread: false } })
    const store = prepare(useInboxStore())
    const first = { ...INBOX_PAGE, emails: [{ ...EMAIL_ROWS[1], is_unread: true }] }
    const pending = Promise.withResolvers()
    const retry = Promise.withResolvers()
    const fetch = vi
      .spyOn(store, 'fetchEmailPage')
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce({ emails: [EMAIL_ROWS[0]] })
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ emails: [{ ...EMAIL_ROWS[0], is_unread: false }] })
      .mockReturnValueOnce(retry.promise)
    await store.loadEmails()
    await store.loadMoreEmails()
    vi.spyOn(store, 'sendMessagePatch').mockResolvedValue({})
    const refresh = store.refreshInboxEmails()
    await store.setUnread(store.traditionalEmails[1], false)
    const lookup = Promise.withResolvers()
    const outboxBy = db.outboxBy
    vi.spyOn(db, 'outboxBy').mockImplementation(async (index, key) => {
      if (index === 'kind') await lookup.promise
      return outboxBy(index, key)
    })
    pending.resolve(first)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(5))
    await flushOutbox()
    lookup.resolve()
    retry.resolve({ ...first, unreadCount: 6 })
    await refresh
    expect(store.traditionalEmails[0]).toMatchObject({ id: 'b', unread: false })
    expect(store.unreadInboxCount).toBe(5)
  })

  it.each(['single', 'bulk'])(
    'retains the acknowledged read after a failed %s change',
    async (mode) => {
      await enqueueOutbox({ kind: MESSAGE_PATCH, key: 'b', payload: { id: 'b', is_unread: true } })
      const store = prepare(useInboxStore())
      const page = Promise.withResolvers()
      vi.spyOn(store, 'fetchEmailPage')
        .mockResolvedValueOnce(INBOX_PAGE)
        .mockReturnValueOnce(page.promise)
      await store.loadEmails()
      expect(store.unreadInboxCount).toBe(8)
      const replay = Promise.withResolvers()
      const send = vi
        .spyOn(store, 'sendMessagePatch')
        .mockReturnValueOnce(replay.promise)
        .mockRejectedValue(new Error('Read failed'))
      vi.spyOn(console, 'error').mockImplementation(() => {})
      // The page predates replay, but the outbox lookup sees it acknowledged.
      vi.spyOn(db, 'outboxBy').mockResolvedValueOnce([])
      const refresh = store.refreshInboxEmails()
      const sync = flushOutbox()
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
      // A single toggle waits behind replay. The bulk edit starts after it.
      const click = mode === 'single' ? store.setUnread(store.traditionalEmails[1], false) : null
      replay.resolve({})
      await sync
      await click
      if (mode === 'bulk') {
        vi.spyOn(store, 'sendMessagesPatch').mockRejectedValue(new Error('Read failed'))
        await store.sendMessagesPatchSerialized(['b'], { is_unread: false }).catch(() => {})
      }
      expect(await outboxPayloads()).toEqual([])
      page.resolve(INBOX_PAGE)
      await refresh
      expect(store.traditionalEmails[1].unread).toBe(true)
      expect(store.unreadInboxCount).toBe(8)
    },
  )

  it('keeps the optimistic count if a different page changes while a retained page is loading', async () => {
    await enqueueOutbox({ kind: MESSAGE_PATCH, key: 'a', payload: { id: 'a', is_unread: false } })
    const store = prepare(useInboxStore())
    const first = { ...INBOX_PAGE, emails: [EMAIL_ROWS[1]] }
    const second = { emails: [EMAIL_ROWS[0]], nextCursor: 'third' }
    const pending = Promise.withResolvers()
    const fetch = vi
      .spyOn(store, 'fetchEmailPage')
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second)
      .mockResolvedValueOnce({ emails: [{ ...EMAIL_ROWS[0], id: 'third-row' }] })
      .mockResolvedValueOnce(first)
      .mockReturnValueOnce(pending.promise)
    await store.loadEmails()
    await store.loadMoreEmails()
    await store.loadMoreEmails()
    expect(store.unreadInboxCount).toBe(6)
    const refresh = store.refreshInboxEmails()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(5))
    vi.spyOn(store, 'sendMessagePatch').mockResolvedValue({})
    await store.setUnread(store.traditionalEmails[2], false)
    expect(store.unreadInboxCount).toBe(5)
    pending.resolve(second)
    await refresh
    expect(store.unreadInboxCount).toBe(5)
  })

  it('supersedes a queued read after a live toggle while leaving a queued star intact', async () => {
    const store = prepare(useInboxStore())
    vi.spyOn(store, 'fetchEmailPage').mockResolvedValue(INBOX_PAGE)
    await store.loadEmails()
    vi.stubGlobal('fetch', vi.fn(offline))
    await store.setUnread(store.traditionalEmails[0], false)
    await enqueueOutbox({ kind: MESSAGE_PATCH, key: 'a', payload: { id: 'a', is_starred: true } })

    const send = vi.spyOn(store, 'sendMessagePatch').mockResolvedValue({})
    await store.setUnread(store.traditionalEmails[0], true)
    await store.loadEmails()
    expect(store.traditionalEmails[0].unread).toBe(true)
    expect(store.unreadInboxCount).toBe(7)
    expect(await outboxPayloads()).toEqual([{ id: 'a', is_starred: true }])
    await flushOutbox()
    expect(send.mock.calls.map(([, changes]) => changes)).toEqual([
      { is_unread: true },
      { is_starred: true },
    ])
  })

  it('refreshes the first page if a shared lookup for older queued reads fails', async () => {
    for (const id of ['a', 'c']) {
      await enqueueOutbox({ kind: MESSAGE_PATCH, key: id, payload: { id, is_unread: false } })
    }
    const store = prepare(useInboxStore())
    const first = { ...INBOX_PAGE, emails: [EMAIL_ROWS[1]] }
    const fetch = vi
      .spyOn(store, 'fetchEmailPage')
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce({ emails: [EMAIL_ROWS[0], { ...EMAIL_ROWS[0], id: 'c' }] })
      .mockResolvedValueOnce({
        ...first,
        emails: [{ ...EMAIL_ROWS[1], subject: 'Updated' }],
        unreadCount: 9,
      })
      .mockImplementation(offline)
    await store.loadEmails()
    await store.loadMoreEmails()
    await store.refreshInboxEmails()
    expect(fetch).toHaveBeenCalledTimes(4)
    expect(fetch).toHaveBeenLastCalledWith({ before: 'more' })
    expect(store.traditionalEmails[0].subject).toBe('Updated')
    expect(store.traditionalEmails.slice(1).map((row) => row.unread)).toEqual([false, false])
    expect(store.unreadInboxCount).toBe(9)
  })

  it('keeps a later queued archive even when its read flag matches the old snapshot', async () => {
    await enqueueOutbox({ kind: MESSAGE_PATCH, key: 'a', payload: { id: 'a', is_unread: false } })
    const store = prepare(useInboxStore())
    const patch = Promise.withResolvers()
    const send = vi
      .spyOn(store, 'sendMessagePatch')
      .mockReturnValueOnce(patch.promise)
      .mockImplementationOnce(offline)
      .mockResolvedValue({})
    const write = store.setUnread({ id: 'a', unread: false }, true)
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    await store.updateMessage('a', { is_archived: true, is_unread: false })
    patch.resolve({})
    await write
    expect(await outboxPayloads()).toEqual([{ id: 'a', is_archived: true, is_unread: false }])
    await flushOutbox()
    expect(send.mock.calls.at(-1)[1]).toEqual({ is_archived: true, is_unread: false })
  })

  it('distinguishes a repeated read from a star added while a bulk read is saving', async () => {
    for (const id of ['a', 'b']) {
      await enqueueOutbox({ kind: MESSAGE_PATCH, key: id, payload: { id, is_unread: true } })
    }
    const store = prepare(useInboxStore())
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        await enqueueOutbox({
          kind: MESSAGE_PATCH,
          key: 'a',
          payload: { id: 'a', is_unread: false },
        })
        await enqueueOutbox({
          kind: MESSAGE_PATCH,
          key: 'b',
          payload: { id: 'b', is_starred: true },
        })
        return ok({ updated: 2, ids: ['a', 'b'] })
      }),
    )
    await store.sendMessagesPatchSerialized(['a', 'b'], { is_unread: false })
    expect(await outboxPayloads()).toEqual([
      { id: 'a', is_unread: false },
      { id: 'b', is_starred: true },
    ])
  })

  it('cannot replay a stale read after cleanup fails and the app reloads', async () => {
    await enqueueOutbox({
      kind: MESSAGE_PATCH,
      key: 'a',
      payload: { id: 'a', is_unread: false, is_starred: true },
    })
    const store = prepare(useInboxStore())
    vi.spyOn(store, 'sendMessagePatch').mockImplementation(async () => {
      vi.spyOn(db, 'mutate').mockResolvedValue(null)
      return {}
    })
    await store.setUnread({ id: 'a', unread: false }, true)
    db.mutate.mockRestore()

    freshPinia()
    const reloaded = prepare(useInboxStore())
    vi.spyOn(reloaded, 'fetchEmailPage').mockResolvedValue(INBOX_PAGE)
    await reloaded.loadEmails()
    expect(reloaded.traditionalEmails[0].unread).toBe(true)
    const send = vi.spyOn(reloaded, 'sendMessagePatch').mockResolvedValue({})
    await flushOutbox()
    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0][1].is_starred).toBe(true)
    expect(send.mock.calls[0][1].is_unread).not.toBe(false)
    expect(await outboxPayloads()).toEqual([])
  })

  it('skips a stale replay snapshot waiting behind a newer read', async () => {
    await enqueueOutbox({ kind: MESSAGE_PATCH, key: 'a', payload: { id: 'a', is_unread: false } })
    const store = prepare(useInboxStore())
    const patch = Promise.withResolvers()
    const send = vi
      .spyOn(store, 'sendMessagePatch')
      .mockReturnValueOnce(patch.promise)
      .mockResolvedValue({})
    const replay = vi.spyOn(store, 'replayMessagePatch')
    const write = store.setUnread({ id: 'a', unread: false }, true)
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    const sync = flushOutbox()
    await vi.waitFor(() => expect(replay).toHaveBeenCalledOnce())
    patch.resolve({})
    await Promise.all([write, sync])
    expect(send).toHaveBeenCalledOnce()
    expect(await outboxPayloads()).toEqual([])
  })

  it('lets an in-flight replay finish before sending the newer read choice', async () => {
    await enqueueOutbox({ kind: MESSAGE_PATCH, key: 'a', payload: { id: 'a', is_unread: false } })
    const store = prepare(useInboxStore())
    const patch = Promise.withResolvers()
    const send = vi
      .spyOn(store, 'sendMessagePatch')
      .mockReturnValueOnce(patch.promise)
      .mockResolvedValue({})
    const sync = flushOutbox()
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    const write = store.setUnread({ id: 'a', unread: false }, true)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(send).toHaveBeenCalledOnce()
    patch.resolve({})
    await Promise.all([sync, write])
    expect(send.mock.calls.map(([, changes]) => changes.is_unread)).toEqual([false, true])
    expect(await outboxPayloads()).toEqual([])
  })

  it('leaves the earlier queued read in place when the live edit fails', async () => {
    await enqueueOutbox({ kind: MESSAGE_PATCH, key: 'a', payload: { id: 'a', is_unread: false } })
    const store = prepare(useInboxStore())
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(store, 'sendMessagePatch').mockImplementation(async () => {
      await enqueueOutbox({ kind: MESSAGE_PATCH, key: 'a', payload: { id: 'a', is_starred: true } })
      vi.spyOn(db, 'mutate').mockResolvedValueOnce(null)
      throw new Error('Read failed')
    })
    const email = { id: 'a', unread: false }
    await store.setUnread(email, true)
    expect(email.unread).toBe(false)
    expect(await outboxPayloads()).toEqual([{ id: 'a', is_unread: false, is_starred: true }])
  })

  it('supersedes queued unread flags when a bulk mark-read succeeds', async () => {
    await enqueueOutbox({ kind: MESSAGE_PATCH, key: 'b', payload: { id: 'b', is_unread: true } })
    const store = prepare(useInboxStore())
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ok({ updated: 2, ids: ['a', 'b'] })),
    )
    const page = Promise.withResolvers()
    vi.spyOn(store, 'fetchEmailPage').mockReturnValueOnce(page.promise)
    const refresh = store.refreshInboxEmails()
    await store.sendMessagesPatchSerialized(['a', 'b'], { is_unread: false })
    page.resolve(INBOX_PAGE)
    await refresh
    expect(await outboxPayloads()).toEqual([])
    expect(store.traditionalEmails.map((email) => email.unread)).toEqual([false, false])
    expect(store.unreadInboxCount).toBe(6)
  })

  it('keeps a star made offline, queues it, and sends it on replay', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ok(INBOX_PAGE)),
    )
    const store = prepare(useInboxStore())
    await store.loadEmails()
    const email = store.traditionalEmails.find((row) => row.id === 'a')

    vi.stubGlobal('fetch', vi.fn(offline))
    store.toggleStar(email)
    await vi.waitFor(async () =>
      expect(await outboxPayloads()).toEqual([{ id: 'a', is_starred: true }]),
    )
    expect(email.starred).toBe(true)
    expect(notify).not.toHaveBeenCalled()

    // Toggling back merges into the same queued change.
    store.toggleStar(email)
    await vi.waitFor(async () =>
      expect(await outboxPayloads()).toEqual([{ id: 'a', is_starred: false }]),
    )

    const fetchMock = vi.fn(async () => ok({ message: {} }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await flushOutbox()).toEqual({ replayed: 1, dropped: 0, remaining: 0 })
    const [url, options] = fetchMock.mock.calls[0]
    expect(String(url)).toContain('/messages')
    expect(options.method).toBe('PATCH')
    expect(JSON.parse(options.body)).toEqual({ id: 'a', is_starred: false })
    expect(await outboxPayloads()).toEqual([])
  })

  it('rolls a star back when the server refuses it, as before', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ok(INBOX_PAGE)),
    )
    const store = prepare(useInboxStore())
    await store.loadEmails()
    const email = store.traditionalEmails.find((row) => row.id === 'a')
    vi.spyOn(console, 'error').mockImplementation(() => {})

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })),
    )
    store.toggleStar(email)
    await vi.waitFor(() => expect(email.starred).toBe(false))

    expect(notify).toHaveBeenCalledWith('Failed to update starred state.', 'error')
    expect(await outboxPayloads()).toEqual([])
  })

  it('lays queued changes over a cached page on the next offline start', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ok(INBOX_PAGE)),
    )
    const first = prepare(useInboxStore())
    await first.loadEmails()
    vi.stubGlobal('fetch', vi.fn(offline))
    first.toggleStar(first.traditionalEmails.find((row) => row.id === 'a'))
    first.archiveEmail(
      first.traditionalEmails.find((row) => row.id === 'b'),
      false,
    )
    await vi.waitFor(async () => expect(await refreshOutboxPending()).toBe(2))

    freshPinia()
    const store = prepare(useInboxStore())
    await store.loadEmails()

    expect(store.traditionalEmails.map((row) => [row.id, row.starred])).toEqual([['a', true]])
  })

  it('rolls a star back and says so when the queue cannot be written', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ok(INBOX_PAGE)),
    )
    const store = prepare(useInboxStore())
    await store.loadEmails()
    const email = store.traditionalEmails.find((row) => row.id === 'a')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    setOfflineDb(createOfflineDb({ indexedDB: null }))

    vi.stubGlobal('fetch', vi.fn(offline))
    store.toggleStar(email)
    await vi.waitFor(() =>
      expect(notify).toHaveBeenCalledWith('Failed to update starred state.', 'error'),
    )

    expect(email.starred).toBe(false)
  })

  it('shows the cached first Done page when the Worker cannot be reached', async () => {
    const DONE_PAGE = { emails: [{ ...EMAIL_ROWS[0], id: 'done-1', is_archived: true }] }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ok(DONE_PAGE)),
    )
    await prepare(useInboxStore()).loadDonePage(0)
    await vi.waitFor(async () => expect(await db.getAll('cache')).toHaveLength(1))

    freshPinia()
    vi.stubGlobal('fetch', vi.fn(offline))
    const store = prepare(useInboxStore())
    await store.loadDonePage(0)

    expect(store.doneEmails.map((email) => email.id)).toEqual(['done-1'])
    expect(store.isDoneLoaded).toBe(true)
    expect(store.doneHasNext).toBe(false)
    expect(store.isDoneRefreshing).toBe(false)
    expect(notify).not.toHaveBeenCalled()
  })

  it('falls back to cached labels and inbox state', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) =>
        String(url).includes('/labels')
          ? ok({ labels: [{ id: 'l1', name: 'Home', kind: 'user' }] })
          : ok({ unreadCount: 3, userId: 'user-1', spamCount: 2 }),
      ),
    )
    const first = prepare(useInboxStore())
    await Promise.all([first.loadLabels(), first.loadInboxState()])
    await vi.waitFor(async () => expect(await db.getAll('cache')).toHaveLength(2))

    freshPinia()
    vi.stubGlobal('fetch', vi.fn(offline))
    const store = prepare(useInboxStore())
    await Promise.all([store.loadLabels(), store.loadInboxState()])

    expect(store.labels.map((label) => label.name)).toEqual(['Home'])
    expect(store.isLabelsLoaded).toBe(true)
    expect(store.unreadInboxCount).toBe(3)
    expect(store.spamCount).toBe(2)
    expect(store.isInboxStateLoaded).toBe(true)
    expect(notify).not.toHaveBeenCalled()
  })
})

describe('applyQueuedMessageChanges', () => {
  it('applies flags by id and drops archived rows from an inbox page only', () => {
    const rows = [
      { id: 'a', is_starred: false, is_unread: true },
      { id: 'b', is_starred: false, is_unread: true },
    ]
    const entries = [
      { payload: { id: 'a', is_starred: true } },
      { payload: { id: 'b', is_archived: true, is_unread: false } },
    ]

    expect(applyQueuedMessageChanges(rows, entries, { inboxPage: true })).toEqual([
      { id: 'a', is_starred: true, is_unread: true },
    ])
    expect(applyQueuedMessageChanges(rows, entries).map((row) => row.id)).toEqual(['a', 'b'])
    expect(applyQueuedMessageChanges(rows, [])).toBe(rows)
  })

  it('drops mail snoozed into the future from an inbox page, but not due mail', () => {
    const now = Date.parse('2026-10-13T12:00:00Z')
    const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c', scheduled_for: '2026-10-20T09:00:00Z' }]
    const entries = [
      { payload: { id: 'a', scheduled_for: '2026-10-14T09:00:00Z' } },
      { payload: { id: 'b', scheduled_for: '2026-10-13T09:00:00Z' } },
    ]

    expect(
      applyQueuedMessageChanges(rows, entries, { inboxPage: true, now }).map((row) => row.id),
    ).toEqual(['b', 'c'])
  })
})

const TASK = { id: 't1', projectId: 'p1', parentId: null, content: 'Ship it', completedAt: null }
const TASK_2 = { id: 't2', projectId: 'p1', parentId: null, content: 'Test it', completedAt: null }

describe('task items store offline', () => {
  it('merges other edits without completing the next occurrence after a conflict', async () => {
    const store = prepare(useTaskItemsStore())
    const current = { ...TASK, recurrence: 'every day', dueDate: '2026-10-14' }
    const payload = {
      id: 't1',
      completed: true,
      today: '2026-10-13',
      expectedDueDate: '2026-10-13',
      content: 'New name',
    }
    await enqueueOutbox({ kind: TASK_PATCH, key: 't1', payload })
    const request = vi
      .spyOn(store, 'request')
      .mockRejectedValueOnce(Object.assign(new Error('Changed'), { status: 409 }))
      .mockResolvedValueOnce({ item: current })
      .mockResolvedValueOnce({ item: { ...current, content: 'New name' } })
    expect(await flushOutbox()).toMatchObject({ replayed: 1, remaining: 0 })
    expect(
      request.mock.calls.map(([method, options]) => [method, options.body ?? options.params]),
    ).toEqual([
      ['PATCH', payload],
      ['GET', '?view=detail&id=t1'],
      ['PATCH', { id: 't1', content: 'New name' }],
    ])
    expect(notify).not.toHaveBeenCalled()
  })

  it('has what shows the tasks read them again when a replay is refused, not when unreachable', async () => {
    const store = prepare(useTaskItemsStore())
    const invalidate = vi.spyOn(store, 'invalidateHistory')
    await enqueueOutbox({ kind: TASK_PATCH, key: 't1', payload: { id: 't1', content: 'x' } })
    const request = vi.spyOn(store, 'request').mockImplementationOnce(offline)

    expect(await flushOutbox()).toMatchObject({ replayed: 0, remaining: 1 })
    expect(invalidate).not.toHaveBeenCalled()

    // Refused for something the edit names (the task itself is still there).
    request
      .mockRejectedValueOnce(Object.assign(new Error('Project not found'), { status: 404 }))
      .mockResolvedValueOnce({ item: TASK })
    expect(await flushOutbox()).toMatchObject({ replayed: 0, remaining: 1 })
    expect(invalidate).toHaveBeenCalledTimes(1)
  })

  it('has what shows the tasks read them again when a conflict settles without a write', async () => {
    const store = prepare(useTaskItemsStore())
    const invalidate = vi.spyOn(store, 'invalidateHistory')
    const payload = {
      id: 't1',
      completed: true,
      today: '2026-10-13',
      expectedDueDate: '2026-10-13',
    }
    await enqueueOutbox({ kind: TASK_PATCH, key: 't1', payload })
    vi.spyOn(store, 'request')
      .mockRejectedValueOnce(Object.assign(new Error('Changed'), { status: 409 }))
      .mockResolvedValueOnce({ item: { ...TASK, recurrence: 'every day', dueDate: '2026-10-14' } })

    expect(await flushOutbox()).toMatchObject({ replayed: 1, remaining: 0 })
    expect(invalidate).toHaveBeenCalledTimes(1)
    expect(await outboxPayloads()).toEqual([])
  })

  it('completes a repeating task the list does not hold as it would a listed one', async () => {
    const store = prepare(useTaskItemsStore())
    store.items = [{ ...TASK }]
    vi.stubGlobal('fetch', vi.fn(offline))
    const onQueued = vi.fn()

    const result = await store.setCompleted('t9', true, {
      row: { id: 't9', recurrence: 'every week', dueDate: '2026-10-13' },
      onQueued,
    })

    expect(result).toMatchObject({ id: 't9' })
    expect(result.completedAt).toBeUndefined()
    expect(onQueued).toHaveBeenCalledTimes(1)
    expect(await outboxPayloads()).toEqual([
      { id: 't9', completed: true, today: localToday(), expectedDueDate: '2026-10-13' },
    ])
    expect(store.items).toEqual([TASK])
  })

  it('leaves the list and its selection alone when an edit to a task it does not hold is kept', async () => {
    const store = prepare(useTaskItemsStore())
    const sub = { ...TASK_2, id: 's1', parentId: 't1' }
    store.items = [{ ...TASK }, { ...sub }]
    store.loadedProject = 'p1'
    store.selectedIds = ['t1']
    vi.stubGlobal('fetch', vi.fn(offline))

    await store.patchItem('t9', { completedAt: 'now' }, { completed: true }, 'Failed.', {
      detached: true,
    })

    expect(await outboxPayloads()).toEqual([{ id: 't9', completed: true }])
    expect(store.items).toEqual([TASK, sub])
    expect(store.selectedIds).toEqual(['t1'])
    expect(notify).not.toHaveBeenCalled()
  })

  it('acknowledges an in-flight replay before a new task edit reads the queue', async () => {
    const store = prepare(useTaskItemsStore())
    store.items = [{ ...TASK }]
    await enqueueOutbox({
      kind: TASK_PATCH,
      key: 't1',
      payload: { id: 't1', description: 'queued' },
    })
    let finish
    const request = vi
      .spyOn(store, 'request')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          }),
      )
      .mockResolvedValueOnce({ item: { ...TASK, content: 'new' } })
    const replay = flushOutbox()
    await vi.waitFor(() => expect(finish).toBeDefined())
    const edit = store.renameItem('t1', 'new')
    expect(request).toHaveBeenCalledTimes(1)
    finish({ item: { ...TASK, description: 'queued' } })
    await Promise.all([replay, edit])
    expect(request.mock.calls[1][1].body).toEqual({ id: 't1', content: 'new' })
    expect(await outboxPayloads()).toEqual([])
  })

  it('does not replay an older title over a successful live rename', async () => {
    const store = prepare(useTaskItemsStore())
    store.items = [{ ...TASK }]
    await enqueueOutbox({
      kind: TASK_PATCH,
      key: 't1',
      payload: { id: 't1', content: 'old', description: 'keep' },
    })
    const request = vi
      .spyOn(store, 'request')
      .mockResolvedValue({ item: { ...TASK, content: 'new' } })
    await store.renameItem('t1', 'new')
    await flushOutbox()
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0][1].body).toEqual({ id: 't1', content: 'new', description: 'keep' })
    expect(await outboxPayloads()).toEqual([])
  })

  it('does not file a failed request under a new account', async () => {
    const store = prepare(useTaskItemsStore())
    store.items = [{ ...TASK }]
    vi.spyOn(store, 'request').mockImplementationOnce(() => {
      setOfflineOwner('auth0|bob')
      return offline()
    })
    await store.renameItem('t1', 'private')
    expect(await outboxPayloads()).toEqual([])
  })

  it('shows the cached list with offline edits laid over it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ok({ items: [TASK, TASK_2] })),
    )
    const first = prepare(useTaskItemsStore())
    await first.loadItems('p1')
    await vi.waitFor(async () => expect(await db.getAll('cache')).toHaveLength(1))

    vi.stubGlobal('fetch', vi.fn(offline))
    await first.renameItem('t1', 'Ship it today')
    await first.setCompleted('t2', true)
    expect(first.items.map((item) => item.content)).toEqual(['Ship it today'])
    expect(await outboxPayloads()).toEqual([
      { id: 't1', content: 'Ship it today' },
      { id: 't2', completed: true },
    ])
    expect(notify).not.toHaveBeenCalled()

    freshPinia()
    const store = prepare(useTaskItemsStore())
    await store.loadItems('p1')

    expect(store.items.map((item) => item.content)).toEqual(['Ship it today'])
    expect(store.loadedProject).toBe('p1')
    expect(store.isLoading).toBe(false)

    const fetchMock = vi.fn(async (url, options) => ok({ item: JSON.parse(options.body) }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await flushOutbox()).toEqual({ replayed: 2, dropped: 0, remaining: 0 })
    expect(fetchMock.mock.calls.map(([, options]) => JSON.parse(options.body))).toEqual([
      { id: 't1', content: 'Ship it today' },
      { id: 't2', completed: true },
    ])
  })

  it('rolls an edit back and says so when the queue cannot be written', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ok({ items: [{ ...TASK, content: 'Draft it' }] })),
    )
    const store = prepare(useTaskItemsStore())
    await store.loadItems('p1')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    setOfflineDb(createOfflineDb({ indexedDB: null }))

    vi.stubGlobal('fetch', vi.fn(offline))
    expect(await store.renameItem('t1', 'Nope')).toBeNull()

    expect(store.items[0].content).toBe('Draft it')
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('Failed to'), 'error')
  })

  it("does not reuse yesterday's Today list", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ok({ items: [TASK] })),
    )
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const first = prepare(useTaskItemsStore())
    await first.loadItems('today')
    await vi.waitFor(async () => expect(await db.getAll('cache')).toHaveLength(1))
    const [entry] = await db.getAll('cache')
    const [key] = (await db.getAll('cache')).length ? ['auth0|alice:tasks:today'] : []
    await db.put('cache', { ...entry, value: { ...entry.value, date: '2000-01-01' } }, key)

    freshPinia()
    vi.stubGlobal('fetch', vi.fn(offline))
    const store = prepare(useTaskItemsStore())
    await store.loadItems('today')

    expect(store.items).toEqual([])
    expect(notify).toHaveBeenCalledWith('Failed to load tasks.', 'error')
  })
})

// A repeating task rescheduled and ticked off while the tasks Worker was
// unreachable. The Worker refuses a new date (or repeat) and a completion in
// one request, so the two must reach it one after the other, in the order
// they were made.
describe('a repeating task ticked next to a schedule change', () => {
  const OLD_DATE = '2030-01-05'
  const NEW_DATE = '2030-01-10'
  const REPEATING = { ...TASK, recurrence: 'every day', dueDate: OLD_DATE }
  const tick = (expectedDueDate) => ({
    id: 't1',
    completed: true,
    today: localToday(),
    expectedDueDate,
  })

  // The tasks Worker's PATCH and detail read for one list of rows, with the
  // rules updateTaskItemUnlocked applies to a repeating task's completion.
  function tasksWorker(rows) {
    const respond = (status, payload) => ({ ok: status < 400, status, json: async () => payload })
    const requests = []
    const handle = async (url, options = {}) => {
      const method = options.method ?? 'GET'
      const body = options.body ? JSON.parse(options.body) : undefined
      requests.push(body ? [method, body] : [method, url.slice(url.indexOf('?'))])
      const query = new URLSearchParams(url.split('?')[1] ?? '')
      if (method === 'GET' && query.get('view') === 'detail') {
        const item = rows.find((row) => row.id === query.get('id'))
        return item
          ? respond(200, { item: { ...item } })
          : respond(404, { error: 'Task not found' })
      }
      if (method === 'GET') return respond(200, { items: rows.map((row) => ({ ...row })) })
      const item = rows.find((row) => row.id === body.id)
      if (!item) return respond(404, { error: 'Task not found' })
      const schedules = 'dueDate' in body || 'recurrence' in body
      const recurrence = 'recurrence' in body ? body.recurrence || null : item.recurrence
      const advances = body.completed === true && recurrence && !item.completedAt
      if (advances && schedules) {
        return respond(400, { error: 'Save schedule changes before completing the task' })
      }
      if (body.completed === true && 'expectedDueDate' in body) {
        if (!recurrence || body.expectedDueDate !== item.dueDate) {
          return respond(409, { error: 'This occurrence has already changed. Reload the tasks.' })
        }
      }
      const { completed, today, expectedDueDate: _expected, id: _id, ...fields } = body
      Object.assign(item, fields)
      // A new repeat starts on its first day on or after the task's date.
      if (recurrence && 'recurrence' in body)
        item.dueDate = taskOccurrence(recurrence, item.dueDate)
      if (advances) item.dueDate = taskOccurrence(recurrence, item.dueDate, today)
      else if (completed !== undefined) item.completedAt = completed ? SENT_AT : null
      return respond(200, { item: { ...item } })
    }
    vi.stubGlobal('fetch', vi.fn(handle))
    return requests
  }

  it('sends a tick made offline after a reschedule once the new date is saved', async () => {
    const server = [{ ...REPEATING }]
    tasksWorker(server)
    const first = prepare(useTaskItemsStore())
    await first.loadItems('p1')
    await vi.waitFor(async () => expect(await db.getAll('cache')).toHaveLength(1))

    vi.stubGlobal('fetch', vi.fn(offline))
    expect(await first.setDueDate('t1', NEW_DATE)).toBeTruthy()
    expect(await first.setCompleted('t1', true)).toBeTruthy()
    expect(notify).not.toHaveBeenCalled()
    // The tick names the occurrence the new date gives, and waits behind it.
    expect(await outboxPayloads()).toEqual([{ id: 't1', dueDate: NEW_DATE }, tick(NEW_DATE)])

    // A reload before the Worker is back keeps both, in order, and shows
    // the task on its new date, still open.
    freshPinia()
    const store = prepare(useTaskItemsStore())
    await store.loadItems('p1')
    expect(store.items).toEqual([expect.objectContaining({ dueDate: NEW_DATE, completedAt: null })])

    const requests = tasksWorker(server)
    expect(await flushOutbox()).toMatchObject({ replayed: 2, remaining: 0 })

    expect(requests.filter(([method]) => method === 'PATCH')).toEqual([
      ['PATCH', { id: 't1', dueDate: NEW_DATE }],
      ['PATCH', tick(NEW_DATE)],
    ])
    expect(await outboxPayloads()).toEqual([])
    // Exactly one occurrence on, counted from the new date.
    expect(server[0]).toMatchObject({ dueDate: '2030-01-11', completedAt: null })
    expect(store.items[0]).toMatchObject({ dueDate: '2030-01-11', completedAt: null })
    expect(notify).not.toHaveBeenCalled()
  })

  it('sends a reschedule made offline after a tick once the tick is saved', async () => {
    const server = [{ ...REPEATING }]
    const store = prepare(useTaskItemsStore())
    store.items = [{ ...REPEATING }]
    vi.stubGlobal('fetch', vi.fn(offline))

    await store.setCompleted('t1', true)
    await store.setDueDate('t1', NEW_DATE)
    expect(await outboxPayloads()).toEqual([tick(OLD_DATE), { id: 't1', dueDate: NEW_DATE }])

    const requests = tasksWorker(server)
    expect(await flushOutbox()).toMatchObject({ replayed: 2, remaining: 0 })
    expect(requests).toEqual([
      ['PATCH', tick(OLD_DATE)],
      ['PATCH', { id: 't1', dueDate: NEW_DATE }],
    ])
    expect(server[0]).toMatchObject({ dueDate: NEW_DATE, completedAt: null })
    expect(notify).not.toHaveBeenCalled()
  })

  it('sends a queued reschedule before a tick made online, naming the new occurrence', async () => {
    const server = [{ ...REPEATING }]
    const store = prepare(useTaskItemsStore())
    store.items = [{ ...REPEATING }]
    vi.stubGlobal('fetch', vi.fn(offline))
    await store.setDueDate('t1', NEW_DATE)

    const requests = tasksWorker(server)
    expect(await store.setCompleted('t1', true)).toMatchObject({ dueDate: '2030-01-11' })

    expect(requests).toEqual([
      ['PATCH', { id: 't1', dueDate: NEW_DATE }],
      ['PATCH', tick(NEW_DATE)],
    ])
    expect(await outboxPayloads()).toEqual([])
    expect(server[0]).toMatchObject({ dueDate: '2030-01-11', completedAt: null })
    expect(notify).not.toHaveBeenCalled()
  })

  it('waits for a reschedule still on its way before naming the occurrence a tick completes', async () => {
    const server = [{ ...REPEATING }]
    const requests = tasksWorker(server)
    const store = prepare(useTaskItemsStore())
    store.items = [{ ...REPEATING }]

    const rescheduled = store.setDueDate('t1', NEW_DATE)
    const ticked = store.setCompleted('t1', true)
    await Promise.all([rescheduled, ticked])

    expect(requests).toEqual([
      ['PATCH', { id: 't1', dueDate: NEW_DATE }],
      ['PATCH', tick(NEW_DATE)],
    ])
    expect(server[0]).toMatchObject({ dueDate: '2030-01-11' })
    expect(notify).not.toHaveBeenCalled()
  })

  it('lets both go when the task was deleted elsewhere, and has the tasks read again', async () => {
    const store = prepare(useTaskItemsStore())
    const invalidate = vi.spyOn(store, 'invalidateHistory')
    store.items = [{ ...REPEATING }]
    vi.stubGlobal('fetch', vi.fn(offline))
    await store.setDueDate('t1', NEW_DATE)
    await store.setCompleted('t1', true)
    expect(await outboxPayloads()).toHaveLength(2)

    const requests = tasksWorker([])
    expect(await flushOutbox()).toMatchObject({ replayed: 2, remaining: 0 })

    expect(await outboxPayloads()).toEqual([])
    expect(requests.filter(([method]) => method === 'PATCH')).toEqual([
      ['PATCH', { id: 't1', dueDate: NEW_DATE }],
      ['PATCH', tick(NEW_DATE)],
    ])
    expect(invalidate).toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
  })

  it('never sends the tick while the reschedule before it is refused', async () => {
    const server = [{ ...REPEATING }]
    const store = prepare(useTaskItemsStore())
    store.items = [{ ...REPEATING }]
    vi.stubGlobal('fetch', vi.fn(offline))
    await store.setDueDate('t1', NEW_DATE)
    await store.setCompleted('t1', true)

    const requests = tasksWorker(server)
    fetch.mockImplementationOnce(async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: 'dueDate must be a YYYY-MM-DD date' }),
    }))
    expect(await flushOutbox()).toMatchObject({ replayed: 0, remaining: 2 })
    expect(requests).toEqual([])
    expect(server[0]).toMatchObject({ dueDate: OLD_DATE, completedAt: null })
    expect((await db.getAll(OUTBOX_STORE)).map((entry) => entry.failure ?? null)).toEqual([
      'blocked',
      null,
    ])
  })

  // Due on a Wednesday, weekly; changed offline to repeat on Mondays. The
  // Worker moves it to the first Monday on or after its date.
  const WEEKLY = { ...TASK, recurrence: 'every week', dueDate: '2030-01-09' }
  const MONDAY = '2030-01-14'
  const newRepeat = () => ({ id: 't1', recurrence: 'every monday', today: localToday() })

  it('names the date the Worker gives a new repeat when ticked once back online', async () => {
    const server = [{ ...WEEKLY }]
    const store = prepare(useTaskItemsStore())
    store.items = [{ ...WEEKLY }]
    vi.stubGlobal('fetch', vi.fn(offline))
    await store.setRecurrence('t1', 'every monday')

    const requests = tasksWorker(server)
    expect(await store.setCompleted('t1', true)).toMatchObject({ dueDate: '2030-01-21' })

    expect(requests).toEqual([
      ['PATCH', newRepeat()],
      ['PATCH', tick(MONDAY)],
    ])
    expect(await outboxPayloads()).toEqual([])
    expect(server[0]).toMatchObject({ recurrence: 'every monday', dueDate: '2030-01-21' })
    expect(notify).not.toHaveBeenCalled()
  })

  it('keeps a tick that lost the network after the new repeat was saved, naming its date', async () => {
    const server = [{ ...WEEKLY }]
    const store = prepare(useTaskItemsStore())
    store.items = [{ ...WEEKLY }]
    vi.stubGlobal('fetch', vi.fn(offline))
    await store.setRecurrence('t1', 'every monday')

    const requests = tasksWorker(server)
    // The repeat lands; the connection drops before the tick goes.
    const worker = fetch.getMockImplementation()
    fetch.mockImplementationOnce(worker).mockImplementationOnce(offline)
    expect(await store.setCompleted('t1', true)).toBeTruthy()
    expect(server[0]).toMatchObject({ dueDate: MONDAY })
    expect(await outboxPayloads()).toEqual([tick(MONDAY)])
    expect(notify).not.toHaveBeenCalled()

    expect(await flushOutbox()).toMatchObject({ remaining: 0 })
    expect(requests.at(-1)).toEqual(['PATCH', tick(MONDAY)])
    expect(server[0]).toMatchObject({ dueDate: '2030-01-21', completedAt: null })
    expect(await outboxPayloads()).toEqual([])
  })

  it('splits an entry queued before, which held a new date and the tick after it', async () => {
    const server = [{ ...REPEATING }]
    await enqueueOutbox({
      kind: TASK_PATCH,
      key: 't1',
      payload: { id: 't1', dueDate: NEW_DATE, ...tick(NEW_DATE) },
    })
    prepare(useTaskItemsStore())
    const requests = tasksWorker(server)

    expect(await flushOutbox()).toMatchObject({ remaining: 0 })

    expect(requests).toEqual([
      ['PATCH', { id: 't1', dueDate: NEW_DATE, today: localToday() }],
      ['PATCH', tick(NEW_DATE)],
    ])
    expect(server[0]).toMatchObject({ dueDate: '2030-01-11', completedAt: null })
    expect(await outboxPayloads()).toEqual([])
  })

  it('splits such an entry before a new edit to the task is sent or kept', async () => {
    const server = [{ ...REPEATING }]
    await enqueueOutbox({
      kind: TASK_PATCH,
      key: 't1',
      payload: { id: 't1', dueDate: NEW_DATE, ...tick(OLD_DATE) },
    })
    const store = prepare(useTaskItemsStore())
    store.items = [{ ...REPEATING, dueDate: NEW_DATE }]
    const requests = tasksWorker(server)

    expect(await store.renameItem('t1', 'Water the garden')).toBeTruthy()

    // Ticked on its old date, then rescheduled: the tick goes first.
    expect(requests).toEqual([
      ['PATCH', tick(OLD_DATE)],
      ['PATCH', { id: 't1', dueDate: NEW_DATE, today: localToday(), content: 'Water the garden' }],
    ])
    expect(server[0]).toMatchObject({ dueDate: NEW_DATE, content: 'Water the garden' })
    expect(await outboxPayloads()).toEqual([])
    expect(notify).not.toHaveBeenCalled()
  })

  it('keeps such an entry when its split cannot be written', async () => {
    const server = [{ ...REPEATING }]
    const stuck = { id: 't1', dueDate: NEW_DATE, ...tick(NEW_DATE) }
    await enqueueOutbox({ kind: TASK_PATCH, key: 't1', payload: stuck })
    prepare(useTaskItemsStore())
    const requests = tasksWorker(server)
    // The write fails: storage is full, or the browser dropped the database.
    vi.spyOn(db, 'updateOutbox').mockResolvedValue(null)

    expect(await flushOutbox()).toMatchObject({ replayed: 0, remaining: 1 })

    expect(requests).toEqual([])
    expect(await outboxPayloads()).toEqual([stuck])
  })

  it('splits such an entry when a tick already waits behind it', async () => {
    // A tab on this code queued the new date and then the tick, apart. A tab
    // still on the old code then ticked too, and joined its tick to the first.
    const server = [{ ...REPEATING }]
    await enqueueOutbox({ kind: TASK_PATCH, key: 't1', payload: { id: 't1', dueDate: NEW_DATE } })
    const [first] = await db.getAll(OUTBOX_STORE)
    await enqueueOutbox({
      kind: TASK_PATCH,
      key: `t1~${first.seq}`,
      group: 't1',
      payload: tick(NEW_DATE),
    })
    await enqueueOutbox({ kind: TASK_PATCH, key: 't1', payload: tick(NEW_DATE) })
    prepare(useTaskItemsStore())
    const requests = tasksWorker(server)

    expect(await flushOutbox()).toMatchObject({ remaining: 0 })

    // The second tick finds its occurrence done and is dropped: one day on.
    expect(requests.filter(([method]) => method === 'PATCH')).toEqual([
      ['PATCH', { id: 't1', dueDate: NEW_DATE, today: localToday() }],
      ['PATCH', tick(NEW_DATE)],
      ['PATCH', tick(NEW_DATE)],
    ])
    expect(server[0]).toMatchObject({ dueDate: '2030-01-11', completedAt: null })
    expect(await outboxPayloads()).toEqual([])
  })

  it('leaves an entry the Worker takes in one request whole', () => {
    expect(splitConflictingEdit({ id: 't1', dueDate: NEW_DATE, completed: true })).toBeNull()
    expect(splitConflictingEdit({ id: 't1', dueDate: null, recurrence: 'every day' })).toEqual([
      { id: 't1', dueDate: null },
      { id: 't1', recurrence: 'every day' },
    ])
  })

  it('keeps a tick offline behind a new repeat out of the queue, and says why', async () => {
    const store = prepare(useTaskItemsStore())
    store.items = [{ ...TASK, recurrence: null, dueDate: OLD_DATE }]
    vi.stubGlobal('fetch', vi.fn(offline))
    await store.setRecurrence('t1', 'every day')

    expect(await store.setCompleted('t1', true)).toBeNull()

    expect(await outboxPayloads()).toEqual([
      { id: 't1', recurrence: 'every day', today: localToday() },
    ])
    expect(store.items[0].completedAt).toBeNull()
    expect(notify).toHaveBeenCalledWith(
      'Save the new repeat schedule before completing the task.',
      'error',
    )
  })

  it('keeps clearing the date and a new repeat apart', async () => {
    const store = prepare(useTaskItemsStore())
    store.items = [{ ...TASK, recurrence: null, dueDate: OLD_DATE }]
    vi.stubGlobal('fetch', vi.fn(offline))
    await store.setDueDate('t1', null)
    await store.setRecurrence('t1', 'every day')

    expect(await outboxPayloads()).toEqual([
      { id: 't1', dueDate: null },
      { id: 't1', recurrence: 'every day', today: localToday() },
    ])
  })

  it('still sends a task that does not repeat its new date and completion together', async () => {
    const server = [{ ...TASK, recurrence: null, dueDate: OLD_DATE }]
    const store = prepare(useTaskItemsStore())
    store.items = [{ ...server[0] }]
    vi.stubGlobal('fetch', vi.fn(offline))
    await store.setDueDate('t1', NEW_DATE)
    await store.setCompleted('t1', true)
    expect(await outboxPayloads()).toEqual([{ id: 't1', dueDate: NEW_DATE, completed: true }])

    const requests = tasksWorker(server)
    expect(await flushOutbox()).toMatchObject({ replayed: 1, remaining: 0 })
    expect(requests).toEqual([['PATCH', { id: 't1', dueDate: NEW_DATE, completed: true }]])
    expect(server[0]).toMatchObject({ dueDate: NEW_DATE, completedAt: SENT_AT })
  })
})

describe('overlayQueuedTaskChanges', () => {
  it('lays the edits over each row and leaves every row where it was', () => {
    const entries = [
      { payload: { id: 't1', dueDate: '2026-10-20' } },
      { payload: { id: 't2', completed: true } },
    ]
    const rows = overlayQueuedTaskChanges(
      [
        { ...TASK, dueDate: '2026-10-13' },
        { ...TASK_2, dueDate: '2026-10-13' },
      ],
      entries,
    )
    expect(rows.map((row) => [row.id, row.dueDate, Boolean(row.completedAt)])).toEqual([
      ['t1', '2026-10-20', false],
      ['t2', '2026-10-13', true],
    ])
  })
})

describe('applyQueuedTaskChanges', () => {
  it('keeps a recurring task whose completion the server will answer by advancing it', () => {
    const recurring = { ...TASK, recurrence: 'every day', dueDate: '2026-10-13' }
    const entries = [
      {
        payload: { id: 't1', completed: true, today: '2026-10-13', expectedDueDate: '2026-10-13' },
      },
    ]

    const [row] = applyQueuedTaskChanges([recurring], entries, 'today')
    expect(row.id).toBe('t1')
    expect(row.completedAt).toBeNull()
  })

  it('drops a task moved out of the list being shown', () => {
    const entries = [{ payload: { id: 't1', projectId: 'p2' } }]

    expect(applyQueuedTaskChanges([TASK, TASK_2], entries, 'p1').map((item) => item.id)).toEqual([
      't2',
    ])
    expect(applyQueuedTaskChanges([TASK, TASK_2], entries, 'inbox').map((item) => item.id)).toEqual(
      ['t2'],
    )
    // Without a list to judge membership against, the edit is just applied.
    expect(applyQueuedTaskChanges([TASK], entries)[0].projectId).toBe('p2')
  })

  it('overlays known fields and removes tasks completed offline', () => {
    const items = [TASK, TASK_2, { ...TASK, id: 't3', parentId: 't1' }]
    const entries = [
      { payload: { id: 't1', content: 'Renamed', unknownField: 1 } },
      { payload: { id: 't2', completed: true } },
      { payload: { id: 't3', completed: true } },
    ]

    const result = applyQueuedTaskChanges(items, entries)
    expect(result.map((item) => item.id)).toEqual(['t1', 't3'])
    expect(result[0].content).toBe('Renamed')
    expect(result[0].unknownField).toBeUndefined()
    expect(result[1].completedAt).toEqual(expect.any(String))
  })
})

describe('projects store offline', () => {
  it('shows the cached projects when the Worker cannot be reached', async () => {
    const PROJECT = { id: 'p1', parentId: null, name: 'Work' }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ok({ projects: [PROJECT] })),
    )
    await prepare(useProjectsStore()).loadProjects()
    await vi.waitFor(async () => expect(await db.getAll('cache')).toHaveLength(1))

    freshPinia()
    vi.stubGlobal('fetch', vi.fn(offline))
    const store = prepare(useProjectsStore())

    expect(await store.loadProjects()).toBe(true)
    expect(store.projects).toEqual([PROJECT])
    expect(store.isLoaded).toBe(true)
    expect(notify).not.toHaveBeenCalled()
  })
})

const FOLDERS = [{ id: 'f-1', parent_id: null, title: 'Projects', emoji: '📁' }]
const DOC = {
  id: 'd-1',
  folder_id: 'f-1',
  title: 'Plan',
  emoji: '🔹',
  starred: false,
  tags: [],
  updated_at: 't0',
  blocks: [{ type: 'paragraph', data: { text: 'v1' } }],
}

function documentRoutes(overrides = {}) {
  return vi.fn(async (url, options = {}) => {
    const method = options.method || 'GET'
    const handler = overrides[method]
    if (handler) return handler(url, options.body ? JSON.parse(options.body) : undefined)
    if (method === 'GET' && String(url).includes('view=meta')) {
      return ok({ folders: FOLDERS, documents: [structuredClone(DOC)] })
    }
    if (method === 'GET') return ok({ document: structuredClone(DOC) })
    throw new Error(`Unexpected ${method} ${url}`)
  })
}

describe('documents store offline', () => {
  it('shows the cached workspace and the last opened document', async () => {
    vi.stubGlobal('fetch', documentRoutes())
    const first = prepare(useDocumentsStore())
    await first.loadWorkspace()
    await first.openDocument('d-1')
    await vi.waitFor(async () => expect(await db.getAll('cache')).toHaveLength(3))

    freshPinia()
    vi.stubGlobal('fetch', vi.fn(offline))
    const store = prepare(useDocumentsStore())

    expect(await store.loadWorkspace()).toBe(true)
    expect(store.folders).toEqual(FOLDERS)
    expect(store.documents.map((doc) => doc.id)).toEqual(['d-1'])
    await store.openDocument('d-1')
    expect(store.openDoc).toEqual(DOC)
    expect(store.isOpenDocLoading).toBe(false)
    expect(notify).not.toHaveBeenCalled()
  })

  it('keeps a late document failure out of the next account’s queue', async () => {
    const store = prepare(useDocumentsStore())
    vi.spyOn(store, 'request').mockImplementationOnce(() => {
      setOfflineOwner('auth0|bob')
      return offline()
    })
    store.scheduleContentSave('d-1', { title: 'Private document' })
    expect(await store.flushPendingSave()).toBe(false)
    expect(await outboxPayloads()).toEqual([])
  })

  it('queues an edit the Worker cannot be reached for and shows it on reopen', async () => {
    vi.stubGlobal('fetch', documentRoutes())
    const store = prepare(useDocumentsStore())
    await store.loadWorkspace()
    await store.openDocument('d-1')
    await vi.waitFor(async () => expect(await db.getAll('cache')).toHaveLength(3))

    vi.stubGlobal('fetch', vi.fn(offline))
    const blocks = [{ type: 'paragraph', data: { text: 'v2' } }]
    store.scheduleContentSave('d-1', { title: 'Plan v2' })
    store.scheduleContentSave('d-1', { blocks })
    expect(await store.flushPendingSave()).toBe(true)

    expect(store.saveState).toBe('offline')
    expect(store.saveConflict).toBe(false)
    expect(await outboxPayloads()).toEqual([
      { id: 'd-1', title: 'Plan v2', blocks, updatedAt: 't0' },
    ])

    freshPinia()
    vi.stubGlobal('fetch', vi.fn(offline))
    const reopened = prepare(useDocumentsStore())
    await reopened.openDocument('d-1')
    expect(reopened.openDoc.title).toBe('Plan v2')
    expect(reopened.openDoc.blocks).toEqual(blocks)

    const fetchMock = documentRoutes({
      PATCH: (url, body) => ok({ document: { ...DOC, ...body, updated_at: 't1' } }),
    })
    vi.stubGlobal('fetch', fetchMock)
    expect(await flushOutbox()).toEqual({ replayed: 1, dropped: 0, remaining: 0 })
    const patch = fetchMock.mock.calls.find(([, options]) => options?.method === 'PATCH')
    expect(JSON.parse(patch[1].body)).toEqual({
      id: 'd-1',
      title: 'Plan v2',
      blocks,
      updatedAt: 't0',
    })
  })

  it('queues properties and a colour changed offline, shows them on reopen and caches them', async () => {
    vi.stubGlobal('fetch', documentRoutes())
    const store = prepare(useDocumentsStore())
    await store.loadWorkspace()
    await store.openDocument('d-1')
    await vi.waitFor(async () => expect(await db.getAll('cache')).toHaveLength(3))

    vi.stubGlobal('fetch', vi.fn(offline))
    const properties = [{ id: 'p1', name: 'Owner', type: 'text', value: 'Sam' }]
    store.scheduleContentSave('d-1', { properties })
    store.scheduleContentSave('d-1', { color: '#1a73e8' })
    expect(await store.flushPendingSave()).toBe(true)
    expect(store.saveState).toBe('offline')
    expect(await outboxPayloads()).toEqual([
      { id: 'd-1', properties, color: '#1a73e8', updatedAt: 't0' },
    ])

    freshPinia()
    vi.stubGlobal('fetch', vi.fn(offline))
    const reopened = prepare(useDocumentsStore())
    await reopened.openDocument('d-1')
    expect(reopened.openDoc.properties).toEqual(properties)
    expect(reopened.openDoc.color).toBe('#1a73e8')

    // The Worker answers a save with the document's colour and properties.
    vi.stubGlobal(
      'fetch',
      documentRoutes({
        PATCH: (url, body) => {
          const { blocks: _blocks, ...row } = DOC
          return ok({ document: { ...row, ...body, updated_at: 't1' } })
        },
      }),
    )
    expect(await flushOutbox()).toEqual({ replayed: 1, dropped: 0, remaining: 0 })

    // Offline again with nothing queued: the cache alone has to hold them.
    freshPinia()
    vi.stubGlobal('fetch', vi.fn(offline))
    const later = prepare(useDocumentsStore())
    await later.openDocument('d-1')
    expect(later.openDoc.properties).toEqual(properties)
    expect(later.openDoc.color).toBe('#1a73e8')
    expect(later.openDoc.updated_at).toBe('t1')
  })

  it("shows a tag's new style offline after it was saved online", async () => {
    vi.stubGlobal(
      'fetch',
      documentRoutes({
        PATCH: (url, body) => ok({ tag: { name: body.name, icon: null, color: body.color } }),
      }),
    )
    const store = prepare(useDocumentsStore())
    await store.loadWorkspace()
    await store.setTagStyle('project', { color: '#1a73e8' })
    await vi.waitFor(async () =>
      expect(JSON.stringify(await db.getAll('cache'))).toContain('#1a73e8'),
    )

    freshPinia()
    vi.stubGlobal('fetch', vi.fn(offline))
    const reopened = prepare(useDocumentsStore())
    await reopened.loadWorkspace()
    expect(reopened.tagStyles).toEqual({ project: { icon: null, color: '#1a73e8' } })
  })

  it('queues an edit typed into the Properties panel offline, beside untouched properties', async () => {
    // Through the editor, as the app saves it: the panel hands back a list
    // built from the open document's own (reactive) properties, and the
    // outbox can only store plain data.
    const properties = [
      { id: 'p1', name: 'Owner', type: 'text', value: 'Sam' },
      { id: 'p2', name: 'People', type: 'list', value: ['Alex'] },
    ]
    vi.stubGlobal(
      'fetch',
      documentRoutes({
        GET: (url) =>
          String(url).includes('view=meta')
            ? ok({ folders: FOLDERS, documents: [structuredClone(DOC)] })
            : ok({ document: { ...structuredClone(DOC), properties } }),
      }),
    )
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    )
    const store = prepare(useDocumentsStore())
    await store.loadWorkspace()
    await store.openDocument('d-1')
    const wrapper = mount(DocumentEditor, {
      attachTo: document.body,
      props: {
        doc: store.openDoc,
        onSave: (patch) => store.scheduleContentSave(patch.id, patch),
      },
    })
    await vi.waitFor(() =>
      expect(wrapper.get('.document-blocks').attributes('aria-busy')).toBe('false'),
    )
    await vi.waitFor(() => expect(wrapper.find('[data-property-id="p1"]').exists()).toBe(true))

    vi.stubGlobal('fetch', vi.fn(offline))
    await wrapper.get('[data-property-id="p1"] .doc-prop-input').setValue('Alex')
    // A second edit is built from the list the first one handed back.
    await wrapper.get('[data-property-id="p2"] .doc-prop-name-input').setValue('Team')
    expect(await store.flushPendingSave()).toBe(true)

    expect(store.saveState).toBe('offline')
    expect(await outboxPayloads()).toEqual([
      {
        id: 'd-1',
        properties: [
          { id: 'p1', name: 'Owner', type: 'text', value: 'Alex' },
          { id: 'p2', name: 'Team', type: 'list', value: ['Alex'] },
        ],
        updatedAt: 't0',
      },
    ])
    wrapper.unmount()
  })

  it('updates the existing document when queued edits conflict with a newer version', async () => {
    const { blocks: _originalBlocks, ...row } = DOC
    vi.stubGlobal(
      'fetch',
      documentRoutes({
        GET: (url) =>
          String(url).includes('view=meta')
            ? ok({ folders: FOLDERS, documents: [row] })
            : ok({ document: structuredClone(DOC) }),
      }),
    )
    const store = prepare(useDocumentsStore())
    await store.loadWorkspace()
    await store.openDocument('d-1')
    vi.stubGlobal('fetch', vi.fn(offline))
    store.scheduleContentSave('d-1', { title: 'Plan v2' })
    expect(await store.flushPendingSave()).toBe(true)
    expect(await refreshOutboxPending()).toBe(1)

    // What the other browser left on the server meanwhile: a new body and
    // tags, and the document moved to another folder.
    const current = {
      ...DOC,
      folder_id: 'f-2',
      tags: ['moved'],
      updated_at: 't1',
      blocks: [{ type: 'paragraph', data: { text: 'edited elsewhere' } }],
    }
    const { blocks: _remoteBlocks, ...remoteRow } = current
    const fetchMock = documentRoutes({
      GET: () => ok({ document: current }),
      PATCH: (url, body) =>
        body.updatedAt === 't0'
          ? { ok: false, status: 409, json: async () => ({ error: 'Changed elsewhere' }) }
          : ok({ document: { ...remoteRow, title: body.title, updated_at: 't2' } }),
    })
    vi.stubGlobal('fetch', fetchMock)

    expect(await flushOutbox()).toEqual({ replayed: 1, dropped: 0, remaining: 0 })
    const requests = fetchMock.mock.calls.map(([, options]) => [
      options.method ?? 'GET',
      options.body && JSON.parse(options.body),
    ])
    expect(requests).toEqual([
      ['PATCH', { id: 'd-1', title: 'Plan v2', updatedAt: 't0' }],
      ['GET', undefined],
      ['PATCH', { id: 'd-1', title: 'Plan v2', updatedAt: 't1' }],
    ])
    const updated = { ...current, title: 'Plan v2', updated_at: 't2' }
    const { blocks: _blocks, ...metadata } = updated
    expect(store.documents).toEqual([metadata])
    expect(store.openDoc).toEqual(updated)
  })

  it.each(['metadata', 'content'])(
    'keeps the saved body and later star when %s arrives first',
    async (first) => {
      vi.stubGlobal('fetch', documentRoutes())
      const store = prepare(useDocumentsStore())
      await store.loadWorkspace()
      await store.openDocument(DOC.id)
      await vi.waitFor(async () => expect(await db.getAll('cache')).toHaveLength(3))
      const content = Promise.withResolvers()
      const metadata = Promise.withResolvers()
      vi.spyOn(store, 'request')
        .mockReturnValueOnce(content.promise)
        .mockReturnValueOnce(metadata.promise)
      const blocks = [{ type: 'paragraph', data: { text: 'Saved while online' } }]
      store.scheduleContentSave(DOC.id, { blocks })
      const saved = store.flushPendingSave()
      const starred = store.toggleStar(DOC.id)
      const confirmContent = () =>
        content.resolve({
          document: { id: DOC.id, updated_at: 't1', starred: false },
          previousUpdatedAt: 't0',
        })
      const confirmStar = () =>
        metadata.resolve({
          document: { id: DOC.id, updated_at: 't2', starred: true },
          previousUpdatedAt: 't1',
        })
      if (first === 'metadata') {
        confirmStar()
        await starred
        confirmContent()
      } else {
        confirmContent()
        await saved
        confirmStar()
      }
      await Promise.all([saved, starred])
      const expected = { blocks, updated_at: 't2', starred: true }
      expect(store.openDoc).toMatchObject(expected)

      freshPinia()
      vi.stubGlobal('fetch', vi.fn(offline))
      const reopened = prepare(useDocumentsStore())
      await reopened.openDocument(DOC.id)
      expect(reopened.openDoc).toMatchObject(expected)
    },
  )

  it.each([false, true])(
    'merges independent blocks after reload (online save first = %s)',
    async (savedOnline) => {
      const paragraph = (id, text) => ({ id, type: 'paragraph', data: { text } })
      const a = paragraph('a', 'First')
      const b = paragraph('b', 'Second')
      const c = paragraph('c', 'Added elsewhere')
      const local = paragraph('a', 'Local')
      const remote = paragraph('b', 'Remote')
      const doc = { ...DOC, blocks: [a, b] }
      vi.stubGlobal('fetch', documentRoutes({ GET: () => ok({ document: doc }) }))
      const store = prepare(useDocumentsStore())
      await store.openDocument(doc.id)
      await vi.waitFor(async () => expect(await db.getAll('cache')).toHaveLength(2))
      const baseline = savedOnline ? 't0.1' : 't0'
      if (savedOnline) {
        vi.stubGlobal(
          'fetch',
          documentRoutes({
            PATCH: () => ok({ document: { id: doc.id, updated_at: baseline } }),
          }),
        )
        store.scheduleContentSave(doc.id, { blocks: [a, paragraph('b', 'Saved online')] })
        await store.flushPendingSave()
      }
      expect(store.openDoc.updated_at).toBe(baseline)
      vi.stubGlobal('fetch', vi.fn(offline))
      for (const edit of [paragraph('a', 'Draft'), local]) {
        store.scheduleContentSave(doc.id, {
          blocks: [edit, savedOnline ? paragraph('b', 'Saved online') : b],
        })
        await store.flushPendingSave()
      }
      freshPinia()
      const reopened = prepare(useDocumentsStore())
      await reopened.openDocument(doc.id)
      const latest = { ...doc, blocks: [a, c, remote], updated_at: 't1' }
      const patch = vi.fn((url, body) => {
        if (body.updatedAt === baseline) return { ok: false, status: 409, json: async () => ({}) }
        // A star request can return after the merge commits but before its
        // response reaches the reloaded editor.
        if (savedOnline) Object.assign(reopened.openDoc, { starred: true, updated_at: 't3' })
        return ok({ document: { id: doc.id, updated_at: 't2', starred: false } })
      })
      vi.stubGlobal('fetch', documentRoutes({ GET: () => ok({ document: latest }), PATCH: patch }))
      expect(await flushOutbox()).toMatchObject({ replayed: 1, remaining: 0 })
      expect(patch.mock.calls[1][1]).toEqual({
        id: doc.id,
        blocks: [local, c, remote],
        updatedAt: 't1',
      })
      expect(reopened.openDoc.blocks).toEqual([local, c, remote])
      expect(reopened.openDoc.updated_at).toBe(savedOnline ? 't3' : 't2')
      expect(reopened.openDoc.starred).toBe(savedOnline)
      expect(reopened.editorRevision).toBe(1)
      expect(notify).not.toHaveBeenCalled()
    },
  )

  it('keeps another tab edited elsewhere when an offline edit to one tab is sent', async () => {
    const tab = (id, text) => ({
      id,
      parentId: null,
      title: id,
      blocks: [{ id: `${id}-1`, type: 'paragraph', data: { text } }],
    })
    const doc = { ...DOC, blocks: tab('a', 'A').blocks, tabs: [tab('a', 'A'), tab('b', 'B')] }
    vi.stubGlobal('fetch', documentRoutes({ GET: () => ok({ document: doc }) }))
    const store = prepare(useDocumentsStore())
    await store.openDocument(doc.id)
    await vi.waitFor(async () => expect(await db.getAll('cache')).toHaveLength(2))

    vi.stubGlobal('fetch', vi.fn(offline))
    for (const text of ['Draft', 'A local']) {
      const tabs = [tab('a', text), tab('b', 'B')]
      store.scheduleContentSave(doc.id, { blocks: tabs[0].blocks, tabs })
      await store.flushPendingSave()
    }

    const latest = { ...doc, tabs: [tab('a', 'A'), tab('b', 'B remote')], updated_at: 't1' }
    const patch = vi.fn((url, body) =>
      body.updatedAt === 't0'
        ? { ok: false, status: 409, json: async () => ({}) }
        : ok({ document: { id: doc.id, updated_at: 't2' } }),
    )
    vi.stubGlobal('fetch', documentRoutes({ GET: () => ok({ document: latest }), PATCH: patch }))
    expect(await flushOutbox()).toMatchObject({ replayed: 1, remaining: 0 })

    const merged = [tab('a', 'A local'), tab('b', 'B remote')]
    // The Worker works blocks out from the tabs, so the text goes up once.
    expect(patch.mock.calls.map(([, body]) => body)).toEqual([
      { id: doc.id, tabs: [tab('a', 'A local'), tab('b', 'B')], updatedAt: 't0' },
      { id: doc.id, tabs: merged, updatedAt: 't1' },
    ])
    expect(store.openDoc.blocks).toEqual(merged[0].blocks)
    // The editor must not hold, and later save back, the old second tab.
    expect(store.openDoc.tabs).toEqual(merged)
    expect(store.editorRevision).toBe(1)
    const cached = await readOfflineCache(`document:${doc.id}`)
    expect(cached.value.tabs).toEqual(merged)
  })

  it('sends the text of a document with tabs once, online and as a copy', async () => {
    const blocks = [{ id: 'a-1', type: 'paragraph', data: { text: 'A' } }]
    const tabs = [{ id: 'a', parentId: null, title: 'a', blocks }]
    const patch = vi.fn((url, body) => ok({ document: { id: body.id, updated_at: 't1' } }))
    vi.stubGlobal(
      'fetch',
      documentRoutes({
        GET: () => ok({ document: { ...DOC, blocks: [], tabs: [{ ...tabs[0], blocks: [] }] } }),
        PATCH: patch,
        POST: () => ok({ document: { id: 'copy', updated_at: 't1' } }),
      }),
    )
    const store = prepare(useDocumentsStore())
    await store.openDocument(DOC.id)
    store.scheduleContentSave(DOC.id, { blocks, tabs })
    await store.flushPendingSave()
    await store.saveConflictAsCopy()

    expect(patch.mock.calls.map(([, body]) => [body.id, body.tabs, 'blocks' in body])).toEqual([
      [DOC.id, tabs, false],
      ['copy', tabs, false],
    ])
    // The page and the offline copy still hold the blocks.
    expect(store.openDoc.blocks).toEqual(blocks)
    expect((await readOfflineCache(`document:${DOC.id}`)).value.blocks).toEqual(blocks)
  })

  it('shows the tabs saved elsewhere after a title written offline is sent', async () => {
    const tab = (text) => ({
      id: 'a',
      parentId: null,
      title: 'a',
      blocks: [{ id: '1', type: 'paragraph', data: { text } }],
    })
    const doc = { ...DOC, blocks: tab('Old').blocks, tabs: [tab('Old')] }
    vi.stubGlobal('fetch', documentRoutes({ GET: () => ok({ document: doc }) }))
    const store = prepare(useDocumentsStore())
    await store.openDocument(doc.id)
    vi.stubGlobal('fetch', vi.fn(offline))
    store.scheduleContentSave(doc.id, { title: 'Plan v2' })
    await store.flushPendingSave()

    const latest = { ...doc, blocks: tab('New').blocks, tabs: [tab('New')], updated_at: 't1' }
    const patch = (url, body) =>
      body.updatedAt === 't0'
        ? { ok: false, status: 409, json: async () => ({}) }
        : ok({ document: { id: doc.id, title: body.title, updated_at: 't2' } })
    vi.stubGlobal('fetch', documentRoutes({ GET: () => ok({ document: latest }), PATCH: patch }))
    expect(await flushOutbox()).toMatchObject({ replayed: 1, remaining: 0 })
    expect(store.openDoc.tabs).toEqual([tab('New')])
  })

  it('does not take a star for the body when the document is reopened offline', async () => {
    vi.stubGlobal(
      'fetch',
      documentRoutes({
        PATCH: () =>
          ok({
            document: { id: DOC.id, updated_at: 't2', starred: true },
            previousUpdatedAt: 't1',
          }),
      }),
    )
    const store = prepare(useDocumentsStore())
    await store.loadWorkspace()
    await store.openDocument(DOC.id)
    await vi.waitFor(async () => expect(await db.getAll('cache')).toHaveLength(3))
    await store.toggleStar(DOC.id)

    freshPinia()
    vi.stubGlobal('fetch', vi.fn(offline))
    const reopened = prepare(useDocumentsStore())
    await reopened.openDocument(DOC.id)
    expect(reopened.openDoc).toMatchObject({ starred: true, updated_at: 't0' })
    reopened.scheduleContentSave(DOC.id, { title: 'Offline' })
    await reopened.flushPendingSave()
    expect(await outboxPayloads()).toEqual([{ id: DOC.id, title: 'Offline', updatedAt: 't0' }])
  })

  it('keeps the edit pending with a save error when the queue cannot be written', async () => {
    vi.stubGlobal('fetch', documentRoutes())
    const store = prepare(useDocumentsStore())
    await store.loadWorkspace()
    await store.openDocument('d-1')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    setOfflineDb(createOfflineDb({ indexedDB: null }))

    vi.stubGlobal('fetch', vi.fn(offline))
    store.scheduleContentSave('d-1', { title: 'Plan v2' })
    expect(await store.flushPendingSave()).toBe(false)

    expect(store.saveState).toBe('error')
    expect(store.saveConflict).toBe(false)
    // Retry save still has the edit.
    const fetchMock = documentRoutes({
      PATCH: (url, body) => ok({ document: { ...DOC, ...body, updated_at: 't1' } }),
    })
    vi.stubGlobal('fetch', fetchMock)
    expect(await store.flushPendingSave()).toBe(true)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      id: 'd-1',
      title: 'Plan v2',
      updatedAt: 't0',
    })
  })
})
