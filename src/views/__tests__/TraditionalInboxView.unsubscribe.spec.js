// Unsubscribing from the sender of the open email.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import EmailBody from '../../components/EmailBody.vue'
import { useInboxStore } from '../../stores/inbox'
import { useToastStore } from '../../stores/toasts'
import { MESSAGES_API_URL } from '../../lib/apiWorkers'
import { HOUR, openMoreMenu, mountView, makeEmail, setupInboxViewTests } from './inboxViewHarness'

// Bound with each test's inbox store: a late action from an earlier test can
// switch the active Pinia, so these are not looked up again mid-test.
let toastStore

setupInboxViewTests()

describe('TraditionalInboxView newsletter unsubscribe', () => {
  let store
  let wrapper
  let fetchMock

  const UNSUB = { oneClick: true, url: 'https://news.example/unsub', mailto: null }

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    toastStore = useToastStore()
    store.traditionalEmails = [makeEmail('news-1', Date.now() - HOUR)]
    // Auth0 is absent in tests; getAccessTokenSilently would throw in jsdom.
    vi.spyOn(store, 'authHeaders').mockResolvedValue({ 'Content-Type': 'application/json' })
    fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) })
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    wrapper?.unmount()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function openReader(unsubscribe) {
    store.messageBodies.set('news-1', { html: null, text: 'Body', unsubscribe })
    wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await openMoreMenu(wrapper)
    return wrapper.find('.ni-reader')
  }

  it('offers Unsubscribe in the More menu when the open email advertises List-Unsubscribe', async () => {
    const reader = await openReader(UNSUB)

    const menu = reader.find('.ni-reader-topbar .ni-more-menu')
    const button = menu.find('[title="Unsubscribe"]')
    expect(button.exists()).toBe(true)
    expect(button.attributes('role')).toBe('menuitem')
    expect(button.text()).toContain('Unsubscribe from sender')
    expect(menu.find('.ni-more-sep').exists()).toBe(true)
    expect(reader.find('.ni-reader-btn[title="Unsubscribe"]').exists()).toBe(false)
  })

  it('shows an Unsubscribe button for a link in the email content', async () => {
    const url = 'https://news.example/preferences/unsubscribe?id=123'
    store.traditionalEmails[0].unread = false
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        body_html: `<p>News</p><p><a href="${url}">Unsubscribe</a></p>`,
        body_text: 'News',
        unsubscribe: null,
      }),
    })
    wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await vi.waitFor(() => expect(store.isOpenBodyResolved).toBe(true))
    const emailBody = wrapper.findComponent(EmailBody)
    emailBody.vm.$emit('unsubscribe-link', {
      oneClick: false,
      url,
      href: url,
      mailto: null,
      source: 'content',
    })
    await openMoreMenu(wrapper)
    await vi.waitFor(() => {
      expect(wrapper.find('.ni-reader [title="Unsubscribe"]').exists()).toBe(true)
    })

    const link = wrapper.find('.ni-reader a[title="Unsubscribe"]')
    expect(link.attributes('href')).toBe(url)
    expect(link.attributes('target')).toBe('_blank')
    expect(link.attributes('rel')).toBe('noopener noreferrer')

    await link.trigger('click')
    expect(store.traditionalEmails.some((email) => email.id === 'news-1')).toBe(false)
    expect(store.openEmailId).toBe(null)
  })

  it('hides Unsubscribe and its separator for a regular email', async () => {
    const reader = await openReader(null)

    expect(reader.find('.ni-more-menu').exists()).toBe(true)
    expect(reader.find('[title="Unsubscribe"]').exists()).toBe(false)
    expect(reader.find('.ni-more-sep').exists()).toBe(false)
  })

  it('posts the unsubscribe action, marks the email done, and closes the reader', async () => {
    const reader = await openReader(UNSUB)
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ status: 'unsubscribed', method: 'one-click' }),
    })

    await reader.find('[title="Unsubscribe"]').trigger('click')
    await vi.waitFor(() => {
      expect(toastStore.toasts.some((t) => t.message.includes('Unsubscribed'))).toBe(true)
    })

    expect(store.traditionalEmails.some((email) => email.id === 'news-1')).toBe(false)
    expect(store.openEmailId).toBe(null)

    const [url, options] = fetchMock.mock.calls.find(
      ([requestUrl, options]) =>
        requestUrl === `${MESSAGES_API_URL}/messages` && options.method === 'POST',
    )
    expect(url).toBe(`${MESSAGES_API_URL}/messages`)
    expect(options.method).toBe('POST')
    expect(JSON.parse(options.body)).toEqual({
      id: 'news-1',
      action: 'unsubscribe',
      allow_ai: true,
    })

    expect(wrapper.find('.ni-reader').exists()).toBe(false)
  })

  it('opens the unsubscribe page when the sender only offers a link', async () => {
    const reader = await openReader({
      oneClick: false,
      url: 'https://news.example/unsub',
      mailto: null,
    })
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ status: 'manual', method: 'link', url: 'https://news.example/unsub' }),
    })
    const openSpy = vi.fn()
    vi.stubGlobal('open', openSpy)

    await reader.find('[title="Unsubscribe"]').trigger('click')
    await vi.waitFor(() => {
      expect(openSpy).toHaveBeenCalledWith('https://news.example/unsub', '_blank', 'noopener')
    })
    // Only a confirmed unsubscribe marks the email done — the manual page may
    // still be abandoned, so the email stays in the inbox.
    expect(store.traditionalEmails.some((email) => email.id === 'news-1')).toBe(true)
    expect(store.openEmailId).toBe('news-1')
  })

  it('disables the button and shows a spinner while the unsubscribe is in flight', async () => {
    const reader = await openReader({
      oneClick: false,
      url: 'https://news.example/unsub',
      mailto: null,
    })
    let resolveRequest
    fetchMock.mockReturnValue(new Promise((resolve) => (resolveRequest = resolve)))

    await reader.find('[title="Unsubscribe"]').trigger('click')
    await vi.waitFor(() => {
      expect(store.unsubscribingId).toBe('news-1')
    })
    await wrapper.vm.$nextTick()

    const button = reader.find('[title="Unsubscribe"]')
    expect(button.attributes('disabled')).toBeDefined()
    expect(button.find('.ni-unsub-spinner').exists()).toBe(true)
    expect(button.text()).toContain('Unsubscribing')

    resolveRequest({ ok: true, json: async () => ({ status: 'unsubscribed', method: 'ai' }) })
    await vi.waitFor(() => {
      expect(store.unsubscribingId).toBe(null)
    })
  })

  it('replaces the button with a disabled failed state when the AI attempt fails', async () => {
    const reader = await openReader({
      oneClick: false,
      url: 'https://news.example/unsub',
      mailto: null,
    })
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ status: 'ai_failed', method: 'ai', url: 'https://news.example/unsub' }),
    })

    await reader.find('[title="Unsubscribe"]').trigger('click')
    await vi.waitFor(() => {
      expect(toastStore.toasts.some((t) => t.message.includes('AI could not unsubscribe'))).toBe(
        true,
      )
    })
    await wrapper.vm.$nextTick()

    const button = reader.find('[title="Unsubscribe"]')
    expect(button.text()).toContain('AI Unsubscribe Failed')
    expect(button.attributes('disabled')).toBeDefined()
    expect(button.classes()).toContain('failed')
    // The email is not marked done on failure.
    expect(store.traditionalEmails.some((email) => email.id === 'news-1')).toBe(true)
  })

  it('surfaces an error toast when the unsubscribe request fails', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const reader = await openReader(UNSUB)
    fetchMock.mockImplementation(async (_url, options = {}) => ({
      ok: options.method !== 'POST',
      status: options.method === 'POST' ? 502 : 200,
      json: async () => ({}),
    }))

    await reader.find('[title="Unsubscribe"]').trigger('click')
    await vi.waitFor(() => {
      expect(toastStore.toasts.some((t) => t.kind === 'error')).toBe(true)
    })
    expect(consoleError).toHaveBeenCalledWith('Unsubscribe failed:', expect.any(Error))
  })
})
