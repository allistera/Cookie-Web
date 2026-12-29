import { defineComponent } from 'vue'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { setActivePinia, getActivePinia, createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { describe, beforeEach, afterEach, it, expect, vi } from 'vitest'

import { useCommands } from '../useCommands'
import { useInboxStore } from '../../stores/inbox'
import { useAppBusStore } from '../../stores/appBus'
import { useToastStore } from '../../stores/toasts'
import { useTaskItemsStore } from '../../stores/taskItems'
import { useDocumentsStore } from '../../stores/documents'
import { useDocumentTemplatesStore } from '../../stores/documentTemplates'
import { useSavedViewsStore } from '../../stores/savedViews'
import { setAuth0Client } from '../../auth0-client'
import { setTheme } from '../../lib/theme'
import { pauseInbox, resumeInbox } from '../../features/mail/inboxPause'

enableAutoUnmount(afterEach)

// useCommands needs a component's injection context for useRoute/useRouter,
// so run it inside a bare harness mounted with a real memory-history router.
async function setupCommands(routeName = 'ai-inbox') {
  const pinia = getActivePinia()
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'ai-inbox', component: { template: '<div />' } },
      { path: '/mail', name: 'mail', component: { template: '<div />' } },
      { path: '/inbox', name: 'traditional-inbox', component: { template: '<div />' } },
      { path: '/calendar', name: 'calendar', component: { template: '<div />' } },
      { path: '/documents/:id?', name: 'documents', component: { template: '<div />' } },
      { path: '/drafts', name: 'drafts', component: { template: '<div />' } },
      { path: '/tasks', name: 'tasks', component: { template: '<div />' } },
      { path: '/scheduled', name: 'scheduled-sends', component: { template: '<div />' } },
      { path: '/search', name: 'search', component: { template: '<div />' } },
      { path: '/settings/:section?', name: 'settings', component: { template: '<div />' } },
    ],
  })
  await router.push({ name: routeName })
  await router.isReady()
  const push = vi.spyOn(router, 'push').mockResolvedValue()

  let commands
  let filterCommands
  const Harness = defineComponent({
    setup() {
      ;({ commands, filterCommands } = useCommands())
      return () => null
    },
  })
  mount(Harness, { global: { plugins: [pinia, router] } })

  return { commands, filterCommands, push }
}

function makeEmail(overrides = {}) {
  return {
    id: 'abc-123',
    sender: 'Sender',
    subject: 'Subject',
    unread: true,
    starred: false,
    labels: [],
    ...overrides,
  }
}

describe('useCommands', () => {
  let store

  beforeEach(() => {
    setActivePinia(createPinia())
    setAuth0Client({ getAccessTokenSilently: vi.fn().mockResolvedValue('test-access-token') })
    store = useInboxStore()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('hides email commands when no email is open', async () => {
    const { commands } = await setupCommands()

    const ids = commands.value.map((c) => c.id)
    expect(ids).not.toContain('mark-done')
    expect(ids).not.toContain('star')
    expect(ids).toContain('go-inbox')
    expect(ids).toContain('open-settings')
  })

  it('keeps the selected message when a Mail command needs the full reader', async () => {
    const email = makeEmail()
    store.labelEmails = [email]
    store.openEmailId = email.id
    const { commands, push } = await setupCommands('mail')
    await commands.value.find((command) => command.id === 'forward').run()
    expect(push).toHaveBeenCalledWith({
      path: '/mail/inbox',
      query: { open: email.id, linked: '1' },
    })
    expect(useAppBusStore().readerActionRequest.action).toBe('forward')
    await commands.value.find((command) => command.id === 'go-all-mail').run()
    expect(push).toHaveBeenCalledWith({
      name: 'search',
      query: { q: 'in:all', scope: 'mail', mode: 'keyword' },
    })
  })

  it('navigates to each saved view and pinned search through the command palette', async () => {
    const savedViews = useSavedViewsStore()
    savedViews.views = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Client mail',
        query: 'from:client@example.com',
        folder: 'inbox',
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        name: 'Dentist visits',
        query: 'dentist',
        scope: 'events',
      },
    ]
    const { commands, push } = await setupCommands()
    const mailCommand = commands.value.find((item) => item.title === 'Go to saved view Client mail')
    const pinnedCommand = commands.value.find(
      (item) => item.title === 'Go to saved view Dentist visits',
    )

    expect(mailCommand?.icon).toBe('filter_alt')
    mailCommand.run()
    expect(push).toHaveBeenCalledWith({
      name: 'search',
      query: {
        q: 'from:client@example.com in:inbox',
        scope: 'mail',
        mode: 'keyword',
        view: savedViews.views[0].id,
      },
    })

    expect(pinnedCommand?.icon).toBe('calendar_month')
    pinnedCommand.run()
    expect(push).toHaveBeenCalledWith({
      name: 'search',
      query: {
        q: 'dentist',
        scope: 'events',
        view: savedViews.views[1].id,
      },
    })
  })

  it('Create Event requests a new event from the store, going to Calendar first when elsewhere', async () => {
    const { commands, push } = await setupCommands()
    const createEvent = commands.value.find((c) => c.id === 'calendar-create-event')
    expect(createEvent.title).toBe('Create Event')

    expect(useAppBusStore().calendarNewEventRequestId).toBe(0)
    await createEvent.run()
    expect(push).toHaveBeenCalledWith({ name: 'calendar' })
    expect(useAppBusStore().calendarNewEventRequestId).toBe(1)
    expect(useAppBusStore().calendarNewEventPending).toBe(true)

    const onCalendar = await setupCommands('calendar')
    await onCalendar.commands.value.find((c) => c.id === 'calendar-create-event').run()
    expect(onCalendar.push).not.toHaveBeenCalled()
    expect(useAppBusStore().calendarNewEventRequestId).toBe(2)
  })

  it('New Document and New Task go to their app and raise the request there', async () => {
    const { commands, push } = await setupCommands()
    const byId = Object.fromEntries(commands.value.map((c) => [c.id, c]))
    const documents = useDocumentsStore()
    const templates = useDocumentTemplatesStore()
    vi.spyOn(templates, 'loadTemplates').mockResolvedValue()

    await byId['new-document'].run()
    expect(push).toHaveBeenCalledWith({ name: 'documents' })
    expect(templates.newDocumentDialogOpen).toBe(true)

    const tasks = useTaskItemsStore()
    await byId['new-task'].run()
    expect(push).toHaveBeenCalledWith({ name: 'tasks', query: { project: 'inbox' } })
    expect(tasks.viewActionRequest).toMatchObject({ id: 1, action: 'new-task' })

    await byId['new-project'].run()
    expect(push).toHaveBeenCalledWith({ name: 'tasks' })
    expect(tasks.viewActionRequest).toMatchObject({ id: 2, action: 'new-project' })

    await byId['new-folder'].run()
    expect(documents.viewActionRequest).toMatchObject({ id: 1, action: 'new-folder' })
  })

  it('offers calendar navigation only on the Calendar route', async () => {
    const elsewhere = await setupCommands()
    expect(elsewhere.commands.value.map((c) => c.id)).not.toContain('calendar-today')

    const { commands } = await setupCommands('calendar')
    const byId = Object.fromEntries(commands.value.map((c) => [c.id, c]))
    expect(byId['calendar-view-week'].title).toBe('Calendar: Week view')

    byId['calendar-today'].run()
    expect(useAppBusStore().calendarActionRequest).toMatchObject({ id: 1, action: 'today' })
    byId['calendar-view-week'].run()
    expect(useAppBusStore().calendarActionRequest).toMatchObject({ id: 2, action: 'view:week' })
    byId['calendar-next'].run()
    expect(useAppBusStore().calendarActionRequest.action).toBe('next')
    byId['calendar-previous'].run()
    expect(useAppBusStore().calendarActionRequest.action).toBe('previous')
  })

  it('Sync Calendars Now syncs every subscribed calendar and reports the outcome', async () => {
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (!options.method) {
        return {
          ok: true,
          json: async () => ({
            calendars: [
              { id: 'work', name: 'Work' },
              { id: 'hol', name: 'Holidays', subscriptionUrl: 'https://x/cal.ics' },
              { id: 'team', name: 'Team', subscriptionUrl: 'https://y/cal.ics' },
            ],
          }),
        }
      }
      const { id } = JSON.parse(options.body)
      if (id === 'team')
        return { ok: false, status: 502, json: async () => ({ error: 'feed offline' }) }
      return { ok: true, json: async () => ({ subscriptionSyncedAt: '2026-09-05T10:00:00Z' }) }
    })
    vi.stubGlobal('fetch', fetchMock)

    const { commands } = await setupCommands()
    await commands.value.find((c) => c.id === 'calendar-sync').run()

    const syncIds = fetchMock.mock.calls
      .filter(([, options]) => options?.method === 'POST')
      .map(([, options]) => JSON.parse(options.body).id)
    expect(syncIds.sort()).toEqual(['hol', 'team'])
    expect(useToastStore().toasts.map((t) => t.message)).toEqual([
      'Sync failed for Team: feed offline',
      'Calendars synced.',
    ])
  })

  it('offers document exports only while a document is open', async () => {
    const pinia = getActivePinia()
    const elsewhere = await setupCommands('documents')
    expect(elsewhere.commands.value.map((c) => c.id)).not.toContain('export-pdf')

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/documents/:id?', name: 'documents', component: { template: '<div />' } }],
    })
    await router.push('/documents/doc-1')
    await router.isReady()
    let commands
    mount(
      defineComponent({
        setup() {
          ;({ commands } = useCommands())
          return () => null
        },
      }),
      { global: { plugins: [pinia, router] } },
    )
    const documents = useDocumentsStore()
    commands.value.find((c) => c.id === 'export-pdf').run()
    expect(documents.viewActionRequest).toMatchObject({ action: 'export-pdf' })
    commands.value.find((c) => c.id === 'export-markdown').run()
    expect(documents.viewActionRequest).toMatchObject({ action: 'export-markdown' })
  })

  it('Add Divider is offered on a task list but not on Today', async () => {
    const pinia = getActivePinia()
    const today = await setupCommands('tasks')
    expect(today.commands.value.map((c) => c.id)).not.toContain('add-divider')

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/tasks', name: 'tasks', component: { template: '<div />' } }],
    })
    await router.push({ name: 'tasks', query: { project: 'inbox' } })
    await router.isReady()
    let commands
    mount(
      defineComponent({
        setup() {
          ;({ commands } = useCommands())
          return () => null
        },
      }),
      { global: { plugins: [pinia, router] } },
    )
    commands.value.find((c) => c.id === 'add-divider').run()
    expect(useTaskItemsStore().viewActionRequest).toMatchObject({ action: 'add-divider' })
  })

  it('opens the keyboard shortcuts help from anywhere', async () => {
    const { commands } = await setupCommands('calendar')
    const command = commands.value.find((c) => c.id === 'keyboard-shortcuts')
    expect(command.keyHint).toBe('?')

    command.run()
    expect(store.isShortcutsHelpOpen).toBe(true)
  })

  it('offers a theme switch to the opposite of the resolved theme', async () => {
    localStorage.setItem('cookie-theme', 'light')
    const { commands } = await setupCommands()
    const ids = () => commands.value.map((c) => c.id)
    expect(ids()).toContain('theme-dark')
    expect(ids()).not.toContain('theme-light')

    commands.value.find((c) => c.id === 'theme-dark').run()
    expect(localStorage.getItem('cookie-theme')).toBe('dark')
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    localStorage.removeItem('cookie-theme')
  })

  it('updates the theme entry after the theme changes elsewhere', async () => {
    localStorage.setItem('cookie-theme', 'light')
    document.documentElement.setAttribute('data-theme', 'light')
    const { commands } = await setupCommands()
    const ids = () => commands.value.map((c) => c.id)
    expect(ids()).toContain('theme-dark')

    setTheme('dark')
    await vi.waitFor(() => expect(ids()).toContain('theme-light'))
    expect(ids()).not.toContain('theme-dark')
    localStorage.removeItem('cookie-theme')
  })

  it('computes the snooze date when the command runs, not when listed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(2026, 0, 5, 10, 0))
      const email = makeEmail()
      store.traditionalEmails = [email]
      store.openEmailId = email.id
      const { commands } = await setupCommands('traditional-inbox')
      const tomorrow = commands.value.find((c) => c.id === 'snooze-tomorrow')

      vi.setSystemTime(new Date(2026, 0, 7, 10, 0))
      await tomorrow.run()
      expect(useAppBusStore().readerActionRequest.payload.date.getDate()).toBe(8)
    } finally {
      vi.useRealTimers()
    }
  })

  it('always offers a Compose command that opens the composer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ contacts: [] }) }),
    )
    const { commands } = await setupCommands()

    const compose = commands.value.find((c) => c.id === 'compose')
    expect(compose).toBeTruthy()
    expect(compose.title).toBe('Compose')

    compose.run()
    expect(store.isComposerActive).toBe(true)
    await vi.waitFor(() => expect(store.contactsLoaded).toBe(true))
  })

  it('shows email commands when an email is open, with state-aware titles', async () => {
    const email = makeEmail({ starred: true, unread: false })
    store.traditionalEmails = [email]
    store.openEmailId = email.id

    const { commands } = await setupCommands()
    const byId = Object.fromEntries(commands.value.map((c) => [c.id, c]))

    expect(byId['mark-done'].keyHint).toBe('D')
    expect(byId['star'].title).toBe('Unstar')
    expect(byId['toggle-read'].title).toBe('Mark Unread')
    expect(byId['move']).toBeUndefined()
    expect(byId['reply']).toBeTruthy()
    expect(byId['reply-all']).toBeTruthy()
    expect(byId['forward']).toBeTruthy()
  })

  it('reply, forward and snooze hand the open email to the reading panel', async () => {
    const email = makeEmail()
    store.traditionalEmails = [email]
    store.openEmailId = email.id

    const { commands, push } = await setupCommands('traditional-inbox')
    const byId = Object.fromEntries(commands.value.map((c) => [c.id, c]))

    await byId['reply-all'].run()
    expect(push).not.toHaveBeenCalled()
    expect(useAppBusStore().readerActionRequest).toMatchObject({ id: 1, action: 'reply-all' })

    await byId['forward'].run()
    expect(useAppBusStore().readerActionRequest).toMatchObject({ id: 2, action: 'forward' })

    const snoozes = commands.value.filter((c) => c.id.startsWith('snooze-'))
    expect(snoozes.map((c) => c.title)).toContain('Snooze until tomorrow')
    await snoozes[0].run()
    expect(useAppBusStore().readerActionRequest.action).toBe('snooze')
    expect(useAppBusStore().readerActionRequest.payload.date).toBeInstanceOf(Date)
  })

  it('reply from another route returns to the inbox before raising the request', async () => {
    const email = makeEmail()
    store.traditionalEmails = [email]
    store.openEmailId = email.id

    const { commands, push } = await setupCommands('calendar')
    await commands.value.find((c) => c.id === 'reply').run()
    expect(push).toHaveBeenCalledWith('/inbox')
    expect(useAppBusStore().readerActionRequest).toMatchObject({ action: 'reply' })
  })

  it('reply over the search results stays there: the reader is open on that page', async () => {
    const email = makeEmail()
    store.linkedEmail = email
    store.openEmailId = email.id

    const { commands, push } = await setupCommands('search')
    await commands.value.find((c) => c.id === 'reply').run()
    expect(push).not.toHaveBeenCalled()
    expect(useAppBusStore().readerActionRequest).toMatchObject({ action: 'reply' })
  })

  it('offers one label toggle per palette label while an email is open', async () => {
    const home = { id: 'l1', name: 'Home', color: '#f00', kind: 'user' }
    store.labels = [home, { id: 'l2', name: 'Work', color: '#0f0', kind: 'user' }]
    const email = makeEmail({ labels: [home] })
    store.traditionalEmails = [email]
    store.openEmailId = email.id
    const toggle = vi.spyOn(store, 'toggleMessageLabel').mockResolvedValue()

    const { commands } = await setupCommands()
    const labelCmds = commands.value.filter((c) => c.id.startsWith('label-'))
    expect(labelCmds.map((c) => c.title)).toEqual(['Remove label Home', 'Label as Work'])

    labelCmds[1].run()
    expect(toggle).toHaveBeenCalledWith(email, store.labels[1])
  })

  it('switches inbox tabs, returning to the plain inbox when filtered', async () => {
    store.categories = [{ id: 'c1', name: 'Home', color: '#f00' }]

    const { commands, push } = await setupCommands('calendar')
    const tabs = commands.value.filter((c) => c.id.startsWith('tab-'))
    expect(tabs.map((c) => c.title)).toEqual([
      'Switch to Important tab',
      'Switch to Home tab',
      'Switch to Other tab',
    ])

    tabs[1].run()
    expect(store.inboxTab).toBe('category:c1')
    expect(push).toHaveBeenCalledWith('/inbox')
  })

  it('offers only the Important tab command while paused', async () => {
    store.userId = 'paused-commands'
    store.categories = [{ id: 'c1', name: 'Home' }]
    const { commands } = await setupCommands()
    pauseInbox(store.userId)
    const tabs = () => commands.value.filter((c) => c.id.startsWith('tab-')).map((c) => c.title)
    expect(tabs()).toEqual(['Switch to Important tab'])
    store.inboxTab = 'category:c1'
    commands.value.find((c) => c.title === 'Switch to Important tab').run()
    resumeInbox(store.userId)
    expect(store.inboxTab).toBe('category:c1')
    expect(tabs()).toHaveLength(3)
  })

  it('offers one Important command when a category has the same name', async () => {
    store.categories = [
      { id: 'c-important', name: ' important ', color: '#f00' },
      { id: 'c-home', name: 'Home', color: '#0f0' },
    ]
    const { commands } = await setupCommands()
    const tabs = commands.value.filter((c) => c.id.startsWith('tab-'))
    expect(tabs.map((c) => c.title)).toEqual([
      'Switch to Important tab',
      'Switch to Home tab',
      'Switch to Other tab',
    ])
    tabs[0].run()
    expect(store.inboxTab).toBe('priority')
  })

  it('opens each settings section directly', async () => {
    const { commands, push } = await setupCommands()
    const sections = commands.value.filter((c) => c.id.startsWith('settings-'))
    expect(sections.map((c) => c.title)).toContain('Settings: Appearance')
    expect(sections).toHaveLength(21)
    expect(sections.map((c) => c.title)).toContain('Settings: Subscriptions')
    expect(sections.map((c) => c.title)).toContain('Settings: RSS feeds')
    expect(sections.map((c) => c.title)).not.toContain('Settings: MCP clients')
    sections.find((c) => c.id === 'settings-appearance').run()
    expect(push).toHaveBeenLastCalledWith({ name: 'settings', params: { section: 'appearance' } })
    expect(sections.map((c) => c.title)).toContain('Settings: Categories')
    expect(sections.map((c) => c.title)).toContain('Settings: Task Labels')
    expect(sections.map((c) => c.title)).toContain('Settings: Todoist')
    expect(sections.map((c) => c.title)).toContain('Settings: AI Today')
    expect(sections.map((c) => c.title)).toContain('Settings: Out of office')
    expect(sections.map((c) => c.title)).toContain('Settings: Senders and screening')

    sections.find((c) => c.id === 'settings-rules').run()
    expect(push).toHaveBeenCalledWith({ name: 'settings', params: { section: 'rules' } })
    sections.find((c) => c.id === 'settings-out-of-office').run()
    expect(push).toHaveBeenLastCalledWith({
      name: 'settings',
      params: { section: 'out-of-office' },
    })
    sections.find((c) => c.id === 'settings-senders').run()
    expect(push).toHaveBeenLastCalledWith({ name: 'settings', params: { section: 'senders' } })
  })

  it('creates one navigation command per label', async () => {
    // allLabels reads the full label palette (store.labels), not email labels.
    store.labels = [
      { id: 'l1', name: 'Home', color: '#f00', kind: 'user' },
      { id: 'l2', name: 'Work', color: '#0f0', kind: 'user' },
    ]

    const { commands, push } = await setupCommands()
    const labelCmds = commands.value.filter((c) => c.id.startsWith('go-label-'))
    expect(labelCmds.map((c) => c.title)).toEqual(['Go to label Home', 'Go to label Work'])

    labelCmds[0].run()
    expect(push).toHaveBeenCalledWith({
      path: '/inbox',
      query: { filter: 'label', label: 'Home' },
    })
  })

  it('navigation commands push the filter routes', async () => {
    const { commands, push } = await setupCommands()
    const byId = Object.fromEntries(commands.value.map((c) => [c.id, c]))

    byId['go-blocked'].run()
    expect(push).toHaveBeenCalledWith('/mail/inbox?filter=blocked')
    byId['go-screening'].run()
    expect(push).toHaveBeenCalledWith('/mail/inbox?filter=screening')
    byId['go-habits'].run()
    expect(push).toHaveBeenCalledWith('/plan/tasks/habits')
    byId['go-briefing'].run()
    expect(push).toHaveBeenCalledWith('/today/briefing')
    byId['go-starred'].run()
    expect(push).toHaveBeenCalledWith({ path: '/inbox', query: { filter: 'starred' } })

    byId['go-done'].run()
    expect(push).toHaveBeenCalledWith({ path: '/inbox', query: { filter: 'done' } })

    byId['go-scheduled'].run()
    expect(push).toHaveBeenCalledWith({ path: '/scheduled' })

    byId['go-spam'].run()
    expect(push).toHaveBeenCalledWith({ path: '/inbox', query: { filter: 'spam' } })

    byId['go-calendar'].run()
    expect(push).toHaveBeenCalledWith({ name: 'calendar' })

    byId['go-documents'].run()
    expect(push).toHaveBeenCalledWith({ name: 'documents' })

    byId['go-ai-today'].run()
    expect(push).toHaveBeenCalledWith({ name: 'ai-inbox' })

    byId['go-commitments'].run()
    expect(push).toHaveBeenCalledWith({ name: 'commitments' })

    expect(byId['go-timeline'].title).toBe('Go to Timeline')
    byId['go-timeline'].run()
    expect(push).toHaveBeenCalledWith({ name: 'timeline' })

    byId['go-tasks'].run()
    expect(push).toHaveBeenCalledWith({ name: 'tasks' })

    byId['go-automations'].run()
    expect(push).toHaveBeenCalledWith({ name: 'automations' })

    byId['go-recycle-bin'].run()
    expect(push).toHaveBeenCalledWith({ name: 'recycle-bin' })

    byId['go-drafts'].run()
    expect(push).toHaveBeenCalledWith({ name: 'drafts' })

    byId['open-settings'].run()
    expect(push).toHaveBeenCalledWith({ name: 'settings', params: { section: 'account' } })
  })

  it('mark-done archives the open email', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
    const email = makeEmail()
    store.traditionalEmails = [email]
    store.openEmailId = email.id

    const { commands } = await setupCommands()
    commands.value.find((c) => c.id === 'mark-done').run()

    expect(store.traditionalEmails).toHaveLength(0)
    expect(store.openEmailId).toBe(null)
    expect(useToastStore().toasts.some((t) => t.message === 'Marked done.')).toBe(true)
  })

  describe('filterCommands', () => {
    it('ranks substring matches above subsequence matches and drops non-matches', async () => {
      const { filterCommands } = await setupCommands()
      const list = [
        { title: 'Go to Starred' },
        { title: 'Star' },
        { title: 'Mark Done' },
        { title: 'Snooze' },
      ]

      const results = filterCommands(list, 'star').map((c) => c.title)
      // "Star" (substring at 0) beats "Go to Starred" (substring at 6).
      expect(results).toEqual(['Star', 'Go to Starred'])

      // Subsequence: "mdn" matches "Mark Done" in order.
      expect(filterCommands(list, 'mdn').map((c) => c.title)).toEqual(['Mark Done'])
    })

    it('returns the full list for an empty query', async () => {
      const { filterCommands } = await setupCommands()
      const list = [{ title: 'A' }, { title: 'B' }]
      expect(filterCommands(list, '  ')).toEqual(list)
    })
  })
})
