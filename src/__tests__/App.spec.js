import { shallowMount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { AUTH0_INJECTION_KEY } from '@auth0/auth0-vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App.vue'
import * as spacesApi from '../lib/spaces'
import AppTopBar from '../components/AppTopBar.vue'
import { useInboxStore } from '../stores/inbox'
import { useToastStore } from '../stores/toasts'
import { pauseInbox, resumeInbox } from '../features/mail/inboxPause'
import { useOutOfOfficeStore } from '../stores/outOfOffice'
import { useContactInsightsStore } from '../stores/contactInsights'
import { useSidebarWidth } from '../composables/useSidebarWidth'
import * as realtime from '../composables/useRealtimeInbox'
import * as client from '../lib/realtimeClient'
import { useBucketsStore } from '../stores/buckets'
import { useCalendarRail } from '../composables/useCalendarRail'
import { useTasksRail } from '../composables/useTasksRail'
import { IDBFactory } from 'fake-indexeddb'
import { createOfflineDb, setOfflineDb } from '../lib/offlineDb'
import {
  enqueueOutbox,
  pendingOutboxEntries,
  registerOutboxHandler,
  resetOutboxForTests,
} from '../lib/outbox'
import { noteNetworkFailure, resetConnectivityForTests } from '../lib/connectivity'

let wrapper
let router
let store
let auth
beforeEach(() => {
  setActivePinia(createPinia())
  store = useInboxStore()
  auth = {
    isAuthenticated: ref(true),
    isLoading: ref(false),
    user: ref(null),
    loginWithRedirect: vi.fn(),
    logout: vi.fn(),
  }
  vi.spyOn(useOutOfOfficeStore(), 'load').mockResolvedValue(true)
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: '/inbox' },
      { path: '/today', name: 'ai-inbox', component: { template: '<div />' } },
      { path: '/mail', name: 'mail', meta: { layout: 'mail' }, component: { template: '<div />' } },
      { path: '/plan', name: 'plan', meta: { layout: 'plan' }, component: { template: '<div />' } },
      {
        path: '/inbox',
        alias: '/mail/inbox',
        name: 'traditional-inbox',
        component: { template: '<div />' },
      },
      { path: '/spaces/:spaceId?', name: 'spaces', component: { template: '<div />' } },
      { path: '/search', name: 'search', component: { template: '<div />' } },
      { path: '/calendar', name: 'calendar', component: { template: '<div />' } },
      {
        path: '/documents/file/:fileId',
        name: 'document-file',
        component: { template: '<div />' },
      },
      { path: '/documents/:id?', name: 'documents', component: { template: '<div />' } },
      { path: '/tasks', name: 'tasks', component: { template: '<div />' } },
      {
        path: '/automations/:section?',
        name: 'automations',
        component: { template: '<div />' },
      },
      {
        path: '/settings/:section',
        name: 'settings',
        meta: { layout: 'settings' },
        component: { template: '<div />' },
      },
    ],
  })
})
afterEach(async () => {
  wrapper?.unmount()
  await vi.dynamicImportSettled()
  document.body.innerHTML = ''
  localStorage.removeItem('cookie-sidebar-order-email')
  useSidebarWidth().resetWidth()
  useCalendarRail().setOpen(false)
  useTasksRail().setOpen(false)
  vi.useRealTimers()
  vi.restoreAllMocks()
})
async function render(path = '/') {
  await router.push(path)
  wrapper = shallowMount(App, {
    attachTo: document.body,
    global: {
      plugins: [router],
      provide: { [AUTH0_INJECTION_KEY]: auth },
      stubs: {
        RouterLink: false,
        MailSidebar: false,
        SidebarLayout: false,
        ToastStack: false,
        AppTopBar,
        SearchOverlay: { name: 'SearchOverlay', props: ['initialQuery'], template: '<div />' },
      },
    },
  })
  await flushPromises()
}
async function openAccount() {
  await wrapper.get('.profile-trigger').trigger('click')
  expect(wrapper.find('.profile-dropdown').exists()).toBe(true)
}
async function key(value, options = {}) {
  document.dispatchEvent(
    new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...options }),
  )
  await nextTick()
}

describe('application shell', () => {
  it('starts live inbox watchers once on first sign-in and disposes them with the app', async () => {
    const start = vi.spyOn(realtime, 'useRealtimeInbox')
    vi.spyOn(client, 'getRealtimeClient').mockResolvedValue(null)
    auth.isAuthenticated.value = false
    await render()
    expect(start).not.toHaveBeenCalled()
    const add = vi.spyOn(document, 'addEventListener')
    auth.isAuthenticated.value = true
    await nextTick()
    await vi.dynamicImportSettled()
    expect(start).toHaveBeenCalledOnce()
    auth.isAuthenticated.value = false
    await nextTick()
    auth.isAuthenticated.value = true
    await nextTick()
    await vi.dynamicImportSettled()
    expect(start).toHaveBeenCalledOnce()
    const listeners = add.mock.calls.filter(([type]) => type === 'visibilitychange')
    expect(listeners.length).toBeGreaterThan(0)
    const remove = vi.spyOn(document, 'removeEventListener')
    wrapper.unmount()
    wrapper = null
    for (const [type, listener] of listeners) expect(remove).toHaveBeenCalledWith(type, listener)
  })

  it('opens the composer and expands the optional mail folders', async () => {
    await render()
    const compose = vi.spyOn(store, 'composeNew').mockImplementation(() => {})
    await wrapper.get('.compose-btn').trigger('click')
    expect(compose).toHaveBeenCalledOnce()
    store.applyFolderCounts({ processingCount: 2 })
    store.snoozedCount = 1
    store.scheduledCountHint = 1
    store.spamCount = 1
    store.blockedCount = 1
    store.starredCount = 1
    store.drafts = [{ id: 'draft' }]
    await wrapper.get('button.nav-item[aria-expanded]').trigger('click')
    for (const label of ['Snoozed', 'Scheduled', 'Drafts', 'Spam', 'Blocked', 'Starred']) {
      expect(wrapper.findAll('.nav-text').map((node) => node.text())).toContain(label)
    }
    expect(wrapper.findAll('.nav-text').map((node) => node.text())).not.toContain('Processing')
    await wrapper.get('button.nav-item[aria-expanded]').trigger('click')
  })

  it('opens mailto links clicked in the app in the composer', async () => {
    await render()
    const openMailto = vi.spyOn(store, 'openMailto').mockReturnValue(true)
    const anchor = document.createElement('a')
    anchor.href = 'mailto:ada@example.org?subject=Hello'
    document.body.append(anchor)
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
    anchor.dispatchEvent(click)
    anchor.remove()
    expect(click.defaultPrevented).toBe(true)
    expect(openMailto).toHaveBeenCalledWith('mailto:ada@example.org?subject=Hello')
  })

  it('opens a mailto handed over by Cookie Desktop, waiting for sign-in', async () => {
    let handler
    vi.stubGlobal('__cookieDesktop', {
      onOpenMailto: (callback) => {
        handler = callback
      },
    })
    try {
      auth.isAuthenticated.value = false
      await render()
      const openMailto = vi.spyOn(store, 'openMailto').mockReturnValue(true)
      handler('mailto:ada@example.org?subject=Hello')
      expect(openMailto).not.toHaveBeenCalled()
      auth.isAuthenticated.value = true
      await flushPromises()
      expect(openMailto).toHaveBeenCalledWith('mailto:ada@example.org?subject=Hello')
    } finally {
      delete globalThis.__cookieDesktop
    }
  })

  it.each([
    ['ms:star', 'star'],
    ['📁', '📁'],
    ['ms:INVALID!', 'work'],
    ['', 'work'],
  ])('renders bucket icon %s and toggles the panel', async (icon, displayed) => {
    await render()
    const buckets = useBucketsStore()
    buckets.bucket = { title: 'Research', icon, items: [], expiresAt: Date.now() + 60000 }
    await nextTick()
    await openAccount()
    expect(wrapper.get('.bucket-trigger-tile').text()).toBe(displayed)
    expect(wrapper.get('.bucket-trigger').attributes('aria-label')).toBe('Open bucket: Research')
    await wrapper.get('.bucket-trigger').trigger('click')
    expect(buckets.isOpen).toBe(true)
    await openAccount()
    await wrapper.get('.bucket-trigger').trigger('click')
    expect(buckets.isOpen).toBe(false)
  })

  it('pins the current bucket candidate with the keyboard shortcut', async () => {
    await render()
    const buckets = useBucketsStore()
    buckets.candidate = { type: 'document', id: 'doc', title: 'Notes' }
    const pin = vi.spyOn(buckets, 'togglePin').mockReturnValue('pinned')
    await key('b')
    expect(pin).toHaveBeenCalledWith(buckets.candidate)
    expect(useToastStore().toasts.at(-1).message).toBe('Pinned to the bucket.')
  })

  it.each([{ repeat: true }, { metaKey: true }, { ctrlKey: true }, { altKey: true }])(
    'ignores modified or repeated action shortcuts %j',
    async (options) => {
      await render()
      store.pendingSend = { secondsLeft: 5 }
      const undo = vi.spyOn(store, 'undoLatestAction').mockImplementation(() => {})
      const buckets = useBucketsStore()
      buckets.candidate = { type: 'document', id: 'doc', title: 'Notes' }
      const pin = vi.spyOn(buckets, 'togglePin').mockReturnValue(null)
      await key('u', options)
      await key('?', options)
      await key('b', options)
      expect(undo).not.toHaveBeenCalled()
      expect(pin).not.toHaveBeenCalled()
      expect(store.isShortcutsHelpOpen).toBe(false)
    },
  )

  it('leaves help shortcuts to an existing modal', async () => {
    await render()
    const dialog = document.createElement('dialog')
    dialog.setAttribute('open', '')
    document.body.append(dialog)
    await key('?')
    expect(store.isShortcutsHelpOpen).toBe(false)
    dialog.remove()
    await key('?')
    expect(store.isShortcutsHelpOpen).toBe(true)
  })

  it('refreshes out-of-office on focus and polls only while visible', async () => {
    vi.useFakeTimers()
    await render()
    const load = useOutOfOfficeStore().load
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await vi.advanceTimersByTimeAsync(60000)
    expect(load).not.toHaveBeenCalled()
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    await vi.advanceTimersByTimeAsync(60000)
    expect(load).toHaveBeenCalledWith({ force: true })
    vi.mocked(load).mockClear()
    window.dispatchEvent(new Event('focus'))
    expect(load).toHaveBeenCalledWith({ force: true, maxAgeMs: 30_000 })
  })

  it('shows loading and login states and starts authentication', async () => {
    auth.isLoading.value = true
    auth.isAuthenticated.value = false
    await render()
    expect(wrapper.text()).toContain('Loading Cookie...')
    auth.isLoading.value = false
    await nextTick()
    await wrapper.get('.login-btn').trigger('click')
    expect(auth.loginWithRedirect).toHaveBeenCalledOnce()
    expect(wrapper.find('.app-container').exists()).toBe(false)
  })

  it.each([
    '/',
    '/calendar',
    '/documents',
    '/tasks',
    '/automations',
    '/tasks?project=work',
    '/settings/account',
  ])('uses one primary navigation and no left sidebar or switcher on %s', async (path) => {
    await render(path)
    expect(wrapper.findAll('nav[aria-label="Primary"]')).toHaveLength(1)
    expect(
      wrapper
        .find('.left-sidebar, .app-switcher, .navigation-toggle, .app-switcher-menu-item')
        .exists(),
    ).toBe(false)
  })

  it.each([
    ['/today', 'Today'],
    ['/mail', 'Mail'],
    ['/inbox?filter=starred', 'Mail'],
    ['/plan', 'Plan'],
    ['/tasks?project=work', 'Plan'],
    ['/calendar', 'Plan'],
    ['/documents', 'Docs'],
    ['/documents/file/f1', 'Docs'],
    ['/automations/templates', 'Automations'],
  ])('marks the primary place for %s', async (path, label) => {
    await render(path)
    const nav = wrapper.get('nav[aria-label="Primary"]')
    expect(nav.findAll('a').map((link) => link.text())).toEqual([
      'Today',
      'Mail',
      'Plan',
      'Docs',
      'Automations',
    ])
    expect(nav.findAll('[aria-current="page"]').map((link) => link.text())).toEqual([label])
  })

  it('aborts stale Spaces requests and lets the user retry a failed list', async () => {
    let pending
    const load = vi
      .spyOn(spacesApi, 'spaceRequest')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            pending = resolve
          }),
      )
      .mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValueOnce({ spaces: [] })
    await render()
    const button = wrapper.get('.spaces-trigger')
    await button.trigger('click')
    expect(wrapper.get('.spaces [role=status]').text()).toContain('Loading')
    await key('Escape')
    expect(load.mock.calls[0][1].signal.aborted).toBe(true)
    expect(document.activeElement).toBe(button.element)
    await button.trigger('click')
    await flushPromises()
    pending({ spaces: [{ id: 'old', title: 'Old space' }] })
    await flushPromises()
    expect(wrapper.get('.spaces [role=alert]').text()).toContain('Couldn’t load spaces')
    await wrapper.get('.spaces .dropdown button').trigger('click')
    await flushPromises()
    expect(wrapper.get('.spaces .dropdown').text()).toContain('No spaces yet.')
    expect(wrapper.get('.spaces .dropdown a').text()).toBe('New space')
    document.body.click()
    await nextTick()
    expect(button.attributes('aria-expanded')).toBe('false')
  })

  it('opens mail tools on demand and returns focus to the toggle on Escape', async () => {
    await render('/inbox')
    const toggle = wrapper.get('.tools-toggle')
    const grid = wrapper.get('.tools-grid')
    expect(toggle.attributes('aria-controls')).toBe(grid.attributes('id'))
    expect(grid.isVisible()).toBe(false)
    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(grid.isVisible()).toBe(true)
    await grid.trigger('keydown', { key: 'Escape' })
    expect(grid.isVisible()).toBe(false)
    expect(toggle.element).toBe(document.activeElement)
  })

  it('keeps the shared top bar above the settings layout', async () => {
    auth.user.value = { name: 'Example User', email: 'user@example.com', picture: '/avatar.png' }
    await render()
    await wrapper.get('.profile-trigger').trigger('click')
    expect(wrapper.get('.user-name').text()).toBe('Example User')
    document.body.click()
    await nextTick()
    expect(wrapper.find('.profile-dropdown').exists()).toBe(false)
    await wrapper.get('.profile-trigger').trigger('click')
    await wrapper.get('.dropdown-menu-btn').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/settings/account')
    expect(wrapper.get('.app-header').exists()).toBe(true)
    expect(wrapper.find('.profile-dropdown').exists()).toBe(false)
    expect(wrapper.find('.app-container').exists()).toBe(false)
  })

  it('preserves local recovery copies when logout is cancelled', async () => {
    await render()
    store.draftRecoveries = [{ id: 'local', durable: false }]
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    await wrapper.get('.profile-trigger').trigger('click')
    await wrapper.get('.logout-btn').trigger('click')
    expect(auth.logout).not.toHaveBeenCalled()
    expect(store.draftRecoveries).toHaveLength(1)
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })

  it("removes the account's stored dock tabs on logout", async () => {
    auth.user.value = { sub: 'auth0|alice' }
    localStorage.setItem(
      'cookie.dockTabs.auth0|alice',
      JSON.stringify({ savedAt: Date.now(), tabs: [{ kind: 'email', item: { id: 'm1' } }] }),
    )
    localStorage.setItem('cookie.dockTabs.auth0|bob', '{}')
    await render()
    await vi.dynamicImportSettled()
    await wrapper.get('.profile-trigger').trigger('click')
    await wrapper.get('.logout-btn').trigger('click')
    await vi.waitFor(() => expect(auth.logout).toHaveBeenCalled())
    expect(localStorage.getItem('cookie.dockTabs.auth0|alice')).toBeNull()
    expect(localStorage.getItem('cookie.dockTabs.auth0|bob')).toBe('{}')
    localStorage.clear()
  })

  describe('logout with changes waiting in the outbox', () => {
    beforeEach(() => {
      setOfflineDb(createOfflineDb({ indexedDB: new IDBFactory() }))
      auth.user.value = { sub: 'auth0|alice' }
      resetOutboxForTests()
    })
    afterEach(() => {
      setOfflineDb(null)
      resetConnectivityForTests()
    })

    it('counts the unsent changes in the confirmation when offline', async () => {
      await render()
      await enqueueOutbox({ kind: 'test-patch', key: 'a', payload: { title: 'A' } })
      await enqueueOutbox({ kind: 'test-patch', key: 'b', payload: { title: 'B' } })
      noteNetworkFailure()
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
      await wrapper.get('.profile-trigger').trigger('click')
      await wrapper.get('.logout-btn').trigger('click')
      await vi.waitFor(() =>
        expect(confirm).toHaveBeenCalledWith(
          '2 changes have not been sent yet. Logging out removes them from this device. Log out anyway?',
        ),
      )
      expect(auth.logout).not.toHaveBeenCalled()
      expect(await pendingOutboxEntries('test-patch')).toHaveLength(2)
    })

    it('sends queued changes before logging out when online', async () => {
      await render()
      const sent = []
      registerOutboxHandler('test-patch', async (payload) => {
        sent.push(payload)
      })
      await enqueueOutbox({ kind: 'test-patch', key: 'a', payload: { title: 'A' } })
      // The shell's own loads fail at the network in this test, which marks
      // the app offline.
      resetConnectivityForTests()
      const confirm = vi.spyOn(window, 'confirm')
      await wrapper.get('.profile-trigger').trigger('click')
      await wrapper.get('.logout-btn').trigger('click')
      await flushPromises()
      await vi.waitFor(() => expect(auth.logout).toHaveBeenCalled())
      expect(sent).toEqual([{ title: 'A' }])
      expect(confirm).not.toHaveBeenCalled()
    })
  })

  it('shows the submitted query and preserves it when dismissing the overlay', async () => {
    await render('/search?q=old&scope=mail')
    const button = wrapper.get('[aria-label=Search]')
    expect(button.text()).toContain('old')
    await button.trigger('click')
    await vi.dynamicImportSettled()
    const overlay = wrapper.getComponent({ name: 'SearchOverlay' })
    expect(overlay.props('initialQuery')).toBe('old')
    overlay.vm.$emit('close')
    await nextTick()
    expect(router.currentRoute.value.query).toEqual({ q: 'old', scope: 'mail' })
    expect(button.text()).toContain('old')
    await wrapper.get('[aria-label="Clear search"]').trigger('click')
    expect(button.text()).toContain('Find or create anything')
    await router.push('/search?q=another')
    expect(button.text()).toContain('another')
    await router.push('/inbox')
    expect(button.text()).toContain('Find or create anything')
  })

  it.each([{ ctrlKey: true }, { metaKey: true }])(
    'opens Search with %j and dismisses it on a route change',
    async (modifiers) => {
      await render()
      await key('k', modifiers)
      await vi.dynamicImportSettled()
      expect(wrapper.findComponent({ name: 'SearchOverlay' }).exists()).toBe(true)
      await router.push('/search?q=work')
      expect(wrapper.findComponent({ name: 'SearchOverlay' }).exists()).toBe(false)
    },
  )

  it('opens shortcuts while leaving typing and modified keys alone', async () => {
    await render()
    await key('/', { ctrlKey: true })
    expect(store.isCommandPaletteOpen).toBe(false)
    const field = document.createElement('input')
    document.body.append(field)
    field.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }))
    expect(store.isCommandPaletteOpen).toBe(false)
    await key('/')
    expect(store.isCommandPaletteOpen).toBe(true)
    store.isCommandPaletteOpen = false
    await key('?')
    expect(store.isShortcutsHelpOpen).toBe(true)
  })

  it('shows a single dot on Mail until the last unread inbox email is cleared', async () => {
    await render()
    const brand = wrapper.get('.app-header .brand')
    const nav = wrapper.get('.app-header nav')
    const mailLink = nav.get('a[href="/mail"]')
    store.screeningCount = 2
    store.unreadInboxCount = 0
    await nextTick()
    expect(brand.find('.unread-dot').exists()).toBe(false)
    expect(mailLink.find('.unread-dot').exists()).toBe(false)

    for (const count of [1, 2, 1]) {
      store.unreadInboxCount = count
      await nextTick()
      expect(brand.find('.unread-dot').exists()).toBe(false)
      expect(mailLink.findAll('.unread-dot')).toHaveLength(1)
      expect(nav.get('[role="status"]').text()).toBe('Unread email')
    }

    store.unreadInboxCount = 0
    await nextTick()
    expect(mailLink.find('.unread-dot').exists()).toBe(false)
    expect(nav.get('[role="status"]').text()).toBe('')
  })

  it('shows unread email notifications and routes to the inbox', async () => {
    await render()
    store.screeningCount = 0
    store.unreadInboxCount = 101
    await openAccount()
    await nextTick()
    expect(wrapper.get('.header-notification-count').text()).toBe('99+')
    await wrapper.get('.header-notification-btn').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/inbox')
    expect(router.currentRoute.value.query.filter).toBeUndefined()
    store.unreadInboxCount = 1
    await openAccount()
    expect(wrapper.get('.header-notification-count').text()).toBe('1')
    expect(wrapper.get('.header-notification-btn').attributes('aria-label')).toBe(
      'Open 1 unread email',
    )
  })

  it('hides sender prompts during Pause and combines unread mail and senders in Account', async () => {
    await render()
    await openAccount()
    store.userId = 'paused-senders'
    store.isInboxLoaded = true
    store.screeningCount = 2
    store.unreadInboxCount = 5
    await nextTick()
    expect(wrapper.get('.header-notification-count').text()).toBe('7')
    expect(wrapper.get('.header-notification-btn').attributes('aria-label')).toBe(
      'Open 5 unread emails and 2 new senders',
    )
    pauseInbox(store.userId)
    store.screeningCount = 3
    await nextTick()
    expect(wrapper.find('.header-notification-btn').exists()).toBe(false)
    expect(wrapper.find('.unread-dot').exists()).toBe(false)
    store.traditionalEmails = [{ id: 'important', isPriority: true, unread: true, labels: [] }]
    await nextTick()
    expect(wrapper.find('.unread-dot').exists()).toBe(true)
    store.traditionalEmails[0].unread = false
    await nextTick()
    expect(wrapper.find('.unread-dot').exists()).toBe(false)
    expect(wrapper.get('.mail-tools').text()).not.toContain('New senders')
    resumeInbox(store.userId)
    await nextTick()
    expect(wrapper.find('.unread-dot').exists()).toBe(true)
    expect(wrapper.get('.header-notification-count').text()).toBe('8')
    expect(wrapper.get('.header-notification-btn').attributes('aria-label')).toBe(
      'Open 5 unread emails and 3 new senders',
    )
    expect(wrapper.get('.mail-tools').text()).toContain('New senders')

    // Only new senders left: bell routes directly to screening review.
    store.unreadInboxCount = 0
    store.screeningCount = 1
    await nextTick()
    expect(wrapper.get('.header-notification-count').text()).toBe('1')
    expect(wrapper.get('.header-notification-btn').attributes('aria-label')).toBe(
      'Review 1 new sender',
    )
    await wrapper.get('.header-notification-btn').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/inbox')
    expect(router.currentRoute.value.query.filter).toBe('screening')
  })

  it('groups AI Today and New senders under Areas, apart from the mail boxes', async () => {
    await render()
    store.screeningCount = 2
    await nextTick()
    const sections = wrapper.findAll('.mail-tools .sb-section-label').map((node) => node.text())
    expect(sections.slice(0, 2)).toEqual(['Areas', 'Boxes'])
    const [areas, boxes] = wrapper
      .findAll('.mail-tools .sidebar-nav')
      .map((nav) => nav.findAll('.nav-text').map((node) => node.text()))
    expect(areas).toEqual([
      'Today',
      'Commitments',
      'Timeline',
      'People',
      'Spaces',
      'Paper trail',
      'Feed',
      'New senders',
    ])
    expect(boxes).toEqual(['Inbox', 'More'])
    store.screeningCount = 0
    await nextTick()
    expect(
      wrapper
        .findAll('.mail-tools .sidebar-nav .nav-text')
        .slice(0, 8)
        .map((node) => node.text()),
    ).toEqual([
      'Today',
      'Commitments',
      'Timeline',
      'People',
      'Spaces',
      'Paper trail',
      'Feed',
      'Inbox',
    ])
  })

  it('restores conditional boxes in place and keeps Drafts with Sent across More', async () => {
    localStorage.setItem(
      'cookie-sidebar-order-email',
      JSON.stringify({
        boxes: ['starred', 'sent', 'inbox', 'more'],
      }),
    )
    await render()
    store.drafts = [{ id: 'draft' }]
    store.starredCount = 0
    await nextTick()
    const boxes = () =>
      wrapper.findAll('nav[aria-label="Boxes"] .nav-text').map((node) => node.text())
    expect(boxes()).toEqual(['Sent', 'Drafts', 'Inbox', 'More'])
    store.starredCount = 1
    await nextTick()
    expect(boxes()).toEqual(['Starred', 'Sent', 'Drafts', 'Inbox', 'More'])
    store.starredCount = 0
    await nextTick()
    expect(boxes()).toEqual(['Sent', 'Drafts', 'Inbox', 'More'])
  })

  it('folds the Labels section down to its heading', async () => {
    localStorage.removeItem('cookie-mail-labels-collapsed')
    await render()
    store.labels = [{ id: 'l1', name: 'Receipts', color: '#c2410c', kind: 'user' }]
    await nextTick()
    await wrapper.get('.tools-toggle').trigger('click')
    const toggle = wrapper.get('.mail-tools .sb-section-toggle')
    const nav = wrapper.get('#mail-labels-nav')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(nav.text()).toContain('Receipts')

    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(nav.attributes('style')).toContain('display: none')
    expect(localStorage.getItem('cookie-mail-labels-collapsed')).toBe('1')

    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(localStorage.getItem('cookie-mail-labels-collapsed')).toBeNull()
  })

  it("opens The Feed as today's Newsletters, apart from the Newsletters label itself", async () => {
    await render()
    store.labels = [{ id: 'l1', name: 'Newsletters', color: '#c2410c', kind: 'user' }]
    await nextTick()
    const item = (name) =>
      wrapper
        .findAll('.mail-tools .nav-item')
        .find((node) => node.find('.nav-text').text() === name)
    expect(item('Feed').classes()).not.toContain('active')
    await item('Feed').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/mail/inbox')
    expect(router.currentRoute.value.query).toEqual({
      filter: 'label',
      label: 'Newsletters',
      received: 'today',
    })
    expect(item('Feed').classes()).toContain('active')
    expect(item('Newsletters').classes()).not.toContain('active')

    await item('Newsletters').trigger('click')
    await flushPromises()
    expect(item('Newsletters').classes()).toContain('active')
    expect(item('Feed').classes()).not.toContain('active')
  })

  it('opens Paper Trail as the Paper Trail label list', async () => {
    await render()
    const item = () =>
      wrapper.findAll('.mail-tools .nav-item').find((node) => node.text().includes('Paper trail'))
    expect(item().classes()).not.toContain('active')
    await item().trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/mail/inbox')
    expect(router.currentRoute.value.query).toEqual({ filter: 'label', label: 'Paper Trail' })
    expect(item().classes()).toContain('active')
    // The plain Inbox item is not also marked: the route carries a filter.
    const inbox = wrapper
      .findAll('.mail-tools .nav-item')
      .find((node) => node.find('.nav-text').text() === 'Inbox')
    expect(inbox.classes()).not.toContain('active')
  })

  it('pauses, resumes and undoes pending sends from the toast', async () => {
    await render()
    store.pendingSend = { secondsLeft: 5 }
    const pause = vi.spyOn(store, 'pausePendingSend').mockImplementation(() => {})
    const resume = vi.spyOn(store, 'resumePendingSend').mockImplementation(() => {})
    const undo = vi.spyOn(store, 'undoPendingSend').mockImplementation(() => {})
    await nextTick()
    await wrapper.get('.undo-send-toast').trigger('mouseenter')
    expect(pause).toHaveBeenCalledOnce()
    await wrapper.get('.undo-send-toast').trigger('mouseleave')
    expect(resume).toHaveBeenCalledOnce()
    await wrapper.get('.undo-send-btn').trigger('click')
    expect(undo).toHaveBeenCalledOnce()
  })

  it('runs and dismisses toast actions and supports the undo shortcut', async () => {
    await render()
    useToastStore().toasts = [
      { id: 'notice', kind: 'error', message: 'Try again', action: { label: 'Undo' } },
    ]
    const run = vi.spyOn(useToastStore(), 'runToastAction').mockImplementation(() => {})
    const dismiss = vi.spyOn(useToastStore(), 'dismissToast').mockImplementation(() => {})
    const undo = vi.spyOn(store, 'undoLatestAction').mockImplementation(() => {})
    await nextTick()
    expect(wrapper.get('[role=alert]').text()).toContain('Try again')
    await wrapper.get('.toast-action').trigger('click')
    expect(run).toHaveBeenCalledWith('notice')
    await key('u')
    expect(undo).toHaveBeenCalledOnce()
    await wrapper.get('[aria-label="Dismiss notification"]').trigger('click')
    expect(dismiss).toHaveBeenCalledWith('notice')
  })

  it('applies the temporary tool column width and closes contact insights when switching apps', async () => {
    await render()
    await wrapper.get('.tools-toggle').trigger('click')
    useSidebarWidth().setWidth(320)
    const close = vi.spyOn(useContactInsightsStore(), 'close')
    await nextTick()
    expect(wrapper.get('.tools-grid').attributes('style')).toContain('--tool-width: 320px')
    await router.push('/documents')
    await nextTick()
    expect(close).toHaveBeenCalled()
  })

  it('toggles the calendar rail from the header and the ] key on Mail, Documents and Tasks', async () => {
    await render('/inbox')
    await openAccount()
    const trigger = () => wrapper.find('.calendar-rail-trigger')
    expect(trigger().attributes('aria-pressed')).toBe('false')
    expect(wrapper.find('calendar-rail-stub').exists()).toBe(false)

    await trigger().trigger('click')
    await flushPromises()
    await openAccount()
    expect(useCalendarRail().isOpen.value).toBe(true)
    expect(trigger().attributes('aria-pressed')).toBe('true')

    await key(']')
    expect(useCalendarRail().isOpen.value).toBe(false)

    for (const path of ['/documents', '/tasks']) {
      await router.push(path)
      await flushPromises()
      await openAccount()
      expect(trigger().exists()).toBe(true)
    }

    await router.push('/calendar')
    await flushPromises()
    await openAccount()
    expect(trigger().exists()).toBe(false)
    await key(']')
    expect(useCalendarRail().isOpen.value).toBe(false)
  })

  it('toggles the tasks rail from the header and the [ key on Mail and Documents', async () => {
    await render('/inbox')
    await openAccount()
    const trigger = () => wrapper.find('.tasks-rail-trigger')
    expect(trigger().attributes('aria-pressed')).toBe('false')
    expect(trigger().text()).toBe('Show tasks')

    await trigger().trigger('click')
    await flushPromises()
    await openAccount()
    expect(useTasksRail().isOpen.value).toBe(true)
    expect(trigger().text()).toBe('Hide tasks')

    await key('[')
    expect(useTasksRail().isOpen.value).toBe(false)

    await router.push('/documents')
    await flushPromises()
    await openAccount()
    expect(trigger().exists()).toBe(true)

    for (const path of ['/tasks', '/calendar']) {
      await router.push(path)
      await flushPromises()
      await openAccount()
      expect(trigger().exists()).toBe(false)
      await key('[')
      expect(useTasksRail().isOpen.value).toBe(false)
    }
  })

  it('shows one rail at a time: opening either puts the other away', async () => {
    await render('/inbox')
    await openAccount()
    await wrapper.get('.tasks-rail-trigger').trigger('click')
    expect(useTasksRail().isOpen.value).toBe(true)

    await openAccount()
    await wrapper.get('.calendar-rail-trigger').trigger('click')
    expect(useCalendarRail().isOpen.value).toBe(true)
    expect(useTasksRail().isOpen.value).toBe(false)

    await key('[')
    expect(useTasksRail().isOpen.value).toBe(true)
    expect(useCalendarRail().isOpen.value).toBe(false)
  })

  it('opens and closes the assistant drawer from the header AI button on every app', async () => {
    await render('/inbox')
    await openAccount()
    const trigger = () => wrapper.get('.ai-chat-trigger')
    expect(trigger().attributes('aria-pressed')).toBe('false')
    expect(trigger().text()).toBe('Show AI chat')

    await trigger().trigger('click')
    await flushPromises()
    await openAccount()
    expect(store.isChatDrawerActive).toBe(true)
    expect(trigger().attributes('aria-pressed')).toBe('true')
    expect(trigger().text()).toBe('Hide AI chat')

    await router.push('/calendar')
    await flushPromises()
    await openAccount()
    expect(wrapper.find('.calendar-rail-trigger').exists()).toBe(false)
    await trigger().trigger('click')
    expect(store.isChatDrawerActive).toBe(false)
  })

  it('leaves the ] key alone while typing', async () => {
    await render('/inbox')
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }))
    await nextTick()
    expect(useCalendarRail().isOpen.value).toBe(false)
  })
})
