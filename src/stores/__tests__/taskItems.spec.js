import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { localToday } from '../../lib/localDate'
import { SOMEDAY } from '../../features/tasks/taskSomeday'
import { useTaskItemsStore } from '../taskItems'
import { useProjectsStore } from '../projects'
import { useTaskFiltersStore } from '../taskFilters'
import { useTaskLabelsStore } from '../taskLabels'
import { useToastStore } from '../toasts'

const ITEM = { id: 't1', projectId: 'p1', parentId: null, content: 'Ship it', completedAt: null }

let store

beforeEach(() => {
  setActivePinia(createPinia())
  store = useTaskItemsStore()
  vi.spyOn(store, 'authHeaders').mockResolvedValue({})
  vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})
})

function stubFetch(handler) {
  vi.stubGlobal('fetch', vi.fn(handler))
}

describe('task items store', () => {
  it('loads a project once, and refetches when the project changes', async () => {
    stubFetch(async () => ({ ok: true, json: async () => ({ items: [ITEM] }) }))

    await store.loadItems('p1')
    await store.loadItems('p1')
    expect(fetch).toHaveBeenCalledTimes(1)

    await store.loadItems('inbox')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('sends the project and content when creating', async () => {
    // The in-view composer only exists while that project is on screen.
    store.loadedProject = 'p1'
    stubFetch(async () => ({ ok: true, json: async () => ({ item: ITEM }) }))

    await store.createItem({ content: 'Ship it', projectId: 'p1' })

    const [, options] = fetch.mock.calls[0]
    expect(JSON.parse(options.body)).toEqual({ content: 'Ship it', projectId: 'p1' })
    expect(store.items).toHaveLength(1)
  })

  it('does not post a second task when a timed-out create is retried', async () => {
    store.loadedProject = 'p1'
    const created = {
      ...ITEM,
      id: 't-created',
      createdAt: new Date().toISOString(),
    }
    let posts = 0
    let lists = 0
    stubFetch(async (_url, init) => {
      if (init?.method === 'POST') {
        posts += 1
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
      }
      lists += 1
      // The first lookup still misses the row the timed-out POST created.
      return { ok: true, json: async () => ({ items: lists > 1 ? [created] : [] }) }
    })

    expect(await store.createItem({ content: 'Ship it', projectId: 'p1' })).toBeNull()
    expect(posts).toBe(1)

    const retried = await store.createItem({ content: 'Ship it', projectId: 'p1' })
    expect(retried).toMatchObject({ id: 't-created' })
    expect(posts).toBe(1)
    expect(store.items.map((row) => row.id)).toEqual(['t-created'])
  })

  it('forwards parsed scheduling metadata when creating', async () => {
    stubFetch(async () => ({ ok: true, json: async () => ({ item: ITEM }) }))

    await store.createItem({
      content: 'Call plumber',
      projectId: 'p1',
      dueDate: '2026-09-11',
      dueTime: '15:00',
      durationMinutes: 90,
      timeZone: 'Europe/London',
      priority: 1,
      labels: ['home'],
    })

    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      content: 'Call plumber',
      projectId: 'p1',
      dueDate: '2026-09-11',
      dueTime: '15:00',
      durationMinutes: 90,
      timeZone: 'Europe/London',
      priority: 1,
      labels: ['home'],
    })
  })

  it('asks the interpretation endpoint using the browser time zone', async () => {
    const draft = { content: 'Call plumber', dueDate: '2026-09-11' }
    stubFetch(async () => ({ ok: true, json: async () => ({ draft }) }))

    await expect(store.interpretItem('Call plumber Friday')).resolves.toEqual(draft)

    const [requestUrl, options] = fetch.mock.calls[0]
    expect(requestUrl).toContain('/task-items/interpret')
    expect(JSON.parse(options.body)).toEqual({
      text: 'Call plumber Friday',
      timeZone: expect.any(String),
    })
  })

  // Completing hides the task from the list without deleting it.
  it('drops a completed task from the visible list', async () => {
    store.items = [{ ...ITEM }]
    stubFetch(async () => ({
      ok: true,
      json: async () => ({ item: { ...ITEM, completedAt: '2026-08-29T10:00:00Z' } }),
    }))

    await store.setCompleted('t1', true)

    expect(store.items).toEqual([])
  })

  describe('task dependencies', () => {
    const KEYS = {
      id: 't2',
      projectId: 'p1',
      parentId: null,
      content: 'Collect the keys',
      completedAt: null,
      blockedBy: [{ id: 't1', content: 'Ship it' }],
    }

    it('unblocks what waits on a task as soon as it is completed', async () => {
      store.items = [{ ...ITEM, isBlocking: true }, { ...KEYS }]
      stubFetch(async () => ({
        ok: true,
        json: async () => ({ item: { ...ITEM, completedAt: '2026-08-29T10:00:00Z' } }),
      }))

      await store.setCompleted('t1', true)

      expect(store.itemById('t2').blockedBy).toEqual([])
      expect(store.dependencyRevision).toBe(1)
      expect(useToastStore().notify).not.toHaveBeenCalled()
    })

    it('keeps a task blocked when completing its blocker fails', async () => {
      store.items = [{ ...ITEM }, { ...KEYS }]
      stubFetch(async () => ({ ok: false, status: 500, json: async () => ({}) }))

      await store.setCompleted('t1', true)

      expect(store.itemById('t2').blockedBy).toHaveLength(1)
    })

    it('completes a blocked task, saying that it was blocked', async () => {
      store.items = [{ ...ITEM }, { ...KEYS }]
      stubFetch(async () => ({
        ok: true,
        json: async () => ({ item: { ...KEYS, completedAt: '2026-08-29T10:00:00Z' } }),
      }))

      await store.setCompleted('t2', true)

      expect(store.items.map((row) => row.id)).toEqual(['t1'])
      expect(useToastStore().notify).toHaveBeenCalledWith(
        'Completed. It was blocked by “Ship it”.',
        'info',
      )
    })

    it('blocks the waiting tasks again when their blocker is reopened', async () => {
      store.items = [
        { ...ITEM, completedAt: '2026-08-29T10:00:00Z', detailOnly: true },
        { ...KEYS, blockedBy: [] },
      ]
      stubFetch(async (url) => ({
        ok: true,
        json: async () =>
          String(url).includes('/task-dependencies')
            ? { blockedBy: [], blocking: [{ id: 't2', content: 'Collect the keys' }] }
            : { item: { ...ITEM, completedAt: null } },
      }))

      await store.setCompleted('t1', false)
      await vi.waitFor(() => expect(store.itemById('t2').blockedBy).toHaveLength(1))

      expect(store.itemById('t2').blockedBy).toEqual([{ id: 't1', content: 'Ship it' }])
      expect(store.itemById('t1').isBlocking).toBe(true)
    })

    it('renames a blocker in the rows that wait on it', async () => {
      store.items = [{ ...ITEM }, { ...KEYS }]
      stubFetch(async () => ({
        ok: true,
        json: async () => ({ item: { ...ITEM, content: 'Sign the new lease' } }),
      }))

      await store.renameItem('t1', 'Sign the new lease')

      expect(store.itemById('t2').blockedBy).toEqual([{ id: 't1', content: 'Sign the new lease' }])
      expect(store.dependencyRevision).toBe(1)
    })

    it('unblocks what waited on a sub-task deleted along with its parent', async () => {
      store.items = [
        { ...ITEM },
        { ...ITEM, id: 'sub', parentId: 't1', content: 'Sub' },
        { ...KEYS, blockedBy: [{ id: 'sub', content: 'Sub' }] },
      ]
      stubFetch(async () => ({ ok: true, json: async () => ({ ok: true }) }))

      await store.deleteItems(['t1'])

      expect(store.itemById('t2').blockedBy).toEqual([])
    })

    it('unblocks what waited on a deleted task', async () => {
      store.items = [{ ...ITEM }, { ...KEYS }]
      stubFetch(async () => ({ ok: true, json: async () => ({ ok: true }) }))

      await store.deleteItem('t1')

      expect(store.itemById('t2').blockedBy).toEqual([])
    })
  })

  // A sub-task sends only its parent — the server derives the project from
  // the parent row — and it belongs wherever its parent is already listed.
  it('creates a sub-task against its parent and lists it beside it', async () => {
    store.loadedProject = 'p1'
    store.items = [{ ...ITEM }]
    const SUB = {
      id: 't2',
      projectId: 'p1',
      parentId: 't1',
      content: 'Step one',
      completedAt: null,
    }
    stubFetch(async () => ({ ok: true, json: async () => ({ item: SUB }) }))

    await store.createItem({ content: 'Step one', parentId: 't1' })

    const [, options] = fetch.mock.calls[0]
    expect(JSON.parse(options.body)).toEqual({ content: 'Step one', parentId: 't1' })
    expect(store.items).toHaveLength(2)
  })

  it('leaves the list alone for a sub-task whose parent is not on screen', async () => {
    store.loadedProject = 'today'
    store.items = []
    const SUB = {
      id: 't2',
      projectId: 'p1',
      parentId: 't1',
      content: 'Step one',
      completedAt: null,
    }
    stubFetch(async () => ({ ok: true, json: async () => ({ item: SUB }) }))

    await store.createItem({ content: 'Step one', parentId: 't1' })

    expect(store.items).toEqual([])
  })

  // A completed sub-task stays listed: the panel shows it checked and counts
  // it into its "done/total" progress.
  it('keeps a completed sub-task in the list, marked complete', async () => {
    const SUB = {
      id: 't2',
      projectId: 'p1',
      parentId: 't1',
      content: 'Step one',
      completedAt: null,
    }
    store.items = [{ ...ITEM }, { ...SUB }]
    stubFetch(async () => ({
      ok: true,
      json: async () => ({ item: { ...SUB, completedAt: '2026-08-29T10:00:00Z' } }),
    }))

    await store.setCompleted('t2', true)

    expect(store.items).toHaveLength(2)
    expect(store.items[1].completedAt).toBe('2026-08-29T10:00:00Z')
  })

  it('rolls a failed rename back and surfaces the server message', async () => {
    store.items = [{ ...ITEM }]
    const notify = vi.spyOn(store, 'notify').mockImplementation(() => {})
    stubFetch(async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: 'Task content is required' }),
    }))

    const result = await store.renameItem('t1', '')

    expect(result).toBeNull()
    expect(store.items[0].content).toBe('Ship it')
    expect(notify).toHaveBeenCalledWith('Task content is required', 'error')
  })

  it('rolls a failed delete back and surfaces the server message', async () => {
    store.items = [{ ...ITEM }]
    const notify = vi.spyOn(store, 'notify').mockImplementation(() => {})
    stubFetch(async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: 'Task not found' }),
    }))

    const result = await store.deleteItem('t1')

    expect(result).toBe(false)
    expect(store.items).toEqual([ITEM])
    expect(notify).toHaveBeenCalledWith('Task not found', 'error')
  })

  // A project switch must never show the previous project's tasks under the
  // new heading, whether the new load is merely slow or fails outright.
  describe('switching projects', () => {
    it('clears the list and disowns the loaded project before the fetch resolves', () => {
      store.items = [{ ...ITEM }]
      store.loadedProject = 'p1'
      stubFetch(() => new Promise(() => {})) // never resolves in this test

      store.loadItems('p2')

      expect(store.items).toEqual([])
      expect(store.loadedProject).toBeNull()
      expect(store.isLoading).toBe(true)
    })

    it('does not restore the previous tasks when the new load fails', async () => {
      store.items = [{ ...ITEM }]
      store.loadedProject = 'p1'
      const notify = vi.spyOn(store, 'notify').mockImplementation(() => {})
      stubFetch(async () => ({
        ok: false,
        status: 500,
        json: async () => ({}),
      }))

      await store.loadItems('p2')

      expect(store.items).toEqual([])
      expect(store.loadedProject).toBeNull()
      expect(notify).toHaveBeenCalled()
    })

    it('loads the new project normally once the fetch succeeds', async () => {
      store.items = [{ ...ITEM }]
      store.loadedProject = 'p1'
      const otherItem = { ...ITEM, id: 't2', projectId: 'p2' }
      stubFetch(async () => ({ ok: true, json: async () => ({ items: [otherItem] }) }))

      await store.loadItems('p2')

      expect(store.items).toEqual([otherItem])
      expect(store.loadedProject).toBe('p2')
    })

    it('ignores a failed page request for a list that has since been reloaded', async () => {
      const notify = vi.spyOn(store, 'notify').mockImplementation(() => {})
      const otherItem = { ...ITEM, id: 't2', projectId: 'p2' }
      const pageRequests = []
      stubFetch((url) => {
        if (String(url).includes('after=')) {
          return new Promise((resolve) => pageRequests.push(resolve))
        }
        const items = String(url).includes('project=p2') ? [otherItem] : [ITEM]
        return Promise.resolve({ ok: true, json: async () => ({ items, nextCursor: 'c1' }) })
      })

      await store.loadItems('p1')
      const stale = store.loadMoreItems()
      await vi.waitFor(() => expect(pageRequests).toHaveLength(1))
      await store.loadItems('p2')
      // A page request for the new list is already in flight.
      store.loadMoreItems()
      await vi.waitFor(() => expect(pageRequests).toHaveLength(2))

      pageRequests[0]({ ok: false, status: 500, json: async () => ({}) })
      await stale

      expect(notify).not.toHaveBeenCalled()
      expect(store.isLoadingMore).toBe(true)
      expect(store.items).toEqual([otherItem])
    })
  })

  describe('countForProjects', () => {
    it('asks for one server count across the whole subtree', async () => {
      stubFetch(async () => ({ ok: true, json: async () => ({ count: 603 }) }))
      expect(await store.countForProjects(['p1', 'p2'])).toBe(603)
      expect(fetch).toHaveBeenCalledTimes(1)
      const params = new URL(fetch.mock.calls[0][0], 'https://test').searchParams
      expect(params.get('view')).toBe('count')
      expect(params.get('projects')).toBe('p1,p2')
    })
    it('does not request an empty subtree', async () => {
      stubFetch(async () => {
        throw new Error('unexpected')
      })
      expect(await store.countForProjects([])).toBe(0)
      expect(fetch).not.toHaveBeenCalled()
    })
  })
})

describe('a generated task', () => {
  it.each([true, false])(
    'starts on Someday with generateSubtasks set to %s',
    async (generateSubtasks) => {
      const request = vi
        .spyOn(store, 'request')
        .mockResolvedValue({ item: { ...ITEM, dueDate: SOMEDAY }, subtasks: [] })

      await store.generateItem('Plan a release', generateSubtasks)

      expect(request).toHaveBeenCalledExactlyOnceWith('POST', {
        params: '/generate',
        body: {
          text: 'Plan a release',
          generateSubtasks,
          timeZone: expect.any(String),
          dueDate: SOMEDAY,
        },
      })
    },
  )
})

describe('adding a divider', () => {
  it('asks the server to insert after the anchor and reloads its order', async () => {
    store.loadedProject = 'p1'
    const divider = { id: 'd1', kind: 'divider', projectId: 'p1', position: 2 }
    const rows = [{ ...ITEM, id: 'a', position: 1 }, divider, { ...ITEM, id: 'b', position: 3 }]
    stubFetch(async (_url, options) => ({
      ok: true,
      json: async () => (options.method === 'POST' ? { item: divider } : { items: rows }),
    }))
    await store.addDivider({ projectId: 'p1', afterId: 'a' })
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      kind: 'divider',
      projectId: 'p1',
      afterId: 'a',
    })
    expect(fetch.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1)
    expect(store.items.map((row) => row.id)).toEqual(['a', 'd1', 'b'])
  })

  it('sends null for an Inbox divider', async () => {
    store.loadedProject = 'inbox'
    stubFetch(async (_url, options) => ({
      ok: true,
      json: async () =>
        options.method === 'POST'
          ? { item: { id: 'd', kind: 'divider', projectId: null } }
          : { items: [] },
    }))
    await store.addDivider({ projectId: null, afterId: 'a' })
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      kind: 'divider',
      projectId: null,
      afterId: 'a',
    })
  })

  it('surfaces the server message when the anchor is refused', async () => {
    const notify = vi.spyOn(store, 'notify').mockImplementation(() => {})
    stubFetch(async () => ({
      ok: false,
      status: 404,
      json: async () => ({ error: 'Anchor task not found' }),
    }))
    expect(await store.addDivider({ projectId: 'p1', afterId: 'a' })).toBeNull()
    expect(notify).toHaveBeenCalledWith('Anchor task not found', 'error')
  })
})

describe('detail panel support', () => {
  it('finds a loaded item by id', () => {
    store.items = [{ ...ITEM }]

    expect(store.itemById('t1')).toMatchObject({ id: 't1', content: 'Ship it' })
    expect(store.itemById('missing')).toBeUndefined()
  })

  it('sends a description change and applies it locally', async () => {
    store.items = [{ ...ITEM, description: null }]
    stubFetch(async () => ({
      ok: true,
      json: async () => ({ item: { ...ITEM, description: 'Why' } }),
    }))

    await store.describeItem('t1', 'Why')

    const [, options] = fetch.mock.calls[0]
    expect(JSON.parse(options.body)).toEqual({ id: 't1', description: 'Why' })
    expect(store.items[0].description).toBe('Why')
  })

  it('sends a due date and applies it locally', async () => {
    store.items = [{ ...ITEM, dueDate: null }]
    stubFetch(async () => ({
      ok: true,
      json: async () => ({ item: { ...ITEM, dueDate: '2026-09-01' } }),
    }))

    await store.setDueDate('t1', '2026-09-01')

    const [, options] = fetch.mock.calls[0]
    expect(JSON.parse(options.body)).toEqual({ id: 't1', dueDate: '2026-09-01' })
    expect(store.items[0].dueDate).toBe('2026-09-01')
  })

  it('sets Someday as the date and drops the time and repeat with it', async () => {
    const timed = { ...ITEM, dueDate: '2026-09-01', dueTime: '09:00', recurrence: 'every day' }
    const someday = { dueDate: SOMEDAY, dueTime: null, timeZone: null, recurrence: null }
    store.items = [{ ...timed, timeZone: 'Europe/London' }]
    stubFetch(async () => ({ ok: true, json: async () => ({ item: { ...ITEM, ...someday } }) }))

    await store.setDueDate('t1', SOMEDAY)

    const [, options] = fetch.mock.calls[0]
    expect(JSON.parse(options.body)).toEqual({ id: 't1', ...someday })
    expect(store.items[0]).toMatchObject(someday)
  })

  it('sends null to clear a due date', async () => {
    store.items = [{ ...ITEM, dueDate: '2026-09-01' }]
    stubFetch(async () => ({ ok: true, json: async () => ({ item: { ...ITEM, dueDate: null } }) }))

    await store.setDueDate('t1', null)

    const [, options] = fetch.mock.calls[0]
    expect(JSON.parse(options.body)).toEqual({ id: 't1', dueDate: null })
    expect(store.items[0].dueDate).toBeNull()
  })

  // The server refuses a malformed date rather than clearing it, so the
  // optimistic local value has to go back to what it was.
  it('rolls the due date back and surfaces the server message when refused', async () => {
    store.items = [{ ...ITEM, dueDate: '2026-09-01' }]
    const notify = vi.spyOn(store, 'notify').mockImplementation(() => {})
    stubFetch(async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: 'dueDate must be a YYYY-MM-DD date' }),
    }))

    await store.setDueDate('t1', 'nonsense')

    expect(store.items[0].dueDate).toBe('2026-09-01')
    expect(notify).toHaveBeenCalledWith('dueDate must be a YYYY-MM-DD date', 'error')
  })
})

describe('priority', () => {
  it('sends a priority and applies it locally', async () => {
    store.items = [{ ...ITEM, priority: 4 }]
    stubFetch(async () => ({ ok: true, json: async () => ({ item: { ...ITEM, priority: 1 } }) }))

    await store.setPriority('t1', 1)

    const [, options] = fetch.mock.calls[0]
    expect(options.method).toBe('PATCH')
    expect(JSON.parse(options.body)).toEqual({ id: 't1', priority: 1 })
    expect(store.items[0].priority).toBe(1)
  })

  // The server refuses a bad priority rather than clamping it, so the
  // optimistic local value has to go back to what it was.
  it('rolls the priority back and surfaces the server message when refused', async () => {
    store.items = [{ ...ITEM, priority: 2 }]
    const notify = vi.spyOn(store, 'notify').mockImplementation(() => {})
    stubFetch(async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: 'priority must be an integer from 1 to 4' }),
    }))

    await store.setPriority('t1', 9)

    expect(store.items[0].priority).toBe(2)
    expect(notify).toHaveBeenCalledWith('priority must be an integer from 1 to 4', 'error')
  })
})

describe('moving a task between projects', () => {
  it('sends the new project and applies it locally', async () => {
    store.items = [{ ...ITEM }]
    stubFetch(async () => ({
      ok: true,
      json: async () => ({ item: { ...ITEM, projectId: 'p2' } }),
    }))

    await store.moveItem('t1', 'p2')

    const [, options] = fetch.mock.calls[0]
    expect(JSON.parse(options.body)).toEqual({ id: 't1', projectId: 'p2' })
    expect(store.items[0].projectId).toBe('p2')
  })

  // The Inbox is "belongs to no project", so moving there sends null.
  it('sends null when moving a task to the Inbox', async () => {
    store.items = [{ ...ITEM }]
    stubFetch(async () => ({
      ok: true,
      json: async () => ({ item: { ...ITEM, projectId: null } }),
    }))

    await store.moveItem('t1', null)

    const [, options] = fetch.mock.calls[0]
    expect(JSON.parse(options.body)).toEqual({ id: 't1', projectId: null })
    expect(store.items[0].projectId).toBeNull()
  })

  // The list on screen is one project's; a task moved to another no longer
  // belongs on it. Today spans every project, so there a move changes only
  // the row's home.
  it('drops the task from the project list it was moved out of', async () => {
    store.items = [{ ...ITEM }]
    store.loadedProject = 'p1'
    stubFetch(async (_url, options) => ({
      ok: true,
      json: async () =>
        options.method === 'PATCH' ? { item: { ...ITEM, projectId: 'p2' } } : { items: [] },
    }))

    await store.moveItem('t1', 'p2')

    expect(store.items).toEqual([])
  })

  it('keeps a moved task on the Today list', async () => {
    const today = new Date().toISOString().slice(0, 10)
    store.items = [{ ...ITEM, dueDate: today }]
    store.loadedProject = 'today'
    stubFetch(async (_url, options) => ({
      ok: true,
      json: async () =>
        options.method === 'PATCH'
          ? { item: { ...ITEM, dueDate: today, projectId: 'p2' } }
          : { items: [{ ...ITEM, dueDate: today, projectId: 'p2' }] },
    }))

    await store.moveItem('t1', 'p2')

    expect(store.items).toHaveLength(1)
    expect(store.items[0].projectId).toBe('p2')
  })

  it('rolls back and surfaces the server message when the move is refused', async () => {
    store.items = [{ ...ITEM }]
    const notify = vi.spyOn(store, 'notify').mockImplementation(() => {})
    stubFetch(async () => ({
      ok: false,
      status: 404,
      json: async () => ({ error: 'Project not found' }),
    }))

    await store.moveItem('t1', 'gone')

    expect(store.items[0].projectId).toBe('p1')
    expect(notify).toHaveBeenCalledWith('Project not found', 'error')
  })
})

describe('re-arranging tasks', () => {
  const rows = () => [
    { id: 'a', content: 'A', position: 1, completedAt: null },
    { id: 'b', content: 'B', position: 2, completedAt: null },
    { id: 'c', content: 'C', position: 3, completedAt: null },
  ]

  it('re-sorts the list at once and sends the whole order', async () => {
    store.items = rows()
    stubFetch(async () => ({ ok: true, json: async () => ({ items: [] }) }))

    const pending = store.reorderItems(['c', 'a', 'b'])
    expect(store.items.map((row) => row.id)).toEqual(['c', 'a', 'b'])
    await expect(pending).resolves.toBe(true)

    const [requestUrl, options] = fetch.mock.calls[0]
    expect(requestUrl).toContain('/task-items/reorder')
    expect(options.method).toBe('POST')
    expect(JSON.parse(options.body)).toEqual({ ids: ['c', 'a', 'b'] })
    expect(store.items.map((row) => row.position)).toEqual([1, 2, 3])
  })

  it('puts the order back and surfaces the server message when refused', async () => {
    store.items = rows()
    const notify = vi.spyOn(store, 'notify').mockImplementation(() => {})
    stubFetch(async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: 'ids must not repeat' }),
    }))

    await expect(store.reorderItems(['c', 'a', 'b'])).resolves.toBe(false)

    expect(store.items.map((row) => row.id)).toEqual(['a', 'b', 'c'])
    expect(store.items.map((row) => row.position)).toEqual([1, 2, 3])
    expect(notify).toHaveBeenCalledWith('ids must not repeat', 'error')
  })

  // Two quick drags: the second order must reach the server after the
  // first, and an older failure must not undo the newer order.
  it('sends orders one at a time and lets the newest win', async () => {
    store.items = rows()
    const notify = vi.spyOn(store, 'notify').mockImplementation(() => {})
    let failFirst
    const first = new Promise((resolve) => {
      failFirst = resolve
    })
    stubFetch(
      vi
        .fn()
        .mockImplementationOnce(() => first)
        .mockResolvedValue({ ok: true, json: async () => ({ items: [] }) }),
    )

    const firstDrag = store.reorderItems(['c', 'a', 'b'])
    const secondDrag = store.reorderItems(['b', 'c', 'a'])
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    expect(fetch).toHaveBeenCalledTimes(1)

    failFirst({ ok: false, status: 500, json: async () => ({}) })
    await expect(firstDrag).resolves.toBe(false)
    await expect(secondDrag).resolves.toBe(true)

    expect(fetch).toHaveBeenCalledTimes(2)
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ ids: ['b', 'c', 'a'] })
    expect(store.items.map((row) => row.id)).toEqual(['b', 'c', 'a'])
    expect(notify).not.toHaveBeenCalled()
  })

  // Today mixes projects, so a day re-arranged there is numbered in
  // todayPosition — Today's own order — and `position`, the projects'
  // order, is left exactly as it was.
  it('numbers todayPosition in Today and leaves position untouched', async () => {
    store.items = [
      { id: 'late', content: 'L', dueDate: '2026-09-01', position: 40, completedAt: null },
      { id: 'a', content: 'A', dueDate: '2026-09-03', position: 10, completedAt: null },
      { id: 'b', content: 'B', dueDate: '2026-09-03', position: 30, completedAt: null },
    ]
    store.loadedProject = 'today'
    stubFetch(async () => ({ ok: true, json: async () => ({ items: [] }) }))

    await store.reorderItems(['b', 'a'])

    expect(store.items.map((row) => row.id)).toEqual(['late', 'b', 'a'])
    expect(store.items.map((row) => row.position)).toEqual([40, 30, 10])
    expect(store.items.map((row) => row.todayPosition)).toEqual([undefined, 1, 2])
    const [, options] = fetch.mock.calls[0]
    expect(JSON.parse(options.body)).toEqual({ ids: ['b', 'a'], view: 'today', paged: true })
  })

  it('does nothing with an empty order', async () => {
    store.items = rows()
    stubFetch(async () => ({ ok: true, json: async () => ({ items: [] }) }))

    expect(await store.reorderItems([])).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('the Today list', () => {
  // Today carries overdue tasks forward, so a task due yesterday belongs on
  // it as much as one due today.
  it('counts an overdue task as belonging to the Today list', () => {
    store.loadedProject = 'today'
    expect(store.belongsToLoadedList({ ...ITEM, dueDate: '2000-01-01' })).toBe(true)
    expect(store.belongsToLoadedList({ ...ITEM, dueDate: '2999-01-01' })).toBe(false)
    expect(store.belongsToLoadedList({ ...ITEM, dueDate: null })).toBe(false)
  })

  it("sends the browser's local date, not a UTC one", async () => {
    stubFetch(async () => ({ ok: true, json: async () => ({ items: [] }) }))
    // 23:30 on the 29th in a zone behind UTC is already the 30th in UTC. The
    // request must carry the date the person is actually living in.
    vi.setSystemTime(new Date('2026-08-30T02:30:00Z'))
    const localDate = new Intl.DateTimeFormat('en-CA', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date())

    await store.loadItems('today')

    const [requestUrl] = fetch.mock.calls[0]
    expect(requestUrl).toContain('project=today')
    expect(requestUrl).toContain(`date=${localDate}`)
    vi.useRealTimers()
  })

  it('refetches Today once the local date has moved on', async () => {
    stubFetch(async () => ({ ok: true, json: async () => ({ items: [] }) }))
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 8, 24, 23, 0))

    await store.loadItems('today')
    await store.loadItems('today')
    expect(fetch).toHaveBeenCalledTimes(1)

    vi.setSystemTime(new Date(2026, 8, 25, 0, 30))
    await store.loadItems('today')

    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch.mock.calls[1][0]).toContain('date=2026-09-25')
    vi.useRealTimers()
  })

  it('does not send a date for an ordinary project', async () => {
    stubFetch(async () => ({ ok: true, json: async () => ({ items: [] }) }))

    await store.loadItems('p1')

    expect(fetch.mock.calls[0][0]).not.toContain('date=')
  })
})

describe('a saved filter list', () => {
  const FILTER = {
    id: 'f1',
    name: 'Urgent',
    match: 'all',
    rules: [{ field: 'priority', value: 1, negate: false }],
  }

  it("sends the browser's local date, on the first page and the next", async () => {
    stubFetch(async () => ({ ok: true, json: async () => ({ items: [], nextCursor: 'c1' }) }))

    await store.loadItems('filter:f1')
    expect(fetch.mock.calls[0][0]).toContain('project=filter%3Af1')
    expect(fetch.mock.calls[0][0]).toContain(`date=${localToday()}`)

    await store.loadMoreItems()
    expect(fetch.mock.calls[1][0]).toContain('after=c1')
    expect(fetch.mock.calls[1][0]).toContain(`date=${localToday()}`)
  })

  it('judges whether an edited task still belongs by the filter rules', () => {
    const filters = useTaskFiltersStore()
    filters.filters = [FILTER]
    filters.isLoaded = true
    store.loadedProject = 'filter:f1'

    expect(store.belongsToLoadedList({ ...ITEM, priority: 1 })).toBe(true)
    expect(store.belongsToLoadedList({ ...ITEM, priority: 4 })).toBe(false)
    // A sub-task rides with its listed parent, whatever its own priority.
    store.items = [{ ...ITEM, priority: 1 }]
    expect(store.belongsToLoadedList({ id: 'sub', parentId: 't1', priority: 4 })).toBe(true)
  })

  it('keeps a row when the filter is not known locally', () => {
    store.loadedProject = 'filter:unknown'
    expect(store.belongsToLoadedList({ ...ITEM, priority: 4 })).toBe(true)
  })

  it('re-sorts the list when a due date edit moves a task that still matches', async () => {
    const filters = useTaskFiltersStore()
    filters.filters = [FILTER]
    filters.isLoaded = true
    store.loadedProject = 'filter:f1'
    store.items = [
      { ...ITEM, id: 'a', priority: 1, dueDate: '2026-10-14', position: 1 },
      { ...ITEM, id: 'b', priority: 1, dueDate: '2026-10-15', position: 2 },
    ]
    stubFetch(async () => ({
      ok: true,
      json: async () => ({ item: { ...store.items[0], dueDate: '2026-10-20' } }),
    }))

    await store.setDueDate('a', '2026-10-20')

    expect(store.items.map((row) => row.id)).toEqual(['b', 'a'])
  })

  it('drops a task from the list once an edit takes it out of the filter', async () => {
    const filters = useTaskFiltersStore()
    filters.filters = [FILTER]
    filters.isLoaded = true
    store.loadedProject = 'filter:f1'
    store.items = [{ ...ITEM, priority: 1 }]
    stubFetch(async () => ({ ok: true, json: async () => ({ item: { ...ITEM, priority: 3 } }) }))

    await store.setPriority('t1', 3)

    expect(store.items).toEqual([])
  })
})

describe('a query filter list', () => {
  const FILTER = { id: 'f1', name: 'Urgent', query: 'p1 & #Work' }
  const PARENT = { ...ITEM, id: 'parent', priority: 1 }
  const SUB = { ...ITEM, id: 'sub', parentId: 'parent', priority: 1 }

  beforeEach(() => {
    const filters = useTaskFiltersStore()
    filters.filters = [FILTER]
    filters.isLoaded = true
    const projects = useProjectsStore()
    projects.projects = [{ id: 'p1', name: 'Work', parentId: null }]
    projects.isLoaded = true
    store.loadedProject = 'filter:f1'
  })

  it('lists sub-tasks as rows, which no other list does', () => {
    expect(store.listsSubtasks).toBe(true)
    useTaskFiltersStore().filters = [
      { id: 'f1', name: 'Urgent', match: 'all', rules: [{ field: 'priority', value: 1 }] },
    ]
    expect(store.listsSubtasks).toBe(false)
    store.loadedProject = 'p1'
    expect(store.listsSubtasks).toBe(false)
  })

  it('judges a task by the query, read against the loaded projects', () => {
    expect(store.belongsToLoadedList(PARENT)).toBe(true)
    expect(store.belongsToLoadedList({ ...PARENT, priority: 2 })).toBe(false)
    expect(store.belongsToLoadedList({ ...PARENT, projectId: null })).toBe(false)
    // A sub-task belongs on its own merits, or for the panel of a parent that is here.
    expect(store.belongsToLoadedList(SUB)).toBe(true)
    expect(store.belongsToLoadedList({ ...SUB, priority: 4 })).toBe(false)
    store.items = [{ ...PARENT }]
    expect(store.belongsToLoadedList({ ...SUB, priority: 4 })).toBe(true)
  })

  it('keeps a task while the projects its query names are not loaded', () => {
    useProjectsStore().isLoaded = false
    expect(store.belongsToLoadedList({ ...PARENT, projectId: 'elsewhere' })).toBe(true)
  })

  it('marks the sub-tasks a panel loads as rows only when they are open and fit', async () => {
    store.items = [{ ...PARENT }]
    const subtasks = [
      { ...SUB, id: 'fits' },
      { ...SUB, id: 'low', priority: 4 },
      { ...SUB, id: 'done', completedAt: '2026-10-14T09:00:00.000Z' },
    ]
    stubFetch(async () => ({ ok: true, json: async () => ({ item: { ...PARENT }, subtasks }) }))

    await store.loadDetail('parent')

    const rows = store.items.filter((row) => !row.detailOnly).map((row) => row.id)
    expect(rows.sort()).toEqual(['fits', 'parent'])
    expect(store.items).toHaveLength(4)
  })

  it('keeps a sub-task opened in the panel off the list when it does not fit', async () => {
    store.items = [{ ...PARENT }, { ...SUB, priority: 4, detailOnly: true }]
    stubFetch(async () => ({
      ok: true,
      json: async () => ({ item: { ...SUB, priority: 4 }, subtasks: [] }),
    }))

    await store.loadDetail('sub')

    expect(store.items.find((row) => row.id === 'sub')).toMatchObject({ detailOnly: true })
  })

  it('makes a new sub-task a row only if it fits, keeping it for the panel either way', async () => {
    store.items = [{ ...PARENT }]
    stubFetch(async () => ({
      ok: true,
      json: async () => ({ item: { ...SUB, id: 'new', priority: 4 } }),
    }))

    await store.createItem({ content: 'Step', parentId: 'parent' })

    expect(store.items.find((row) => row.id === 'new')).toMatchObject({ detailOnly: true })
  })

  it('turns a sub-task row into a panel-only one when an edit takes it out of the query', async () => {
    store.items = [{ ...PARENT }, { ...SUB }]
    store.selectedIds = ['sub']
    stubFetch(async () => ({ ok: true, json: async () => ({ item: { ...SUB, priority: 3 } }) }))

    await store.setPriority('sub', 3)

    expect(store.items.find((row) => row.id === 'sub')).toMatchObject({ detailOnly: true })
    expect(store.selectedIds).toEqual([])

    stubFetch(async () => ({ ok: true, json: async () => ({ item: { ...SUB, priority: 1 } }) }))
    await store.setPriority('sub', 1)
    expect(store.items.find((row) => row.id === 'sub').detailOnly).toBeUndefined()
  })

  it('drops a sub-task row that stops fitting when its parent is not in the list', async () => {
    store.items = [{ ...SUB }]
    stubFetch(async () => ({ ok: true, json: async () => ({ item: { ...SUB, priority: 3 } }) }))

    await store.setPriority('sub', 3)

    expect(store.items).toEqual([])
  })

  it('keeps sub-task rows when their parent stops fitting, but not the panel-only ones', async () => {
    store.items = [{ ...PARENT }, { ...SUB }, { ...SUB, id: 'low', priority: 4, detailOnly: true }]
    stubFetch(async () => ({ ok: true, json: async () => ({ item: { ...PARENT, priority: 3 } }) }))

    await store.setPriority('parent', 3)

    expect(store.items.map((row) => row.id)).toEqual(['sub'])
  })

  it('takes every sub-task with a parent that is completed', async () => {
    store.items = [{ ...PARENT }, { ...SUB }]
    stubFetch(async () => ({
      ok: true,
      json: async () => ({ item: { ...PARENT, completedAt: '2026-10-14T09:00:00.000Z' } }),
    }))

    await store.setCompleted('parent', true)

    expect(store.items).toEqual([])
  })
})

describe('creating a task that belongs elsewhere', () => {
  it('adds the new task to the list when it belongs there', async () => {
    store.loadedProject = 'p1'
    stubFetch(async () => ({ ok: true, json: async () => ({ item: { ...ITEM } }) }))

    await store.createItem({ content: 'Ship it', projectId: 'p1' })

    expect(store.items).toHaveLength(1)
  })

  // Add Task creates in the Inbox from anywhere, so a task made while a
  // project is on screen must not appear under that project's heading.
  it('leaves the list alone when the new task belongs to another project', async () => {
    store.loadedProject = 'p1'
    stubFetch(async () => ({
      ok: true,
      json: async () => ({ item: { ...ITEM, id: 't2', projectId: null } }),
    }))

    const created = await store.createItem({ content: 'Inbox thing', projectId: null })

    expect(created).toMatchObject({ id: 't2' })
    expect(store.items).toEqual([])
  })

  it('adds an Inbox task while the Inbox is on screen', async () => {
    store.loadedProject = 'inbox'
    stubFetch(async () => ({
      ok: true,
      json: async () => ({ item: { ...ITEM, projectId: null } }),
    }))

    await store.createItem({ content: 'Inbox thing', projectId: null })

    expect(store.items).toHaveLength(1)
  })

  // Today is a date filter, and a task created without one is not due today.
  it('leaves Today alone when the new task has no date', async () => {
    store.loadedProject = 'today'
    stubFetch(async () => ({
      ok: true,
      json: async () => ({ item: { ...ITEM, projectId: null, dueDate: null } }),
    }))

    await store.createItem({ content: 'Someday', projectId: null })

    expect(store.items).toEqual([])
  })
})

it('keeps the newest project response and loading state when requests finish out of order', async () => {
  const pending = []
  vi.spyOn(store, 'request').mockImplementation(
    () => new Promise((resolve) => pending.push(resolve)),
  )
  const first = store.loadItems('p1')
  const second = store.loadItems('p2')
  pending[0]({ items: [{ ...ITEM, projectId: 'p1' }] })
  await first
  expect(store.isLoading).toBe(true)
  pending[1]({ items: [{ ...ITEM, projectId: 'p2' }] })
  await second
  expect(store.loadedProject).toBe('p2')
  expect(store.items[0].projectId).toBe('p2')
  const old = store.loadItems('p1')
  const latest = store.loadItems('p2', { force: true })
  pending[3]({ items: [{ ...ITEM, content: 'Newest' }] })
  await latest
  pending[2]({ items: [{ ...ITEM, content: 'Stale' }] })
  await old
  expect(store.items[0].content).toBe('Newest')
})

describe('recurring tasks', () => {
  const recurring = { ...ITEM, recurrence: 'every 3 days', dueDate: '2026-09-05' }

  it('sends the schedule and local date when creating', async () => {
    stubFetch(async () => ({ ok: true, json: async () => ({ item: recurring }) }))
    await store.createItem({ content: 'Water plants', recurrence: 'every 3 days' })
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({
      recurrence: 'every 3 days',
      today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    })
  })

  it('keeps a rescheduled task open in its project and guards duplicate clicks', async () => {
    store.loadedProject = 'p1'
    store.items = [{ ...recurring }]
    let resolve
    vi.spyOn(store, 'request').mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done
        }),
    )
    const completion = store.setCompleted('t1', true)
    await store.setCompleted('t1', true)
    expect(store.request).toHaveBeenCalledTimes(1)
    expect(store.request).toHaveBeenCalledWith('PATCH', {
      body: {
        id: 't1',
        completed: true,
        expectedDueDate: '2026-09-05',
        today: expect.any(String),
      },
    })
    expect(store.items[0].completedAt).toBeNull()
    resolve({ item: { ...recurring, dueDate: '2026-09-08' } })
    await completion
    expect(store.items[0].dueDate).toBe('2026-09-08')
    expect(store.completingIds).toEqual([])
  })

  it('removes the next future occurrence from Today', async () => {
    store.loadedProject = 'today'
    store.items = [{ ...recurring }]
    vi.spyOn(store, 'request').mockResolvedValue({ item: { ...recurring, dueDate: '9999-01-01' } })
    await store.setCompleted('t1', true)
    expect(store.items).toEqual([])
  })

  it('preserves the occurrence on failure and lets the user retry', async () => {
    store.items = [{ ...recurring }]
    vi.spyOn(store, 'request').mockRejectedValue(new Error('Offline'))
    await store.setCompleted('t1', true)
    expect(store.items[0]).toEqual(recurring)
    expect(store.completingIds).toEqual([])
  })
})

describe('overlapping task edits', () => {
  it.each([true, false])('keeps later edits when an earlier write succeeds=%s', async (success) => {
    store.items = [{ ...ITEM }]
    let finish
    const request = vi
      .spyOn(store, 'request')
      .mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            finish = success ? resolve : reject
          }),
      )
      .mockResolvedValueOnce({ item: { ...ITEM, content: 'Newest' } })
    const first = store.renameItem('t1', 'First')
    const second = store.renameItem('t1', 'Newest')
    expect(request).toHaveBeenCalledTimes(1)
    finish(success ? { item: { ...ITEM, content: 'First' } } : new Error('Unavailable'))
    await Promise.all([first, second])
    expect(request).toHaveBeenCalledTimes(2)
    expect(store.items[0].content).toBe('Newest')
  })

  it('sends the expected occurrence when completing a recurring task', async () => {
    store.items = [{ ...ITEM, recurrence: 'FREQ=DAILY', dueDate: '2026-09-06' }]
    const request = vi.spyOn(store, 'request').mockResolvedValue({
      item: {
        ...ITEM,
        recurrence: 'FREQ=DAILY',
        dueDate: '2026-09-07',
      },
    })
    await store.setCompleted('t1', true)
    expect(request).toHaveBeenCalledWith('PATCH', {
      body: {
        id: 't1',
        completed: true,
        expectedDueDate: '2026-09-06',
        today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      },
    })
    expect(store.items[0]).toMatchObject({ completedAt: null, dueDate: '2026-09-07' })
  })

  it('does not restore a deleted task into another project when deletion fails late', async () => {
    store.items = [{ ...ITEM }]
    store.loadedProject = 'p1'
    let rejectDelete
    vi.spyOn(store, 'request')
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectDelete = reject
          }),
      )
      .mockResolvedValueOnce({ items: [{ ...ITEM, id: 'other', projectId: 'p2' }] })
    const deletion = store.deleteItem('t1')
    await store.loadItems('p2')
    rejectDelete(new Error('Unavailable'))
    expect(await deletion).toBe(false)
    expect(store.items.map((row) => row.id)).toEqual(['other'])
  })

  it('preserves tasks created while a failed deletion was pending', async () => {
    store.items = [{ ...ITEM }]
    let rejectDelete
    vi.spyOn(store, 'request').mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectDelete = reject
        }),
    )
    const deletion = store.deleteItem('t1')
    store.items.push({ ...ITEM, id: 'new' })
    rejectDelete(new Error('Unavailable'))
    await deletion
    expect(store.items.map((row) => row.id)).toEqual(['t1', 'new'])
  })
})

it('keeps writes serialized when a list refresh replaces the task object', async () => {
  store.items = [{ ...ITEM }]
  let finish
  const request = vi
    .spyOn(store, 'request')
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    .mockResolvedValueOnce({ items: [{ ...ITEM }] })
    .mockResolvedValueOnce({ item: { ...ITEM, content: 'Latest', priority: 1 } })
  const rename = store.renameItem('t1', 'Latest')
  await store.loadItems('p1', { force: true })
  const priority = store.setPriority('t1', 1)
  expect(request).toHaveBeenCalledTimes(2)
  finish({ item: { ...ITEM, content: 'Latest' } })
  await Promise.all([rename, priority])
  expect(store.items[0]).toMatchObject({ content: 'Latest', priority: 1 })
})

describe('a label list', () => {
  it('holds exactly the tasks that carry the label', () => {
    store.loadedProject = 'label:home'
    expect(store.belongsToLoadedList({ ...ITEM, labels: ['home', 'calls'] })).toBe(true)
    expect(store.belongsToLoadedList({ ...ITEM, labels: ['calls'] })).toBe(false)
    expect(store.belongsToLoadedList({ ...ITEM, labels: undefined })).toBe(false)
  })

  it('requests the label list with the value intact', async () => {
    stubFetch(async () => ({ ok: true, json: async () => ({ items: [] }) }))

    await store.loadItems('label:home')

    expect(fetch.mock.calls[0][0]).toContain('project=label%3Ahome')
    expect(store.loadedProject).toBe('label:home')
  })
})

describe('project counts', () => {
  it.each([
    ['create', (tasks) => tasks.createItem({ content: 'New', projectId: 'p1' })],
    ['generate', (tasks) => tasks.generateItem('Plan a release')],
    ['complete', (tasks) => tasks.setCompleted('t1', true)],
    ['move', (tasks) => tasks.moveItem('t1', 'p2')],
    ['delete', (tasks) => tasks.deleteItem('t1')],
    ['bulk delete', (tasks) => tasks.deleteItems(['t1'])],
    ['bulk move', (tasks) => tasks.moveItems(['t1'], 'p2')],
    ['offline replay', (tasks) => tasks.replayTaskPatch({ id: 't1', completed: true })],
  ])('refreshes loaded project counts after a successful %s', async (_, mutate) => {
    const projects = useProjectsStore()
    projects.isLoaded = true
    const reload = vi.spyOn(projects, 'loadProjects').mockResolvedValue(true)
    vi.spyOn(store, 'refreshLabelCounts').mockImplementation(() => {})
    vi.spyOn(store, 'request').mockResolvedValue({ item: { ...ITEM }, subtasks: [] })
    store.items = [{ ...ITEM }]

    await mutate(store)

    expect(reload).toHaveBeenCalledExactlyOnceWith({ force: true })
  })

  it('keeps counts after a refused mutation and avoids refreshing for a rename', async () => {
    const projects = useProjectsStore()
    projects.isLoaded = true
    const reload = vi.spyOn(projects, 'loadProjects').mockResolvedValue(true)
    const request = vi.spyOn(store, 'request').mockRejectedValue(new Error('Refused'))
    store.items = [{ ...ITEM }]

    expect(await store.setCompleted('t1', true)).toBeNull()
    expect(reload).not.toHaveBeenCalled()

    request.mockResolvedValue({ item: { ...ITEM, content: 'Renamed' } })
    await store.renameItem('t1', 'Renamed')
    expect(reload).not.toHaveBeenCalled()
  })
})

describe('label counts', () => {
  it('asks the labels store to refetch after a label change, a labelled create and a delete', async () => {
    const reload = vi.spyOn(useTaskLabelsStore(), 'loadLabels').mockResolvedValue()
    store.items = [{ ...ITEM, labels: [] }]
    store.loadedProject = 'p1'
    stubFetch(async (url, init) => ({
      ok: true,
      json: async () =>
        init.method === 'DELETE'
          ? { ok: true }
          : { item: { ...ITEM, id: init.method === 'POST' ? 't2' : 't1', labels: ['home'] } },
    }))

    await store.setLabels('t1', ['home'])
    expect(reload).toHaveBeenCalledTimes(1)
    expect(reload).toHaveBeenCalledWith({ force: true })

    await store.createItem({ content: 'New', projectId: 'p1', labels: ['home'] })
    expect(reload).toHaveBeenCalledTimes(2)

    await store.deleteItem('t1')
    expect(reload).toHaveBeenCalledTimes(3)
  })

  it('does not refetch for a create without labels', async () => {
    const reload = vi.spyOn(useTaskLabelsStore(), 'loadLabels').mockResolvedValue()
    stubFetch(async () => ({ ok: true, json: async () => ({ item: { ...ITEM, labels: [] } }) }))

    await store.createItem({ content: 'New', projectId: 'p1' })

    expect(reload).not.toHaveBeenCalled()
  })
})

describe('divider text', () => {
  it('patches the heading optimistically through the item patch path', async () => {
    store.items = [{ id: 'd', kind: 'divider', content: '', projectId: 'p1', parentId: null }]
    store.loadedProject = 'p1'
    stubFetch(async () => ({
      ok: true,
      json: async () => ({ item: { id: 'd', kind: 'divider', content: 'Later', projectId: 'p1' } }),
    }))

    const pending = store.setDividerText('d', 'Later')
    expect(store.items[0].content).toBe('Later')
    await pending

    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ id: 'd', content: 'Later' })
    expect(store.items[0].content).toBe('Later')
  })
})

describe('selecting several tasks', () => {
  it('toggles tasks in and out of the selection and clears it', () => {
    store.toggleSelected('t1')
    store.toggleSelected('t2')
    expect(store.selectedIds).toEqual(['t1', 't2'])
    store.toggleSelected('t1')
    expect(store.selectedIds).toEqual(['t2'])
    store.clearSelection()
    expect(store.selectedIds).toEqual([])
  })

  it('adds every id Select all gives it, keeping those already picked', () => {
    store.selectedIds = ['t2']
    store.selectItems(['t1', 't2', 't3'])
    expect(store.selectedIds).toEqual(['t2', 't1', 't3'])
  })

  it('drops a task from the selection when its row leaves the list', async () => {
    store.loadedProject = 'p1'
    store.items = [
      { ...ITEM, id: 't1' },
      { ...ITEM, id: 't2' },
    ]
    store.selectedIds = ['t1', 't2']
    stubFetch(async (_url, options) => ({
      ok: true,
      json: async () => ({ item: { ...JSON.parse(options.body), completedAt: 'now' } }),
    }))

    await store.setCompleted('t1', true)
    expect(store.selectedIds).toEqual(['t2'])

    stubFetch(async () => ({ ok: true, json: async () => ({}) }))
    await store.deleteItem('t2')
    expect(store.selectedIds).toEqual([])
  })

  it('puts a task the server would not delete back into the selection', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    store.loadedProject = 'p1'
    store.items = [
      { ...ITEM, id: 't1' },
      { ...ITEM, id: 't2' },
    ]
    store.selectedIds = ['t1', 't2']
    stubFetch(async () => ({ ok: false, status: 500, json: async () => ({ error: 'Nope' }) }))

    await store.deleteItem('t1')

    expect(store.items.map((row) => row.id)).toEqual(['t1', 't2'])
    expect(store.selectedIds).toEqual(['t2', 't1'])
  })

  it('moves every selected task, then reloads the list once', async () => {
    store.items = [
      { ...ITEM, id: 't1' },
      { ...ITEM, id: 't2' },
    ]
    const notify = vi.spyOn(store, 'notify').mockImplementation(() => {})
    store.loadedProject = 'p1'
    store.selectedIds = ['t1', 't2']
    stubFetch(async (_url, options) => ({
      ok: true,
      json: async () =>
        options.method === 'PATCH'
          ? { item: { ...ITEM, ...JSON.parse(options.body) } }
          : { items: [] },
    }))

    expect(await store.moveItems(['t1', 't2'], 'p2')).toBe(2)

    const patches = fetch.mock.calls.filter(([, options]) => options.method === 'PATCH')
    expect(patches.map(([, options]) => JSON.parse(options.body))).toEqual([
      { id: 't1', projectId: 'p2' },
      { id: 't2', projectId: 'p2' },
    ])
    expect(fetch.mock.calls.filter(([, options]) => options.method !== 'PATCH')).toHaveLength(1)
    expect(store.selectedIds).toEqual([])
    expect(notify).toHaveBeenCalledWith('Moved 2 tasks.')
  })

  it('keeps going past a refused task and says how many moved', async () => {
    store.items = [
      { ...ITEM, id: 't1' },
      { ...ITEM, id: 't2' },
    ]
    const notify = vi.spyOn(store, 'notify').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    stubFetch(async (_url, options) =>
      JSON.parse(options.body).id === 't1'
        ? { ok: false, status: 404, json: async () => ({ error: 'Not found' }) }
        : { ok: true, json: async () => ({ item: { ...ITEM, ...JSON.parse(options.body) } }) },
    )

    expect(await store.moveItems(['t1', 't2'], null)).toBe(1)

    expect(fetch).toHaveBeenCalledTimes(2)
    expect(notify).toHaveBeenCalledWith('Moved 1 of 2 tasks. Please try the rest again.', 'error')
  })
})

describe('bulk edits from the selection bar', () => {
  let notify

  // Three open tasks on screen, the second already labelled 'home'.
  beforeEach(() => {
    notify = vi.spyOn(store, 'notify').mockImplementation(() => {})
    store.loadedProject = 'p1'
    store.items = [
      { ...ITEM, id: 't1', labels: [] },
      { ...ITEM, id: 't2', labels: ['home'] },
      { ...ITEM, id: 't3', labels: [] },
      { ...ITEM, id: 't3a', parentId: 't3', labels: [] },
    ]
    store.selectedIds = ['t1', 't2']
  })

  function patchBodies() {
    return fetch.mock.calls
      .filter(([, options]) => options.method === 'PATCH')
      .map(([, options]) => JSON.parse(options.body))
  }

  it('completes each selected task, takes it off the list and says how many', async () => {
    stubFetch(async (_url, options) => ({
      ok: true,
      json: async () => ({ item: { ...JSON.parse(options.body), completedAt: 'now' } }),
    }))

    expect(await store.completeItems(['t1', 't2'])).toBe(2)

    expect(patchBodies()).toEqual([
      { id: 't1', completed: true },
      { id: 't2', completed: true },
    ])
    expect(store.items.map((row) => row.id)).toEqual(['t3', 't3a'])
    expect(store.selectedIds).toEqual([])
    expect(notify).toHaveBeenCalledWith('Completed 2 tasks.')
  })

  it('reschedules and prioritises with one request per task', async () => {
    stubFetch(async (_url, options) => ({
      ok: true,
      json: async () => ({ item: JSON.parse(options.body) }),
    }))

    await store.rescheduleItems(['t1', 't2'], '2026-10-17')
    await store.prioritiseItems(['t1', 't2'], 1)

    expect(patchBodies()).toEqual([
      { id: 't1', dueDate: '2026-10-17' },
      { id: 't2', dueDate: '2026-10-17' },
      { id: 't1', priority: 1 },
      { id: 't2', priority: 1 },
    ])
    expect(store.items[0]).toMatchObject({ dueDate: '2026-10-17', priority: 1 })
    expect(notify).toHaveBeenCalledWith('Rescheduled 2 tasks.')
    expect(notify).toHaveBeenCalledWith('Updated 2 tasks.')
  })

  it('adds a label without doubling it, then refreshes the counts once', async () => {
    const loadLabels = vi.spyOn(useTaskLabelsStore(), 'loadLabels').mockResolvedValue(true)
    stubFetch(async (_url, options) => ({
      ok: true,
      json: async () => ({ item: JSON.parse(options.body) }),
    }))

    expect(await store.labelItems(['t1', 't2'], 'home')).toBe(2)

    expect(patchBodies()).toEqual([
      { id: 't1', labels: ['home'] },
      { id: 't2', labels: ['home'] },
    ])
    expect(store.items[0].labels).toEqual(['home'])
    expect(loadLabels).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith('Labelled 2 tasks.')
  })

  it('takes the label union after an edit already on its way has landed', async () => {
    vi.spyOn(useTaskLabelsStore(), 'loadLabels').mockResolvedValue(true)
    let release
    const first = new Promise((resolve) => (release = resolve))
    stubFetch(async (_url, options) => {
      const body = JSON.parse(options.body)
      if (body.labels?.includes('work')) await first
      return { ok: true, json: async () => ({ item: body }) }
    })

    const picker = store.setLabels('t1', ['work'])
    const bulk = store.labelItems(['t1'], 'home')
    await Promise.resolve()
    expect(patchBodies()).toEqual([{ id: 't1', labels: ['work'] }])
    release()
    await picker
    await bulk

    expect(patchBodies()[1]).toEqual({ id: 't1', labels: ['work', 'home'] })
    expect(store.items[0].labels).toEqual(['work', 'home'])
  })

  it('spends only the ids it was given, keeping tasks picked meanwhile', async () => {
    let release
    const gate = new Promise((resolve) => (release = resolve))
    stubFetch(async (_url, options) => {
      await gate
      return { ok: true, json: async () => ({ item: JSON.parse(options.body) }) }
    })

    const pending = store.prioritiseItems(['t1', 't2'], 2)
    store.toggleSelected('t3')
    release()
    await pending

    expect(store.selectedIds).toEqual(['t3'])
  })

  it('reports a bulk edit the server partly refused', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    stubFetch(async (_url, options) =>
      JSON.parse(options.body).id === 't1'
        ? { ok: false, status: 500, json: async () => ({ error: 'Nope' }) }
        : {
            ok: true,
            json: async () => ({ item: { ...JSON.parse(options.body), completedAt: 'now' } }),
          },
    )

    expect(await store.completeItems(['t1', 't2'])).toBe(1)

    expect(store.items.map((row) => row.id)).toEqual(['t1', 't3', 't3a'])
    expect(store.items[0].completedAt).toBeNull()
    expect(notify).toHaveBeenCalledWith(
      'Completed 1 of 2 tasks. Please try the rest again.',
      'error',
    )
  })

  it('deletes each selected task with its sub-tasks, refreshing counts once', async () => {
    const loadLabels = vi.spyOn(useTaskLabelsStore(), 'loadLabels').mockResolvedValue(true)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    stubFetch(async (_url, options) =>
      JSON.parse(options.body).id === 't1'
        ? { ok: false, status: 404, json: async () => ({ error: 'Not found' }) }
        : { ok: true, json: async () => ({}) },
    )

    expect(await store.deleteItems(['t1', 't3'])).toBe(1)

    const deletes = fetch.mock.calls.filter(([, options]) => options.method === 'DELETE')
    expect(deletes.map(([, options]) => JSON.parse(options.body))).toEqual([
      { id: 't1' },
      { id: 't3' },
    ])
    expect(store.items.map((row) => row.id)).toEqual(['t1', 't2'])
    // t2 was selected but not part of this delete, so it stays selected.
    expect(store.selectedIds).toEqual(['t2'])
    expect(loadLabels).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith('Deleted 1 of 2 tasks. Please try the rest again.', 'error')
  })
})

describe('cascaded single task deletion', () => {
  it('removes the parent and its children', async () => {
    store.items = [
      { ...ITEM, id: 'p' },
      { ...ITEM, id: 'c', parentId: 'p' },
      { ...ITEM, id: 'other' },
    ]
    store.selectedIds = ['p', 'c']
    stubFetch(async () => ({ ok: true, json: async () => ({ ok: true }) }))
    expect(await store.deleteItem('p')).toBe(true)
    expect(store.items.map((row) => row.id)).toEqual(['other'])
    expect(store.selectedIds).toEqual([])
  })
  it('restores children and the sole selected task after rejection', async () => {
    store.items = [
      { ...ITEM, id: 'p' },
      { ...ITEM, id: 'c', parentId: 'p' },
    ]
    store.selectedIds = ['p']
    stubFetch(async () => ({ ok: false, status: 500, json: async () => ({ error: 'Failed' }) }))
    expect(await store.deleteItem('p')).toBe(false)
    expect(store.items.map((row) => row.id)).toEqual(['p', 'c'])
    expect(store.selectedIds).toEqual(['p'])
  })
})

describe('the Upcoming list', () => {
  const today = localToday()
  const dayAfter = (days) => {
    const [year, month, day] = today.split('-').map(Number)
    return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10)
  }
  const row = (fields) => ({ projectId: null, parentId: null, completedAt: null, ...fields })

  it('reads the week ahead from the calendar window, without sub-tasks', async () => {
    stubFetch(async () => ({
      ok: true,
      json: async () => ({
        items: [
          row({ id: 'u1', content: 'Call', dueDate: today }),
          row({ id: 'u2', content: 'Step', dueDate: today, parentId: 'elsewhere' }),
        ],
      }),
    }))

    await store.loadItems('upcoming')

    expect(fetch.mock.calls[0][0]).toContain(
      `/task-items?view=calendar&from=${today}&to=${dayAfter(6)}`,
    )
    expect(store.items.map((item) => item.id)).toEqual(['u1'])
    expect(store.items[0].summary).toBe(true)
    expect(store.loadedProject).toBe('upcoming')
    expect(store.loadedDate).toBe(today)
  })

  it('keeps a task rescheduled inside the week and drops one moved past it', async () => {
    store.loadedProject = 'upcoming'
    store.items = [
      row({ id: 'u1', content: 'Call', dueDate: today }),
      row({ id: 'u2', content: 'Write', dueDate: today }),
    ]
    stubFetch(async (_url, options) => {
      const body = JSON.parse(options.body)
      return { ok: true, json: async () => ({ item: row({ id: body.id, dueDate: body.dueDate }) }) }
    })

    await store.setDueDate('u1', dayAfter(3))
    await store.setDueDate('u2', dayAfter(7))

    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ id: 'u1', dueDate: dayAfter(3) })
    expect(store.items.map((item) => [item.id, item.dueDate])).toEqual([['u1', dayAfter(3)]])
  })

  it('reads a summary row in full before completing it, so a repeating task moves on', async () => {
    store.loadedProject = 'upcoming'
    store.items = [{ ...row({ id: 'u1', content: 'Water plants', dueDate: today }), summary: true }]
    const full = row({ id: 'u1', content: 'Water plants', dueDate: today, recurrence: 'every day' })
    stubFetch(async (url, options) => {
      if (!options.method || options.method === 'GET') {
        return { ok: true, json: async () => ({ item: full, subtasks: [] }) }
      }
      return { ok: true, json: async () => ({ item: { ...full, dueDate: dayAfter(1) } }) }
    })

    await store.setCompleted('u1', true)

    expect(fetch.mock.calls[0][0]).toContain('view=detail&id=u1')
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({
      id: 'u1',
      completed: true,
      today,
      expectedDueDate: today,
    })
    expect(store.items.map((item) => [item.id, item.dueDate])).toEqual([['u1', dayAfter(1)]])
  })

  it('does not complete a summary row it could not read in full', async () => {
    store.loadedProject = 'upcoming'
    store.items = [{ ...row({ id: 'u1', content: 'Water plants', dueDate: today }), summary: true }]
    stubFetch(async () => ({ ok: false, status: 500, json: async () => ({ error: 'Nope' }) }))

    expect(await store.setCompleted('u1', true)).toBeNull()

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(store.items[0].completedAt).toBeNull()
  })
})

// The calendar edits tasks its own reads found, which the loaded list need
// not hold.
describe('editing a task the list does not hold', () => {
  it('sends the edit and resolves the server row, leaving the list alone', async () => {
    store.items = [{ ...ITEM }]
    const saved = { ...ITEM, id: 't9', dueTime: '10:00' }
    stubFetch(async () => ({ ok: true, json: async () => ({ item: saved }) }))

    const item = await store.patchItem(
      't9',
      { dueTime: '10:00' },
      { dueTime: '10:00' },
      'Failed to move the task.',
      { detached: true },
    )

    expect(item).toEqual(saved)
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ id: 't9', dueTime: '10:00' })
    expect(store.items).toEqual([ITEM])
  })

  it('says so, and resolves null, when the server refuses it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    stubFetch(async () => ({ ok: false, status: 500, json: async () => ({}) }))
    expect(
      await store.patchItem('t9', {}, { completed: true }, 'Failed to update the task.', {
        detached: true,
      }),
    ).toBeNull()
    expect(useToastStore().notify).toHaveBeenCalledWith('Failed to update the task.', 'error')
  })

  it('still refuses an edit to a missing row unless it is asked for detached', async () => {
    stubFetch(async () => ({ ok: true, json: async () => ({ item: ITEM }) }))
    expect(
      await store.patchItem('t9', {}, { content: 'x' }, 'Failed to rename the task.'),
    ).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })
})
