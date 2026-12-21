import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useDocumentsStore } from '../documents'
import { useDocumentTemplatesStore } from '../documentTemplates'
import { useToastStore } from '../toasts'
import { TASKS_API_URL } from '../../lib/apiWorkers'
import { setOfflineOwner } from '../../lib/offlineCache'
import { fail, ok, stubFetch } from './documentsFixtures'

let store
let templates

beforeEach(() => {
  setActivePinia(createPinia())
  store = useDocumentsStore()
  vi.spyOn(store, 'authHeaders').mockResolvedValue({})
  vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})
  templates = useDocumentTemplatesStore()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('document templates and daily notes', () => {
  it('loads templates and creates a document from one', async () => {
    const fetchMock = stubFetch({
      GET: () => ok({ templates: [{ id: 't-1', title: 'Meeting notes', emoji: '📄' }] }),
      POST: (url, body) =>
        ok({
          document: {
            id: 'd-template',
            folder_id: body.folderId,
            title: 'Meeting notes',
            emoji: '📄',
            starred: false,
          },
        }),
    })

    await templates.loadTemplates()
    const doc = await store.createDocument({ folderId: 'f-1', templateId: 't-1' })

    expect(templates.templates[0].title).toBe('Meeting notes')
    expect(doc.title).toBe('Meeting notes')
    const createBody = JSON.parse(fetchMock.mock.calls[1][1].body)
    expect(createBody).toMatchObject({
      kind: 'document',
      folderId: 'f-1',
      templateId: 't-1',
    })
  })

  it('creates, updates, and deletes document templates', async () => {
    let saved = { id: 't-1', title: 'Meeting notes', emoji: '📄', blocks: [] }
    stubFetch({
      POST: (url, body) => {
        saved = { ...saved, title: body.title, blocks: body.blocks }
        return ok({ template: saved })
      },
      PATCH: (url, body) => {
        saved = { ...saved, title: body.title, blocks: body.blocks }
        return ok({ template: saved })
      },
      DELETE: () => ok({ ok: true }),
    })

    await templates.createTemplate({ title: 'Meeting notes', blocks: [] })
    expect(templates.templates[0].title).toBe('Meeting notes')

    await templates.updateTemplate('t-1', {
      title: 'Weekly notes',
      blocks: [{ type: 'header' }],
    })
    expect(templates.templates[0].title).toBe('Weekly notes')

    await templates.deleteTemplate('t-1')
    expect(templates.templates).toHaveLength(0)
  })

  it('returns null instead of throwing when the month folder cannot be created', async () => {
    store.isLoaded = true
    templates.dailyNoteSeedLoaded = true
    const now = new Date()
    store.folders = [
      { id: 'daily', parent_id: null, title: 'Daily' },
      { id: 'year', parent_id: 'daily', title: String(now.getFullYear()) },
    ]
    stubFetch({ POST: fail })

    await expect(templates.openTodayNote()).resolves.toBeNull()
  })

  it('opens today’s note, creating Daily/2026/Aug and a Tasks heading when none exist', async () => {
    vi.setSystemTime(new Date(2026, 7, 13))
    const fetchMock = stubFetch({
      GET: (url) =>
        url.includes('/tasks/daily-note-seed')
          ? ok({ blocks: [] })
          : ok({ folders: [], documents: [] }),
      POST: (url, body) =>
        body.kind === 'folder'
          ? ok({
              folder: {
                id: `f-${body.title}`,
                parent_id: body.parentId,
                title: body.title,
                emoji: '📁',
              },
            })
          : ok({
              document: {
                id: 'd-today',
                folder_id: body.folderId,
                title: body.title,
                emoji: '🔹',
                starred: false,
              },
            }),
      PATCH: (url, body) => ok({ document: { id: body.id, updated_at: 't1' } }),
    })

    const doc = await templates.openTodayNote()

    expect(doc.id).toBe('d-today')
    expect(doc.title).toBe('13-08-26')
    expect(store.folders).toContainEqual({
      id: 'f-Daily',
      parent_id: null,
      title: 'Daily',
      emoji: '📁',
    })
    expect(store.folders).toContainEqual({
      id: 'f-2026',
      parent_id: 'f-Daily',
      title: '2026',
      emoji: '📁',
    })
    expect(store.folders).toContainEqual({
      id: 'f-Aug',
      parent_id: 'f-2026',
      title: 'Aug',
      emoji: '📁',
    })

    // [0] loadWorkspace GET, [1] loadDailyNoteSeed GET, [2-4] Daily/2026/Aug
    // folder POSTs, [5] the document POST, [6] the seeding PATCH.
    const dailyCall = JSON.parse(fetchMock.mock.calls[2][1].body)
    expect(dailyCall).toMatchObject({ kind: 'folder', title: 'Daily', parentId: null })
    const yearCall = JSON.parse(fetchMock.mock.calls[3][1].body)
    expect(yearCall).toMatchObject({ kind: 'folder', title: '2026', parentId: 'f-Daily' })
    const monthCall = JSON.parse(fetchMock.mock.calls[4][1].body)
    expect(monthCall).toMatchObject({ kind: 'folder', title: 'Aug', parentId: 'f-2026' })
    const docCall = JSON.parse(fetchMock.mock.calls[5][1].body)
    expect(docCall).toMatchObject({ kind: 'document', folderId: 'f-Aug', title: '13-08-26' })
    const patchCall = JSON.parse(fetchMock.mock.calls[6][1].body)
    expect(patchCall).toEqual({
      id: 'd-today',
      blocks: [{ type: 'header', data: { text: 'Tasks', level: 2 } }],
    })
  })

  it('shares one run between concurrent opens so the note is created once', async () => {
    vi.setSystemTime(new Date(2026, 7, 13))
    const fetchMock = stubFetch({
      GET: (url) =>
        url.includes('/tasks/daily-note-seed')
          ? ok({ blocks: [] })
          : ok({ folders: [], documents: [] }),
      POST: (url, body) =>
        body.kind === 'folder'
          ? ok({ folder: { id: `f-${body.title}`, parent_id: body.parentId, title: body.title } })
          : ok({ document: { id: 'd-today', folder_id: body.folderId, title: body.title } }),
      PATCH: (url, body) => ok({ document: { id: body.id, updated_at: 't1' } }),
    })

    const [fromPalette, fromSidebar] = await Promise.all([
      templates.openTodayNote(),
      templates.openTodayNote(),
    ])

    expect(fromSidebar).toBe(fromPalette)
    const posts = fetchMock.mock.calls.filter(([, options]) => options?.method === 'POST')
    // Daily, 2026 and Aug folders plus the note itself — each exactly once.
    expect(posts).toHaveLength(4)
  })

  it('seeds a new daily note with the customized default instead of the built-in Tasks heading', async () => {
    vi.setSystemTime(new Date(2026, 7, 13))
    const customSeed = [{ type: 'paragraph', data: { text: 'Standup notes' } }]
    const fetchMock = stubFetch({
      GET: (url) =>
        url.includes('/tasks/daily-note-seed')
          ? ok({ blocks: customSeed })
          : ok({
              folders: [
                { id: 'f-daily', parent_id: null, title: 'Daily', emoji: '📁' },
                { id: 'f-year', parent_id: 'f-daily', title: '2026', emoji: '📁' },
                { id: 'f-month', parent_id: 'f-year', title: 'Aug', emoji: '📁' },
              ],
              documents: [],
            }),
      POST: (url, body) =>
        ok({ document: { id: 'd-today', folder_id: body.folderId, title: body.title } }),
      PATCH: (url, body) => ok({ document: { id: body.id, updated_at: 't1' } }),
    })

    await templates.openTodayNote()

    const patchCall = JSON.parse(fetchMock.mock.calls.at(-1)[1].body)
    expect(patchCall).toEqual({ id: 'd-today', blocks: customSeed })
  })

  it('reopens today’s existing note instead of creating a duplicate', async () => {
    vi.setSystemTime(new Date(2026, 7, 13))
    const fetchMock = stubFetch({
      GET: (url) =>
        url.includes('/tasks/daily-note-seed')
          ? ok({ blocks: [] })
          : ok({
              folders: [
                { id: 'f-daily', parent_id: null, title: 'Daily', emoji: '📁' },
                { id: 'f-year', parent_id: 'f-daily', title: '2026', emoji: '📁' },
                { id: 'f-month', parent_id: 'f-year', title: 'Aug', emoji: '📁' },
              ],
              documents: [
                { id: 'd-today', folder_id: 'f-month', title: '13-08-26', starred: false },
              ],
            }),
    })

    const doc = await templates.openTodayNote()

    expect(doc.id).toBe('d-today')
    // loadWorkspace + loadDailyNoteSeed only — no folder/document creation
    // or seeding PATCH since today's note already exists.
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('loadDailyNoteSeed fetches once and is memoized', async () => {
    const fetchMock = stubFetch({ GET: () => ok({ blocks: [{ type: 'paragraph', data: {} }] }) })

    await templates.loadDailyNoteSeed()
    await templates.loadDailyNoteSeed()

    expect(templates.dailyNoteSeed).toEqual([{ type: 'paragraph', data: {} }])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('saveDailyNoteSeed persists blocks and updates local state', async () => {
    const blocks = [{ type: 'paragraph', data: { text: 'Weekly review' } }]
    const fetchMock = stubFetch({ PUT: (url, body) => ok({ blocks: body.blocks }) })

    const result = await templates.saveDailyNoteSeed(blocks)

    expect(result).toBe(true)
    expect(templates.dailyNoteSeed).toEqual(blocks)
    expect(fetchMock.mock.calls[0][0]).toBe(`${TASKS_API_URL}/tasks/daily-note-seed`)
    expect(fetchMock.mock.calls[0][1].method).toBe('PUT')
  })

  it('saveDailyNoteSeed reports failure via a toast and returns false', async () => {
    stubFetch({ PUT: fail })

    const result = await templates.saveDailyNoteSeed([])

    expect(result).toBe(false)
    expect(useToastStore().notify).toHaveBeenCalledWith(
      'Failed to save the daily note default.',
      'error',
    )
  })
})

describe('today’s note refuses to build on a failed load', () => {
  const DAILY_FOLDERS = [
    { id: 'f-daily', parent_id: null, title: 'Daily' },
    { id: 'f-year', parent_id: 'f-daily', title: '2026' },
    { id: 'f-month', parent_id: 'f-year', title: 'Aug' },
  ]

  beforeEach(() => {
    vi.setSystemTime(new Date(2026, 7, 13))
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('creates nothing when the workspace fails to load', async () => {
    const notify = vi.spyOn(store, 'notify')
    const fetchMock = stubFetch({
      GET: (url) => (url.includes('/tasks/daily-note-seed') ? ok({ blocks: [] }) : fail()),
    })

    await expect(templates.openTodayNote()).resolves.toBeNull()

    expect(fetchMock.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false)
    expect(notify).toHaveBeenCalledWith('Failed to load documents.', 'error')
  })

  it('creates nothing when the daily note default fails to load', async () => {
    const notify = vi.spyOn(templates, 'notify')
    const fetchMock = stubFetch({
      GET: (url) =>
        url.includes('/tasks/daily-note-seed')
          ? fail()
          : ok({ folders: DAILY_FOLDERS, documents: [] }),
    })

    await expect(templates.openTodayNote()).resolves.toBeNull()

    expect(fetchMock.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false)
    expect(notify).toHaveBeenCalledWith('Failed to load the daily note default.', 'error')
  })

  it('creates no note when the month’s page fails to load', async () => {
    templates.dailyNoteSeedLoaded = true
    const create = vi.spyOn(store, 'createDocument')
    vi.spyOn(store, 'request').mockImplementation(async (_, { params }) => {
      const url = new URL(`https://fixture.invalid/${params}`)
      if (url.searchParams.get('view') === 'meta') {
        return { folders: DAILY_FOLDERS, tags: [], version: '1' }
      }
      if (url.searchParams.get('folder') === 'f-month') throw new Error('offline')
      return { documents: [], nextCursor: null }
    })

    await expect(templates.openTodayNote()).resolves.toBeNull()

    expect(create).not.toHaveBeenCalled()
  })

  it('does not create folders while the workspace is not loaded', async () => {
    const create = vi.spyOn(store, 'createFolder')

    await expect(store.findOrCreateFolder('Daily', null)).resolves.toBeNull()

    expect(create).not.toHaveBeenCalled()
  })

  it('shares one daily note default request between concurrent callers', async () => {
    const fetchMock = stubFetch({ GET: () => ok({ blocks: [{ type: 'paragraph', data: {} }] }) })

    const results = await Promise.all([
      templates.loadDailyNoteSeed(),
      templates.loadDailyNoteSeed(),
    ])

    expect(results).toEqual([true, true])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('templates and daily notes across an account switch', () => {
  const FOLDERS = [
    { id: 'f-daily', parent_id: null, title: 'Daily', emoji: '📁' },
    { id: 'f-year', parent_id: 'f-daily', title: '2026', emoji: '📁' },
    { id: 'f-month', parent_id: 'f-year', title: 'Aug', emoji: '📁' },
  ]

  afterEach(() => setOfflineOwner(null))

  it('seeds account B’s daily note with B’s default, not account A’s', async () => {
    vi.setSystemTime(new Date(2026, 7, 13))
    const seedA = [{ type: 'paragraph', data: { text: 'A’s standup' } }]
    let seed = seedA
    const fetchMock = stubFetch({
      GET: (url) =>
        url.includes('/tasks/daily-note-seed')
          ? ok({ blocks: seed })
          : ok({ folders: FOLDERS, documents: [] }),
      POST: (url, body) =>
        ok({ document: { id: 'd-today', folder_id: body.folderId, title: body.title } }),
      PATCH: (url, body) => ok({ document: { id: body.id, updated_at: 't1' } }),
    })
    setOfflineOwner('user-a')
    await templates.loadDailyNoteSeed()
    expect(templates.dailyNoteSeed).toEqual(seedA)

    setOfflineOwner('user-b')
    expect(templates.dailyNoteSeed).toEqual([])
    expect(templates.dailyNoteSeedLoaded).toBe(false)
    seed = []
    await templates.openTodayNote()

    const patchCall = JSON.parse(fetchMock.mock.calls.at(-1)[1].body)
    expect(patchCall).toEqual({
      id: 'd-today',
      blocks: [{ type: 'header', data: { text: 'Tasks', level: 2 } }],
    })
  })

  it('drops account A’s templates and keeps none that answer after B signed in', async () => {
    let answer
    stubFetch({
      GET: () => new Promise((resolve) => (answer = resolve)),
    })
    setOfflineOwner('user-a')
    templates.templates = [{ id: 't-a', title: 'A’s template' }]
    templates.templatesLoaded = true
    templates.newDocumentDialogOpen = true
    const loading = templates.loadTemplates({ force: true })
    await vi.waitFor(() => expect(answer).toBeTypeOf('function'))

    setOfflineOwner('user-b')
    expect(templates.templates).toEqual([])
    expect(templates.templatesLoaded).toBe(false)
    expect(templates.newDocumentDialogOpen).toBe(false)
    answer(ok({ templates: [{ id: 't-late', title: 'Late' }] }))
    await loading

    expect(templates.templates).toEqual([])
    expect(templates.templatesLoaded).toBe(false)
    expect(useToastStore().notify).not.toHaveBeenCalled()
  })

  it('does not keep a daily note default saved for A that answers after B signed in', async () => {
    let answer
    stubFetch({ PUT: () => new Promise((resolve) => (answer = resolve)) })
    setOfflineOwner('user-a')
    const saving = templates.saveDailyNoteSeed([{ type: 'paragraph', data: { text: 'A' } }])
    await vi.waitFor(() => expect(answer).toBeTypeOf('function'))

    setOfflineOwner('user-b')
    answer(ok({ blocks: [{ type: 'paragraph', data: { text: 'A' } }] }))

    await expect(saving).resolves.toBe(false)
    expect(templates.dailyNoteSeed).toEqual([])
    expect(templates.dailyNoteSeedLoaded).toBe(false)
  })

  it('lets account B load its own default while A’s load is still in flight', async () => {
    const answers = []
    stubFetch({ GET: () => new Promise((resolve) => answers.push(resolve)) })
    setOfflineOwner('user-a')
    const loadA = templates.loadDailyNoteSeed()
    await vi.waitFor(() => expect(answers).toHaveLength(1))

    setOfflineOwner('user-b')
    const loadB = templates.loadDailyNoteSeed()
    await vi.waitFor(() => expect(answers).toHaveLength(2))
    answers[0](ok({ blocks: [{ type: 'paragraph', data: { text: 'A' } }] }))
    answers[1](ok({ blocks: [] }))

    await expect(loadA).resolves.toBe(false)
    await expect(loadB).resolves.toBe(true)
    expect(templates.dailyNoteSeed).toEqual([])
    expect(templates.dailyNoteSeedLoaded).toBe(true)
  })
})
