import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TASKS_API_URL } from '../../lib/apiWorkers'
import { useTaskFiltersStore } from '../taskFilters'
import { useToastStore } from '../toasts'

const FILTER = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Urgent',
  match: 'all',
  rules: [{ field: 'priority', value: 1, negate: false }],
}

const QUERY_FILTER = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Urgent work',
  query: '(p1 | overdue) & ##Work',
}

const ok = (body) => ({ ok: true, status: 200, json: async () => body })
const failure = (status, body) => ({ ok: false, status, json: async () => body })

let store
let notify

beforeEach(() => {
  setActivePinia(createPinia())
  store = useTaskFiltersStore()
  vi.spyOn(store, 'authHeaders').mockResolvedValue({})
  notify = vi.spyOn(useToastStore(), 'notify').mockImplementation(() => 1)
  vi.spyOn(crypto, 'randomUUID').mockReturnValue('22222222-2222-4222-8222-222222222222')
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function stubFetch(handler) {
  vi.stubGlobal('fetch', vi.fn(handler))
}

// Every PUT the store sends, parsed.
function puts() {
  return fetch.mock.calls
    .filter(([, options]) => options?.method === 'PUT')
    .map(([, options]) => JSON.parse(options.body))
}

describe('task filters store', () => {
  it('loads the document once from the tasks Worker', async () => {
    stubFetch(async () => ok({ revision: 3, filters: [FILTER] }))

    expect(await store.loadFilters()).toBe(true)
    await store.loadFilters()

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0][0]).toBe(`${TASKS_API_URL}/task-filters`)
    expect(store.revision).toBe(3)
    expect(store.filters).toEqual([FILTER])
    expect(store.byId(FILTER.id)).toEqual(FILTER)
  })

  it('reads an empty list when the document has none yet', async () => {
    stubFetch(async () => ok({}))
    await store.loadFilters()
    expect(store.filters).toEqual([])
    expect(store.revision).toBe(0)
    expect(store.isLoaded).toBe(true)
  })

  it('tells the person when the load fails', async () => {
    stubFetch(async () => failure(500, { error: 'Request failed' }))
    expect(await store.loadFilters()).toBe(false)
    expect(store.isLoaded).toBe(false)
    expect(notify).toHaveBeenCalledWith('Request failed', 'error', null)
  })

  it('creates a filter by sending the whole list at the loaded revision', async () => {
    stubFetch(async (_url, options = {}) =>
      options.method === 'PUT'
        ? ok({ revision: 2, filters: JSON.parse(options.body).filters })
        : ok({ revision: 1, filters: [] }),
    )

    const created = await store.createFilter({
      name: '  Urgent ',
      match: 'any',
      rules: [{ field: 'priority', value: 1, negate: 'yes', extra: true }],
    })

    expect(created).toEqual({
      id: '22222222-2222-4222-8222-222222222222',
      name: 'Urgent',
      match: 'any',
      rules: [{ field: 'priority', value: 1, negate: false }],
    })
    expect(puts()).toEqual([{ revision: 1, filters: [created] }])
    expect(store.revision).toBe(2)
    expect(store.filters).toEqual([created])
  })

  it('updates one filter in place and renames through the same path', async () => {
    stubFetch(async (_url, options = {}) =>
      options.method === 'PUT'
        ? ok({ revision: 2, filters: JSON.parse(options.body).filters })
        : ok({ revision: 1, filters: [FILTER] }),
    )

    const renamed = await store.renameFilter(FILTER.id, 'Fires')

    expect(renamed).toEqual({ ...FILTER, name: 'Fires' })
    expect(puts()[0].filters).toEqual([{ ...FILTER, name: 'Fires' }])
    expect(store.filters[0].name).toBe('Fires')
  })

  it('stops an edit when the filter changed elsewhere, then lets a reviewed save through', async () => {
    const elsewhere = { ...FILTER, rules: [{ field: 'priority', value: 2, negate: false }] }
    let revision = 1
    stubFetch(async (_url, options = {}) =>
      options.method === 'PUT'
        ? ok({ revision: ++revision, filters: JSON.parse(options.body).filters })
        : ok({ revision: 1, filters: [elsewhere] }),
    )
    store.openEditor({ filter: FILTER })

    expect(await store.updateFilter(FILTER.id, { name: 'Fires' }, store.editor.base)).toBeNull()
    expect(store.error).toContain('changed in another session')
    expect(store.editor.base).toEqual({ name: 'Urgent', match: 'all', rules: elsewhere.rules })
    expect(puts()).toEqual([])

    const saved = await store.updateFilter(FILTER.id, { name: 'Fires' }, store.editor.base)
    expect(saved).toEqual({ ...elsewhere, name: 'Fires' })
  })

  it('refuses to update a filter that is gone', async () => {
    stubFetch(async () => ok({ revision: 1, filters: [] }))
    expect(await store.updateFilter(FILTER.id, { name: 'Fires' })).toBeNull()
    expect(store.error).toBe('This filter was deleted in another session.')
    expect(puts()).toEqual([])
  })

  it('deletes a filter and can put it back where it was', async () => {
    const other = { ...FILTER, id: '33333333-3333-4333-8333-333333333333', name: 'Other' }
    let revision = 1
    stubFetch(async (_url, options = {}) =>
      options.method === 'PUT'
        ? ok({ revision: ++revision, filters: JSON.parse(options.body).filters })
        : ok({ revision: 1, filters: [FILTER, other] }),
    )

    const removed = await store.deleteFilter(FILTER.id)
    expect(removed).toEqual({ filter: FILTER, index: 0 })
    expect(store.filters).toEqual([other])

    expect(await store.restoreFilter(removed.filter, removed.index)).toBe(true)
    expect(store.filters).toEqual([FILTER, other])
    expect(puts().at(-1)).toEqual({ revision: 2, filters: [FILTER, other] })
  })

  it('reloads the latest list and applies the change again after a conflict', async () => {
    const elsewhere = { ...FILTER, id: '33333333-3333-4333-8333-333333333333', name: 'Elsewhere' }
    let gets = 0
    stubFetch(async (_url, options = {}) => {
      if (options.method !== 'PUT') {
        gets++
        return ok(gets === 1 ? { revision: 1, filters: [] } : { revision: 5, filters: [elsewhere] })
      }
      const body = JSON.parse(options.body)
      return body.revision === 5
        ? ok({ revision: 6, filters: body.filters })
        : failure(409, { error: 'Saved filters changed in another session' })
    })

    const created = await store.createFilter(FILTER)

    expect(created).toMatchObject({ name: 'Urgent' })
    expect(puts().map((body) => body.revision)).toEqual([1, 5])
    expect(store.filters).toEqual([elsewhere, created])
    expect(store.revision).toBe(6)
    expect(store.error).toBe('')
  })

  it('keeps the server reason when a save is refused', async () => {
    stubFetch(async (_url, options = {}) =>
      options.method === 'PUT'
        ? failure(400, { error: 'Saved-filter names must be unique.' })
        : ok({ revision: 1, filters: [FILTER] }),
    )

    expect(await store.createFilter({ ...FILTER, id: undefined })).toBeNull()
    expect(store.error).toBe('Saved-filter names must be unique.')
    expect(store.filters).toEqual([FILTER])
  })

  it('saves a query filter with its query and no rules', async () => {
    stubFetch(async (_url, options = {}) =>
      options.method === 'PUT'
        ? ok({ revision: 1, filters: JSON.parse(options.body).filters })
        : ok({ revision: 0, filters: [] }),
    )
    store.openEditor()
    Object.assign(store.editor, { name: ' Urgent work ', query: ` ${QUERY_FILTER.query} ` })

    const created = await store.createFilter(store.editor)

    const saved = { ...QUERY_FILTER, id: '22222222-2222-4222-8222-222222222222' }
    expect(created).toEqual(saved)
    expect(puts()[0].filters).toEqual([saved])
  })

  it('turns a rule filter into a query, and back, without keeping the other form', async () => {
    let revision = 1
    stubFetch(async (_url, options = {}) =>
      options.method === 'PUT'
        ? ok({ revision: ++revision, filters: JSON.parse(options.body).filters })
        : ok({ revision: 1, filters: [FILTER] }),
    )
    store.openEditor({ filter: FILTER })
    Object.assign(store.editor, { kind: 'query', query: 'p1 & today' })

    const asQuery = { id: FILTER.id, name: 'Urgent', query: 'p1 & today' }
    expect(await store.updateFilter(FILTER.id, store.editor, store.editor.base)).toEqual(asQuery)
    expect(puts()[0].filters).toEqual([asQuery])

    // A rename keeps it the query it now is.
    expect(await store.renameFilter(FILTER.id, 'Fires')).toEqual({ ...asQuery, name: 'Fires' })

    store.openEditor({ filter: store.byId(FILTER.id) })
    store.editor.kind = 'rules'
    const asRules = {
      id: FILTER.id,
      name: 'Fires',
      match: 'all',
      rules: [{ field: 'due', value: 'today', negate: false }],
    }
    expect(await store.updateFilter(FILTER.id, store.editor, store.editor.base)).toEqual(asRules)
    expect(puts()[2].filters).toEqual([asRules])
  })

  it('opens the editor with a fresh draft or a copy of a filter', () => {
    stubFetch(async () => ok({ revision: 0, filters: [] }))

    // A new filter starts as a query, with one rule ready behind it.
    const blank = {
      name: '',
      match: 'all',
      rules: [{ field: 'due', value: 'today', negate: false }],
    }
    store.openEditor()
    expect(store.editor).toEqual({ mode: 'create', id: null, kind: 'query', query: '', ...blank })

    store.openEditor({ draft: { kind: 'rules' } })
    expect(store.editor).toEqual({ mode: 'create', id: null, kind: 'rules', query: '', ...blank })

    store.openEditor({ filter: FILTER })
    const { id, ...fields } = FILTER
    expect(store.editor).toEqual({
      mode: 'edit',
      id,
      base: fields,
      kind: 'rules',
      query: '',
      ...fields,
    })
    store.editor.rules[0].value = 2
    expect(FILTER.rules[0].value).toBe(1)

    store.openEditor({ filter: QUERY_FILTER })
    expect(store.editor).toEqual({
      mode: 'edit',
      id: QUERY_FILTER.id,
      base: { name: 'Urgent work', query: QUERY_FILTER.query },
      kind: 'query',
      ...blank,
      name: 'Urgent work',
      query: QUERY_FILTER.query,
    })

    store.closeEditor()
    expect(store.editor).toBeNull()
  })
})
