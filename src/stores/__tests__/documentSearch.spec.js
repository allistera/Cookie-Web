import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useDocumentsStore } from '../documents'
import { useDocumentSearchStore } from '../documentSearch'
import { useToastStore } from '../toasts'
import { TASKS_API_URL } from '../../lib/apiWorkers'
import { setOfflineOwner } from '../../lib/offlineCache'
import { DOCS, fail, ok, stubFetch } from './documentsFixtures'

let store
let search

beforeEach(() => {
  setActivePinia(createPinia())
  store = useDocumentsStore()
  vi.spyOn(store, 'authHeaders').mockResolvedValue({})
  vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})
  search = useDocumentSearchStore()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('document search', () => {
  it('searches documents into a separate array, leaving `documents` untouched', async () => {
    store.documents = structuredClone(DOCS)
    const results = [
      { id: 'd-2', folder_id: null, title: 'Scratch', starred: true, tags: ['home'] },
    ]
    const fetchMock = stubFetch({ GET: () => ok({ documents: results }) })

    await search.searchDocuments('scratch')

    expect(search.activeSearchQuery).toBe('scratch')
    expect(search.searchResults).toEqual(results)
    expect(store.documents).toHaveLength(2)
    expect(fetchMock.mock.calls[0][0]).toBe(`${TASKS_API_URL}/documents?q=scratch`)
  })

  it('appends mode=keyword for a non-semantic search', async () => {
    const fetchMock = stubFetch({ GET: () => ok({ documents: [] }) })

    await search.searchDocuments('scratch', { semantic: false })

    expect(fetchMock.mock.calls[0][0]).toBe(`${TASKS_API_URL}/documents?q=scratch&mode=keyword`)
  })

  it('ignores a stale search response superseded by a newer search', async () => {
    let resolveFirst
    const firstResponse = new Promise((resolve) => {
      resolveFirst = resolve
    })
    stubFetch({
      GET: (url) => (url.includes('first') ? firstResponse : ok({ documents: [{ id: 'd-2' }] })),
    })

    const firstSearch = search.searchDocuments('first')
    await search.searchDocuments('second')
    resolveFirst(ok({ documents: [{ id: 'd-stale' }] }))
    await firstSearch

    expect(search.activeSearchQuery).toBe('second')
    expect(search.searchResults).toEqual([{ id: 'd-2' }])
  })

  it('clearSearch resets search state without touching documents', async () => {
    store.documents = structuredClone(DOCS)
    stubFetch({ GET: () => ok({ documents: [{ id: 'd-2' }] }) })
    await search.searchDocuments('scratch')

    search.clearSearch()

    expect(search.activeSearchQuery).toBe('')
    expect(search.searchResults).toEqual([])
    expect(store.documents).toHaveLength(2)
  })

  it('surfaces a toast and leaves prior results in place when the search request fails', async () => {
    stubFetch({ GET: fail })

    await search.searchDocuments('scratch')

    expect(search.activeSearchQuery).toBe('')
    expect(search.searchResults).toEqual([])
    expect(useToastStore().notify).toHaveBeenCalledWith('Search failed. Please try again.', 'error')
  })
})

describe('document search across an account switch', () => {
  afterEach(() => setOfflineOwner(null))

  it('clears account A’s results and ignores a search that answers after B signed in', async () => {
    const answers = []
    stubFetch({ GET: () => new Promise((resolve) => answers.push(resolve)) })
    setOfflineOwner('user-a')
    const first = search.searchDocuments('scratch')
    await vi.waitFor(() => expect(answers).toHaveLength(1))
    answers[0](ok({ documents: [DOCS[1]] }))
    await first
    expect(search.searchResults).toEqual([DOCS[1]])

    const late = search.searchDocuments('plan')
    await vi.waitFor(() => expect(answers).toHaveLength(2))
    setOfflineOwner('user-b')
    expect(search.activeSearchQuery).toBe('')
    expect(search.searchResults).toEqual([])
    answers[1](ok({ documents: [DOCS[0]] }))
    await late

    expect(search.activeSearchQuery).toBe('')
    expect(search.searchResults).toEqual([])
  })
})
