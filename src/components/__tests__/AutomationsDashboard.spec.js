import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import AutomationsDashboard from '../AutomationsDashboard.vue'
import { localTimeZone } from '../../features/automations/automationJobs'
import { greetingNameOf } from '../../lib/greetingName'
import { useInboxStore } from '../../stores/inbox'
import { useAutomationsStore } from '../../stores/automations'

const AUTOMATION = {
  id: 'automation-1',
  name: 'Reschedule Overdue Tasks to Today',
  handler: 'agent',
  instruction: 'Move every overdue task to today.',
  trigger: {
    type: 'cron',
    expression: '0 0 * * *',
    // Wherever the suite runs: a schedule made in the zone the person is in.
    timeZone: localTimeZone(),
  },
  enabled: true,
  nextRunAt: '2026-11-29T12:00:00.000Z',
  system: false,
}
const RUN = {
  id: 'run-1',
  automationId: 'automation-1',
  automationName: 'Reschedule Overdue Tasks to Today',
  status: 'succeeded',
  summary: 'Moved 2 overdue tasks to today.',
  startedAt: '2026-11-28T12:00:00.000Z',
}

let store
// What the page's read on arrival brings back.
let loaded

beforeEach(() => {
  setActivePinia(createPinia())
  store = useAutomationsStore()
  loaded = { automations: [], runs: [] }
  vi.spyOn(store, 'load').mockImplementation(async () => {
    store.automations = loaded.automations
    store.runs = loaded.runs
    store.isLoaded = true
    return true
  })
})

// A plain anchor in place of the router's link, writing a route object's
// query into its href as the router would.
const RouterLinkStub = {
  props: ['to'],
  computed: {
    href() {
      return this.to?.path ? `${this.to.path}?${new URLSearchParams(this.to.query)}` : this.to
    },
  },
  template: '<a :href="href"><slot /></a>',
}

function mountDashboard() {
  return mount(AutomationsDashboard, { global: { stubs: { RouterLink: RouterLinkStub } } })
}

async function mountLoaded(automations = [AUTOMATION], runs = [RUN]) {
  loaded = { automations, runs }
  const wrapper = mountDashboard()
  await flushPromises()
  return wrapper
}

describe('AutomationsDashboard', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows only personal automations and counts only those that are enabled', async () => {
    loaded.automations = [
      AUTOMATION,
      { ...AUTOMATION, id: 'off', enabled: false },
      { ...AUTOMATION, id: 'hidden', system: true },
    ]
    const wrapper = mountDashboard()
    expect(wrapper.get('h1').text()).toContain('Loading…')
    expect(wrapper.text()).not.toContain('You have not created any automations yet.')
    await flushPromises()
    expect(wrapper.get('h1 span').text()).toBe('1 running.')
    expect(wrapper.findAll('[role=switch]')).toHaveLength(2)
    const rows = wrapper.findAll('.rule-summary')
    expect(rows[0].get('strong').text()).toBe('Every day at 00:00')
    expect(rows[0].get('span').text()).toBe(AUTOMATION.instruction)
    await rows[0].trigger('click')
    expect(rows[0].attributes('aria-expanded')).toBe('true')
    await rows[1].trigger('click')
    expect(rows[0].attributes('aria-expanded')).toBe('false')
    expect(rows[1].attributes('aria-expanded')).toBe('true')
  })

  it('does not fetch or display email rules, even after visiting Settings', async () => {
    const inbox = useInboxStore()
    inbox.rules = [{ id: 'saved', name: 'Orders', enabled: true }]
    const loadRules = vi.spyOn(inbox, 'loadRules').mockResolvedValue(true)
    const wrapper = await mountLoaded([], [])
    expect(loadRules).not.toHaveBeenCalled()
    expect(wrapper.get('h1 span').text()).toBe('0 running.')
    expect(wrapper.text()).toContain('You have not created any automations yet.')
    expect(wrapper.find('[role=switch]').exists()).toBe(false)
    expect(wrapper.find('a[href="/settings/rules"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Email rules')
  })

  it('opens ChatGPT with the original suggestion and keeps advanced tools accessible', async () => {
    const wrapper = await mountLoaded()
    const card = wrapper.get('a.dashboard-start')
    const url = new URL(card.attributes('href'))
    expect(card.text()).toContain('Open ChatGPT')
    expect(wrapper.findAll('details a').map((a) => a.attributes('href'))).toEqual(
      expect.arrayContaining([
        '/automations/new',
        '/automations/templates',
        '/automations/chat',
        '/automations/mcp-server',
        '/automations/connections',
      ]),
    )
    expect(url.origin).toBe('https://chatgpt.com')
    expect(url.searchParams.get('prompt')).toBe(
      'Every Friday, add a task to review what I completed this week',
    )
    expect(card.attributes('target')).toBe('_blank')
    expect(card.attributes('rel')).toBe('noopener noreferrer')
  })

  it('shows empty recent activity on demand', async () => {
    const wrapper = await mountLoaded([], [])
    expect(wrapper.find('section.dashboard-activity').exists()).toBe(false)
    await wrapper.get('.options button').trigger('click')
    const activity = wrapper.get('section.dashboard-activity')
    expect(activity.isVisible()).toBe(true)

    expect(activity.get('h2').text()).toBe('Recent activity')
    expect(activity.get('[role="status"]').text()).toBe('No automation runs yet.')
    await activity.get('button').trigger('click')
    expect(wrapper.find('section.dashboard-activity').exists()).toBe(false)
  })
})

describe('AutomationsDashboard automations', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('points to Create Automation when there are none', async () => {
    const list = (await mountLoaded([], [])).get('section.dashboard-list')

    expect(list.get('h1 span').text()).toBe('0 running.')
    expect(list.get('.dashboard-note').text()).toBe(
      'You have not created any automations yet. Create one',
    )
    expect(list.get('.dashboard-note a').attributes('href')).toBe('/automations/new')
  })

  it('lists each automation with its schedule, next run, switch and Settings link', async () => {
    const row = (await mountLoaded()).get('[data-testid="dashboard-automation"]')

    expect(row.get('.dashboard-automation-name').text()).toBe('Reschedule Overdue Tasks to Today')
    expect(row.get('.dashboard-automation-when').text()).toMatch(
      /^Every day at 00:00 · Next run Sun,? 29 Nov,? \d\d:\d\d$/,
    )
    expect(row.get('input[type="checkbox"]').element.checked).toBe(true)
    const settings = row.get('a.dashboard-settings')
    expect(settings.text()).toBe('Settings')
    expect(settings.attributes('aria-label')).toBe('Settings for Reschedule Overdue Tasks to Today')
    expect(settings.attributes('href')).toBe('/automations/job?id=automation-1')
    expect(row.text()).not.toContain('Change in Settings')
  })

  it('writes a schedule it cannot put in words as the cron expression', async () => {
    const january = { ...AUTOMATION, trigger: { ...AUTOMATION.trigger, expression: '0 9 * 1 *' } }
    const wrapper = await mountLoaded([january])

    expect(wrapper.get('.dashboard-automation-when').text()).toMatch(/^0 9 \* 1 \* · Next run /)
  })

  it('says an automation is switched off instead of naming a next run', async () => {
    const wrapper = await mountLoaded([{ ...AUTOMATION, enabled: false, nextRunAt: null }])

    expect(wrapper.get('.dashboard-automation-when').text()).toBe(
      'Every day at 00:00 · Switched off',
    )
    expect(wrapper.get('.dashboard-switch input').element.checked).toBe(false)
  })

  it('switches an automation off and runs it now through the store', async () => {
    const setEnabled = vi.spyOn(store, 'setEnabled').mockResolvedValue(true)
    vi.spyOn(store, 'refreshTasks').mockResolvedValue()
    const runNow = vi.spyOn(store, 'runNow').mockResolvedValue(true)
    const wrapper = await mountLoaded()

    await wrapper.get('.dashboard-switch input').setValue(false)
    await wrapper
      .get('button[aria-label="Run Reschedule Overdue Tasks to Today now"]')
      .trigger('click')

    expect(setEnabled).toHaveBeenCalledWith('automation-1', false)
    expect(runNow).toHaveBeenCalledWith('automation-1')
  })

  it('runs a dry run preview, displays planned actions without mutating, and lets the user run for real', async () => {
    const preview = {
      dryRun: true,
      automationId: 'automation-1',
      automationName: 'Reschedule Overdue Tasks to Today',
      status: 'succeeded',
      summary: 'Would move 3 overdue tasks to today.',
      details: {
        output: 'Overdue tasks:\n- Renew passport',
        logs: [
          { tool: 'cookie_list_tasks', failed: false },
          { tool: 'cookie_create_task', failed: false, simulated: true },
        ],
        plannedActions: [
          {
            tool: 'cookie_create_task',
            arguments: { content: 'Approve invoice', priority: 2 },
          },
          { tool: 'cookie_refresh_news_picks', arguments: {} },
        ],
      },
    }
    const dryRun = vi.spyOn(store, 'dryRun').mockResolvedValue(preview)
    const runNow = vi.spyOn(store, 'runNow').mockResolvedValue(true)
    const wrapper = await mountLoaded()

    await wrapper
      .get('button[aria-label="Dry run Reschedule Overdue Tasks to Today"]')
      .trigger('click')
    await flushPromises()

    expect(dryRun).toHaveBeenCalledWith('automation-1')
    const panel = wrapper.get('[data-testid="dry-run-preview"]')
    expect(panel.text()).toContain('No changes were made')
    expect(panel.get('[data-testid="dry-run-summary"]').text()).toBe(
      'Would move 3 overdue tasks to today.',
    )
    expect(panel.get('[data-testid="dry-run-actions"]').text()).toContain('Create task')
    expect(panel.get('[data-testid="dry-run-actions"]').text()).toContain('Approve invoice')
    expect(panel.get('[data-testid="dry-run-actions"]').text()).toContain('Refresh news picks')
    expect(panel.findAll('.dry-run-logs li').map((li) => li.text())).toEqual([
      'cookie_list_tasksRead',
      'cookie_create_taskSimulated',
    ])

    await panel.get('button.btn-primary').trigger('click')
    await flushPromises()

    expect(runNow).toHaveBeenCalledWith('automation-1')
    expect(wrapper.find('[data-testid="dry-run-preview"]').exists()).toBe(false)
  })

  it('shows the upstream automation name for chained automations and reloads after running a parent', async () => {
    const child = {
      ...AUTOMATION,
      id: 'automation-2',
      name: 'Follow-up summary',
      nextRunAt: null,
      trigger: {
        type: 'event',
        event: 'automation_succeeded',
        sourceAutomationId: 'automation-1',
        timeZone: localTimeZone(),
      },
    }
    const runNow = vi.spyOn(store, 'runNow').mockResolvedValue(true)
    const wrapper = await mountLoaded([AUTOMATION, child], [])
    const rows = wrapper.findAll('[data-testid="dashboard-automation"]')

    expect(rows[1].get('.dashboard-automation-when').text()).toBe(
      'After “Reschedule Overdue Tasks to Today” succeeds',
    )

    await rows[0]
      .get('button[aria-label="Run Reschedule Overdue Tasks to Today now"]')
      .trigger('click')
    await flushPromises()

    expect(runNow).toHaveBeenCalledWith('automation-1')
    // Initial mount load + post-run reload to pick up the chained automation's run.
    expect(store.load).toHaveBeenCalledTimes(2)
  })

  const SYNC = {
    id: 'system-1',
    name: 'Todoist Sync',
    handler: 'todoist_sync',
    instruction: 'Sync my Todoist account with Cookie.',
    system: true,
    enabled: true,
    nextRunAt: '2026-11-29T12:00:00.000Z',
    trigger: { type: 'cron', expression: '0 7-20 * * *', timeZone: localTimeZone() },
  }

  const systemRun = {
    ...RUN,
    id: 'sync-run',
    summary: 'Sync complete.',
    automationId: SYNC.id,
    automationName: SYNC.name,
  }

  it('shows personal automations and runs even when a system automation has the same name', async () => {
    const personal = { ...AUTOMATION, name: SYNC.name }
    const wrapper = await mountLoaded(
      [personal, SYNC],
      [systemRun, { ...RUN, automationName: personal.name }],
    )

    expect(wrapper.findAll('[data-testid="dashboard-automation"]')).toHaveLength(1)
    expect(wrapper.get('a.dashboard-settings').attributes('href')).toBe(
      '/automations/job?id=automation-1',
    )
    await wrapper.get('.options button').trigger('click')
    expect(wrapper.findAll('[data-testid="dashboard-run"]')).toHaveLength(1)
    expect(wrapper.get('.dashboard-run-summary').text()).toBe(RUN.summary)
  })

  it('shows both empty states when only system activity exists', async () => {
    const wrapper = await mountLoaded([SYNC], [systemRun])

    expect(wrapper.text()).toContain('You have not created any automations yet.')
    await wrapper.get('.options button').trigger('click')
    expect(wrapper.text()).toContain('No automation runs yet.')
    expect(wrapper.text()).not.toContain(SYNC.name)
  })

  describe('News Picks', () => {
    const PICKS = {
      ...SYNC,
      id: 'system-2',
      name: 'News Picks',
      handler: 'news_picks',
      instruction: 'Refresh my news picks.',
      enabled: false,
      nextRunAt: null,
    }
    const picksRun = {
      ...RUN,
      id: 'picks-run',
      summary: 'Picked 8 stories.',
      automationId: PICKS.id,
      automationName: PICKS.name,
    }

    it('is listed with its runs, unlike the other automations Cookie sets up', async () => {
      const wrapper = await mountLoaded([SYNC, PICKS], [systemRun, picksRun])

      const rows = wrapper.findAll('[data-testid="dashboard-automation"]')
      expect(rows).toHaveLength(1)
      expect(rows[0].text()).toContain('News Picks')
      expect(rows[0].find('button[aria-label="Run News Picks now"]').exists()).toBe(true)
      expect(rows[0].find('a[aria-label="Settings for News Picks"]').exists()).toBe(true)
      await wrapper.get('.options button').trigger('click')
      expect(wrapper.findAll('[data-testid="dashboard-run"]')).toHaveLength(1)
      expect(wrapper.get('.dashboard-run-summary').text()).toBe('Picked 8 stories.')
    })

    it('cannot be deleted, since Cookie would add it back', async () => {
      const wrapper = await mountLoaded([PICKS, AUTOMATION])

      expect(wrapper.find('button[aria-label="Delete News Picks"]').exists()).toBe(false)
      expect(wrapper.findAll('.dashboard-delete')).toHaveLength(1)
    })

    it('still offers to create an automation when there is no other', async () => {
      const wrapper = await mountLoaded([PICKS])
      expect(wrapper.text()).toContain('You have not created any automations yet.')
    })
  })

  it('names the schedule’s time zone when the person is somewhere else', async () => {
    const elsewhere = localTimeZone() === 'Pacific/Kiritimati' ? 'Etc/GMT+12' : 'Pacific/Kiritimati'
    const wrapper = await mountLoaded([
      { ...AUTOMATION, trigger: { ...AUTOMATION.trigger, timeZone: elsewhere } },
    ])

    expect(wrapper.get('.dashboard-automation-when').text()).toMatch(
      new RegExp(`^Every day at 00:00 · Next run .* · ${elsewhere.replace('+', '\\+')} time$`),
    )
  })

  it('puts the switch back when the Worker refuses the change', async () => {
    vi.spyOn(store, 'authHeaders').mockResolvedValue({})
    vi.spyOn(store, 'notify').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })),
    )
    const wrapper = await mountLoaded()
    const box = wrapper.get('.dashboard-switch input')

    await box.setValue(false)
    await flushPromises()

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ id: 'automation-1', enabled: false })
    // The automation is still on, and the box says so again.
    expect(store.automations[0].enabled).toBe(true)
    expect(box.element.checked).toBe(true)
    expect(box.element.disabled).toBe(false)
    vi.unstubAllGlobals()
  })

  it('leaves the switch where the person put it once the Worker agrees', async () => {
    vi.spyOn(store, 'authHeaders').mockResolvedValue({})
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ automation: { ...AUTOMATION, enabled: false, nextRunAt: null } }),
      })),
    )
    const wrapper = await mountLoaded()
    const box = wrapper.get('.dashboard-switch input')

    await box.setValue(false)
    await flushPromises()

    expect(box.element.checked).toBe(false)
    expect(wrapper.get('.dashboard-automation-when').text()).toBe(
      'Every day at 00:00 · Switched off',
    )
    vi.unstubAllGlobals()
  })

  it('holds an automation’s controls while a change to it is under way', async () => {
    const wrapper = await mountLoaded()
    store.busy = ['automation-1']
    await flushPromises()

    const row = wrapper.get('[data-testid="dashboard-automation"]')
    expect(row.findAll('button').every((button) => button.element.disabled)).toBe(true)
    expect(row.get('input[type="checkbox"]').element.disabled).toBe(true)
  })

  it('deletes an automation only after the person confirms', async () => {
    const remove = vi.spyOn(store, 'remove').mockResolvedValue(true)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true)
    const wrapper = await mountLoaded()
    const button = wrapper.get('button[aria-label="Delete Reschedule Overdue Tasks to Today"]')

    await button.trigger('click')
    expect(remove).not.toHaveBeenCalled()

    await button.trigger('click')
    expect(confirm).toHaveBeenLastCalledWith(
      'Delete “Reschedule Overdue Tasks to Today”? Its activity is deleted with it.',
    )
    expect(remove).toHaveBeenCalledWith('automation-1')
  })

  it('lists what the automations did, newest first, and marks each by how it went', async () => {
    const failed = { ...RUN, id: 'run-2', status: 'failed', summary: 'The run failed.' }
    const running = { ...RUN, id: 'run-3', status: 'running', summary: '' }
    const wrapper = await mountLoaded([AUTOMATION], [running, failed, RUN])
    await wrapper.get('.options button').trigger('click')
    const runs = wrapper.findAll('[data-testid="dashboard-run"]')

    expect(wrapper.find('.dashboard-empty').exists()).toBe(false)
    expect(runs.map((run) => run.get('.dashboard-run-summary').text())).toEqual([
      'Running...',
      'Failed. The run failed.',
      'Moved 2 overdue tasks to today.',
    ])
    // The dot is grey while running, red for a failure and green for a success.
    expect(runs.map((run) => run.classes().find((name) => name.startsWith('is-')))).toEqual([
      'is-running',
      'is-failed',
      'is-succeeded',
    ])
    expect(runs.every((run) => run.find('.dashboard-run-dot').exists())).toBe(true)
    expect(runs[2].get('time').attributes('datetime')).toBe('2026-11-28T12:00:00.000Z')
  })

  it('loads the selected run’s model, inputs, output and tool logs (with inputs) on demand', async () => {
    const request = vi.spyOn(store, 'request').mockResolvedValue({
      run: {
        ...RUN,
        trigger: 'event',
        model: 'gpt-6-luna',
        details: {
          model: 'gpt-6-luna',
          inputs: {
            instruction: 'Extract the invoice and create a task.',
            trigger: 'event',
            timeZone: 'Europe/London',
            connections: ['Cookie', 'Todoist'],
            event: {
              type: 'email_received',
              subject: 'Invoice #99',
              from: 'Acme <billing@acme.test>',
            },
          },
          output: 'Moved tasks:\n- Renew passport\n- Call the bank',
          logs: [
            { tool: 'cookie_list_tasks', failed: false, input: { limit: 10 } },
            { tool: 'cookie_update_task', failed: true, input: { id: 'task-1', priority: 2 } },
          ],
        },
      },
    })
    const wrapper = await mountLoaded([AUTOMATION], [{ ...RUN, model: 'gpt-6-luna' }])
    await wrapper.get('.options button').trigger('click')
    const row = wrapper.get('[data-testid="dashboard-run"]')
    expect(row.get('[data-testid="dashboard-run-model"]').text()).toBe('gpt-6-luna')
    expect(request).not.toHaveBeenCalled()

    await row.get('button').trigger('click')
    await flushPromises()

    expect(request).toHaveBeenCalledWith('GET', '/automation-runs?id=run-1')
    expect(row.get('button').attributes('aria-expanded')).toBe('true')
    expect(row.get('[data-testid="run-model"]').text()).toContain('gpt-6-luna')
    expect(row.get('[data-testid="run-trigger"]').text()).toBe('Email received')
    expect(row.get('[data-testid="run-inputs"]').text()).toContain('Invoice #99')
    expect(row.get('[data-testid="run-inputs"]').text()).toContain('Cookie, Todoist')
    expect(row.get('[data-testid="run-input-instruction"]').text()).toBe(
      'Extract the invoice and create a task.',
    )
    expect(row.get('.run-output').text()).toContain('Renew passport')
    const logs = row.findAll('.run-logs li')
    expect(logs.map((entry) => entry.get('code').text())).toEqual([
      'cookie_list_tasks',
      'cookie_update_task',
    ])
    expect(logs.map((entry) => entry.get('span').text())).toEqual(['Succeeded', 'Failed'])
    expect(logs[0].get('[data-testid="run-log-inputs"]').text()).toContain('limit')
    expect(logs[0].get('[data-testid="run-log-inputs"]').text()).toContain('10')
    expect(logs[1].get('[data-testid="run-log-inputs"]').text()).toContain('task-1')

    await row.get('button').trigger('click')
    expect(row.find('.run-details').exists()).toBe(false)
  })

  it('lets a failed detail read be retried and shows the saved summary for older runs', async () => {
    vi.spyOn(store, 'getRun')
      .mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValue({
        ...RUN,
        details: null,
      })
    const wrapper = await mountLoaded()
    await wrapper.get('.options button').trigger('click')
    const row = wrapper.get('[data-testid="dashboard-run"]')
    await row.get('button').trigger('click')
    await flushPromises()
    expect(row.get('[role="alert"]').text()).toBe('Could not load run details.')

    await row.get('.run-details button').trigger('click')
    await flushPromises()

    expect(row.get('.run-output').text()).toBe(RUN.summary)
    expect(row.get('.run-details').text()).toContain('No logs were saved for this run.')
  })

  it('offers another go when the automations could not be loaded', async () => {
    const wrapper = mountDashboard()
    await flushPromises()
    store.isLoaded = false
    store.loadFailed = true
    await flushPromises()

    const alert = wrapper.get('[role="alert"]')
    expect(alert.text()).toContain('Could not load your automations.')
    await alert.get('button').trigger('click')
    expect(store.load).toHaveBeenCalledTimes(2)
  })
})

describe('greetingNameOf', () => {
  it('takes the first word of the first claim that holds a real name', () => {
    expect(greetingNameOf({ given_name: 'Allister', name: 'Someone Else' })).toBe('Allister')
    expect(greetingNameOf({ name: 'a@example.com', nickname: ' Ali Baba ' })).toBe('Ali')
    expect(greetingNameOf({ name: 'a@example.com' })).toBe('')
    expect(greetingNameOf(null)).toBe('')
  })
})
