import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import AutomationsForm from '../AutomationsForm.vue'
import { localTimeZone } from '../../features/automations/automationJobs'
import { MCP_CONNECTIONS } from '../../features/automations/mcpConnections'
import { useAutomationsStore } from '../../stores/automations'

let store
// A stand-in for the Worker's connection list: Todoist, connected or not.
let listConnections

beforeEach(() => {
  setActivePinia(createPinia())
  store = useAutomationsStore()
  vi.spyOn(store, 'loadAutomationRuns').mockResolvedValue([])
  listConnections = vi
    .fn()
    .mockResolvedValue([{ server: 'todoist', name: 'Todoist', connected: true }])
})

afterEach(() => vi.restoreAllMocks())

async function mountPage(path = '/automations/new') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/automations/:section?', component: { template: '<div />' } }],
  })
  await router.push(path)
  const wrapper = mount(AutomationsForm, {
    global: { plugins: [router], provide: { [MCP_CONNECTIONS]: { listConnections } } },
  })
  await flushPromises()
  return { wrapper, router }
}

const name = (wrapper) => wrapper.get('#automation-name')
const task = (wrapper) => wrapper.get('#automation-task')
const schedule = (wrapper) => wrapper.get('#automation-schedule')
const reading = (wrapper) => wrapper.get('#automation-schedule-reading')
const submit = (wrapper) => wrapper.get('button[type="submit"]')
const todoist = (wrapper) => wrapper.get('input[aria-describedby="automation-connections-hint"]')
const cookie = (wrapper) => wrapper.get('#automation-cookie-mcp')

describe('AutomationsForm, creating', () => {
  it('creates with the MCP connections that were ticked', async () => {
    const create = vi.spyOn(store, 'create').mockResolvedValue({ id: 'automation-1' })
    const { wrapper } = await mountPage()

    expect(wrapper.get('.form-connections legend').text()).toBe('MCP Connections')
    expect(cookie(wrapper).element.checked).toBe(true)
    expect(wrapper.get('a[href="/automations/connection?id=cookie"]').text()).toBe('Cookie tools')
    expect(todoist(wrapper).element.checked).toBe(false)
    expect(todoist(wrapper).element.disabled).toBe(false)
    await name(wrapper).setValue('Plan the day')
    await task(wrapper).setValue('List what is due in Todoist today.')
    await todoist(wrapper).setValue(true)
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(create).toHaveBeenCalledWith({
      name: 'Plan the day',
      instruction: 'List what is due in Todoist today.',
      trigger: { type: 'cron', expression: '0 9 * * *', timeZone: localTimeZone() },
      mcpServers: ['todoist'],
      useCookieMcp: true,
    })
  })

  it('offers connected custom MCP servers under MCP Connections', async () => {
    listConnections.mockResolvedValue([
      { server: 'todoist', name: 'Todoist', connected: false },
      {
        server: 'mcp_a1b2c3d4',
        name: 'Linear',
        url: 'https://mcp.linear.example/mcp',
        custom: true,
        auth: 'none',
        connected: true,
      },
    ])
    const create = vi.spyOn(store, 'create').mockResolvedValue({ id: 'automation-1' })
    const { wrapper } = await mountPage()

    const boxes = wrapper.findAll('input[aria-describedby="automation-connections-hint"]')
    expect(boxes).toHaveLength(2)
    expect(boxes[0].element.disabled).toBe(true)
    expect(boxes[1].element.disabled).toBe(false)

    await name(wrapper).setValue('Triage Linear')
    await task(wrapper).setValue('Check open Linear issues.')
    await boxes[1].setValue(true)
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(create).toHaveBeenCalledWith({
      name: 'Triage Linear',
      instruction: 'Check open Linear issues.',
      trigger: { type: 'cron', expression: '0 9 * * *', timeZone: localTimeZone() },
      mcpServers: ['mcp_a1b2c3d4'],
      useCookieMcp: true,
    })
  })

  it('previews an unsaved automation with Dry run without saving it', async () => {
    const create = vi.spyOn(store, 'create').mockResolvedValue({ id: 'automation-1' })
    const dryRunDraft = vi.spyOn(store, 'dryRunDraft').mockResolvedValue({
      dryRun: true,
      automationId: null,
      automationName: 'Supplier invoices',
      status: 'succeeded',
      summary: 'Would create a high-priority task for Invoice #99.',
      details: {
        output: '',
        sampleEvent: {
          messageId: 'msg-1',
          from: 'Acme <billing@acme.test>',
          subject: 'Invoice #99 (£750)',
          receivedAt: '2026-11-28T10:00:00.000Z',
        },
        logs: [{ tool: 'cookie_create_task', failed: false, simulated: true }],
        plannedActions: [
          { tool: 'cookie_create_task', arguments: { content: 'Pay Invoice #99', priority: 2 } },
        ],
      },
    })
    const { wrapper } = await mountPage()

    await name(wrapper).setValue('Supplier invoices')
    await task(wrapper).setValue('If the invoice exceeds £500, create a high-priority task.')
    const dryRunButton = wrapper
      .findAll('.form-actions button[type="button"]')
      .find((button) => button.text() === 'Dry run')
    expect(dryRunButton.element.disabled).toBe(false)

    await dryRunButton.trigger('click')
    await flushPromises()

    expect(create).not.toHaveBeenCalled()
    expect(dryRunDraft).toHaveBeenCalledWith({
      name: 'Supplier invoices',
      instruction: 'If the invoice exceeds £500, create a high-priority task.',
      trigger: { type: 'cron', expression: '0 9 * * *', timeZone: localTimeZone() },
      mcpServers: [],
      useCookieMcp: true,
    })
    expect(wrapper.get('[data-testid="dry-run-sample-event"]').text()).toContain(
      'Invoice #99 (£750)',
    )
    expect(wrapper.get('[data-testid="dry-run-summary"]').text()).toBe(
      'Would create a high-priority task for Invoice #99.',
    )

    await wrapper.get('button[aria-label="Dismiss dry run preview"]').trigger('click')
    expect(wrapper.find('[data-testid="dry-run-preview"]').exists()).toBe(false)
  })

  it('creates an automation chained after another automation succeeds', async () => {
    store.isLoaded = true
    store.automations = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Extract invoice',
        system: false,
        enabled: true,
        trigger: { type: 'cron', expression: '0 9 * * *', timeZone: localTimeZone() },
      },
    ]
    const create = vi.spyOn(store, 'create').mockResolvedValue({ id: 'automation-2' })
    const { wrapper } = await mountPage()

    await name(wrapper).setValue('Notify finance')
    await task(wrapper).setValue('Send a summary notification.')
    await wrapper.get('#automation-trigger-kind').setValue('chain')
    expect(submit(wrapper).element.disabled).toBe(true)

    await wrapper.get('#automation-chain-source').setValue('11111111-1111-4111-8111-111111111111')
    expect(submit(wrapper).element.disabled).toBe(false)

    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(create).toHaveBeenCalledWith({
      name: 'Notify finance',
      instruction: 'Send a summary notification.',
      trigger: {
        type: 'event',
        event: 'automation_succeeded',
        sourceAutomationId: '11111111-1111-4111-8111-111111111111',
        timeZone: localTimeZone(),
      },
      mcpServers: [],
      useCookieMcp: true,
    })
  })

  it('does not offer a service that is not connected, and says where to connect it', async () => {
    listConnections.mockResolvedValue([{ server: 'todoist', name: 'Todoist', connected: false }])
    const { wrapper } = await mountPage()

    expect(todoist(wrapper).element.disabled).toBe(true)
    const link = wrapper.get('a[href="/automations/connection?id=todoist"]')
    expect(link.text()).toBe('Connect Todoist')
    expect(link.attributes('href')).toBe('/automations/connection?id=todoist')
  })

  it('leaves the boxes usable when the connections cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    listConnections.mockRejectedValue(new Error('offline'))
    const { wrapper } = await mountPage()

    expect(todoist(wrapper).element.disabled).toBe(false)
    expect(wrapper.find('a[href="/automations/connection?id=todoist"]').exists()).toBe(false)
  })

  it('starts empty, every day at 09:00 where the person is, with a label on every input', async () => {
    const { wrapper } = await mountPage()

    expect(wrapper.get('h1').text()).toBe('Create Automation')
    expect(name(wrapper).element.value).toBe('')
    expect(task(wrapper).element.value).toBe('')
    expect(schedule(wrapper).element.value).toBe('Every day at 09:00')
    expect(reading(wrapper).attributes('role')).toBe('status')
    expect(reading(wrapper).text()).toBe(`Every day at 09:00, ${localTimeZone()} time · 0 9 * * *`)
    expect(
      wrapper.findAll('label').map((label) => [label.attributes('for'), label.text()]),
    ).toEqual([
      ['automation-name', 'Name'],
      ['automation-task', 'AI Task'],
      ['automation-trigger-kind', 'Trigger'],
      ['automation-schedule', 'Schedule'],
      // The MCP Connections boxes are labelled by wrapping them.
      [undefined, 'Cookie'],
      [undefined, 'Todoist'],
    ])
    expect(task(wrapper).attributes('maxlength')).toBe('2000')
    expect(name(wrapper).attributes('maxlength')).toBe('120')
    expect(wrapper.get('#automation-task-hint').text()).toBe(
      'Cookie follows these instructions on each run. It can also sync Todoist and rebuild AI Today.',
    )
    expect(wrapper.get('#automation-schedule-hint').text()).toContain('every weekday at 8am')
    // Nothing to create yet.
    expect(submit(wrapper).text()).toBe('Create automation')
    expect(submit(wrapper).element.disabled).toBe(true)
    expect(wrapper.text()).toContain('Give the automation a name and an AI Task.')
    expect(wrapper.find('[data-testid="automation-settings-runs"]').exists()).toBe(false)
  })

  it('is filled in from the starting point a Templates card names', async () => {
    const { wrapper } = await mountPage('/automations/new?job=reschedule_overdue')

    expect(name(wrapper).element.value).toBe('Reschedule Overdue Tasks to Today')
    expect(task(wrapper).element.value).toBe('Move every overdue task to today.')
    expect(schedule(wrapper).element.value).toBe('Every day at 00:00')
    expect(reading(wrapper).text()).toBe(`Every day at 00:00, ${localTimeZone()} time · 0 0 * * *`)
    expect(wrapper.get('.form-template').text()).toContain(
      'Filled in from the “Reschedule Overdue Tasks to Today” template.',
    )
    expect(submit(wrapper).element.disabled).toBe(false)
  })

  it('starts empty for a starting point it does not know', async () => {
    const { wrapper } = await mountPage('/automations/new?job=send_everything')

    expect(name(wrapper).element.value).toBe('')
    expect(wrapper.find('.form-template').exists()).toBe(false)
  })

  it('creates the automation from a plain-English schedule and compiles cron behind the scenes', async () => {
    const create = vi.spyOn(store, 'create').mockResolvedValue({ id: 'automation-1' })
    const { wrapper, router } = await mountPage()

    await name(wrapper).setValue('  Morning triage ')
    await task(wrapper).setValue('Summarize urgent emails.')
    await schedule(wrapper).setValue('every weekday at 8am')
    expect(reading(wrapper).text()).toBe(`Weekdays at 08:00, ${localTimeZone()} time · 0 8 * * 1-5`)
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(create).toHaveBeenCalledWith({
      name: 'Morning triage',
      instruction: 'Summarize urgent emails.',
      trigger: { type: 'cron', expression: '0 8 * * 1-5', timeZone: localTimeZone() },
      mcpServers: [],
      useCookieMcp: true,
    })
    expect(router.currentRoute.value.path).toBe('/automations')
  })

  it('still accepts a raw cron expression and normalizes it', async () => {
    const create = vi.spyOn(store, 'create').mockResolvedValue({ id: 'automation-1' })
    const { wrapper, router } = await mountPage()

    await name(wrapper).setValue('  Weekly review ')
    await task(wrapper).setValue('Add a task to review the week.')
    await schedule(wrapper).setValue(' 0  17 * * FRI ')
    expect(reading(wrapper).text()).toBe(`Fri at 17:00, ${localTimeZone()} time · 0 17 * * fri`)
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(create).toHaveBeenCalledWith({
      name: 'Weekly review',
      instruction: 'Add a task to review the week.',
      trigger: { type: 'cron', expression: '0 17 * * fri', timeZone: localTimeZone() },
      mcpServers: [],
      useCookieMcp: true,
    })
    expect(router.currentRoute.value.path).toBe('/automations')
  })

  it('stays on the page when the automation could not be created', async () => {
    vi.spyOn(store, 'create').mockResolvedValue(null)
    const { wrapper, router } = await mountPage('/automations/new?job=reschedule_overdue')

    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/automations/new')
    expect(submit(wrapper).element.disabled).toBe(false)
  })

  it.each([
    [
      '0 9 * *',
      'A schedule is five cron fields: minute, hour, day of month, month and day of week.',
    ],
    [
      '*/15 * * * *',
      'The minute must be one number from 0 to 59: an automation runs at most once an hour.',
    ],
  ])('will not save %j and says why', async (expression, problem) => {
    const create = vi.spyOn(store, 'create')
    const { wrapper } = await mountPage('/automations/new?job=reschedule_overdue')

    await schedule(wrapper).setValue(expression)

    expect(reading(wrapper).text()).toBe(problem)
    expect(reading(wrapper).classes()).toContain('is-problem')
    expect(submit(wrapper).element.disabled).toBe(true)
    await wrapper.get('form').trigger('submit')
    expect(create).not.toHaveBeenCalled()
  })

  it('names a schedule it cannot read in words without guessing, and leaves it to the Worker', async () => {
    const { wrapper } = await mountPage('/automations/new?job=reschedule_overdue')

    await schedule(wrapper).setValue('0 9 * 1 *')

    expect(reading(wrapper).text()).toBe(
      `Runs on the cron schedule “0 9 * 1 *”, ${localTimeZone()} time.`,
    )
    expect(submit(wrapper).element.disabled).toBe(false)
  })
})

describe('AutomationsForm, an automation’s settings', () => {
  // Kept in a zone other than the suite's, to show the saved zone is used.
  const ZONE = localTimeZone() === 'Pacific/Kiritimati' ? 'Etc/GMT+12' : 'Pacific/Kiritimati'
  const SAVED = {
    id: 'automation-1',
    name: 'Weekly review',
    handler: 'agent',
    instruction: 'Add a task to review the week.',
    trigger: { type: 'cron', expression: '0 17 * * fri', timeZone: ZONE },
    enabled: true,
    nextRunAt: '2026-12-04T03:00:00.000Z',
    system: false,
  }

  // What the read on a direct visit brings back.
  function loadsWith(automations) {
    return vi.spyOn(store, 'load').mockImplementation(async () => {
      store.automations = automations
      store.isLoaded = true
      return true
    })
  }

  it('reads the automations on a direct visit and fills the form from the saved one', async () => {
    const load = loadsWith([SAVED])
    const { wrapper } = await mountPage('/automations/job?id=automation-1')

    expect(load).toHaveBeenCalledTimes(1)
    expect(wrapper.get('h1').text()).toBe('Automation settings')
    expect(wrapper.get('.page-subtitle').text()).toBe(
      'Change what “Weekly review” does and when it runs.',
    )
    expect(name(wrapper).element.value).toBe('Weekly review')
    expect(task(wrapper).element.value).toBe('Add a task to review the week.')
    expect(schedule(wrapper).element.value).toBe('Fri at 17:00')
    expect(reading(wrapper).text()).toBe(`Fri at 17:00, ${ZONE} time · 0 17 * * 5`)
    expect(wrapper.get('.form-facts').text()).toMatch(
      new RegExp(`^Next run .*, ${ZONE.replace('+', '\\+')} time\\.$`),
    )
    expect(submit(wrapper).text()).toBe('Save')
  })

  it('does not read again when the automations are already loaded', async () => {
    const load = loadsWith([SAVED])
    store.automations = [SAVED]
    store.isLoaded = true

    const { wrapper } = await mountPage('/automations/job?id=automation-1')

    expect(load).not.toHaveBeenCalled()
    expect(name(wrapper).element.value).toBe('Weekly review')
  })

  it('saves only what changed, in the saved zone, and goes to the Dashboard', async () => {
    loadsWith([SAVED])
    const update = vi.spyOn(store, 'update').mockResolvedValue(true)
    const { wrapper, router } = await mountPage('/automations/job?id=automation-1')

    // Nothing has changed yet.
    expect(submit(wrapper).element.disabled).toBe(true)
    await task(wrapper).setValue('Add a task to review the week, and move anything overdue.')
    await schedule(wrapper).setValue('every 2 hours from 9am to 5pm on weekdays')
    expect(reading(wrapper).text()).toBe(
      `Every 2 hours from 09:00 to 17:00, weekdays, ${ZONE} time · 0 9-17/2 * * 1-5`,
    )
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(update).toHaveBeenCalledTimes(1)
    expect(update).toHaveBeenCalledWith('automation-1', {
      instruction: 'Add a task to review the week, and move anything overdue.',
      trigger: { type: 'cron', expression: '0 9-17/2 * * 1-5', timeZone: ZONE },
    })
    expect(router.currentRoute.value.path).toBe('/automations')
  })

  it('sends only the MCP connections when those are all that changed, and lets a lost one be unticked', async () => {
    // Todoist was given to the automation and has since been disconnected.
    listConnections.mockResolvedValue([{ server: 'todoist', name: 'Todoist', connected: false }])
    loadsWith([{ ...SAVED, mcpServers: ['todoist'] }])
    const update = vi.spyOn(store, 'update').mockResolvedValue(true)
    const { wrapper } = await mountPage('/automations/job?id=automation-1')

    expect(todoist(wrapper).element.checked).toBe(true)
    expect(todoist(wrapper).element.disabled).toBe(false)
    expect(submit(wrapper).element.disabled).toBe(true)

    await todoist(wrapper).setValue(false)
    expect(todoist(wrapper).element.disabled).toBe(true)
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(update).toHaveBeenCalledWith('automation-1', { mcpServers: [] })
  })

  it('counts a schedule written differently but stored the same as no change', async () => {
    loadsWith([SAVED])
    const { wrapper } = await mountPage('/automations/job?id=automation-1')

    await schedule(wrapper).setValue('  0 17 * *   FRI ')

    expect(submit(wrapper).element.disabled).toBe(true)
  })

  it('stays on the page when the Worker refuses the change', async () => {
    loadsWith([SAVED])
    vi.spyOn(store, 'update').mockResolvedValue(false)
    const { wrapper, router } = await mountPage('/automations/job?id=automation-1')

    await schedule(wrapper).setValue('0 25 * * *')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(router.currentRoute.value.fullPath).toBe('/automations/job?id=automation-1')
    expect(schedule(wrapper).element.value).toBe('0 25 * * *')
    expect(submit(wrapper).element.disabled).toBe(false)
  })

  it('keeps what the person typed when the automations are read again', async () => {
    loadsWith([SAVED])
    const { wrapper } = await mountPage('/automations/job?id=automation-1')

    await name(wrapper).setValue('Friday review')
    store.automations = [{ ...SAVED, instruction: 'Something newer.' }]
    await flushPromises()

    expect(name(wrapper).element.value).toBe('Friday review')
    expect(task(wrapper).element.value).toBe('Add a task to review the week.')
  })

  it('hides a system automation opened by its settings URL', async () => {
    loadsWith([{ ...SAVED, system: true }])
    const { wrapper } = await mountPage('/automations/job?id=automation-1')

    expect(wrapper.get('h1').text()).toBe('Automation not found')
    expect(wrapper.find('form').exists()).toBe(false)
  })

  it('opens the settings of News Picks, which its owner schedules', async () => {
    loadsWith([{ ...SAVED, system: true, handler: 'news_picks' }])
    const { wrapper } = await mountPage('/automations/job?id=automation-1')

    expect(wrapper.find('form').exists()).toBe(true)
  })

  it('says an automation it cannot find was not found and links back to the Dashboard', async () => {
    loadsWith([SAVED])
    const { wrapper } = await mountPage('/automations/job?id=gone')

    expect(wrapper.get('h1').text()).toBe('Automation not found')
    expect(wrapper.find('form').exists()).toBe(false)
    const back = wrapper.get('a')
    expect(back.text()).toBe('Back to the Dashboard')
    expect(back.attributes('href')).toBe('/automations')
  })

  it('treats a missing id as not found', async () => {
    loadsWith([SAVED])
    const { wrapper } = await mountPage('/automations/job')

    expect(wrapper.get('h1').text()).toBe('Automation not found')
  })

  it('offers another go when the automations could not be read', async () => {
    const load = vi.spyOn(store, 'load').mockImplementation(async () => {
      store.loadFailed = true
      return false
    })
    const { wrapper } = await mountPage('/automations/job?id=automation-1')

    const alert = wrapper.get('[role="alert"]')
    expect(alert.text()).toContain('Could not load your automations.')
    await alert.get('button').trigger('click')
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('shows recent runs with logs, inputs, and model inside automation settings', async () => {
    loadsWith([SAVED])
    const recent = [
      {
        id: 'run-latest',
        automationId: 'automation-1',
        automationName: 'Weekly review',
        trigger: 'schedule',
        status: 'succeeded',
        summary: 'Added the weekly review task.',
        startedAt: '2026-11-28T17:00:00.000Z',
        finishedAt: '2026-11-28T17:00:08.000Z',
        model: 'gpt-6-luna',
        details: {
          model: 'gpt-6-luna',
          inputs: {
            instruction: 'Add a task to review the week.',
            trigger: 'schedule',
            timeZone: ZONE,
            connections: ['Cookie'],
          },
          output: 'Created 1 task.',
          logs: [
            {
              tool: 'cookie_create_task',
              failed: false,
              input: { content: 'Review the week' },
            },
          ],
        },
      },
      {
        id: 'run-older',
        automationId: 'automation-1',
        automationName: 'Weekly review',
        trigger: 'manual',
        status: 'failed',
        summary: 'The run failed.',
        startedAt: '2026-11-21T17:00:00.000Z',
        finishedAt: '2026-11-21T17:00:04.000Z',
        model: 'gpt-6.1-terra',
        details: {
          model: 'gpt-6.1-terra',
          inputs: {
            instruction: 'Add a task to review the week.',
            trigger: 'manual',
            timeZone: ZONE,
            connections: ['Cookie'],
          },
          output: '',
          logs: [],
        },
      },
    ]
    const loadRuns = vi.spyOn(store, 'loadAutomationRuns').mockResolvedValue(recent)
    const getRun = vi.spyOn(store, 'getRun')

    const { wrapper } = await mountPage('/automations/job?id=automation-1')

    expect(loadRuns).toHaveBeenCalledWith('automation-1')
    // Details were preloaded with the automation's recent runs, so no extra getRun call is needed.
    expect(getRun).not.toHaveBeenCalled()
    const section = wrapper.get('[data-testid="automation-settings-runs"]')
    const items = section.findAll('[data-testid="settings-run"]')
    expect(items).toHaveLength(2)
    // Latest run is auto-expanded so its logs, inputs, and model are visible right away.
    expect(items[0].get('button').attributes('aria-expanded')).toBe('true')
    expect(items[0].get('[data-testid="settings-run-model"]').text()).toBe('gpt-6-luna')
    expect(items[0].get('[data-testid="run-model"]').text()).toContain('gpt-6-luna')
    expect(items[0].get('[data-testid="run-input-instruction"]').text()).toBe(
      'Add a task to review the week.',
    )
    expect(items[0].get('.run-logs code').text()).toBe('cookie_create_task')
    expect(items[0].get('[data-testid="run-log-inputs"]').text()).toContain('Review the week')

    // Expanding the earlier run switches to its details.
    await items[1].get('button').trigger('click')
    expect(items[1].get('button').attributes('aria-expanded')).toBe('true')
    expect(items[1].get('[data-testid="run-model"]').text()).toContain('gpt-6.1-terra')
    expect(items[1].text()).toContain('No tools were called.')

    // Refresh reloads recent runs.
    await section.get('.form-runs-header button').trigger('click')
    await flushPromises()
    expect(loadRuns).toHaveBeenCalledTimes(2)
  })

  it('shows an empty message when the automation has no runs yet, and lets a failed load retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    loadsWith([SAVED])
    const loadRuns = vi
      .spyOn(store, 'loadAutomationRuns')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce([])

    const { wrapper } = await mountPage('/automations/job?id=automation-1')

    const section = wrapper.get('[data-testid="automation-settings-runs"]')
    expect(section.get('[role="alert"]').text()).toContain('Could not load recent runs.')
    await section.get('[role="alert"] button').trigger('click')
    await flushPromises()

    expect(loadRuns).toHaveBeenCalledTimes(2)
    expect(section.get('[data-testid="settings-runs-empty"]').text()).toBe(
      'No runs yet for this automation.',
    )
  })
})
