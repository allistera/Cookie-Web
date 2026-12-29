import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  canConfirmPlan,
  executeCommandPlan,
  formatDuration,
  formatPlanDate,
  isNaturalLanguageQuery,
  planConfirmLabel,
  requestCommandPlan,
} from '../naturalCommand'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('naturalCommand helpers', () => {
  it('recognises plain-English queries of three or more words', () => {
    expect(isNaturalLanguageQuery('move to')).toBe(false)
    expect(isNaturalLanguageQuery('open settings')).toBe(false)
    expect(isNaturalLanguageQuery("Move tomorrow's unfinished tasks to Friday")).toBe(true)
    expect(isNaturalLanguageQuery('Show car insurance')).toBe(true)
  })

  it('formats dates and durations clearly', () => {
    expect(formatPlanDate('2027-01-01')).toContain('1 Jan')
    expect(formatPlanDate('someday')).toBe('Someday')
    expect(formatPlanDate(null)).toBe('No date')
    expect(formatDuration(120)).toBe('2 hours')
    expect(formatDuration(90)).toBe('1 hr 30 min')
    expect(formatDuration(45)).toBe('45 min')
  })

  it('computes confirmation availability and labels by plan kind', () => {
    expect(canConfirmPlan({ kind: 'move_tasks' }, [])).toBe(false)
    expect(canConfirmPlan({ kind: 'move_tasks' }, ['t-1'])).toBe(true)
    expect(planConfirmLabel({ kind: 'move_tasks' }, 3)).toBe('Move 3 tasks')
    expect(planConfirmLabel({ kind: 'create_document' })).toBe('Create document')
    expect(planConfirmLabel({ kind: 'schedule_event' })).toBe('Add to Calendar')
    expect(planConfirmLabel({ kind: 'find_invoices' })).toBe('Open in Search')
    expect(planConfirmLabel({ kind: 'search' })).toBe('Open search')
  })
})

describe('requestCommandPlan', () => {
  it('posts instruction, date context and open email context to /command-plan', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ plan: { kind: 'search', query: 'car insurance', scope: 'all' } }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const plan = await requestCommandPlan(
      {
        instruction: 'Show me everything related to my car insurance',
        openEmailId: 'e-1',
        openEmailSubject: 'Renewal',
      },
      {
        authHeaders: async (extra) => ({ Authorization: 'Bearer tok', ...extra }),
        today: '2026-12-29',
        timeZone: 'Europe/London',
      },
    )

    expect(plan).toEqual({ kind: 'search', query: 'car insurance', scope: 'all' })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toMatch(/\/command-plan$/)
    expect(JSON.parse(init.body)).toEqual({
      instruction: 'Show me everything related to my car insurance',
      today: '2026-12-29',
      timeZone: 'Europe/London',
      context: { openEmailId: 'e-1', openEmailSubject: 'Renewal' },
    })
  })
})

describe('executeCommandPlan', () => {
  it('patches only selected tasks with optimistic due-date preconditions', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ item: { id: 't-1' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const notify = vi.fn()
    const refreshTasks = vi.fn()

    const result = await executeCommandPlan(
      {
        kind: 'move_tasks',
        toDate: '2027-01-01',
        tasks: [
          { id: 't-1', content: 'Task one', dueDate: '2026-12-30' },
          { id: 't-2', content: 'Task two', dueDate: '2026-12-30' },
        ],
      },
      { selectedTaskIds: ['t-1'] },
      {
        authHeaders: async (extra) => ({ Authorization: 'Bearer tok', ...extra }),
        notify,
        refreshTasks,
      },
    )

    expect(result).toEqual({ ok: true, moved: 1, failed: 0 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      id: 't-1',
      dueDate: '2027-01-01',
      ifDueDate: '2026-12-30',
      ifOpen: true,
    })
    expect(refreshTasks).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('Moved 1 task'), 'success')
  })

  it('creates a document with generated blocks and opens it', async () => {
    const createDocument = vi.fn().mockResolvedValue({ id: 'doc-9', title: 'Thread Summary' })
    const request = vi.fn().mockResolvedValue({ document: { id: 'doc-9' } })
    const navigate = vi.fn()
    const notify = vi.fn()

    const result = await executeCommandPlan(
      {
        kind: 'create_document',
        document: {
          title: 'Thread Summary',
          blocks: [{ type: 'paragraph', data: { text: 'Decisions made.' } }],
        },
      },
      {},
      {
        getDocumentsStore: async () => ({ createDocument, request }),
        navigate,
        notify,
      },
    )

    expect(result).toEqual({ ok: true, id: 'doc-9' })
    expect(request).toHaveBeenCalledWith('PATCH', {
      body: {
        id: 'doc-9',
        blocks: [{ type: 'paragraph', data: { text: 'Decisions made.' } }],
        source: 'ai',
      },
    })
    expect(navigate).toHaveBeenCalledWith('/documents/doc-9')
  })

  it('posts the chosen calendar slot and opens Calendar on that event', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ event: { id: 'evt-7' } }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const navigate = vi.fn()
    const notify = vi.fn()

    const result = await executeCommandPlan(
      {
        kind: 'schedule_event',
        event: {
          title: 'Work on Cookie',
          description: '',
          date: '2027-01-04',
          start: '09:00',
          end: '11:00',
          duration: 120,
          calendarId: 'cal-focus',
          calendarName: 'Focus time',
        },
      },
      { selectedSlot: { date: '2027-01-05', start: '13:00', end: '15:00' } },
      {
        authHeaders: async (extra) => ({ Authorization: 'Bearer tok', ...extra }),
        navigate,
        notify,
      },
    )

    expect(result).toEqual({ ok: true, id: 'evt-7' })
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      title: 'Work on Cookie',
      date: '2027-01-05',
      start: '13:00',
      duration: 120,
      calendar: 'cal-focus',
    })
    expect(navigate).toHaveBeenCalledWith({
      name: 'calendar',
      query: { date: '2027-01-05', event: 'evt-7' },
    })
  })

  it('navigates to Search for search and find_invoices plans', async () => {
    const navigate = vi.fn()
    await executeCommandPlan(
      { kind: 'search', query: 'car insurance', scope: 'all' },
      {},
      { navigate },
    )
    expect(navigate).toHaveBeenCalledWith({
      name: 'search',
      query: { q: 'car insurance', scope: 'all' },
    })
  })
})
