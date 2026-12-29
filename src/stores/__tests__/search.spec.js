import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useSearchStore, useOverlaySearchStore } from '../search'
import { SEARCH_API_URL } from '../../lib/apiWorkers'
import { setOfflineOwner } from '../../lib/offlineCache'
import { useToastStore } from '../toasts'

function stubFetch(routes) {
  const fetchMock = vi.fn(async (url, options = {}) => {
    const method = options.method || 'GET'
    const handler = routes[method]
    if (!handler) throw new Error(`Unexpected fetch: ${method} ${url}`)
    return handler(url)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const ok = (payload) => ({ ok: true, json: async () => payload })
const fail = (status) => ({ ok: false, status, json: async () => ({}) })

let store

beforeEach(() => {
  setActivePinia(createPinia())
  store = useSearchStore()
  vi.spyOn(store, 'authHeaders').mockResolvedValue({})
  vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('search store', () => {
  it('keeps a pending full search alive when typing and dismissing a new overlay search', async () => {
    const overlay = useOverlaySearchStore()
    vi.spyOn(overlay, 'authHeaders').mockResolvedValue({})
    let complete
    const fetchMock = stubFetch({
      GET: (url) =>
        new URL(url).searchParams.get('q') === 'underneath'
          ? new Promise((resolve) => {
              complete = resolve
            })
          : ok({ results: [{ type: 'task', id: 'preview' }] }),
    })
    const pending = store.search('underneath', { scope: 'mail', offset: 20 })
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    await overlay.search('new words')
    expect(overlay.results[0].id).toBe('preview')
    overlay.clear()
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(false)
    complete(ok({ results: [{ type: 'email', id: 'original' }] }))
    await pending
    expect(store.results[0].id).toBe('original')
    expect(store.offset).toBe(20)
    expect(overlay.results).toEqual([])
  })

  it('fetches combined results and stores paging metadata', async () => {
    const results = [
      { type: 'email', id: 'e-1', subject: 'Hello', from_address: 'a@b.com', sent_at: 't0' },
      { type: 'document', id: 'd-1', title: 'Plan', tags: ['work'], starred: false, updated_at: 1 },
    ]
    const fetchMock = stubFetch({
      GET: () => ok({ query: 'plan', results, estimatedTotalHits: 2, limit: 20, offset: 0 }),
    })

    await store.search('plan')

    expect(store.query).toBe('plan')
    expect(store.scope).toBe('all')
    expect(store.results).toEqual(results)
    expect(store.estimatedTotalHits).toBe(2)
    expect(store.error).toBeNull()
    expect(fetchMock.mock.calls[0][0]).toBe(
      `${SEARCH_API_URL}/search?q=plan&scope=all&limit=20&offset=0&timeZone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`,
    )
  })

  it('passes scope, mode, limit, and offset through to the request', async () => {
    const fetchMock = stubFetch({ GET: () => ok({ results: [] }) })

    await store.search('plan', { scope: 'documents', mode: 'keyword', limit: 10, offset: 10 })

    expect(fetchMock.mock.calls[0][0]).toBe(
      `${SEARCH_API_URL}/search?q=plan&scope=documents&limit=10&offset=10&mode=keyword`,
    )
  })

  it('uses verified continuation rather than estimates for saved mail keyword pages', async () => {
    const responses = [
      {
        query: 'invoice in:inbox',
        results: [{ type: 'email', id: 'first' }],
        estimatedTotalHits: 0,
        limit: 20,
        offset: 0,
        nextOffset: 37,
        scanLimitReached: false,
      },
      {
        query: 'invoice in:inbox',
        results: [{ type: 'email', id: 'second' }],
        estimatedTotalHits: 999,
        limit: 20,
        offset: 37,
        nextOffset: null,
        scanLimitReached: false,
      },
    ]
    const fetchMock = stubFetch({ GET: () => ok(responses.shift()) })

    await store.search('invoice in:inbox', {
      scope: 'mail',
      mode: 'keyword',
      offset: 0,
      verifiedPagination: true,
    })
    expect(store.hasMore).toBe(true)
    expect(store.nextOffset).toBe(37)
    expect(fetchMock.mock.calls[0][0]).toBe(
      `${SEARCH_API_URL}/search?q=invoice+in%3Ainbox&scope=mail&limit=20&offset=0&mode=keyword&pagination=verified`,
    )

    await store.search('invoice in:inbox', {
      scope: 'mail',
      mode: 'keyword',
      offset: 37,
      verifiedPagination: true,
    })
    expect(store.results).toEqual([{ type: 'email', id: 'second' }])
    expect(store.hasMore).toBe(false)
    expect(store.nextOffset).toBeNull()
  })

  it('retains an explicit cap warning even when verified results are empty', async () => {
    stubFetch({
      GET: () =>
        ok({
          results: [],
          estimatedTotalHits: 1,
          limit: 20,
          offset: 0,
          nextOffset: null,
          scanLimitReached: true,
        }),
    })
    await store.search('invoice', { scope: 'mail', mode: 'keyword', verifiedPagination: true })
    expect(store.hasMore).toBe(false)
    expect(store.scanLimitReached).toBe(true)
  })

  it('does not silently treat a missing verified continuation contract as the last page', async () => {
    stubFetch({ GET: () => ok({ results: [], estimatedTotalHits: 999, limit: 20, offset: 0 }) })
    await store.search('invoice', { scope: 'mail', mode: 'keyword', verifiedPagination: true })
    expect(store.error).toBe('failed')
    expect(store.hasMore).toBe(false)
  })

  it('ignores a stale response superseded by a newer search', async () => {
    let resolveFirst
    const firstResponse = new Promise((resolve) => {
      resolveFirst = resolve
    })
    stubFetch({
      GET: (url) =>
        url.includes('first') ? firstResponse : ok({ query: 'second', results: [{ id: 'r-2' }] }),
    })

    const firstSearch = store.search('first')
    await store.search('second')
    resolveFirst(ok({ query: 'first', results: [{ id: 'stale' }] }))
    await firstSearch

    expect(store.query).toBe('second')
    expect(store.results).toEqual([{ id: 'r-2' }])
  })

  it('sets a 503 error as "unavailable"', async () => {
    stubFetch({ GET: () => fail(503) })

    await store.search('plan')

    expect(store.error).toBe('unavailable')
    expect(store.results).toEqual([])
  })

  it('keeps the message of a query the Worker cannot read', async () => {
    stubFetch({
      GET: () => ({
        ok: false,
        status: 400,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: async () => ({
          error: 'OR needs a search term on both sides.',
          code: 'invalid_query',
        }),
      }),
    })

    await store.search('invoice OR')

    expect(store.error).toBe('query')
    expect(store.queryError).toBe('OR needs a search term on both sides.')
  })

  it('sets a 400 error as "invalid"', async () => {
    stubFetch({ GET: () => fail(400) })

    await store.search('a')

    expect(store.error).toBe('invalid')
  })

  it('sets any other failure as "failed"', async () => {
    stubFetch({ GET: () => fail(500) })

    await store.search('plan')

    expect(store.error).toBe('failed')
  })

  it('clear() resets state and invalidates any in-flight request', async () => {
    let resolvePending
    stubFetch({
      GET: () =>
        new Promise((resolve) => {
          resolvePending = resolve
        }),
    })

    const pending = store.search('plan')
    await Promise.resolve() // let search() reach its fetch() call before clearing
    store.clear()
    resolvePending(ok({ query: 'plan', results: [{ id: 'e-1' }] }))
    await pending

    expect(store.query).toBe('')
    expect(store.results).toEqual([])
    expect(store.estimatedTotalHits).toBe(0)
    expect(store.loading).toBe(false)
  })

  it('a blank query clears state without making a request', async () => {
    const fetchMock = stubFetch({ GET: () => ok({ results: [] }) })
    store.results = [{ id: 'e-1' }]

    await store.search('   ')

    expect(fetchMock).not.toHaveBeenCalled()
    expect(store.results).toEqual([])
  })
})

describe('search across an account switch', () => {
  afterEach(() => setOfflineOwner(null))

  it('drops account A’s results when B signs in, and when A signs out', () => {
    setOfflineOwner('user-a')
    store.$patch({ query: 'plan', results: [{ id: 'e-1' }], estimatedTotalHits: 1 })

    setOfflineOwner('user-b')

    expect(store.query).toBe('')
    expect(store.results).toEqual([])

    store.$patch({ query: 'plan', results: [{ id: 'e-2' }] })
    setOfflineOwner(null)

    expect(store.results).toEqual([])
  })
})
