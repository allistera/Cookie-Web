import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import AutomationsConnection from '../AutomationsConnection.vue'
import { NAVIGATE_TO } from '../../lib/externalNavigation'
import { MCP_CONNECTIONS } from '../../features/automations/mcpConnections'

// A stand-in for the Worker's connection routes, provided to the page in
// place of features/automations/mcpConnections.js.
const api = {
  listConnections: vi.fn(),
  deleteConnection: vi.fn(),
  finishSignIn: vi.fn(),
  readConnection: vi.fn(),
  saveConnectionToken: vi.fn(),
  startSignIn: vi.fn(),
  addCustomServer: vi.fn(),
  removeCustomServer: vi.fn(),
}
const {
  deleteConnection,
  finishSignIn,
  readConnection,
  removeCustomServer,
  saveConnectionToken,
  startSignIn,
} = api

const TOOLS = [
  { name: 'find-tasks', title: 'Find tasks', description: 'Finds tasks.', readOnly: true },
  { name: 'add-tasks', title: '', description: 'Adds tasks.', readOnly: false },
]
const connection = (changes = {}) => ({
  server: 'todoist',
  name: 'Todoist',
  url: 'https://ai.todoist.net/mcp',
  configured: true,
  auth: 'oauth',
  connected: false,
  connectedAt: null,
  tools: null,
  toolsError: null,
  ...changes,
})

async function mountAt(path) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/automations/:section?', component: { template: '<div />' } }],
  })
  await router.push(path)
  const navigateTo = vi.fn()
  const wrapper = mount(AutomationsConnection, {
    global: { plugins: [router], provide: { [NAVIGATE_TO]: navigateTo, [MCP_CONNECTIONS]: api } },
  })
  await flushPromises()
  return { wrapper, router, navigateTo }
}

const card = (wrapper, id) => wrapper.get(`section[aria-labelledby="${id}"]`)
const button = (wrapper, text) =>
  wrapper.findAll('button').find((candidate) => candidate.text() === text)
const refused = (message) => Object.assign(new Error(message), { userMessage: message })

describe('AutomationsConnection', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('offers the server’s own sign-in and sends the person to it', async () => {
    readConnection.mockResolvedValue(connection())
    startSignIn.mockResolvedValue('https://todoist.com/oauth/authorize?state=abc')
    const { wrapper, navigateTo } = await mountAt('/automations/connection?id=todoist')

    expect(readConnection).toHaveBeenCalledWith('todoist')
    expect(wrapper.get('h1').text()).toBe('Todoist')
    expect(card(wrapper, 'connection-status').text()).toContain('Not connected.')
    expect(card(wrapper, 'connection-tools').text()).toContain('Connect to see the tools')
    expect(card(wrapper, 'connection-server').text()).toContain('https://ai.todoist.net/mcp')
    expect(card(wrapper, 'connection-server').text()).toContain('Sign-in at Todoist (OAuth)')
    expect(wrapper.find('#connection-token').exists()).toBe(false)

    await button(wrapper, 'Connect to Todoist').trigger('click')
    await flushPromises()

    expect(startSignIn).toHaveBeenCalledWith('todoist')
    expect(navigateTo).toHaveBeenCalledWith('https://todoist.com/oauth/authorize?state=abc')
  })

  it('says why a sign-in could not be started and lets it be tried again', async () => {
    readConnection.mockResolvedValue(connection())
    startSignIn.mockRejectedValue(refused('Too many sign-ins were started.'))
    const { wrapper, navigateTo } = await mountAt('/automations/connection?id=todoist')

    await button(wrapper, 'Connect to Todoist').trigger('click')
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toBe('Too many sign-ins were started.')
    expect(navigateTo).not.toHaveBeenCalled()
    expect(button(wrapper, 'Connect to Todoist').attributes('disabled')).toBeUndefined()
  })

  it('lists a connected server’s tools and what each can do, and disconnects', async () => {
    readConnection
      .mockResolvedValueOnce(
        connection({ connected: true, connectedAt: '2026-11-29T12:00:00Z', tools: TOOLS }),
      )
      .mockResolvedValueOnce(connection())
    deleteConnection.mockResolvedValue({ ok: true })
    const { wrapper } = await mountAt('/automations/connection?id=todoist')

    expect(card(wrapper, 'connection-status').text()).toMatch(/Connected since .+\./)
    expect(button(wrapper, 'Connect to Todoist')).toBeUndefined()
    const tools = card(wrapper, 'connection-tools')
    expect(tools.get('h2').text()).toBe('Tools (2)')
    // The list starts folded, and unfolds on request.
    const toggle = tools.get('.connection-toggle')
    expect(toggle.text()).toContain('Show tools')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(tools.findAll('li')).toHaveLength(0)
    await toggle.trigger('click')
    expect(toggle.text()).toContain('Hide tools')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(tools.findAll('li').map((item) => item.get('code').text())).toEqual([
      'find-tasks',
      'add-tasks',
    ])
    expect(tools.findAll('.connection-badge').map((badge) => badge.text())).toEqual([
      'Read only',
      'Makes changes',
    ])

    await button(wrapper, 'Disconnect').trigger('click')
    await flushPromises()

    expect(deleteConnection).toHaveBeenCalledWith('todoist')
    expect(card(wrapper, 'connection-status').text()).toContain('Not connected.')
  })

  it('offers to connect again when the server no longer accepts the sign-in', async () => {
    readConnection.mockResolvedValue(
      connection({ connected: true, toolsError: 'Todoist no longer accepts Cookie’s sign-in.' }),
    )
    const { wrapper } = await mountAt('/automations/connection?id=todoist')

    expect(card(wrapper, 'connection-status').get('[role="alert"]').text()).toBe(
      'Todoist no longer accepts Cookie’s sign-in.',
    )
    expect(button(wrapper, 'Connect again')).toBeDefined()
    expect(button(wrapper, 'Disconnect')).toBeDefined()
  })

  it('takes a token for a server without a sign-in Cookie can use', async () => {
    readConnection.mockResolvedValue(connection({ auth: 'token' }))
    saveConnectionToken.mockResolvedValue(
      connection({ auth: 'token', connected: true, tools: TOOLS }),
    )
    const { wrapper } = await mountAt('/automations/connection?id=todoist')

    expect(button(wrapper, 'Connect to Todoist')).toBeUndefined()
    expect(card(wrapper, 'connection-server').text()).toContain('Access token')
    expect(button(wrapper, 'Save token').attributes('disabled')).toBeDefined()

    await wrapper.get('#connection-token').setValue('  pasted-token ')
    await wrapper.get('.connection-token').trigger('submit')
    await flushPromises()

    expect(saveConnectionToken).toHaveBeenCalledWith('todoist', 'pasted-token')
    expect(card(wrapper, 'connection-status').text()).toContain('Connected.')
    expect(wrapper.find('#connection-token').exists()).toBe(false)
    expect(card(wrapper, 'connection-tools').get('h2').text()).toBe('Tools (2)')
  })

  it('keeps the token form and says why when the server refuses the token', async () => {
    readConnection.mockResolvedValue(connection({ auth: 'token' }))
    saveConnectionToken.mockRejectedValue(refused('Todoist refused that token.'))
    const { wrapper } = await mountAt('/automations/connection?id=todoist')

    await wrapper.get('#connection-token').setValue('wrong')
    await wrapper.get('.connection-token').trigger('submit')
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toBe('Todoist refused that token.')
    expect(wrapper.get('#connection-token').element.value).toBe('wrong')
  })

  it('offers no sign-in while connections are not switched on', async () => {
    readConnection.mockResolvedValue(connection({ configured: false }))
    const { wrapper } = await mountAt('/automations/connection?id=todoist')

    expect(card(wrapper, 'connection-status').text()).toContain('not switched on')
    expect(button(wrapper, 'Connect to Todoist')).toBeUndefined()
  })

  it('hands a sign-in that came back to the Worker, then opens the connection', async () => {
    finishSignIn.mockResolvedValue('todoist')
    const { wrapper, router } = await mountAt('/automations/connection?code=code-1&state=state-1')

    expect(finishSignIn).toHaveBeenCalledWith('state-1', 'code-1')
    expect(readConnection).not.toHaveBeenCalled()
    expect(router.currentRoute.value.fullPath).toBe('/automations/connection?id=todoist')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('says so when a sign-in that came back is refused or was cancelled', async () => {
    finishSignIn.mockRejectedValue(refused('This sign-in took too long. Start again.'))
    const failed = await mountAt('/automations/connection?code=code-1&state=state-1')
    expect(failed.wrapper.get('[role="alert"]').text()).toBe(
      'This sign-in took too long. Start again.',
    )

    finishSignIn.mockClear()
    const cancelled = await mountAt('/automations/connection?error=access_denied&state=state-1')
    expect(cancelled.wrapper.get('[role="alert"]').text()).toBe(
      'The sign-in was cancelled, so nothing was connected.',
    )
    expect(finishSignIn).not.toHaveBeenCalled()
    expect(cancelled.wrapper.get('.connection-back').attributes('href')).toBe(
      '/automations/connections',
    )
  })

  it('offers another try when the connection cannot be read, and knows an unknown one', async () => {
    readConnection.mockRejectedValueOnce(refused('Todoist’s MCP server could not be reached.'))
    readConnection.mockResolvedValueOnce(connection())
    const { wrapper } = await mountAt('/automations/connection?id=todoist')

    expect(wrapper.get('[role="alert"]').text()).toContain('could not be reached.')
    await button(wrapper, 'Try again').trigger('click')
    await flushPromises()
    expect(card(wrapper, 'connection-status').text()).toContain('Not connected.')

    const unknown = await mountAt('/automations/connection?id=nope')
    expect(unknown.wrapper.get('h1').text()).toBe('Connection not found')
    expect(readConnection).toHaveBeenCalledTimes(2)
  })

  it('loads a custom MCP server by id, shows its tools, and removes it after confirmation', async () => {
    readConnection.mockResolvedValue({
      server: 'mcp_12345678',
      name: 'Docs MCP',
      url: 'https://docs.example.com/mcp',
      custom: true,
      configured: true,
      auth: 'none',
      connected: true,
      connectedAt: null,
      tools: TOOLS,
      toolsError: null,
    })
    removeCustomServer.mockResolvedValue({ ok: true })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)

    const { wrapper, router } = await mountAt('/automations/connection?id=mcp_12345678')

    expect(readConnection).toHaveBeenCalledWith('mcp_12345678')
    expect(wrapper.get('h1').text()).toBe('Docs MCP')
    expect(card(wrapper, 'connection-status').text()).toContain('This server needs no sign-in.')
    expect(card(wrapper, 'connection-tools').get('h2').text()).toBe('Tools (2)')
    expect(card(wrapper, 'connection-server').text()).toContain('https://docs.example.com/mcp')

    await wrapper.get('[data-testid="remove-custom-mcp"]').trigger('click')
    await flushPromises()

    expect(confirm).toHaveBeenCalledTimes(1)
    expect(removeCustomServer).toHaveBeenCalledWith('mcp_12345678')
    expect(router.currentRoute.value.path).toBe('/automations/connections')
    confirm.mockRestore()
  })
})
