import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'

import ChatDrawer from '../ChatDrawer.vue'
import { useInboxStore } from '../../stores/inbox'

// The drawer navigates to a cited document, so it mounts with a router.
let router
function mountDrawer(options = {}) {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/inbox', name: 'traditional-inbox', component: { template: '<div />' } },
      { path: '/calendar', component: { template: '<div />' } },
      { path: '/documents/:id?', component: { template: '<div />' } },
    ],
  })
  return mount(ChatDrawer, { ...options, global: { plugins: [router] } })
}

describe('ChatDrawer message formatting', () => {
  let store

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
  })

  afterEach(() => vi.restoreAllMocks())

  it('renders **bold** markers as <strong> without showing asterisks', () => {
    store.chatHistory = [{ text: 'Update from **City Construction**: plan revised.', sender: 'ai' }]
    const wrapper = mountDrawer()

    const message = wrapper.find('.chat-msg.ai')
    expect(message.find('strong').text()).toBe('City Construction')
    expect(message.text()).not.toContain('**')
  })

  it('renders newline-separated lines as separate blocks', () => {
    store.chatHistory = [
      {
        text: 'Here is a summary:\n\n1. **First**: one thing.\n2. **Second**: another thing.',
        sender: 'ai',
      },
    ]
    const wrapper = mountDrawer()

    const lines = wrapper.findAll('.chat-msg.ai .chat-line')
    expect(lines).toHaveLength(3)
    expect(lines[0].text()).toBe('Here is a summary:')
    expect(lines[1].text()).toBe('1. First: one thing.')
    expect(lines[2].text()).toBe('2. Second: another thing.')
  })

  it('renders source chips for AI answers, with a document chip that opens the document', async () => {
    store.chatHistory = [
      {
        text: 'The plan was revised.',
        sender: 'ai',
        sources: [
          {
            index: 'messages',
            id: 'm1',
            title: 'Revised Floor Plan',
            subtitle: 'City Construction',
          },
          { index: 'documents', id: 'd1', title: 'Kitchen plan', subtitle: '' },
          { index: 'task_items', id: 't1', title: 'Call the builder', subtitle: '' },
        ],
      },
    ]
    const wrapper = mountDrawer()

    const chips = wrapper.findAll('.chat-source')
    expect(chips).toHaveLength(3)
    expect(chips[0].text()).toContain('Revised Floor Plan')
    expect(chips[0].attributes('title')).toBe('City Construction')
    expect(chips[0].element.tagName).toBe('SPAN')
    expect(chips.map((chip) => chip.find('.material-symbols-outlined').text())).toEqual([
      'mail',
      'description',
      'task_alt',
    ])
    expect(chips[1].element.tagName).toBe('BUTTON')
    await chips[1].trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/documents/d1')
  })

  it('labels and opens the day of an all-day calendar source', async () => {
    store.chatHistory = [
      {
        text: 'Company holiday.',
        sender: 'ai',
        sources: [
          {
            index: 'calendar_events',
            id: 'holiday',
            date: '2026-07-24',
            allDay: true,
            start: '00:00',
            title: 'Company holiday',
          },
        ],
      },
    ]
    const wrapper = mountDrawer()
    const chip = wrapper.get('button.chat-source')
    expect(chip.text()).toContain('24 Jul 2026 · All day · Company holiday')
    await chip.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/calendar')
    expect(router.currentRoute.value.query).toEqual({ date: '2026-07-24', event: 'holiday' })
  })

  it('explains itself while the conversation is empty', async () => {
    store.isChatDrawerActive = true
    const wrapper = mountDrawer()
    expect(wrapper.text()).toContain('Ask about your mail, documents, tasks and calendar')

    store.chatHistory = [{ text: 'Hello', sender: 'user' }]
    await flushPromises()
    expect(wrapper.text()).not.toContain('Ask about your mail, documents, tasks and calendar')
  })

  // The drawer is never unmounted - it collapses to width 0 - so while it is
  // closed it has to be out of the tab order and out of the accessibility
  // tree, or Tab walks through an invisible chat.
  it('is an inert, labelled dialog while closed', () => {
    store.isChatDrawerActive = false
    const drawer = mountDrawer().get('.gemini-chat-drawer')

    expect(drawer.attributes('role')).toBe('dialog')
    expect(drawer.attributes('aria-label')).toBe('Cookie Assistant')
    expect(drawer.attributes('inert')).toBeDefined()
  })

  it('drops inert once open, and names its controls', () => {
    store.isChatDrawerActive = true
    const wrapper = mountDrawer()

    expect(wrapper.get('.gemini-chat-drawer').attributes('inert')).toBeUndefined()
    expect(wrapper.get('.close-drawer-btn').attributes('aria-label')).toBe('Close Cookie Assistant')
    expect(wrapper.get('.drawer-send-btn').attributes('aria-label')).toBe('Send message')
    const input = wrapper.get('.drawer-input')
    const label = wrapper.get('label.visually-hidden')
    expect(label.attributes('for')).toBe(input.attributes('id'))
    expect(label.text()).toBe('Ask Cookie Assistant')
  })

  it('focuses the question box whenever it opens', async () => {
    store.isChatDrawerActive = false
    const wrapper = mountDrawer({ attachTo: document.body })
    expect(document.activeElement).not.toBe(wrapper.get('.drawer-input').element)

    store.isChatDrawerActive = true
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.get('.drawer-input').element)

    store.isChatDrawerActive = false
    await flushPromises()
    wrapper.get('.drawer-input').element.blur()
    store.isChatDrawerActive = true
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.get('.drawer-input').element)
    wrapper.unmount()
  })

  it('focuses the question box when it mounts already open', async () => {
    store.isChatDrawerActive = true
    const wrapper = mountDrawer({ attachTo: document.body })
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.get('.drawer-input').element)
    wrapper.unmount()
  })

  it('renders plain user messages unchanged', () => {
    store.chatHistory = [{ text: 'Summarize my kitchen renovation updates.', sender: 'user' }]
    const wrapper = mountDrawer()

    expect(wrapper.find('.chat-msg.user').text()).toBe('Summarize my kitchen renovation updates.')
  })
})

describe('chat drawer actions', () => {
  let store
  let wrapper
  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
  })
  afterEach(() => {
    wrapper?.unmount()
    vi.restoreAllMocks()
  })

  it('brings the inbox into view when an answer became its result list', async () => {
    vi.spyOn(store, 'askAssistant').mockResolvedValue(true)
    wrapper = mountDrawer()
    await router.push('/documents/d1')
    const input = wrapper.get('input')
    await input.setValue('Which emails need a reply?')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/inbox')

    vi.spyOn(store, 'askAssistant').mockResolvedValue(false)
    await router.push('/documents/d1')
    await input.setValue('And documents?')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/documents/d1')
  })

  it('sends trimmed prompts by button or Enter and ignores blank input', async () => {
    const ask = vi.spyOn(store, 'askAssistant').mockImplementation(() => {})
    wrapper = mountDrawer()
    const input = wrapper.get('input')
    await input.setValue('   ')
    await wrapper.get('[aria-label="Send message"]').trigger('click')
    expect(ask).not.toHaveBeenCalled()
    await input.setValue('  Find the invoice  ')
    await input.trigger('keydown', { key: 'Enter' })
    expect(ask).toHaveBeenCalledWith('Find the invoice')
    expect(input.element.value).toBe('')
    await input.setValue('Follow up')
    await wrapper.get('[aria-label="Send message"]').trigger('click')
    expect(ask).toHaveBeenLastCalledWith('Follow up')
  })

  it('does not send on the Enter that ends an IME composition', async () => {
    const ask = vi.spyOn(store, 'askAssistant').mockImplementation(() => {})
    wrapper = mountDrawer()
    const input = wrapper.get('input')
    await input.setValue('請求書')
    await input.trigger('keydown', { key: 'Enter', isComposing: true })
    expect(ask).not.toHaveBeenCalled()
    expect(input.element.value).toBe('請求書')
    await input.trigger('keydown', { key: 'Enter' })
    expect(ask).toHaveBeenCalledWith('請求書')
  })

  it('scrolls appended and streamed replies into view and displays loading state', async () => {
    store.isChatDrawerActive = true
    wrapper = mountDrawer()
    const content = wrapper.get('.drawer-content').element
    Object.defineProperty(content, 'scrollHeight', { configurable: true, value: 500 })
    store.isChatLoading = true
    await flushPromises()
    expect(wrapper.text()).toContain('Thinking…')
    store.chatStatus = 'Searching mail…'
    await flushPromises()
    expect(wrapper.text()).toContain('Searching mail…')
    expect(wrapper.text()).not.toContain('Thinking…')
    store.chatHistory.push({ sender: 'ai', text: 'Starting', typing: true })
    await flushPromises()
    expect(content.scrollTop).toBe(500)
    content.scrollTop = 0
    store.chatHistory[0].text = 'Starting with a reply'
    await flushPromises()
    expect(content.scrollTop).toBe(500)
    expect(wrapper.get('.chat-msg.ai').classes()).toContain('typing-cursor')
    await wrapper.get('[aria-label="Close Cookie Assistant"]').trigger('click')
    expect(store.isChatDrawerActive).toBe(false)
    expect(wrapper.get('[role=dialog]').attributes('inert')).toBeDefined()
  })

  it('renders assistant HTML as text', () => {
    store.chatHistory = [{ sender: 'ai', text: '<img src=x onerror=alert(1)> **safe**' }]
    wrapper = mountDrawer()
    expect(wrapper.find('.chat-msg img').exists()).toBe(false)
    expect(wrapper.get('.chat-line').text()).toContain('<img src=x onerror=alert(1)>')
    expect(wrapper.get('strong').text()).toBe('safe')
  })
})
