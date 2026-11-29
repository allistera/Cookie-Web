import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import AutomationsMcpServer from '../AutomationsMcpServer.vue'

const ENDPOINT = 'https://mcp.infinitywave.online/mcp'
const CLIENT_ID = 'rTBvArPhtT8s9dGwT8mODMphNrngYlHb'
const CLAUDE = `claude mcp add --transport http --scope user --client-id ${CLIENT_ID} --callback-port 8765 cookie ${ENDPOINT}`
const CODEX = `codex mcp add cookie --url ${ENDPOINT} --oauth-client-id ${CLIENT_ID}`

function mountGuide() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:path(.*)*', component: { template: '<div />' } }],
  })
  return mount(AutomationsMcpServer, { global: { plugins: [router, createPinia()] } })
}

const commands = (section) => section.findAll('pre').map((block) => block.text())
const section = (wrapper, id) => wrapper.get(`section[aria-labelledby="${id}"]`)

describe('AutomationsMcpServer', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('gives the server URL, the client ID and each client’s commands', () => {
    const wrapper = mountGuide()

    const details = section(wrapper, 'mcp-server-server')
    expect(details.findAll('dd code').map((code) => code.text())).toEqual([ENDPOINT, CLIENT_ID])
    expect(commands(section(wrapper, 'mcp-server-claude-code'))).toEqual([CLAUDE])
    expect(commands(section(wrapper, 'mcp-server-codex'))).toEqual([
      'mcp_oauth_callback_port = 8766',
      CODEX,
      'codex mcp login cookie',
    ])
    // The desktop app and claude.ai take a connector in the app, not a command.
    const connector = section(wrapper, 'mcp-server-claude')
    expect(commands(connector)).toEqual([])
    expect(connector.text()).toContain('Add custom connector')
    expect(connector.text()).toContain(CLIENT_ID)
  })

  it('copies a command and says so for a moment', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn().mockResolvedValue()
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const wrapper = mountGuide()
    const button = section(wrapper, 'mcp-server-claude-code').get('.mcp-server-copy')

    expect(button.text()).toContain('Copy')
    await button.trigger('click')
    await flushPromises()

    expect(writeText).toHaveBeenCalledExactlyOnceWith(CLAUDE)
    expect(button.text()).toContain('Copied')
    // Only the copied command's button changes.
    expect(section(wrapper, 'mcp-server-codex').text()).not.toContain('Copied')

    await vi.advanceTimersByTimeAsync(2000)
    expect(button.text()).not.toContain('Copied')
  })

  it('leaves the button alone when the clipboard refuses', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('navigator', {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    })
    const wrapper = mountGuide()
    const button = section(wrapper, 'mcp-server-codex').get('.mcp-server-copy')

    await button.trigger('click')
    await flushPromises()

    expect(button.text()).not.toContain('Copied')
  })

  it('holds the send confirmation button in its own card', () => {
    const card = section(mountGuide(), 'mcp-server-send')

    expect(card.get('h2').text()).toBe('Send confirmations')
    expect(card.get('[data-testid="send-confirmation"] button').text()).toBe(
      'Create send confirmation',
    )
  })
})
