// The inbox list: day groups, folders and labels, category tabs, search
// results, opening an email from a link, and the list's keyboard.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'

import { useInboxStore } from '../../stores/inbox'
import { useAppBusStore } from '../../stores/appBus'
import { useToastStore } from '../../stores/toasts'
import { useBucketsStore } from '../../stores/buckets'
import { useContactInsightsStore } from '../../stores/contactInsights'
import { scheduleChoices } from '../../utils/schedule'
import {
  router,
  HOUR,
  DAY,
  openMoreMenu,
  mountView,
  makeEmail,
  setupInboxViewTests,
  bulkBar,
} from './inboxViewHarness'

// Bound with each test's inbox store: a late action from an earlier test can
// switch the active Pinia, so these are not looked up again mid-test.
let appBus
let toastStore

setupInboxViewTests()

describe('TraditionalInboxView day accordion', () => {
  let store

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    store.traditionalEmails = [
      makeEmail('today-1', Date.now() - HOUR),
      makeEmail('yesterday-1', Date.now() - DAY),
      makeEmail('earlier-1', Date.now() - 10 * DAY),
    ]
  })

  function groupHeader(wrapper, label) {
    return wrapper.findAll('.ni-group-header').find((header) => header.text().includes(label))
  }

  it('shows only Today expanded by default', () => {
    const wrapper = mountView()

    const headers = wrapper.findAll('.ni-group-header').map((h) => h.text())
    expect(headers).toHaveLength(3)
    expect(headers[0]).toContain('Today')
    expect(headers[1]).toContain('Yesterday')
    expect(headers[2]).toContain('Earlier')

    const rows = wrapper.findAll('.ni-row')
    expect(rows).toHaveLength(1)
    expect(rows[0].text()).toContain('Subject today-1')

    expect(groupHeader(wrapper, 'Today').attributes('aria-expanded')).toBe('true')
    expect(groupHeader(wrapper, 'Yesterday').attributes('aria-expanded')).toBe('false')
  })

  it.each([
    ['Yesterday', 1],
    ['Last seven days', 3],
    ['Earlier', 10],
  ])('opens %s when it is the first available group', (label, daysAgo) => {
    store.traditionalEmails = [makeEmail('first', Date.now() - daysAgo * DAY)]
    const wrapper = mountView()

    expect(groupHeader(wrapper, label).attributes('aria-expanded')).toBe('true')
    expect(wrapper.findAll('.ni-row')).toHaveLength(1)
    wrapper.unmount()
  })

  it('opens the first group when emails arrive after mounting and respects manual collapse', async () => {
    store.traditionalEmails = []
    const wrapper = mountView()
    store.traditionalEmails = [
      makeEmail('yesterday', Date.now() - DAY),
      makeEmail('earlier', Date.now() - 10 * DAY),
    ]
    await nextTick()

    expect(groupHeader(wrapper, 'Yesterday').attributes('aria-expanded')).toBe('true')
    expect(groupHeader(wrapper, 'Earlier').attributes('aria-expanded')).toBe('false')
    expect(wrapper.findAll('.ni-row')).toHaveLength(1)
    await groupHeader(wrapper, 'Yesterday').trigger('click')
    store.traditionalEmails = [...store.traditionalEmails]
    await nextTick()
    expect(groupHeader(wrapper, 'Yesterday').attributes('aria-expanded')).toBe('false')
    expect(wrapper.findAll('.ni-row')).toHaveLength(0)
    await groupHeader(wrapper, 'Yesterday').trigger('click')
    expect(wrapper.findAll('.ni-row')).toHaveLength(1)
    wrapper.unmount()
  })

  it('shows auto_awesome before the subject only when an email has an AI summary', async () => {
    store.traditionalEmails[0].hasAiSummary = true
    const plainEmail = makeEmail('today-plain', Date.now() - 2 * HOUR)
    plainEmail.labels = [{ name: 'AI Generated', color: '#7c3aed' }]
    store.traditionalEmails.splice(1, 0, plainEmail)
    const wrapper = mountView()

    const generatedRow = wrapper
      .findAll('.ni-row')
      .find((row) => row.text().includes('Subject today-1'))
    const rowSubject = generatedRow.find('.ni-subject')
    expect(rowSubject.find('.ni-ai-generated-icon').text()).toBe('auto_awesome')
    expect(rowSubject.text()).toContain('auto_awesomeSubject today-1')

    const plainRow = wrapper
      .findAll('.ni-row')
      .find((row) => row.text().includes('Subject today-plain'))
    expect(plainRow.find('.ni-ai-generated-icon').exists()).toBe(false)

    await generatedRow.trigger('click')

    const readerSubject = wrapper.find('.ni-reader-subject')
    expect(readerSubject.find('.ni-ai-generated-icon').text()).toBe('auto_awesome')
    expect(readerSubject.text()).toContain('auto_awesomeSubject today-1')
  })

  it('shows due scheduled emails in an expanded Due today group above Today', () => {
    const due = makeEmail('due-1', Date.now() - 5 * DAY)
    due.scheduledFor = new Date(Date.now() - HOUR).toISOString()
    store.traditionalEmails.unshift(due)
    // Due mail lands in the Important tab, so give it a Today row to sit above.
    store.traditionalEmails[1].isPriority = true

    const wrapper = mountView()
    const headers = wrapper.findAll('.ni-group-header').map((header) => header.text())

    expect(headers[0]).toContain('Due today')
    expect(headers[1]).toContain('Today')
    expect(groupHeader(wrapper, 'Due today').attributes('aria-expanded')).toBe('true')
    expect(wrapper.findAll('.ni-row')[0].text()).toContain('Subject due-1')
  })

  it('shows due sent follow-ups in Due today with a visible reminder badge', () => {
    const followUp = makeEmail('follow-up-1', Date.now() - 5 * DAY)
    followUp.isSent = true
    followUp.unread = false
    followUp.followUpAt = new Date(Date.now() - HOUR).toISOString()
    store.traditionalEmails.unshift(followUp)

    const wrapper = mountView()

    expect(groupHeader(wrapper, 'Due today').attributes('aria-expanded')).toBe('true')
    const row = wrapper
      .findAll('.ni-row')
      .find((item) => item.text().includes('Subject follow-up-1'))
    expect(row.get('.ni-follow-up-status').text()).toContain('Follow up')
  })

  it('does not render Due today when no scheduled emails are due', () => {
    const wrapper = mountView()

    expect(groupHeader(wrapper, 'Due today')).toBeUndefined()
  })

  it('expands a closed group on header click', async () => {
    const wrapper = mountView()

    await groupHeader(wrapper, 'Yesterday').trigger('click')

    const rows = wrapper.findAll('.ni-row').map((r) => r.text())
    expect(rows).toHaveLength(2)
    expect(rows.some((text) => text.includes('Subject yesterday-1'))).toBe(true)
  })

  it('collapses Today on header click', async () => {
    const wrapper = mountView()

    await groupHeader(wrapper, 'Today').trigger('click')

    expect(wrapper.findAll('.ni-row')).toHaveLength(0)
    expect(groupHeader(wrapper, 'Today').attributes('aria-expanded')).toBe('false')
  })

  it('shows the unread count in a group header', () => {
    const wrapper = mountView()

    expect(groupHeader(wrapper, 'Yesterday').find('.ni-group-count').text()).toBe('1')
  })

  it('counts only unread emails, not the group total', () => {
    store.traditionalEmails = [
      { ...makeEmail('y-unread', Date.now() - DAY), unread: true },
      { ...makeEmail('y-read', Date.now() - DAY), unread: false },
    ]
    const wrapper = mountView()

    expect(groupHeader(wrapper, 'Yesterday').find('.ni-group-count').text()).toBe('1')
  })

  it('hides the count badge when a group has no unread emails', () => {
    store.traditionalEmails = [{ ...makeEmail('y-read', Date.now() - DAY), unread: false }]
    const wrapper = mountView()

    expect(groupHeader(wrapper, 'Yesterday').find('.ni-group-count').exists()).toBe(false)
  })
})

describe('TraditionalInboxView group Mark Read tooltip', () => {
  let store

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    store.traditionalEmails = [
      { ...makeEmail('y-unread-1', Date.now() - DAY), unread: true },
      { ...makeEmail('y-unread-2', Date.now() - DAY - HOUR), unread: true },
      { ...makeEmail('y-read', Date.now() - DAY - 2 * HOUR), unread: false },
    ]
    store.unreadInboxCount = 2
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function header(wrapper, label) {
    return wrapper.findAll('.ni-group-header').find((h) => h.text().includes(label))
  }

  it('renders a Mark Read tooltip button inside the unread count badge', () => {
    const wrapper = mountView()

    const markRead = header(wrapper, 'Yesterday').find('.ni-group-mark-read')
    expect(markRead.exists()).toBe(true)
    expect(markRead.text()).toContain('Mark Read')
    expect(markRead.attributes('role')).toBe('button')
  })

  it('clicking Mark Read marks every unread email of that day as read', async () => {
    const wrapper = mountView()

    await header(wrapper, 'Yesterday').find('.ni-group-mark-read').trigger('click')

    expect(store.traditionalEmails.every((e) => !e.unread)).toBe(true)
    expect(store.unreadInboxCount).toBe(0)
    // The badge (and with it the tooltip) disappears once nothing is unread.
    await wrapper.vm.$nextTick()
    expect(header(wrapper, 'Yesterday').find('.ni-group-count').exists()).toBe(false)
  })

  it('clicking Mark Read does not toggle the group accordion', async () => {
    const wrapper = mountView()

    expect(header(wrapper, 'Yesterday').attributes('aria-expanded')).toBe('true')
    await header(wrapper, 'Yesterday').find('.ni-group-mark-read').trigger('click')
    expect(header(wrapper, 'Yesterday').attributes('aria-expanded')).toBe('true')
  })

  it('only touches emails of its own day group', async () => {
    store.traditionalEmails.push({ ...makeEmail('today-unread', Date.now() - HOUR), unread: true })
    store.unreadInboxCount = 3
    const wrapper = mountView()

    await header(wrapper, 'Yesterday').find('.ni-group-mark-read').trigger('click')

    expect(store.traditionalEmails.find((e) => e.id === 'today-unread').unread).toBe(true)
    expect(store.traditionalEmails.find((e) => e.id === 'y-unread-1').unread).toBe(false)
    expect(store.unreadInboxCount).toBe(1)
  })
})

describe('TraditionalInboxView filtered views', () => {
  let store

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 6, 14, 12))
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    const starred = makeEmail('starred-1', Date.now() - HOUR)
    starred.starred = true
    const labeled = makeEmail('labeled-1', Date.now() - HOUR)
    labeled.labels = [{ name: 'Home', color: '#ff0000' }]
    store.traditionalEmails = [makeEmail('plain-1', Date.now() - HOUR), starred, labeled]
    store.starredEmails = [starred]
    store.labelEmails = [labeled]
    vi.spyOn(store, 'loadStarredEmails').mockResolvedValue()
    vi.spyOn(store, 'loadLabelEmails').mockResolvedValue()
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('filter=starred shows only starred emails with a Starred header', async () => {
    await router.replace({ path: '/inbox', query: { filter: 'starred' } })
    const wrapper = mountView()

    expect(wrapper.find('.ni-header h1').text()).toBe('Starred')
    const rows = wrapper.findAll('.ni-row')
    expect(rows).toHaveLength(1)
    expect(rows[0].text()).toContain('Subject starred-1')
  })

  it('hides starred emails from the inbox', () => {
    const wrapper = mountView()

    const rows = wrapper.findAll('.ni-row').map((row) => row.text())
    expect(rows).toHaveLength(2)
    expect(rows.some((text) => text.includes('Subject starred-1'))).toBe(false)
  })

  it('moves an email from the inbox to the Starred folder as soon as it is starred', async () => {
    store.isStarredLoaded = true
    let wrapper = mountView()

    await wrapper.find('.ni-row [title="Star"]').trigger('click')

    expect(wrapper.findAll('.ni-row').map((row) => row.text())).not.toContain(
      expect.stringContaining('Subject plain-1'),
    )
    expect(store.starredEmails.some((email) => email.id === 'plain-1')).toBe(true)

    wrapper.unmount()
    await router.replace({ path: '/inbox', query: { filter: 'starred' } })
    wrapper = mountView()

    expect(wrapper.findAll('.ni-row').map((row) => row.text())).toContainEqual(
      expect.stringContaining('Subject plain-1'),
    )
  })

  it('keeps starred matches visible in search results', () => {
    store.activeSearchQuery = 'starred'

    const wrapper = mountView()

    expect(wrapper.findAll('.ni-row').map((row) => row.text())).toContainEqual(
      expect.stringContaining('Subject starred-1'),
    )
  })

  it('closes the reader when its email is starred from outside the row', async () => {
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    store.toggleStar(store.openEmail)
    await wrapper.vm.$nextTick()

    expect(store.openEmailId).toBe(null)
    expect(wrapper.find('.ni-reader').exists()).toBe(false)
  })

  it.each([false, true])(
    'shows a spinner until the label fetch completes (has emails: %s)',
    async (hasEmails) => {
      store.loadLabelEmails.mockRestore()
      let completeFetch
      vi.spyOn(store, 'fetchEmailPage').mockImplementation(
        () =>
          new Promise((resolve) => {
            completeFetch = resolve
          }),
      )
      await router.replace({ path: '/inbox', query: { filter: 'label', label: 'Home' } })
      const wrapper = mountView()
      expect(wrapper.get('[role="status"][aria-label="Loading emails"] .spinner').exists()).toBe(
        true,
      )
      expect(wrapper.text()).not.toContain('No emails with this label.')
      completeFetch({
        emails: hasEmails
          ? [
              {
                id: 'label-loaded',
                subject: 'Loaded label email',
                from_address: 'sender@example.com',
                sent_at: new Date().toISOString(),
              },
            ]
          : [],
        nextCursor: null,
      })
      await flushPromises()
      expect(wrapper.find('[aria-label="Loading emails"]').exists()).toBe(false)
      expect(wrapper.text().includes('No emails with this label.')).toBe(!hasEmails)
      expect(wrapper.findAll('.ni-row')).toHaveLength(hasEmails ? 1 : 0)
      wrapper.unmount()
    },
  )

  it('filter=label shows only emails carrying that label', async () => {
    await router.replace({ path: '/inbox', query: { filter: 'label', label: 'Home' } })
    const wrapper = mountView()

    expect(wrapper.find('.ni-header h1').text()).toBe('Home')
    const rows = wrapper.findAll('.ni-row')
    expect(rows).toHaveLength(1)
    expect(rows[0].text()).toContain('Subject labeled-1')
  })

  it('loads more from the Starred and label folders', async () => {
    store.hasMoreStarred = true
    vi.spyOn(store, 'loadMoreStarredEmails').mockResolvedValue()
    await router.replace({ path: '/inbox', query: { filter: 'starred' } })
    let wrapper = mountView()
    await wrapper.find('.ni-load-more').trigger('click')
    expect(store.loadMoreStarredEmails).toHaveBeenCalledTimes(1)
    wrapper.unmount()

    store.hasMoreLabel = true
    vi.spyOn(store, 'loadMoreLabelEmails').mockResolvedValue()
    await router.replace({ path: '/inbox', query: { filter: 'label', label: 'Home' } })
    wrapper = mountView()
    await wrapper.find('.ni-load-more').trigger('click')
    expect(store.loadMoreLabelEmails).toHaveBeenCalledTimes(1)
  })

  it('filter=snoozed groups future emails by snooze target with both groups open', async () => {
    await router.replace({ path: '/inbox', query: { filter: 'snoozed' } })
    const choices = scheduleChoices()
    const tomorrow = choices.find(({ id }) => id === 'tomorrow')
    const nextWeek = choices.find(({ id }) => id === 'next-week')
    const tomorrowEmail = makeEmail('tomorrow-1', Date.now() - 10 * DAY)
    tomorrowEmail.scheduledFor = tomorrow.date.toISOString()
    const nextWeekEmail = makeEmail('next-week-1', Date.now() - HOUR)
    nextWeekEmail.scheduledFor = nextWeek.date.toISOString()
    store.snoozedEmails = [nextWeekEmail, tomorrowEmail]
    vi.spyOn(store, 'loadSnoozedEmails').mockResolvedValue()
    const wrapper = mountView()

    expect(wrapper.find('.ni-header h1').text()).toBe('Snoozed')
    expect(store.loadSnoozedEmails).toHaveBeenCalledTimes(1)
    const headers = wrapper.findAll('.ni-group-header')
    expect(headers.map((header) => header.text())).toEqual([
      expect.stringContaining('Tomorrow'),
      expect.stringContaining('Next Week'),
    ])
    expect(headers.every((header) => header.attributes('aria-expanded') === 'true')).toBe(true)
    expect(wrapper.findAll('.ni-row').map((row) => row.text())).toEqual([
      expect.stringContaining('Subject tomorrow-1'),
      expect.stringContaining('Subject next-week-1'),
    ])
  })

  it('filter=done loads the hidden Done mailbox and opens completed emails', async () => {
    await router.replace({ path: '/inbox', query: { filter: 'done' } })
    store.doneEmails = [makeEmail('done-1', Date.now() - HOUR)]
    vi.spyOn(store, 'loadDonePage').mockResolvedValue()
    const wrapper = mountView()

    expect(wrapper.find('.ni-header h1').text()).toBe('Done')
    expect(store.loadDonePage).toHaveBeenCalledWith(0)
    expect(wrapper.findAll('.ni-row')).toHaveLength(1)
    expect(wrapper.find('.ni-row').text()).toContain('Subject done-1')
    // Done groups by calendar day.
    expect(wrapper.find('.ni-group-header').text()).toContain('Today')
    expect(wrapper.find('.ni-row [title="Done"]').exists()).toBe(false)

    await wrapper.find('.ni-row').trigger('click')

    expect(wrapper.find('.ni-reader-subject').text()).toBe('Subject done-1')
    expect(wrapper.find('.ni-reader [title="Done"]').exists()).toBe(false)
    expect(wrapper.find('.ni-reader [title="Reschedule"]').exists()).toBe(false)
    // Pinning it to the bucket records the folder, so the bucket's row can
    // bring the Done list back before looking for the email.
    expect(useBucketsStore().candidate).toMatchObject({
      kind: 'email',
      id: 'done-1',
      meta: { folder: 'done', label: '' },
    })
  })

  it('shows opened status in sent rows and the reader', async () => {
    await router.replace({ path: '/inbox', query: { filter: 'sent' } })
    const sent = makeEmail('sent-opened', Date.now() - HOUR)
    sent.isSent = true
    sent.to = 'reader@example.com'
    sent.unread = false
    sent.readAt = '2026-07-14T10:30:00.000Z'
    store.sentEmails = [sent]
    vi.spyOn(store, 'loadSentEmails').mockResolvedValue()

    const wrapper = mountView()

    const rowStatus = wrapper.get('.ni-row .ni-read-status')
    expect(rowStatus.text()).toContain('Opened')
    expect(rowStatus.attributes('title')).toContain('Opened 14 Jul')

    await wrapper.get('.ni-row').trigger('click')
    expect(wrapper.get('.ni-reader .ni-read-status').text()).toContain('Opened 14 Jul')
  })

  it('sets and clears a follow-up reminder from the sent-message reader', async () => {
    await router.replace({ path: '/inbox', query: { filter: 'sent' } })
    const sent = makeEmail('sent-reminder', Date.now() - HOUR)
    sent.isSent = true
    sent.to = 'reader@example.com'
    sent.unread = false
    store.sentEmails = [sent]
    vi.spyOn(store, 'loadSentEmails').mockResolvedValue()
    const setFollowUp = vi
      .spyOn(store, 'setMessageFollowUp')
      .mockImplementation(async (email, followUpAt) => {
        email.followUpAt = followUpAt
        return { id: email.id, followUpAt }
      })

    const wrapper = mountView()
    await wrapper.get('.ni-row').trigger('click')
    await openMoreMenu(wrapper)
    await wrapper.get('.ni-reader-topbar [title="Remind me if no reply"]').trigger('click')
    const tomorrow = wrapper
      .findAll('.ni-reader-topbar .ni-schedule-menu [role="menuitem"]')
      .find((choice) => choice.text().includes('Tomorrow'))
    await tomorrow.trigger('click')

    expect(setFollowUp).toHaveBeenCalledWith(sent, expect.any(String))
    await openMoreMenu(wrapper)
    await wrapper.get('.ni-reader-topbar [title^="Follow-up reminder:"]').trigger('click')
    const clear = wrapper
      .findAll('.ni-reader-topbar .ni-schedule-menu [role="menuitem"]')
      .find((choice) => choice.text().includes('Clear reminder'))
    await clear.trigger('click')

    expect(setFollowUp).toHaveBeenLastCalledWith(sent, null)
  })

  it('an unknown filter falls back to the unstarred inbox', async () => {
    await router.replace({ path: '/inbox', query: { filter: 'bogus' } })
    const wrapper = mountView()

    expect(wrapper.find('.ni-header').exists()).toBe(false)
    expect(wrapper.findAll('.ni-row')).toHaveLength(2)
  })
})

describe('TraditionalInboxView AI summary marker across email lists', () => {
  let store

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    vi.spyOn(store, 'loadSentEmails').mockResolvedValue()
    vi.spyOn(store, 'loadSpamEmails').mockResolvedValue()
    vi.spyOn(store, 'loadSnoozedEmails').mockResolvedValue()
    vi.spyOn(store, 'loadStarredEmails').mockResolvedValue()
    vi.spyOn(store, 'loadLabelEmails').mockResolvedValue()
    vi.spyOn(store, 'loadDonePage').mockResolvedValue()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    ['Inbox', {}, 'traditionalEmails'],
    ['Starred', { filter: 'starred' }, 'starredEmails'],
    ['Label', { filter: 'label', label: 'Projects' }, 'labelEmails'],
    ['Sent', { filter: 'sent' }, 'sentEmails'],
    ['Spam', { filter: 'spam' }, 'spamEmails'],
    ['Snoozed', { filter: 'snoozed' }, 'snoozedEmails'],
    ['Done', { filter: 'done' }, 'doneEmails'],
    ['Search', {}, 'traditionalEmails'],
  ])('shows the AI icon in the %s list', async (_name, query, listName) => {
    await router.replace({ path: '/inbox', query })
    const email = makeEmail(`summary-${listName}`, Date.now() - HOUR)
    email.hasAiSummary = true
    if (query.filter === 'starred') email.starred = true
    if (query.filter === 'label') email.labels = [{ name: 'Projects', color: '#7c3aed' }]
    if (query.filter === 'snoozed') email.scheduledFor = new Date(Date.now() + DAY).toISOString()
    store[listName] = [email]
    if (_name === 'Search') store.activeSearchQuery = 'summary'

    const wrapper = mountView()

    expect(wrapper.find('.ni-row .ni-ai-generated-icon').text()).toBe('auto_awesome')
    wrapper.unmount()
  })
})

describe('TraditionalInboxView search results', () => {
  let store

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    // Relevance order (from the API) deliberately differs from date order:
    // the most relevant result is the oldest, the least relevant is newest.
    store.traditionalEmails = [
      makeEmail('rel-1', Date.now() - 10 * DAY),
      makeEmail('rel-2', Date.now() - HOUR),
    ]
    store.activeSearchQuery = 'invoice'
  })

  it('preserves the server relevance order instead of bucketing by date', () => {
    const wrapper = mountView()

    // A single flat group, not the Today/Yesterday/Earlier date buckets.
    const headers = wrapper.findAll('.ni-group-header')
    expect(headers).toHaveLength(1)
    expect(headers[0].text()).not.toContain('Today')
    expect(headers[0].text()).not.toContain('Earlier')

    const subjects = wrapper.findAll('.ni-row .ni-subject').map((s) => s.text())
    expect(subjects[0]).toContain('Subject rel-1')
    expect(subjects[1]).toContain('Subject rel-2')
  })
})

describe('opening an email from the route', () => {
  // This file shares one pinia across its tests, so the reader state has to be
  // cleared rather than assumed empty.
  function resetReader() {
    const store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    store.openEmailId = null
    store.traditionalEmails = []
    return store
  }

  it('opens the email named by ?open', async () => {
    const store = resetReader()
    store.traditionalEmails = [
      { id: 'm1', subject: 'First', sender: 'A', unread: true },
      { id: 'm2', subject: 'Second', sender: 'B', unread: true },
    ]
    await router.replace({ path: '/inbox', query: { open: 'm2' } })

    mountView()
    await nextTick()

    expect(store.openEmailId).toBe('m2')
  })

  // A tab in the window dock routes here too. Its email may have been opened
  // from this very route and closed since, so the dock says when it asks.
  it('opens the same email again when the window dock asks for it', async () => {
    const store = resetReader()
    store.traditionalEmails = [{ id: 'm2', subject: 'Second', sender: 'B', unread: true }]
    await router.replace({ path: '/inbox', query: { open: 'm2' } })
    mountView()
    await nextTick()
    store.closeReader()
    await nextTick()
    expect(store.openEmailId).toBeNull()

    appBus.emailOpenRequests += 1
    await nextTick()

    expect(store.openEmailId).toBe('m2')
  })

  it('minimises the open email to a tab in the window dock', async () => {
    const store = resetReader()
    store.dockTabs = []
    store.traditionalEmails = [{ id: 'm2', subject: 'Second', sender: 'B', unread: true }]
    await router.replace({ path: '/inbox' })
    const wrapper = mountView()
    store.openReader(store.traditionalEmails[0])
    await nextTick()

    await wrapper.get('[aria-label="Minimise to a tab"]').trigger('click')

    expect(store.openEmailId).toBeNull()
    expect(store.dockTabs).toEqual([
      {
        key: 'email:m2',
        kind: 'email',
        item: expect.objectContaining({ id: 'm2', title: 'Second' }),
      },
    ])
    // Minimising it again adds nothing.
    store.openReader(store.traditionalEmails[0])
    await nextTick()
    await wrapper.get('[aria-label="Minimise to a tab"]').trigger('click')
    expect(store.dockTabs).toHaveLength(1)
    store.dockTabs = []
  })

  it('leaves the reader closed when no ?open is given', async () => {
    const store = resetReader()
    store.traditionalEmails = [{ id: 'm1', subject: 'First', sender: 'A', unread: true }]
    await router.replace({ path: '/inbox' })

    mountView()
    await nextTick()

    expect(store.openEmailId).toBeNull()
  })

  // The list is usually still in flight when the route lands, so the view must
  // wait for the email to arrive rather than give up on the first miss.
  it('opens the email once the list finishes loading', async () => {
    const store = resetReader()
    await router.replace({ path: '/inbox', query: { open: 'm2' } })

    mountView()
    await nextTick()
    expect(store.openEmailId).toBeNull()

    store.traditionalEmails = [{ id: 'm2', subject: 'Second', sender: 'B', unread: true }]
    await nextTick()

    expect(store.openEmailId).toBe('m2')
  })

  it('marks the opened email read', async () => {
    const store = resetReader()
    store.traditionalEmails = [{ id: 'm2', subject: 'Second', sender: 'B', unread: true }]
    await router.replace({ path: '/inbox', query: { open: 'm2' } })

    mountView()
    await nextTick()

    expect(store.traditionalEmails[0].unread).toBe(false)
  })
})

describe('TraditionalInboxView inbox tabs', () => {
  let store

  function tabTexts(wrapper) {
    return wrapper.findAll('.ni-tab').map((tab) => {
      const count = tab.find('.ni-tab-count')
      return [tab.find('.ni-tab-name').text(), count.exists() ? count.text() : '']
        .filter(Boolean)
        .join(' ')
    })
  }

  function clickTab(wrapper, name) {
    return wrapper
      .findAll('.ni-tab')
      .find((tab) => tab.find('.ni-tab-name').text() === name)
      .trigger('click')
  }

  function rowSubjects(wrapper) {
    return wrapper.findAll('.ni-row').map((row) => row.find('.ni-subject-text').text())
  }

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    store.categories = [
      { id: 'c-team', name: 'Team', color: '#2383e2' },
      { id: 'c-docs', name: 'Docs', color: '#8e4ec6' },
      { id: 'c-finance', name: 'Finance', color: '#2f9e44' },
    ]
    const team = makeEmail('team-1', Date.now() - HOUR)
    team.category = store.categories[0]
    const both = makeEmail('both-1', Date.now() - 2 * HOUR)
    both.category = store.categories[1]
    const plain = makeEmail('plain-1', Date.now() - 3 * HOUR)
    const system = makeEmail('system-1', Date.now() - 4 * HOUR)
    system.labels = [{ name: 'AI Generated', color: '#7c3aed' }]
    // Rated high by the ingest classifier and also carrying the Team category.
    const urgent = makeEmail('urgent-1', Date.now() - 5 * HOUR)
    urgent.category = store.categories[0]
    urgent.isPriority = true
    store.traditionalEmails = [team, both, plain, system, urgent]
  })

  it('lists only populated tabs, with Important first and Other last', () => {
    const wrapper = mountView()

    expect(tabTexts(wrapper)).toEqual(['Important 1', 'Docs 1', 'Team 1', 'Other 2'])
    expect(wrapper.find('.ni-tabs').exists()).toBe(true)
    expect(wrapper.find('.ni-header').exists()).toBe(false)
    const important = wrapper.find('.ni-tab')
    expect(important.classes()).toContain('active')
    expect(important.attributes('aria-selected')).toBe('true')
    expect(rowSubjects(wrapper)).toEqual(['Subject urgent-1'])
  })

  it('keeps only Important, even empty, and restores the selected category on resume', async () => {
    store.userId = 'pause-tabs'
    store.isInboxLoaded = true
    const wrapper = mountView()
    await clickTab(wrapper, 'Team')
    await wrapper.get('[aria-label="Pause inbox"]').trigger('click')
    expect(tabTexts(wrapper)).toEqual(['Important 1'])
    expect(rowSubjects(wrapper)).toEqual(['Subject urgent-1'])
    await clickTab(wrapper, 'Important')

    store.traditionalEmails.find((email) => email.id === 'urgent-1').isPriority = false
    await nextTick()
    expect(tabTexts(wrapper)).toEqual(['Important 0'])
    expect(rowSubjects(wrapper)).toEqual([])
    expect(wrapper.get('.ni-inbox-zero .empty-inbox-title').text()).toBe(
      'No important emails in your inbox.',
    )

    await wrapper.get('[aria-label="Resume inbox"]').trigger('click')
    expect(tabTexts(wrapper)).toEqual(['Docs 1', 'Team 2', 'Other 2'])
    expect(wrapper.get('.ni-tab.active .ni-tab-name').text()).toBe('Team')
  })

  it('shows high-rated mail under Important alone, never under its category', async () => {
    const wrapper = mountView()

    expect(tabTexts(wrapper)).toEqual(['Important 1', 'Docs 1', 'Team 1', 'Other 2'])
    expect(rowSubjects(wrapper)).toEqual(['Subject urgent-1'])

    await clickTab(wrapper, 'Team')
    expect(rowSubjects(wrapper)).toEqual(['Subject team-1'])
  })

  it('bolds category names while they contain unread email', async () => {
    const wrapper = mountView()
    const tab = (name) =>
      wrapper.findAll('.ni-tab').find((item) => item.find('.ni-tab-name').text() === name)

    expect(tab('Team').classes()).toContain('unread')

    store.traditionalEmails.find((email) => email.id === 'team-1').unread = false
    await nextTick()

    expect(tab('Team').classes()).not.toContain('unread')
  })

  it.each(['Important', ' important '])(
    'combines the %s category with priority mail without duplicate tabs or counts',
    async (name) => {
      const category = { id: 'c-important', name, color: '#2383e2' }
      store.categories.push(category)
      store.traditionalEmails[0].category = category
      store.traditionalEmails[1].category = category
      store.inboxTab = 'category:c-important'
      const wrapper = mountView()

      expect(tabTexts(wrapper)).toEqual(['Important 3', 'Other 2'])
      expect(wrapper.find('.ni-tab.active .ni-tab-name').text()).toBe('Important')
      expect(rowSubjects(wrapper)).toEqual(['Subject team-1', 'Subject both-1', 'Subject urgent-1'])

      await clickTab(wrapper, 'Other')
      expect(rowSubjects(wrapper)).toEqual(['Subject plain-1', 'Subject system-1'])
      await clickTab(wrapper, 'Important')
      expect(rowSubjects(wrapper)).toEqual(['Subject team-1', 'Subject both-1', 'Subject urgent-1'])
    },
  )

  it('a category tab narrows the list to emails assigned to that category', async () => {
    const wrapper = mountView()

    await clickTab(wrapper, 'Team')

    expect(rowSubjects(wrapper)).toEqual(['Subject team-1'])
    const team = wrapper.findAll('.ni-tab').find((tab) => tab.text().includes('Team'))
    expect(team.attributes('aria-selected')).toBe('true')
    expect(wrapper.find('.ni-tab').attributes('aria-selected')).toBe('false')
    expect(store.inboxTab).toBe('category:c-team')
  })

  function pressArrow(key, target = document, init = {}) {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
    )
    return nextTick()
  }

  it('Right and Left arrows move to the neighbouring tab and wrap round at the ends', async () => {
    const wrapper = mountView()
    const activeName = () => wrapper.find('.ni-tab.active .ni-tab-name').text()

    await pressArrow('ArrowRight')
    expect(activeName()).toBe('Docs')
    expect(store.inboxTab).toBe('category:c-docs')
    expect(rowSubjects(wrapper)).toEqual(['Subject both-1'])

    await pressArrow('ArrowLeft')
    expect(activeName()).toBe('Important')

    await pressArrow('ArrowLeft')
    expect(activeName()).toBe('Other')

    await pressArrow('ArrowRight')
    expect(activeName()).toBe('Important')
    wrapper.unmount()
  })

  it('leaves the arrows alone while typing or with a modifier held', async () => {
    const wrapper = mountView()
    const activeName = () => wrapper.find('.ni-tab.active .ni-tab-name').text()

    const input = document.createElement('input')
    document.body.appendChild(input)
    await pressArrow('ArrowRight', input)
    input.remove()
    expect(activeName()).toBe('Important')

    await pressArrow('ArrowRight', document, { altKey: true })
    expect(activeName()).toBe('Important')
    wrapper.unmount()
  })

  it.each([
    ['the reader', () => store.openReader(store.traditionalEmails[4])],
    ['the composer', () => (store.isComposerActive = true)],
    ['the command palette', () => (store.isCommandPaletteOpen = true)],
    ['the chat drawer', () => (store.isChatDrawerActive = true)],
    ['the contact drawer', () => (useContactInsightsStore().isOpen = true)],
  ])('leaves the arrows alone while %s is on screen', async (_name, show) => {
    const wrapper = mountView()
    show()
    await nextTick()

    await pressArrow('ArrowRight')

    expect(wrapper.find('.ni-tab.active .ni-tab-name').text()).toBe('Important')
    wrapper.unmount()
  })

  it('leaves the arrows alone while emails are multi-selected', async () => {
    const wrapper = mountView()
    await wrapper.find('.ni-row .ni-checkbox').trigger('click')
    await bulkBar(wrapper)
    expect(wrapper.find('.ni-bulk-bar').exists()).toBe(true)

    await pressArrow('ArrowRight')

    expect(wrapper.find('.ni-tab.active .ni-tab-name').text()).toBe('Important')
    wrapper.unmount()
  })

  it('hides a selected category when its last email leaves and selects the first populated tab', async () => {
    const wrapper = mountView()
    await clickTab(wrapper, 'Team')
    store.traditionalEmails = store.traditionalEmails.filter(
      (email) => email.category?.id !== 'c-team',
    )
    await nextTick()
    expect(tabTexts(wrapper)).toEqual(['Docs 1', 'Other 2'])
    expect(wrapper.get('.ni-tab.active .ni-tab-name').text()).toBe('Docs')
    expect(rowSubjects(wrapper)).toEqual(['Subject both-1'])
    wrapper.unmount()
  })

  it('shows categories as mail arrives and hides categories containing only starred mail', async () => {
    store.isInboxLoaded = true
    store.traditionalEmails = []
    const wrapper = mountView()
    expect(tabTexts(wrapper)).toEqual([])

    const email = { ...makeEmail('finance-1', Date.now() - HOUR), category: store.categories[2] }
    store.traditionalEmails.push(email)
    await nextTick()
    expect(tabTexts(wrapper)).toEqual(['Finance 1'])
    expect(rowSubjects(wrapper)).toEqual(['Subject finance-1'])

    store.traditionalEmails[0].starred = true
    await nextTick()
    expect(tabTexts(wrapper)).toEqual([])
    expect(wrapper.find('.ni-inbox-zero').exists()).toBe(true)
    wrapper.unmount()
  })

  it('Other collects mail that is neither important nor categorised', async () => {
    const wrapper = mountView()

    await clickTab(wrapper, 'Other')

    expect(rowSubjects(wrapper)).toEqual(['Subject plain-1', 'Subject system-1'])
  })

  it('hides empty Important and Other tabs and falls back from a saved empty tab', () => {
    store.inboxTab = 'priority'
    store.traditionalEmails = store.traditionalEmails.filter((email) => email.id === 'team-1')
    const wrapper = mountView()

    expect(tabTexts(wrapper)).toEqual(['Team 1'])
    expect(wrapper.get('.ni-tab').attributes('aria-selected')).toBe('true')
    expect(rowSubjects(wrapper)).toEqual(['Subject team-1'])
  })

  it('puts scheduled emails that are due, and follow-ups, under Important alone', async () => {
    const due = makeEmail('due-1', Date.now() - 3 * DAY)
    due.scheduledFor = new Date(Date.now() - 60 * 1000).toISOString()
    due.category = store.categories[0]
    const followUp = makeEmail('follow-1', Date.now() - 2 * DAY)
    followUp.followUpAt = new Date(Date.now() + DAY).toISOString()
    const later = makeEmail('later-1', Date.now() - DAY)
    later.scheduledFor = new Date(Date.now() + DAY).toISOString()
    store.traditionalEmails.push(due, followUp, later)
    const wrapper = mountView()

    expect(tabTexts(wrapper)).toEqual(['Important 3', 'Docs 1', 'Team 1', 'Other 3'])
    expect(rowSubjects(wrapper)).toEqual(['Subject due-1', 'Subject follow-1', 'Subject urgent-1'])
    expect(wrapper.find('.ni-group-header').text()).toContain('Due today')

    expect(wrapper.findAll('.ni-group-header')[1].text()).toContain('Due Wednesday 15 July')
    await wrapper.find('.ni-group-header').trigger('click')
    expect(rowSubjects(wrapper)).toEqual(['Subject follow-1', 'Subject urgent-1'])

    // The due email carries the Team category, yet Team shows neither it nor a
    // Due today group.
    await clickTab(wrapper, 'Team')
    expect(rowSubjects(wrapper)).toEqual(['Subject team-1'])
    expect(wrapper.findAll('.ni-group-header').map((h) => h.text())).not.toContainEqual(
      expect.stringContaining('Due today'),
    )
  })

  it('hides tabs in filtered views and shows no tabs with an empty inbox', async () => {
    store.isInboxLoaded = true
    await router.replace({ path: '/inbox', query: { filter: 'starred' } })
    let wrapper = mountView()
    expect(wrapper.find('.ni-tabs').exists()).toBe(false)
    wrapper.unmount()

    await router.replace({ path: '/inbox' })
    store.traditionalEmails = []
    wrapper = mountView()
    expect(tabTexts(wrapper)).toEqual([])
    expect(wrapper.find('.ni-inbox-zero').exists()).toBe(true)
  })

  it('opens the parent of an attachment outside the loaded mailbox without seeding the inbox', async () => {
    const row = {
      id: 'older',
      subject: 'Older file',
      from_address: 'a@example.org',
      sent_at: '2025-01-03T00:00:00Z',
      is_archived: true,
    }
    store.activeSearchQuery = 'previous search'
    const wrapper = mountView()
    store.openReader(store.traditionalEmails[0])
    const chat = await import('../../features/mail/assistantChat')
    const lookup = vi.spyOn(chat, 'loadListedEmails').mockResolvedValue([row])
    await router.replace({ path: '/inbox', query: { open: 'older', linked: '1' } })
    await vi.waitFor(() => expect(store.openEmailId).toBe('older'))
    expect(lookup).toHaveBeenCalledWith(['older'], expect.anything(), expect.anything())
    expect(store.linkedEmail?.subject).toBe('Older file')
    expect(store.traditionalEmails.some((email) => email.id === 'older')).toBe(false)
    expect(wrapper.find('.ni-reader').exists()).toBe(true)
    store.traditionalEmails = []
    await nextTick()
    expect(store.openEmailId).toBe('older')
    store.closeReader()
    await flushPromises()
    expect(router.currentRoute.value.query.open).toBeUndefined()
    // A mailbox refresh can leave the same ID selected without its row.
    store.openEmailId = row.id
    await nextTick()
    await router.replace({ path: '/inbox', query: { open: 'older', linked: '1' } })
    await vi.waitFor(() => expect(store.linkedEmail?.id).toBe(row.id))
    expect(router.currentRoute.value.query.open).toBe(row.id)
    expect(store.openEmailId).toBe(row.id)
    wrapper.unmount()
    lookup.mockRestore()
  })

  it('cancels a dismissed file citation during lookup and allows retry after a missing result', async () => {
    const wrapper = mountView()
    const chat = await import('../../features/mail/assistantChat')
    const pending = Promise.withResolvers()
    const lookup = vi
      .spyOn(chat, 'loadListedEmails')
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue([])
    const target = { path: '/inbox', query: { open: 'missing', linked: '1' } }
    store.openEmailId = 'missing'
    await nextTick()
    await router.replace(target)
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledOnce())
    store.closeReader()
    await flushPromises()
    expect(router.currentRoute.value.query.open).toBeUndefined()
    pending.resolve([{ id: 'missing' }])
    await flushPromises()
    expect(store.openEmailId).toBeNull()
    await router.replace(target)
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(2))
    await flushPromises()
    expect(router.currentRoute.value.query.open).toBeUndefined()
    wrapper.unmount()
    lookup.mockRestore()
  })

  it('moves to a tab holding a linked email that sits outside the saved tab', async () => {
    store.inboxTab = 'category:c-docs'
    await router.replace({ path: '/inbox', query: { open: 'plain-1' } })
    const wrapper = mountView()
    await nextTick()

    expect(store.inboxTab).toBe('other')
    expect(store.openEmailId).toBe('plain-1')
    expect(wrapper.find('.ni-reader').exists()).toBe(true)
    expect(rowSubjects(wrapper)).toEqual(['Subject plain-1', 'Subject system-1'])
  })

  it('applies Done, Snooze and Reply notification actions arriving in the route query', async () => {
    const archive = vi.spyOn(store, 'archiveEmail').mockReturnValue(() => {})
    await router.replace({ path: '/inbox', query: { open: 'plain-1', action: 'done' } })
    const wrapper = mountView()
    await flushPromises()
    expect(archive).toHaveBeenCalledWith(expect.objectContaining({ id: 'plain-1' }))
    expect(store.openEmailId).toBeNull()
    expect(router.currentRoute.value.query.action).toBeUndefined()
    expect(router.currentRoute.value.query.open).toBeUndefined()

    const update = vi.spyOn(store, 'updateMessage').mockResolvedValue({})
    await router.replace({ path: '/inbox', query: { open: 'urgent-1', action: 'snooze' } })
    await flushPromises()
    expect(update).toHaveBeenCalledWith(
      'urgent-1',
      expect.objectContaining({ scheduled_for: expect.any(String) }),
      false,
    )
    expect(router.currentRoute.value.query.action).toBeUndefined()

    const appBus = useAppBusStore()
    const requestAction = vi.spyOn(appBus, 'requestReaderAction')
    await router.replace({ path: '/inbox', query: { open: 'team-1', action: 'reply' } })
    await flushPromises()
    expect(store.openEmailId).toBe('team-1')
    expect(requestAction).toHaveBeenCalledWith('reply')
    expect(router.currentRoute.value.query.action).toBeUndefined()
    wrapper.unmount()
  })

  it('keeps the selected category active when its name changes', async () => {
    store.inboxTab = 'category:c-team'
    const wrapper = mountView()

    store.categories[0].name = 'People'
    await nextTick()

    expect(store.inboxTab).toBe('category:c-team')
    expect(wrapper.find('.ni-tab.active').text()).toContain('People')
    expect(rowSubjects(wrapper)).toEqual(['Subject team-1'])
  })

  it('falls back to the first tab once the selected category is deleted', async () => {
    store.inboxTab = 'category:c-team'
    const wrapper = mountView()
    expect(rowSubjects(wrapper)).toEqual(['Subject team-1'])

    store.categories = store.categories.filter((category) => category.id !== 'c-team')
    await nextTick()

    expect(rowSubjects(wrapper)).toEqual(['Subject urgent-1'])
    expect(wrapper.find('.ni-tab').text()).toContain('Important')
    expect(wrapper.find('.ni-tab').classes()).toContain('active')
  })
})

describe('TraditionalInboxView keyboard highlight', () => {
  let store

  function press(key, target = document, init = {}) {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
    )
    return nextTick()
  }

  function highlighted(wrapper) {
    return wrapper.findAll('.ni-row.highlighted').map((row) => row.find('.ni-subject-text').text())
  }

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    // Seconds apart, so all three stay in the same (open) day group.
    store.traditionalEmails = [
      makeEmail('one', Date.now() - 1000),
      makeEmail('two', Date.now() - 2000),
      makeEmail('three', Date.now() - 3000),
    ]
  })

  it('Down and Up move the highlight through the list without opening anything', async () => {
    const wrapper = mountView()
    expect(highlighted(wrapper)).toEqual([])

    await press('ArrowDown')
    expect(highlighted(wrapper)).toEqual(['Subject one'])

    await press('ArrowDown')
    expect(highlighted(wrapper)).toEqual(['Subject two'])

    await press('ArrowUp')
    await press('ArrowUp')
    expect(highlighted(wrapper)).toEqual(['Subject one'])

    for (let i = 0; i < 5; i++) await press('ArrowDown')
    expect(highlighted(wrapper)).toEqual(['Subject three'])

    expect(store.openEmailId).toBe(null)
    expect(store.traditionalEmails.every((email) => email.unread)).toBe(true)
    wrapper.unmount()
  })

  it('Up with nothing highlighted starts from the last email', async () => {
    const wrapper = mountView()

    await press('ArrowUp')

    expect(highlighted(wrapper)).toEqual(['Subject three'])
    wrapper.unmount()
  })

  it('Enter opens the highlighted email, and nothing when none is highlighted', async () => {
    const wrapper = mountView()

    await press('Enter')
    expect(store.openEmailId).toBe(null)

    await press('ArrowDown')
    await press('ArrowDown')
    await press('Enter')

    expect(store.openEmailId).toBe('two')
    wrapper.unmount()
  })

  it('Space ticks and unticks the highlighted email without opening it', async () => {
    const wrapper = mountView()
    const checked = () =>
      wrapper.findAll('.ni-row.checked').map((row) => row.find('.ni-subject-text').text())

    await press(' ')
    expect(checked()).toEqual([])

    await press('ArrowDown')
    await press('ArrowDown')
    await press(' ')
    expect(checked()).toEqual(['Subject two'])

    await press('ArrowDown')
    await press(' ')
    expect(checked()).toEqual(['Subject two', 'Subject three'])

    await press(' ')
    expect(checked()).toEqual(['Subject two'])
    expect(store.openEmailId).toBe(null)
    wrapper.unmount()
  })

  it('leaves Enter to a focused control that acts on it itself', async () => {
    const wrapper = mountView({ attachTo: document.body })
    await press('ArrowDown')

    await press('Enter', wrapper.find('.ni-tab').element)

    expect(store.openEmailId).toBe(null)
    wrapper.unmount()
  })

  it('leaves the keys alone while typing', async () => {
    const wrapper = mountView()
    await press('ArrowDown')

    const input = document.createElement('input')
    document.body.appendChild(input)
    await press('ArrowDown', input)
    input.remove()
    expect(highlighted(wrapper)).toEqual(['Subject one'])

    store.openReader(store.traditionalEmails[2])
    await nextTick()
    await press('Enter')

    // The highlight followed the opened email; Enter did nothing under the reader.
    expect(highlighted(wrapper)).toEqual(['Subject three'])
    expect(store.openEmailId).toBe('three')
    wrapper.unmount()
  })

  it('Down and Up open the next or previous email while one is open', async () => {
    const wrapper = mountView()
    store.openReader(store.traditionalEmails[0])
    await nextTick()

    const event = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      bubbles: true,
      cancelable: true,
    })
    document.dispatchEvent(event)
    await nextTick()
    expect(event.defaultPrevented).toBe(true)
    expect(store.openEmailId).toBe('two')
    expect(highlighted(wrapper)).toEqual(['Subject two'])

    await press('ArrowDown')
    expect(store.openEmailId).toBe('three')
    // The last email stays open at the end of the list.
    await press('ArrowDown')
    expect(store.openEmailId).toBe('three')

    await press('ArrowUp')
    await press('ArrowUp')
    expect(store.openEmailId).toBe('one')
    await press('ArrowUp')
    expect(store.openEmailId).toBe('one')
    expect(store.traditionalEmails.map((email) => email.unread)).toEqual([false, false, false])

    // Closing the reader leaves the highlight on the email last read.
    await press('Escape')
    expect(store.openEmailId).toBe(null)
    expect(highlighted(wrapper)).toEqual(['Subject one'])
    wrapper.unmount()
  })

  it('keeps the open email while the command palette or a text field has the keys', async () => {
    const wrapper = mountView()
    store.openReader(store.traditionalEmails[0])
    await nextTick()

    store.isCommandPaletteOpen = true
    await press('ArrowDown')
    expect(store.openEmailId).toBe('one')
    store.isCommandPaletteOpen = false

    const textarea = document.createElement('textarea')
    document.body.appendChild(textarea)
    await press('ArrowDown', textarea)
    textarea.remove()
    expect(store.openEmailId).toBe('one')

    await press('ArrowDown', document, { shiftKey: true })
    expect(store.openEmailId).toBe('one')
    wrapper.unmount()
  })

  it('Down gives the highlighted row focus, so Enter opens it after a tab was clicked', async () => {
    const wrapper = mountView({ attachTo: document.body })
    const tab = wrapper.find('.ni-tab').element
    tab.focus()
    expect(document.activeElement).toBe(tab)

    await press('ArrowDown', tab)
    await nextTick()
    expect(highlighted(wrapper)).toEqual(['Subject one'])
    expect(document.activeElement).toBe(wrapper.find('.ni-row.highlighted').element)

    await press('Enter', document.activeElement)
    expect(store.openEmailId).toBe('one')
    wrapper.unmount()
  })

  it('Space on the focused row ticks it rather than opening it', async () => {
    const wrapper = mountView({ attachTo: document.body })
    await press('ArrowDown')
    await nextTick()
    const row = wrapper.find('.ni-row.highlighted').element
    expect(document.activeElement).toBe(row)

    await press(' ', row)
    expect(
      wrapper.findAll('.ni-row.checked').map((r) => r.find('.ni-subject-text').text()),
    ).toEqual(['Subject one'])
    expect(store.openEmailId).toBe(null)
    wrapper.unmount()
  })

  it('a row gaining focus becomes the highlighted one, so the keys continue from it', async () => {
    const wrapper = mountView({ attachTo: document.body })
    wrapper.findAll('.ni-row')[2].element.focus()
    await nextTick()
    expect(highlighted(wrapper)).toEqual(['Subject three'])

    await press('ArrowUp', document.activeElement)
    await nextTick()
    expect(highlighted(wrapper)).toEqual(['Subject two'])
    expect(document.activeElement).toBe(wrapper.find('.ni-row.highlighted').element)
    wrapper.unmount()
  })

  it('opening an email moves the highlight to it, and Escape returns focus to it', async () => {
    const wrapper = mountView({ attachTo: document.body })
    await wrapper.findAll('.ni-row')[1].trigger('click')
    expect(store.openEmailId).toBe('two')
    expect(highlighted(wrapper)).toEqual(['Subject two'])

    await press('Escape')
    await nextTick()
    expect(store.openEmailId).toBe(null)
    expect(document.activeElement).toBe(wrapper.find('.ni-row.highlighted').element)

    await press('ArrowDown', document.activeElement)
    await nextTick()
    expect(highlighted(wrapper)).toEqual(['Subject three'])
    expect(document.activeElement).toBe(wrapper.find('.ni-row.highlighted').element)
    wrapper.unmount()
  })
})

describe('TraditionalInboxView list and reader action coverage', () => {
  let store
  let wrapper
  const label = { id: 'home', name: 'Home', color: '#123456' }

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    store.traditionalEmails = [
      makeEmail('one', Date.now() - HOUR),
      makeEmail('two', Date.now() - HOUR),
    ]
    vi.spyOn(store, 'loadDrafts').mockResolvedValue()
    vi.spyOn(store, 'fetchMessageBody').mockResolvedValue({
      text: 'Body',
      attachments: [],
      thread: [],
    })
    vi.spyOn(toastStore, 'notify').mockImplementation(() => {})
  })
  afterEach(() => {
    wrapper?.unmount()
    vi.restoreAllMocks()
  })

  const button = (scope, text) => scope.findAll('button').find((item) => item.text().includes(text))
  async function key(key, options = {}) {
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }),
    )
    await nextTick()
  }

  it('toggles row read state without opening the reader', async () => {
    const unread = vi.spyOn(store, 'setUnread')
    wrapper = mountView()
    await wrapper.get('.ni-row [title="Mark as read"]').trigger('click')
    await wrapper.get('.ni-row [title="Mark as unread"]').trigger('click')
    expect(unread.mock.calls.map(([, value]) => value)).toEqual([false, true])
    expect(store.openEmailId).toBe(null)
  })

  it('falls back to the inbox for an old Processing link without loading processing mail', async () => {
    vi.spyOn(store, 'loadFolder').mockResolvedValue()
    store.traditionalEmails = [makeEmail('inbox-mail', Date.now() - HOUR)]
    await router.replace({ path: '/inbox', query: { filter: 'processing' } })
    wrapper = mountView()
    expect(store.loadFolder).not.toHaveBeenCalled()
    expect(wrapper.find('.ni-processing-notice').exists()).toBe(false)
    expect(wrapper.find('.ni-header').exists()).toBe(false)
    await wrapper.get('.ni-row').trigger('click')
    expect(store.openEmailId).toBe('inbox-mail')
  })

  it('paginates the Done archive in both directions', async () => {
    vi.spyOn(store, 'loadDonePage').mockResolvedValue()
    vi.spyOn(store, 'nextDonePage').mockResolvedValue()
    vi.spyOn(store, 'prevDonePage').mockResolvedValue()
    store.donePageIndex = 1
    store.doneHasNext = true
    await router.replace({ path: '/inbox', query: { filter: 'done' } })
    wrapper = mountView()
    await button(wrapper, 'Older').trigger('click')
    await button(wrapper, 'Newer').trigger('click')
    expect(store.nextDonePage).toHaveBeenCalledTimes(1)
    expect(store.prevDonePage).toHaveBeenCalledTimes(1)
    store.isDoneRefreshing = true
    await nextTick()
    expect(wrapper.findAll('.ni-pager-btn').every((item) => item.element.disabled)).toBe(true)
  })

  it('uses the label colour in its folder header', async () => {
    store.labels = [label]
    vi.spyOn(store, 'loadLabelEmails').mockResolvedValue()
    await router.replace({ path: '/inbox', query: { filter: 'label', label: 'Home' } })
    wrapper = mountView()
    expect(wrapper.get('.ni-title-icon').attributes('style')).toContain('rgb(18, 52, 86)')
  })

  it('gives the Paper Trail label list its own icon and empty state', async () => {
    const load = vi.spyOn(store, 'loadLabelEmails').mockResolvedValue()
    await router.replace({ path: '/inbox', query: { filter: 'label', label: 'Paper Trail' } })
    wrapper = mountView()
    expect(load).toHaveBeenCalledWith('Paper Trail', { keepsDone: false })
    expect(wrapper.get('.ni-title-icon').text()).toBe('receipt_long')
    expect(wrapper.get('h1').text()).toBe('Paper Trail')
    expect(wrapper.text()).toContain('No receipts or confirmations yet.')

    store.labelEmails = [
      {
        id: 'receipt-1',
        sender: 'Shop',
        address: 'shop@example.com',
        subject: 'Your receipt',
        snippet: 'Thanks for your order',
        sentAt: new Date().toISOString(),
        labels: [{ name: 'Paper Trail', color: '#0f766e', kind: 'system' }],
      },
    ]
    await nextTick()
    expect(wrapper.findAll('.ni-row')).toHaveLength(1)
    expect(wrapper.text()).not.toContain('No receipts or confirmations yet.')
  })

  it("narrows The Feed to today's received newsletters, done or not", async () => {
    const load = vi.spyOn(store, 'loadLabelEmails').mockResolvedValue()
    const feed = { filter: 'label', label: 'Newsletters', received: 'today' }
    await router.replace({ path: '/inbox', query: feed })
    wrapper = mountView()
    expect(load).toHaveBeenCalledWith('Newsletters', { keepsDone: true })
    expect(wrapper.get('.ni-title-icon').text()).toBe('auto_stories')
    expect(wrapper.get('h1').text()).toBe('The Feed')
    // The Feed's own component is a lazy chunk, empty state included.
    await vi.waitFor(() => expect(wrapper.text()).toContain('No newsletters today.'))

    const newsletter = (id, sentAt, extra = {}) => ({
      id,
      sender: 'Daily Bites',
      address: 'newsletter@example.com',
      subject: `Issue ${id}`,
      snippet: 'This week',
      sentAt: new Date(sentAt).toISOString(),
      labels: [{ name: 'Newsletters', color: '#c2410c', kind: 'user' }],
      ...extra,
    })
    const startOfToday = new Date().setHours(0, 0, 0, 0)
    store.labelEmails = [
      newsletter('open', Date.now()),
      newsletter('done', startOfToday, { isArchived: true }),
      newsletter('forwarded', startOfToday, { isSent: true }),
      newsletter('yesterday', startOfToday - 1),
    ]
    store.hasMoreLabel = true
    // The Feed shows posts with their content open, not rows.
    const fetchBody = vi
      .spyOn(store, 'fetchMessageBody')
      .mockImplementation(async (id) => ({ html: null, text: `The whole of ${id}` }))
    await vi.waitFor(() => expect(wrapper.findAll('.feed-post')).toHaveLength(2))
    await flushPromises()
    expect(wrapper.findAll('.feed-post').map((post) => post.get('h2').text())).toEqual([
      'Issue open',
      'Issue done',
    ])
    expect(fetchBody.mock.calls).toEqual([['open'], ['done']])
    expect(wrapper.text()).toContain('The whole of open')
    expect(wrapper.text()).toContain('The whole of done')
    expect(wrapper.find('.ni-row').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('No newsletters today.')

    // A post's title opens it in the reader, and Done leaves the post listed.
    const open = vi.spyOn(store, 'openReader').mockImplementation(() => {})
    await wrapper.get('.feed-post-open').trigger('click')
    expect(open).toHaveBeenCalledWith(store.labelEmails[0])
    const archive = vi.spyOn(store, 'archiveEmail').mockImplementation(() => {})
    await wrapper.get('.feed-post [title="Done"]').trigger('click')
    expect(archive).toHaveBeenCalledWith(store.labelEmails[0])
    // The oldest loaded row is from yesterday, so no later page holds today's.
    expect(wrapper.find('.ni-load-more').exists()).toBe(false)

    store.labelEmails = store.labelEmails.slice(0, 2)
    await nextTick()
    expect(wrapper.get('.ni-load-more').text()).toBe('Load more')

    // The plain label folder keeps its own name and every row.
    await router.replace({ path: '/inbox', query: { filter: 'label', label: 'Newsletters' } })
    await flushPromises()
    expect(load).toHaveBeenLastCalledWith('Newsletters', { keepsDone: false })
    expect(wrapper.get('h1').text()).toBe('Newsletters')
    expect(wrapper.find('.feed-post').exists()).toBe(false)
    expect(wrapper.findAll('.ni-row')).toHaveLength(2)
  })

  it('leaves the arrow keys, Space and Enter alone in The Feed, which has no rows', async () => {
    vi.spyOn(store, 'loadLabelEmails').mockResolvedValue()
    store.labelEmails = [makeEmail('issue', Date.now()), makeEmail('later', Date.now() - 1000)]
    const feed = { filter: 'label', label: 'Newsletters', received: 'today' }
    await router.replace({ path: '/inbox', query: feed })
    wrapper = mountView()
    await vi.waitFor(() => expect(wrapper.findAll('.feed-post')).toHaveLength(2))
    // Reading a post in the reader leaves the list's highlight on its email.
    store.openEmailId = 'issue'
    await nextTick()
    store.openEmailId = null
    await nextTick()

    // In a list these would move the highlight, tick its row and open it.
    await key('ArrowDown')
    await key(' ')
    await key('Enter')
    expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
    expect(store.openEmailId).toBe(null)

    // The label's own list shows the highlight where the reader left it.
    await router.replace({ path: '/inbox', query: { filter: 'label', label: 'Newsletters' } })
    await flushPromises()
    expect(wrapper.findAll('.ni-row.highlighted').map((row) => row.text())).toEqual([
      expect.stringContaining('Subject issue'),
    ])
  })

  it('marks a day read from the keyboard without collapsing it', async () => {
    const bulkPatch = vi.spyOn(store, 'sendMessagesPatchSerialized').mockResolvedValue()
    wrapper = mountView()
    await wrapper.get('.ni-group-mark-read').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(bulkPatch).toHaveBeenCalledTimes(1)
    expect(bulkPatch).toHaveBeenCalledWith(
      expect.arrayContaining([store.traditionalEmails[0].id, store.traditionalEmails[1].id]),
      { is_unread: false },
    )
    expect(wrapper.findAll('.ni-row')).toHaveLength(2)
  })

  it('moves between neighbouring tabs with trackpad swipes and stops at their edges', async () => {
    store.traditionalEmails[0].isPriority = true
    store.inboxTab = 'other'
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    try {
      wrapper = mountView()
      const list = wrapper.get('.ni-list')
      list.element.dispatchEvent(new WheelEvent('wheel', { deltaX: -130, cancelable: true }))
      await nextTick()
      expect(wrapper.get('.ni-tab.active').text()).toContain('Important')
      await vi.advanceTimersByTimeAsync(230)
      list.element.dispatchEvent(new WheelEvent('wheel', { deltaX: 130, cancelable: true }))
      await nextTick()
      expect(wrapper.get('.ni-tab.active').text()).toContain('Other')
      await vi.advanceTimersByTimeAsync(230)
      list.element.dispatchEvent(new WheelEvent('wheel', { deltaX: 130, cancelable: true }))
      await nextTick()
      expect(wrapper.get('.ni-tab.active').text()).toContain('Other')
    } finally {
      vi.useRealTimers()
    }
  })
})
