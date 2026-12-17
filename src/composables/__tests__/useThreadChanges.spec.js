import { flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'

import { useInboxStore } from '../../stores/inbox'
import { useThreadChanges } from '../useThreadChanges'

// Differ only in the microseconds, which a Date would drop.
const FIRST = '2026-12-14T09:00:00.123456Z'
const SECOND = '2026-12-14T09:00:00.123999Z'
const THIRD = '2026-12-16T09:00:00.000000Z'

const message = (id, received_at, extra) => ({
  id,
  received_at,
  sent_at: received_at,
  is_sent: false,
  ...extra,
})

describe('useThreadChanges', () => {
  let store
  let scope
  let changes
  let onOpen
  let fetchMock

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    vi.spyOn(store, 'authHeaders').mockResolvedValue({})
    fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) })
    vi.stubGlobal('fetch', fetchMock)
    onOpen = vi.fn()
    scope = effectScope()
    changes = scope.run(() => useThreadChanges({ onOpen }))
  })
  afterEach(() => {
    scope.stop()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function load(id, thread, threadReadThrough) {
    store.messageBodies.set(id, { threadId: 'thread-1', thread, threadReadThrough })
  }
  async function open(id) {
    store.openEmailId = id
    await flushPromises()
  }
  const changedIds = () => changes.changedMessages.value.map(({ id }) => id)
  const marks = () => fetchMock.mock.calls.map(([, { body }]) => JSON.parse(body))

  it('finds nothing new on a first read, but records how far it went', async () => {
    load('a', [message('a', FIRST)])
    await open('a')
    expect(changedIds()).toEqual([])
    expect(marks()).toEqual([{ id: 'a', action: 'read_thread', read_through: FIRST }])
  })

  it('keeps the changes while the conversation is open, then counts them as read', async () => {
    const thread = [message('a', FIRST), message('b', SECOND)]
    load('a', thread, FIRST)
    load('b', thread, FIRST)
    await open('b')
    expect(changedIds()).toEqual(['b'])
    expect(onOpen).toHaveBeenLastCalledWith([thread[1]])

    await open(null)
    await open('a')
    expect(changedIds()).toEqual([])
    expect(marks()).toHaveLength(1)
  })

  it('adds a reply that lands while open without marking it read', async () => {
    const thread = [message('a', FIRST), message('b', SECOND)]
    load('b', thread, FIRST)
    await open('b')
    load('b', [...thread, message('c', THIRD)], SECOND)
    await flushPromises()
    expect(changedIds()).toEqual(['c', 'b'])
    expect(marks().map((mark) => mark.read_through)).toEqual([SECOND])
  })

  it('keeps the mark when a body requested earlier lands after it', async () => {
    const thread = [message('a', FIRST), message('b', SECOND)]
    load('b', thread, FIRST)
    await open('b')
    load('a', thread, FIRST)
    load('b', thread, FIRST)
    for (const id of ['a', null, 'b']) {
      await open(id)
      expect(changedIds()).toEqual([])
    }
    expect(marks()).toHaveLength(1)
  })

  it('does not go back when an earlier request finishes last', async () => {
    let finishFirst
    fetchMock.mockReturnValueOnce(new Promise((resolve) => (finishFirst = resolve)))
    load('a', [message('a', FIRST)])
    await open('a')
    const thread = [message('a', FIRST), message('b', SECOND)]
    load('b', thread)
    await open('b')
    finishFirst({ ok: true })
    await flushPromises()

    load('a', thread, FIRST)
    await open('a')
    expect(changedIds()).toEqual([])
    expect(marks()).toHaveLength(2)
  })

  it('forgets recorded marks, and one still being saved, when the account changes', async () => {
    const thread = [message('a', FIRST), message('b', SECOND)]
    load('b', thread, FIRST)
    await open('b')
    await open(null)
    store.composeGeneration += 1
    let finish
    fetchMock.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    await open('b')
    expect(changedIds()).toEqual(['b'])

    await open(null)
    store.composeGeneration += 1
    finish({ ok: true })
    await flushPromises()
    await open('b')
    expect(changedIds()).toEqual(['b'])
  })

  it('leaves out what the owner sent, but reads past it', async () => {
    load('a', [message('a', FIRST), message('mine', SECOND, { is_sent: true })], FIRST)
    await open('a')
    expect(changedIds()).toEqual([])
    expect(marks()).toMatchObject([{ read_through: SECOND }])
  })

  it('waits for the body, and resets the view for each conversation', async () => {
    await open('b')
    expect(onOpen).not.toHaveBeenCalled()
    load('b', [message('a', FIRST), message('b', SECOND)], FIRST)
    await flushPromises()
    expect(changedIds()).toEqual(['b'])
    changes.changesOnly.value = false
    await open('other')
    expect(changes.changesOnly.value).toBe(true)
    expect(changedIds()).toEqual([])
  })

  it('shows the same changes again when recording the read fails', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    fetchMock.mockResolvedValue({ ok: false, status: 500 })
    load('b', [message('a', FIRST), message('b', SECOND)], FIRST)
    await open('b')
    await open(null)
    await open('b')
    expect(changedIds()).toEqual(['b'])
    expect(logged).toHaveBeenCalled()
  })

  it('does nothing with an older Worker or mail held by sender screening', async () => {
    load('a', [{ id: 'a', sent_at: FIRST }])
    await open('a')
    store.traditionalEmails = [{ id: 'held', screeningStatus: 'held' }]
    load('held', [message('a', FIRST)])
    await open('held')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
