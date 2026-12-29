import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SearchResultsView from '../SearchResultsView.vue'
import EmailRow from '../../components/EmailRow.vue'
import { useSearchStore } from '../../stores/search'
import { useInboxStore } from '../../stores/inbox'
import { useSavedViewsStore } from '../../stores/savedViews'
import { useToastStore } from '../../stores/toasts'
import { savedViewRoute } from '../../features/mail/savedViews'
import { keepMessage } from '../../features/mail/emailExpiry'

let store
let savedViews
let wrapper
let router
const button = (name) => wrapper.findAll('button').find((entry) => entry.text() === name)
beforeEach(() => {
  setActivePinia(createPinia())
  store = useSearchStore()
  savedViews = useSavedViewsStore()
  savedViews.ownerSub = 'account'
  savedViews.loaded = true
  vi.spyOn(store, 'search').mockResolvedValue()
  vi.spyOn(store, 'clear')
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/search', name: 'search', component: { template: '<div />' } },
      { path: '/:pathMatch(.*)*', component: { template: '<div />' } },
    ],
  })
})
afterEach(() => {
  wrapper?.unmount()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
// The reader is the inbox view's reading panel, loaded on demand; a stand-in
// keeps that view (and its chunk) out of these tests.
const MailReader = { props: { readerOnly: Boolean }, template: '<div class="mail-reader-stub" />' }
async function render(query = { q: 'work' }) {
  await router.push({ name: 'search', query })
  wrapper = mount(SearchResultsView, {
    global: { plugins: [router], stubs: { EmailRow: true, MailReader } },
  })
}
const mailRow = (id, extra = {}) => ({
  type: 'email',
  id,
  subject: `Subject ${id}`,
  from_address: 'sender@example.com',
  sent_at: '2026-10-21T12:00:00Z',
  is_unread: true,
  ...extra,
})

describe('search results page', () => {
  it('uses route query, scope and page for searches and clears on unmount', async () => {
    await render({ q: [' work ', 'ignored'], scope: 'invalid', page: '2' })
    expect(store.search).toHaveBeenCalledWith('work', {
      scope: 'all',
      mode: undefined,
      limit: 20,
      offset: 40,
      verifiedPagination: false,
    })
    await button('Mail').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.scope).toBe('mail')
    expect(router.currentRoute.value.query.page).toBeUndefined()
    wrapper.unmount()
    wrapper = null
    expect(store.clear).toHaveBeenCalled()
  })

  it.each([
    [null, 'Uploaded file', '/documents/file/paper?page=2'],
    ['msg', 'Email attachment', '/inbox?open=msg&linked=1'],
  ])('opens a file result in its original context (%s)', async (messageId, origin, destination) => {
    store.results = [
      {
        type: 'file',
        id: 'paper',
        title: 'Invoice.pdf',
        messageId,
        page: 2,
        snippet: '<b>Orchard</b> delivery',
      },
    ]
    await render({ q: 'orchard' })
    await button('Files').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.scope).toBe('files')
    const row = wrapper.get('.search-result-file')
    expect(row.text()).toContain(origin + ' · Page 2')
    expect(row.text()).toContain('<b>Orchard</b> delivery')
    expect(row.find('b').exists()).toBe(false)
    await row.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe(destination)
  })

  it('narrows to Events and opens the exact occurrence from the search results', async () => {
    store.results = [
      {
        type: 'event',
        id: 'a:2026-02-03',
        title: 'Dentist',
        location: 'Bath',
        date: '2026-02-03',
        start: '09:30',
        allDay: false,
      },
    ]
    await render({ q: 'dentist', page: '2' })
    await button('Events').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ q: 'dentist', scope: 'events' })
    const row = wrapper.get('.search-result-event')
    expect(row.text()).toContain('3 Feb 2026 · 09:30')
    expect(row.text()).toContain('Bath')
    await row.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/calendar')
    expect(router.currentRoute.value.query).toEqual({ date: '2026-02-03', event: 'a:2026-02-03' })
  })

  it('clears missing queries and avoids searching without an account', async () => {
    await render({})
    expect(wrapper.text()).toContain('Type a search above')
    expect(store.search).not.toHaveBeenCalled()
    savedViews.ownerSub = null
    await router.replace({ name: 'search', query: { q: 'work' } })
    await flushPromises()
    expect(store.search).not.toHaveBeenCalled()
    expect(store.clear).toHaveBeenCalled()
  })

  it.each([
    ['unavailable', 'Search is temporarily unavailable.'],
    ['invalid', 'Enter a longer search term.'],
    ['failed', 'Search failed. Please try again.'],
  ])('shows %s errors', async (error, message) => {
    store.error = error
    await render()
    expect(wrapper.text()).toContain(message)
  })

  it('shows loading, empty results, and the verified scan limit warning', async () => {
    store.loading = true
    await render()
    expect(wrapper.find('.spinner').exists()).toBe(true)
    store.loading = false
    await nextTick()
    expect(wrapper.text()).toContain('No results for')
    store.scanLimitReached = true
    await nextTick()
    expect(wrapper.text()).toContain('No live messages found within the verified scan limit.')
    expect(wrapper.get('[role=alert]').text()).toContain('not a confirmed end of results')
  })

  it('opens the assistant and pre-fills a saved view from an ad-hoc mail search', async () => {
    const ask = vi.spyOn(useInboxStore(), 'askAssistant').mockImplementation(() => {})
    await render({ q: 'invoice in:sent', scope: 'mail' })
    await wrapper.get('.search-results-ask').trigger('click')
    expect(ask).toHaveBeenCalledWith('invoice in:sent')
    await button('Save as view').trigger('click')
    expect(savedViews.editor).toMatchObject({ mode: 'create', query: 'invoice', folder: 'sent' })
  })

  it('moves through regular search pages', async () => {
    store.results = [{ type: 'task', id: 'task-1', content: 'Work' }]
    store.estimatedTotalHits = 30
    await render()
    expect(button('Previous').element.disabled).toBe(true)
    await button('Next').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.page).toBe('1')
    expect(store.search).toHaveBeenLastCalledWith('work', expect.objectContaining({ offset: 20 }))
    await button('Previous').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.page).toBeUndefined()
  })

  it('uses verified cursors for saved views and opens their editor', async () => {
    const view = { id: 'view-1', name: 'Work', query: 'work', folder: 'inbox' }
    savedViews.views = [view]
    store.results = [{ type: 'task', id: 'task-1', content: 'Work' }]
    store.verifiedPagination = true
    store.nextOffset = 30
    await render(savedViewRoute(view).query)
    expect(wrapper.get('h1').text()).toBe('Work')
    expect(store.search).toHaveBeenCalledWith(
      'work in:inbox',
      expect.objectContaining({ verifiedPagination: true, offset: 0 }),
    )
    await button('Edit view').trigger('click')
    expect(savedViews.editor).toMatchObject({ mode: 'edit', id: view.id })
    await button('Next').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.cursor).toBe('30')
    await button('Previous').trigger('click')
    await flushPromises()
    expect(store.search).toHaveBeenLastCalledWith(
      'work in:inbox',
      expect.objectContaining({ offset: 0 }),
    )
  })

  it('opens a mail result in the reader and keeps the results behind it', async () => {
    store.results = [mailRow('mail-1'), mailRow('mail-2')]
    const inbox = useInboxStore()
    const open = vi.spyOn(inbox, 'openReader').mockImplementation((email) => {
      inbox.openEmailId = email.id
    })
    await render()
    expect(wrapper.find('.mail-reader-stub').exists()).toBe(false)

    const rows = wrapper.findAllComponents(EmailRow)
    rows[0].vm.$emit('open')
    await flushPromises()

    // The email is linked rather than spliced into the inbox list.
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ id: 'mail-1' }), { linked: true })
    expect(inbox.traditionalEmails).toEqual([])
    expect(router.currentRoute.value.name).toBe('search')
    expect(router.currentRoute.value.query).toEqual({ q: 'work' })
    expect(wrapper.findAllComponents(EmailRow)).toHaveLength(2)
    expect(wrapper.findComponent(MailReader).props('readerOnly')).toBe(true)
    expect(rows[0].props('open')).toBe(true)
    expect(rows[1].props('open')).toBe(false)
  })

  it('shows what the reader changes on the row behind it', async () => {
    store.results = [mailRow('mail-1')]
    const inbox = useInboxStore()
    vi.spyOn(inbox, 'updateMessage').mockResolvedValue({})
    vi.spyOn(inbox, 'fetchMessageBody').mockResolvedValue(null)
    await render()
    const row = wrapper.findComponent(EmailRow)
    expect(row.props('email').unread).toBe(true)

    row.vm.$emit('open')
    await flushPromises()
    expect(row.props('email').unread).toBe(false)

    inbox.toggleStar(inbox.openEmail)
    await nextTick()
    expect(wrapper.findComponent(EmailRow).props('email').starred).toBe(true)
  })

  // The search Worker sends Email Expiry's date for the row's marker, and
  // Keep in the reader clears it there.
  it('gives the row its delete date until the email is kept', async () => {
    const expiresAt = '2026-10-24T12:00:00Z'
    store.results = [mailRow('mail-1', { expires_at: expiresAt })]
    const inbox = useInboxStore()
    vi.spyOn(inbox, 'updateMessage').mockResolvedValue({})
    vi.spyOn(inbox, 'fetchMessageBody').mockResolvedValue(null)
    vi.spyOn(inbox, 'authHeaders').mockResolvedValue({})
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ message: {} })),
    )
    await render()
    const row = wrapper.findComponent(EmailRow)
    expect(row.props('email').expiresAt).toBe(expiresAt)

    row.vm.$emit('open')
    await flushPromises()
    await keepMessage(inbox, 'mail-1')
    await nextTick()
    expect(wrapper.findComponent(EmailRow).props('email').expiresAt).toBeNull()
  })

  it('starts without a reader left open elsewhere and closes its own on leaving', async () => {
    const inbox = useInboxStore()
    inbox.openEmailId = 'left-open-in-the-inbox'
    store.results = [mailRow('mail-1')]
    await render()
    expect(inbox.openEmailId).toBeNull()
    expect(wrapper.find('.mail-reader-stub').exists()).toBe(false)

    vi.spyOn(inbox, 'openReader').mockImplementation((email) => {
      inbox.openEmailId = email.id
    })
    wrapper.findComponent(EmailRow).vm.$emit('open')
    await flushPromises()
    expect(inbox.openEmailId).toBe('mail-1')
    wrapper.unmount()
    wrapper = null
    expect(inbox.openEmailId).toBeNull()
  })

  it.each([null, 'project-1'])('opens a task in its project: %s', async (projectId) => {
    store.results = [
      {
        type: 'task',
        id: 'task-1',
        content: 'Plan',
        description: 'Details',
        dueDate: '2026-10-21',
        projectId,
      },
    ]
    await render()
    expect(wrapper.text()).toContain('Due 21 Oct')
    await wrapper.get('.search-result-task').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({
      project: projectId ?? 'inbox',
      task: 'task-1',
    })
  })

  it('renders document metadata safely and opens the selected document', async () => {
    store.results = [
      {
        type: 'document',
        id: 'doc-1',
        title: 'Notes',
        starred: true,
        tags: ['work'],
        updated_at: Date.parse('2026-10-21T12:00:00Z'),
      },
      { type: 'document', id: 'doc-2', title: '', tags: [], updated_at: 'invalid' },
    ]
    await render()
    expect(wrapper.text()).toContain('#work')
    expect(wrapper.find('.search-result-doc-star').exists()).toBe(true)
    expect(wrapper.text()).toContain('21 Oct')
    await wrapper.get('.search-result-doc').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/documents/doc-1')
  })

  it('pins and unpins a search for any scope with one click and Undo', async () => {
    const pinned = { id: 'pin-1', name: 'dentist', query: 'dentist', scope: 'events' }
    const create = vi.spyOn(savedViews, 'createView').mockImplementation(async () => {
      savedViews.views = [pinned]
      return pinned
    })
    const remove = vi.spyOn(savedViews, 'deleteView').mockImplementation(async () => {
      savedViews.views = []
      return { view: pinned, index: 0 }
    })
    const restore = vi.spyOn(savedViews, 'restoreView').mockImplementation(async (view) => {
      savedViews.views = [view]
      return true
    })
    const notify = vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})

    await render({ q: 'dentist', scope: 'events' })
    const pinButton = () => wrapper.get('.search-pin-btn')
    expect(pinButton().text()).toContain('Pin search')
    expect(pinButton().attributes('aria-pressed')).toBe('false')

    await pinButton().trigger('click')
    await flushPromises()
    expect(create).toHaveBeenCalledWith({
      name: 'dentist',
      query: 'dentist',
      scope: 'events',
    })
    expect(router.currentRoute.value.query).toEqual({
      q: 'dentist',
      scope: 'events',
      view: 'pin-1',
    })
    expect(wrapper.get('h1').text()).toBe('dentist')
    expect(wrapper.text()).toContain('Pinned search · Events')
    expect(pinButton().text()).toContain('Pinned')
    expect(pinButton().attributes('aria-pressed')).toBe('true')
    // Non-mail pinned searches do not turn on verified mail pagination.
    expect(store.search).toHaveBeenLastCalledWith(
      'dentist',
      expect.objectContaining({ scope: 'events', verifiedPagination: false }),
    )
    expect(notify).toHaveBeenCalledWith('Pinned "dentist" to saved views.', 'info')

    await pinButton().trigger('click')
    await flushPromises()
    expect(remove).toHaveBeenCalledWith('pin-1')
    expect(router.currentRoute.value.query.view).toBeUndefined()
    expect(pinButton().text()).toContain('Pin search')
    const undoCall = notify.mock.calls.find(([msg]) => msg.includes('Unpinned'))
    expect(undoCall[0]).toBe('Unpinned "dentist" from saved views.')
    await undoCall[2].run()
    expect(restore).toHaveBeenCalledWith(pinned, 0)
    expect(pinButton().text()).toContain('Pinned')
  })

  it('pins a mail search with its folder extracted and reports errors via toast', async () => {
    const pinnedMail = { id: 'pin-mail', name: 'invoice', query: 'invoice', folder: 'sent' }
    const create = vi.spyOn(savedViews, 'createView').mockResolvedValueOnce(pinnedMail)
    const notify = vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})

    await render({ q: 'invoice in:sent', scope: 'mail' })
    await wrapper.get('.search-pin-btn').trigger('click')
    await flushPromises()
    expect(create).toHaveBeenCalledWith({
      name: 'invoice',
      query: 'invoice',
      folder: 'sent',
    })

    create.mockResolvedValueOnce(null)
    savedViews.error = 'Save at most 30 views.'
    await router.replace({ name: 'search', query: { q: 'receipt', scope: 'all' } })
    await flushPromises()
    await wrapper.get('.search-pin-btn').trigger('click')
    await flushPromises()
    expect(notify).toHaveBeenCalledWith('Save at most 30 views.', 'error')
  })
})
