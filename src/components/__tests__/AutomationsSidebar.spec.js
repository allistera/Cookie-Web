import { AUTH0_INJECTION_KEY } from '@auth0/auth0-vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import AutomationsSidebar from '../AutomationsSidebar.vue'
import { useInboxStore } from '../../stores/inbox'
import { useAutomationsStore } from '../../stores/automations'
import AutomationsView from '../../views/AutomationsView.vue'

// The sidebar beside the view it drives, as App.vue lays them out.
const Shell = {
  components: { AutomationsSidebar },
  template: '<div><AutomationsSidebar /><router-view /></div>',
}

// Each page is a lazy chunk, so a navigation needs its import to land.
async function settle() {
  await flushPromises()
  await vi.dynamicImportSettled()
  await flushPromises()
}

async function mountAt(path, automations = []) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/automations/:section?', name: 'automations', component: AutomationsView }],
  })
  await router.push(path)
  const pinia = createPinia()
  // Dashboard reads the automations when it opens; there is no Worker here.
  const inbox = useInboxStore(pinia)
  vi.spyOn(inbox, 'loadRules').mockResolvedValue(true)
  vi.spyOn(inbox, 'loadLabels').mockResolvedValue()
  vi.spyOn(inbox, 'loadCategories').mockResolvedValue()
  const store = useAutomationsStore(pinia)
  vi.spyOn(store, 'load').mockImplementation(async () => {
    store.automations = automations
    store.isLoaded = true
    return true
  })
  const wrapper = mount(Shell, {
    global: {
      plugins: [router, pinia],
      provide: { [AUTH0_INJECTION_KEY]: { user: ref({ name: 'Allister' }) } },
    },
  })
  await settle()
  return wrapper
}

const heading = (wrapper) => wrapper.get('[data-testid="automations-view"] h1').text()
const onDashboard = (wrapper) => wrapper.find('[data-testid="automations-dashboard"]').exists()
const activeItems = (wrapper) => wrapper.findAll('.nav-item.active').map((item) => item.text())

describe('Automations', () => {
  it('lists Create Automation and the five pages, opening on Dashboard', async () => {
    const wrapper = await mountAt('/automations')

    expect(wrapper.get('.compose-btn').text()).toContain('Create Automation')
    expect(wrapper.findAll('.nav-text').map((item) => item.text())).toEqual([
      'Dashboard',
      'Connections',
      'MCP Server',
      'Templates',
      'Chat',
    ])
    expect(onDashboard(wrapper)).toBe(true)
    expect(heading(wrapper)).toContain('What Cookie handles.')
    expect(activeItems(wrapper)).toEqual([expect.stringContaining('Dashboard')])
  })

  it('opens the dashboard from Dashboard', async () => {
    const wrapper = await mountAt('/automations/new')
    const link = wrapper.findAll('.nav-item').find((item) => item.text().endsWith('Dashboard'))

    expect(link.attributes('href')).toBe('/automations')
    await link.trigger('click')
    await settle()

    expect(onDashboard(wrapper)).toBe(true)
    expect(activeItems(wrapper)).toEqual([expect.stringContaining('Dashboard')])
  })

  it('opens the gallery of ideas from Templates', async () => {
    const wrapper = await mountAt('/automations')

    await wrapper
      .findAll('.nav-item')
      .find((item) => item.text().endsWith('Templates'))
      .trigger('click')
    await flushPromises()
    await vi.dynamicImportSettled()
    await flushPromises()

    expect(activeItems(wrapper)).toEqual([expect.stringContaining('Templates')])
    expect(wrapper.get('[data-testid="automations-templates"] h1').text()).toBe(
      'Find an automation that works for you',
    )
  })

  it.each([
    ['the directory of services', 'Connections', 'automations-connections'],
    ['the MCP setup guide', 'MCP Server', 'automations-mcp-server'],
  ])('opens %s from %s', async (_page, label, testId) => {
    const wrapper = await mountAt('/automations')

    await wrapper
      .findAll('.nav-item')
      .find((item) => item.text().endsWith(label))
      .trigger('click')
    await flushPromises()
    await vi.dynamicImportSettled()
    await flushPromises()

    expect(activeItems(wrapper)).toEqual([expect.stringContaining(label)])
    expect(wrapper.get(`[data-testid="${testId}"] h1`).text()).toBe(label)
  })

  it('opens Cookie Assistant from Chat', async () => {
    const wrapper = await mountAt('/automations')

    await wrapper
      .findAll('.nav-item')
      .find((item) => item.text().endsWith('Chat'))
      .trigger('click')
    await flushPromises()
    await vi.dynamicImportSettled()
    await flushPromises()

    expect(activeItems(wrapper)).toEqual([expect.stringContaining('Chat')])
    expect(wrapper.get('[aria-label="Cookie Assistant"] h1').text()).toBe('What can I help with?')
  })

  it('opens the Create Automation form from the button', async () => {
    const wrapper = await mountAt('/automations')

    await wrapper.get('.compose-btn').trigger('click')
    await settle()

    expect(heading(wrapper)).toBe('Create Automation')
    expect(wrapper.find('[data-testid="automations-form"]').exists()).toBe(true)
    expect(onDashboard(wrapper)).toBe(false)
    expect(activeItems(wrapper)).toEqual([])
  })

  it('opens an automation’s settings in the same form, from its Settings link', async () => {
    const automation = {
      id: 'automation-1',
      name: 'Weekly review',
      handler: 'agent',
      instruction: 'Add a task to review the week.',
      trigger: { type: 'cron', expression: '0 17 * * fri', timeZone: 'Europe/London' },
      enabled: true,
      nextRunAt: '2026-12-04T17:00:00.000Z',
      system: false,
    }
    const wrapper = await mountAt('/automations', [automation])

    await wrapper.get('.rule-summary').trigger('click')
    await wrapper.get('a[aria-label="Settings for Weekly review"]').trigger('click')
    await settle()

    expect(heading(wrapper)).toBe('Automation settings')
    expect(wrapper.get('#automation-task').element.value).toBe('Add a task to review the week.')
    expect(onDashboard(wrapper)).toBe(false)
    expect(activeItems(wrapper)).toEqual([])
  })

  it('opens the form again, empty, when Create Automation follows a settings page', async () => {
    const wrapper = await mountAt('/automations/job?id=gone')
    expect(heading(wrapper)).toBe('Automation not found')

    await wrapper.get('.compose-btn').trigger('click')
    await settle()

    expect(heading(wrapper)).toBe('Create Automation')
    expect(wrapper.get('#automation-name').element.value).toBe('')
  })

  it('shows Dashboard for a page that does not exist', async () => {
    const wrapper = await mountAt('/automations/nonsense')

    expect(onDashboard(wrapper)).toBe(true)
  })
})
