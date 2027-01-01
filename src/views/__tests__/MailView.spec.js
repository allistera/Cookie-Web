import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { nextTick, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTH0_INJECTION_KEY } from '@auth0/auth0-vue'

import MailView from '../MailView.vue'
import { useInboxStore } from '../../stores/inbox'

let store
let wrapper
let router

function email(id, extra = {}) {
  return {
    id,
    sender: `Sender ${id}`,
    address: `sender-${id}@example.com`,
    subject: `Subject ${id}`,
    preview: `Preview ${id}`,
    sentAt: '2026-07-13T10:30:00Z',
    unread: true,
    isPriority: true,
    ...extra,
  }
}

async function mountMail(path = '/mail') {
  await router.push(path)
  await router.isReady()
  wrapper = mount(MailView, {
    attachTo: document.body,
    global: {
      plugins: [router],
      provide: { [AUTH0_INJECTION_KEY]: { user: ref({ email: 'me@example.com' }) } },
      stubs: { EmailBody: true },
    },
  })
  await flushPromises()
  await nextTick()
  return wrapper
}

beforeEach(async () => {
  setActivePinia(createPinia())
  store = useInboxStore()
  store.isInboxLoaded = true
  vi.spyOn(store, 'loadEmails').mockResolvedValue()
  vi.spyOn(store, 'loadLabelEmails').mockResolvedValue()
  vi.spyOn(store, 'fetchMessageBody').mockResolvedValue()
  vi.spyOn(store, 'loadDrafts').mockResolvedValue()
  vi.spyOn(store, 'loadMoreEmails').mockResolvedValue()
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })),
  )
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/mail/:tab(feed|paper-trail)?', name: 'mail', component: { template: '<div />' } },
      { path: '/mail/inbox', name: 'traditional-inbox', component: { template: '<div />' } },
      { path: '/drafts', name: 'drafts', component: { template: '<div />' } },
      { path: '/:pathMatch(.*)*', component: { template: '<div />' } },
    ],
  })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('MailView', () => {
  it('renders a window of loaded rows instead of every row', async () => {
    store.traditionalEmails = Array.from({ length: 80 }, (_, i) => email(`m${i}`))
    await mountMail()
    const rows = wrapper.findAll('.mail-row')
    expect(wrapper.get('[role="list"]').attributes('aria-label')).toBe('Needs you')
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.length).toBeLessThan(80)
    expect(wrapper.get('#mail-heading').text()).toBe('Subject m0')
  })

  it('keeps row click, keyboard selection, load more, and empty or error states', async () => {
    store.traditionalEmails = [email('one'), email('two')]
    store.hasMoreEmails = true
    await mountMail()
    expect(wrapper.findAll('.mail-row')).toHaveLength(2)
    await wrapper.findAll('.mail-row')[1].trigger('click')
    expect(wrapper.get('#mail-heading').text()).toBe('Subject two')
    expect(wrapper.findAll('.mail-row')[1].attributes('aria-current')).toBe('true')

    await wrapper.findAll('.mail-row')[1].trigger('keydown', { key: 'Enter' })
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    await nextTick()
    expect(wrapper.get('#mail-heading').text()).toBe('Subject one')

    const loadMore = wrapper.findAll('button').find((button) => button.text() === 'Load more')
    expect(loadMore).toBeTruthy()
    await loadMore.trigger('click')
    expect(store.loadMoreEmails).toHaveBeenCalledOnce()

    store.traditionalEmails = []
    store.hasMoreEmails = false
    await nextTick()
    expect(wrapper.get('.empty-inbox-state').text()).toContain('No emails in your inbox.')

    store.isInboxLoaded = false
    await nextTick()
    expect(wrapper.text()).toContain('Couldn’t load emails.')
  })
})
