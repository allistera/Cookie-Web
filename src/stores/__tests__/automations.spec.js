import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AUTOMATIONS_API_URL } from '../../lib/apiWorkers'
import { isOnline } from '../../lib/connectivity'
import { useAutomationsStore } from '../automations'
import { useProjectsStore } from '../projects'
import { useTaskItemsStore } from '../taskItems'
import { useTaskLabelsStore } from '../taskLabels'
import { useToastStore } from '../toasts'

const TRIGGER = { type: 'cron', expression: '0 0 * * 1', timeZone: 'Europe/London' }
const NEW = {
  name: 'Reschedule Overdue Tasks to Today',
  instruction: 'Move every overdue task to today.',
  trigger: TRIGGER,
}
const AUTOMATION = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Reschedule Overdue Tasks to Today',
  handler: 'agent',
  instruction: 'Move every overdue task to today.',
  trigger: TRIGGER,
  system: false,
  enabled: true,
  nextRunAt: '2026-11-30T00:00:00.000Z',
}
const RUN = {
  id: 'run-1',
  automationId: AUTOMATION.id,
  automationName: AUTOMATION.name,
  status: 'succeeded',
  summary: 'Moved 2 overdue tasks to today.',
  startedAt: '2026-11-28T15:00:00.000Z',
}

const ok = (body, status = 200) => ({ ok: true, status, json: async () => body })
const failure = (status, body) => ({ ok: false, status, json: async () => body })

let store
let notify
let tasks

beforeEach(() => {
  setActivePinia(createPinia())
  store = useAutomationsStore()
  vi.spyOn(store, 'authHeaders').mockResolvedValue({})
  notify = vi.spyOn(useToastStore(), 'notify').mockImplementation(() => 1)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  // The tasks store a run refreshes; its own requests are not under test.
  tasks = useTaskItemsStore()
  vi.spyOn(tasks, 'loadItems').mockResolvedValue()
  vi.spyOn(tasks, 'invalidateHistory')
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// Answers each request from `routes`, keyed by "METHOD /path".
function stubApi(routes) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, options = {}) => {
      const key = `${options.method ?? 'GET'} ${String(url).slice(AUTOMATIONS_API_URL.length)}`
      const answer = routes[key]
      if (!answer) throw new Error(`Unexpected request ${key}`)
      return answer(options.body ? JSON.parse(options.body) : undefined)
    }),
  )
}

describe('automations store', () => {
  it('loads the automations and their runs from the automations Worker', async () => {
    stubApi({
      'GET /automations': () => ok({ automations: [AUTOMATION] }),
      'GET /automation-runs': () => ok({ runs: [RUN] }),
    })

    expect(await store.load()).toBe(true)

    expect(store.automations).toEqual([AUTOMATION])
    expect(store.runs).toEqual([RUN])
    expect(store.isLoaded).toBe(true)
    expect(store.loadFailed).toBe(false)
  })

  it('marks a failed load and keeps what it already had', async () => {
    store.automations = [AUTOMATION]
    stubApi({
      'GET /automations': () => failure(500, { error: 'Request failed' }),
      'GET /automation-runs': () => ok({ runs: [] }),
    })

    expect(await store.load()).toBe(false)

    expect(store.loadFailed).toBe(true)
    expect(store.automations).toEqual([AUTOMATION])
  })

  it('creates an automation, lists it and says it is on', async () => {
    const sent = []
    stubApi({
      'POST /automations': (body) => {
        sent.push(body)
        return ok({ automation: AUTOMATION }, 201)
      },
    })

    const created = await store.create(NEW)

    expect(created).toEqual(AUTOMATION)
    // An automation made without MCP connections is sent with none.
    expect(sent).toEqual([{ ...NEW, mcpServers: [] }])
    expect(store.automations).toEqual([AUTOMATION])
    expect(notify).toHaveBeenCalledWith(
      '“Reschedule Overdue Tasks to Today” is switched on',
      'success',
    )
  })

  it('reports the Worker’s reason when an automation cannot be created', async () => {
    stubApi({
      'POST /automations': () => failure(409, { error: 'An account can have 20 automations' }),
    })

    expect(await store.create(NEW)).toBeNull()

    expect(store.automations).toEqual([])
    expect(notify).toHaveBeenCalledWith('An account can have 20 automations', 'error')
  })

  it('shows the Worker’s own words when it refuses a schedule', async () => {
    const minute =
      'The minute must be one number from 0 to 59: an automation runs at most once an hour'
    stubApi({ 'POST /automations': () => failure(400, { error: minute }) })

    expect(
      await store.create({ ...NEW, trigger: { ...TRIGGER, expression: '*/5 * * * *' } }),
    ).toBeNull()

    expect(notify).toHaveBeenCalledWith(minute, 'error')
  })

  it('sends only the fields it is given in one change and keeps the row the Worker answers with', async () => {
    store.automations = [AUTOMATION]
    const trigger = { ...TRIGGER, expression: '0 9 * * 1-5' }
    const changed = { ...AUTOMATION, instruction: 'Move overdue tasks.', trigger }
    const sent = []
    stubApi({
      'PATCH /automations': (body) => {
        sent.push(body)
        return ok({ automation: changed })
      },
    })
    const before = store.writeSeq

    expect(await store.update(AUTOMATION.id, { instruction: 'Move overdue tasks.', trigger })).toBe(
      true,
    )

    expect(sent).toEqual([{ id: AUTOMATION.id, instruction: 'Move overdue tasks.', trigger }])
    expect(store.automations).toEqual([changed])
    expect(store.writeSeq).toBe(before + 1)
    expect(store.busy).toEqual([])
  })

  it('leaves the automation as it was and says why when a change is refused', async () => {
    store.automations = [AUTOMATION]
    stubApi({
      'PATCH /automations': () => failure(400, { error: 'The hour "25" is not a cron value' }),
    })

    expect(
      await store.update(AUTOMATION.id, { trigger: { ...TRIGGER, expression: '0 25 * * *' } }),
    ).toBe(false)

    expect(store.automations).toEqual([AUTOMATION])
    expect(notify).toHaveBeenCalledWith('The hour "25" is not a cron value', 'error')
  })

  it('reports the Worker’s reason when a system automation cannot be deleted', async () => {
    const system = { ...AUTOMATION, id: 'system-1', system: true }
    store.automations = [system]
    stubApi({
      'DELETE /automations': () =>
        failure(409, { error: 'Cookie sets this automation up itself. Switch it off instead.' }),
    })

    expect(await store.remove('system-1')).toBe(false)

    expect(store.automations).toEqual([system])
    expect(notify).toHaveBeenCalledWith(
      'Cookie sets this automation up itself. Switch it off instead.',
      'error',
    )
  })

  it('switches an automation off with the row the Worker answers with', async () => {
    store.automations = [AUTOMATION]
    const off = { ...AUTOMATION, enabled: false, nextRunAt: null }
    const sent = []
    stubApi({
      'PATCH /automations': (body) => {
        sent.push(body)
        return ok({ automation: off })
      },
    })

    expect(await store.setEnabled(AUTOMATION.id, false)).toBe(true)

    expect(sent).toEqual([{ id: AUTOMATION.id, enabled: false }])
    expect(store.automations).toEqual([off])
    expect(store.busy).toEqual([])
  })

  it('leaves the automation as it was when the change is refused', async () => {
    store.automations = [AUTOMATION]
    stubApi({ 'PATCH /automations': () => failure(500, {}) })

    expect(await store.setEnabled(AUTOMATION.id, false)).toBe(false)

    expect(store.automations).toEqual([AUTOMATION])
    expect(notify).toHaveBeenCalledWith('Could not change the automation', 'error')
  })

  it('does not send a second change for an automation while one is under way', async () => {
    store.automations = [AUTOMATION]
    let release
    stubApi({
      'PATCH /automations': () =>
        new Promise((resolve) => {
          release = () => resolve(ok({ automation: AUTOMATION }))
        }),
    })

    const first = store.setEnabled(AUTOMATION.id, false)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    expect(store.busy).toEqual([AUTOMATION.id])
    expect(await store.setEnabled(AUTOMATION.id, true)).toBe(false)
    release()
    await first

    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('deletes an automation together with its runs', async () => {
    store.automations = [AUTOMATION]
    store.runs = [RUN, { ...RUN, id: 'run-2', automationId: 'another' }]
    stubApi({ 'DELETE /automations': () => ({ ok: true, status: 204 }) })

    expect(await store.remove(AUTOMATION.id)).toBe(true)

    expect(store.automations).toEqual([])
    expect(store.runs.map((run) => run.id)).toEqual(['run-2'])
  })

  it('runs an automation now, puts the run first and says what it did', async () => {
    store.automations = [AUTOMATION]
    store.runs = [{ ...RUN, id: 'older' }]
    stubApi({ 'POST /automations/run': () => ok({ run: RUN }) })

    expect(await store.runNow(AUTOMATION.id)).toBe(true)

    expect(store.runs.map((run) => run.id)).toEqual(['run-1', 'older'])
    expect(notify).toHaveBeenCalledWith('Moved 2 overdue tasks to today.', 'success')
  })

  it('waits minutes for a long run, without calling the app offline', async () => {
    vi.useFakeTimers()
    try {
      const signals = []
      vi.stubGlobal(
        'fetch',
        vi.fn((_url, options) => {
          signals.push(options.signal)
          return new Promise((resolve) => setTimeout(() => resolve(ok({ run: RUN })), 200_000))
        }),
      )
      const ran = store.runNow(AUTOMATION.id)
      await vi.advanceTimersByTimeAsync(200_000)

      expect(await ran).toBe(true)
      expect(signals[0].aborted).toBe(false)
      expect(notify).toHaveBeenCalledWith(RUN.summary, 'success')
      expect(isOnline.value).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reloads the task list that is open and tells whatever shows tasks, after a run', async () => {
    tasks.loadedProject = 'today'
    stubApi({ 'POST /automations/run': () => ok({ run: RUN }) })

    await store.runNow(AUTOMATION.id)

    expect(tasks.loadItems).toHaveBeenCalledWith('today', { force: true })
    expect(tasks.invalidateHistory).toHaveBeenCalledTimes(1)
  })

  it('reloads the projects and labels Tasks has loaded too, which a Todoist sync changes', async () => {
    const projects = useProjectsStore()
    const labels = useTaskLabelsStore()
    const loadProjects = vi.spyOn(projects, 'loadProjects').mockResolvedValue(true)
    const loadLabels = vi.spyOn(labels, 'loadLabels').mockResolvedValue(true)
    projects.isLoaded = true
    labels.isLoaded = true
    stubApi({ 'POST /automations/run': () => ok({ run: RUN }) })

    await store.runNow(AUTOMATION.id)

    expect(loadProjects).toHaveBeenCalledWith({ force: true })
    expect(loadLabels).toHaveBeenCalledWith({ force: true })
  })

  it('reads no task list when none has been opened, but still says tasks changed', async () => {
    stubApi({ 'POST /automations/run': () => ok({ run: RUN }) })

    await store.runNow(AUTOMATION.id)

    expect(tasks.loadItems).not.toHaveBeenCalled()
    expect(tasks.invalidateHistory).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a run that failed part-way', () => ok({ run: { ...RUN, status: 'failed' } })],
    ['a run whose answer never arrived', () => failure(500, {})],
  ])('reloads tasks after %s, which may already have moved some', async (_label, answer) => {
    tasks.loadedProject = 'inbox'
    stubApi({ 'POST /automations/run': answer })

    await store.runNow(AUTOMATION.id)

    expect(tasks.loadItems).toHaveBeenCalledWith('inbox', { force: true })
    expect(tasks.invalidateHistory).toHaveBeenCalledTimes(1)
  })

  it('does not let a read that started before a delete bring the row back', async () => {
    store.automations = [AUTOMATION]
    store.isLoaded = true
    // The first GET is held; the read made again after the delete sees the
    // server as the delete left it.
    let releaseStale
    let reads = 0
    stubApi({
      'GET /automations': () => {
        reads += 1
        if (reads > 1) return ok({ automations: [] })
        return new Promise((resolve) => {
          releaseStale = () => resolve(ok({ automations: [AUTOMATION] }))
        })
      },
      'GET /automation-runs': () => ok({ runs: [] }),
      'DELETE /automations': () => ({ ok: true, status: 204 }),
    })

    const loading = store.load()
    await vi.waitFor(() => expect(releaseStale).toBeTypeOf('function'))
    expect(await store.remove(AUTOMATION.id)).toBe(true)
    expect(store.automations).toEqual([])

    releaseStale()
    expect(await loading).toBe(true)

    expect(store.automations).toEqual([])
    expect(reads).toBe(2)
  })

  it.each([
    ['a new automation', (s) => s.create(NEW)],
    ['a switch', (s) => s.setEnabled(AUTOMATION.id, false)],
    ['a change of settings', (s) => s.update(AUTOMATION.id, { name: 'Overdue' })],
    ['a run', (s) => s.runNow(AUTOMATION.id)],
  ])('counts %s as a write a pending read must not overwrite', async (_label, write) => {
    store.automations = [AUTOMATION]
    stubApi({
      'POST /automations': () => ok({ automation: { ...AUTOMATION, id: 'new' } }, 201),
      'PATCH /automations': () => ok({ automation: { ...AUTOMATION, enabled: false } }),
      'POST /automations/run': () => ok({ run: RUN }),
    })
    const before = store.writeSeq

    await write(store)

    expect(store.writeSeq).toBe(before + 1)
  })

  it('reports a run that failed as an error', async () => {
    const failed = { ...RUN, status: 'failed', summary: 'The run failed.' }
    stubApi({ 'POST /automations/run': () => ok({ run: failed }) })

    await store.runNow(AUTOMATION.id)

    expect(notify).toHaveBeenCalledWith('The run failed.', 'error')
  })

  it('previews a saved automation with dryRun without mutating runs, writeSeq or tasks', async () => {
    const preview = {
      dryRun: true,
      automationId: AUTOMATION.id,
      automationName: AUTOMATION.name,
      trigger: 'dry_run',
      status: 'succeeded',
      summary: 'Would move 2 overdue tasks to today.',
      details: {
        output: '',
        logs: [{ tool: 'cookie_reschedule_overdue_tasks', failed: false, simulated: true }],
        plannedActions: [{ tool: 'cookie_reschedule_overdue_tasks', arguments: {} }],
      },
    }
    const sent = []
    tasks.loadedProject = 'today'
    store.runs = [RUN]
    stubApi({
      'POST /automations/dry-run': (body) => {
        sent.push(body)
        return ok({ run: preview })
      },
    })
    const beforeWrites = store.writeSeq

    const result = await store.dryRun(AUTOMATION.id)

    expect(sent).toEqual([{ id: AUTOMATION.id }])
    expect(result).toEqual(preview)
    expect(store.runs).toEqual([RUN])
    expect(store.writeSeq).toBe(beforeWrites)
    expect(store.busy).toEqual([])
    expect(tasks.loadItems).not.toHaveBeenCalled()
    expect(tasks.invalidateHistory).not.toHaveBeenCalled()
  })

  it('previews an unsaved draft via dryRunDraft and reports errors cleanly', async () => {
    const preview = {
      dryRun: true,
      automationId: null,
      automationName: 'Draft',
      status: 'succeeded',
      summary: 'Would create 1 task.',
      details: { output: '', logs: [], plannedActions: [] },
    }
    const sent = []
    stubApi({
      'POST /automations/dry-run': (body) => {
        sent.push(body)
        return ok({ run: preview })
      },
    })

    const result = await store.dryRunDraft({ ...NEW, useCookieMcp: true })

    expect(sent).toEqual([{ ...NEW, mcpServers: [], useCookieMcp: true }])
    expect(result).toEqual(preview)

    stubApi({
      'POST /automations/dry-run': () => failure(500, { error: 'Preview failed' }),
    })
    expect(await store.dryRunDraft(NEW)).toBeNull()
    expect(notify).toHaveBeenCalledWith('Preview failed', 'error')
  })

  it('loads recent runs with details for a single automation', async () => {
    const detailed = {
      ...RUN,
      model: 'gpt-6-luna',
      details: { output: 'Moved 2 tasks.', logs: [], model: 'gpt-6-luna' },
    }
    stubApi({
      [`GET /automation-runs?automationId=${AUTOMATION.id}`]: () => ok({ runs: [detailed] }),
    })

    const runs = await store.loadAutomationRuns(AUTOMATION.id)

    expect(runs).toEqual([detailed])
  })
})
