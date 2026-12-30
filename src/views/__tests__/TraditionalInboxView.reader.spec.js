// The reading panel (ReaderPane.vue): its toolbar and menus, the
// conversation, attachments, and the panel mounted without its list.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'

import EmailBody from '../../components/EmailBody.vue'
import { useInboxStore } from '../../stores/inbox'
import { useToastStore } from '../../stores/toasts'
import { useSendersStore } from '../../stores/senders'
import { AI_API_URL, MESSAGES_API_URL } from '../../lib/apiWorkers'
import { scheduleChoices } from '../../utils/schedule'
import {
  router,
  HOUR,
  DAY,
  openMoreMenu,
  mountView,
  makeEmail,
  setupInboxViewTests,
} from './inboxViewHarness'

// Bound with each test's inbox store: a late action from an earlier test can
// switch the active Pinia, so these are not looked up again mid-test.
let toastStore

setupInboxViewTests()

describe('reader thread muting', () => {
  let store
  let wrapper

  beforeEach(async () => {
    setActivePinia(createPinia())
    store = useInboxStore()
    toastStore = useToastStore()
    store.traditionalEmails = [makeEmail('mute-1', Date.now() - HOUR)]
    store.messageBodies.set('mute-1', {
      threadId: 'thread-1',
      threadMuted: false,
      thread: [],
      attachments: [],
    })
    wrapper = mountView()
    store.openReader(store.traditionalEmails[0])
    await flushPromises()
  })

  afterEach(() => {
    wrapper.unmount()
    vi.restoreAllMocks()
  })

  it('offers accessible mute and unmute actions for the open conversation', async () => {
    const toggle = vi.spyOn(store, 'setThreadMuted').mockResolvedValue()
    await openMoreMenu(wrapper)
    const mute = wrapper.get('[aria-label="Mute thread"]')
    expect(mute.attributes('role')).toBe('menuitemcheckbox')
    expect(mute.attributes('aria-checked')).toBe('false')
    await mute.trigger('click')
    expect(toggle).toHaveBeenCalledWith('mute-1', true)

    // Cached bodies are replaced rather than mutated (the expiry notice may
    // already have swapped this one for a raw copy).
    store.replaceMessageBody('mute-1', { threadMuted: true })
    await nextTick()
    const unmute = wrapper.get('[aria-label="Unmute thread"]')
    expect(unmute.attributes('aria-checked')).toBe('true')
    await unmute.trigger('click')
    expect(toggle).toHaveBeenLastCalledWith('mute-1', false)
  })

  it('disables the action until thread metadata is loaded and while saving', async () => {
    store.mutingThreadIds.add('thread-1')
    await openMoreMenu(wrapper)
    expect(wrapper.get('[aria-label="Mute thread"]').element.disabled).toBe(true)
    store.mutingThreadIds.clear()
    store.messageBodies.delete('mute-1')
    await nextTick()
    expect(wrapper.get('[aria-label="Mute thread"]').element.disabled).toBe(true)
  })
})

describe('TraditionalInboxView reading panel', () => {
  let store

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    toastStore = useToastStore()
    store.traditionalEmails = [makeEmail('today-1', Date.now() - HOUR)]
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('clicking a row opens the reader through the store', async () => {
    const wrapper = mountView()

    await wrapper.find('.ni-row').trigger('click')
    expect(store.openEmailId).toBe('today-1')
    expect(wrapper.find('.ni-reader').exists()).toBe(true)
  })

  it('closes the reader when the open email is archived from outside the view', async () => {
    const wrapper = mountView()

    await wrapper.find('.ni-row').trigger('click')
    store.archiveEmail(store.openEmail)
    await wrapper.vm.$nextTick()

    expect(store.openEmailId).toBe(null)
    expect(wrapper.find('.ni-reader').exists()).toBe(false)
  })

  it('renders the whole conversation around the open email, latest first and collapsed', async () => {
    store.messageBodies.set('today-1', {
      html: null,
      text: 'Body',
      thread: [
        { id: 'older', from_name: 'Alice', snippet: 'The first message', sent_at: '2026-01-01' },
        { id: 'today-1', from_name: 'Sender today-1', snippet: 'Snippet', sent_at: '2026-01-02' },
        { id: 'newer', from_name: 'Bob', snippet: 'A later reply', sent_at: '2026-01-03' },
      ],
      attachments: [],
    })
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    expect(wrapper.get('.ni-thread-toolbar').text()).toContain('3 messages')
    const cards = wrapper.findAll('.ni-conversation > *')
    expect(cards.map((card) => card.classes().includes('ni-email-card'))).toEqual([
      false,
      true,
      false,
    ])
    expect(cards[0].text()).toContain('A later reply')
    expect(cards[2].text()).toContain('The first message')
    expect(wrapper.findAll('.ni-thread-message-open')).toHaveLength(0)
  })

  it('expands a conversation message to its fetched body and collapses it again', async () => {
    store.messageBodies.set('today-1', {
      html: null,
      text: 'Body',
      thread: [
        { id: 'older', from_name: 'Alice', snippet: 'The first message', sent_at: '2026-01-01' },
        { id: 'today-1', from_name: 'Sender today-1', snippet: 'Snippet', sent_at: '2026-01-02' },
      ],
      attachments: [],
    })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'older', body_html: null, body_text: 'The complete first message' }),
    })
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    await wrapper.get('.ni-thread-message').trigger('click')
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledWith(
      `${MESSAGES_API_URL}/messages?id=older&calendar=deferred`,
      expect.anything(),
    )
    const opened = wrapper.get('.ni-thread-message-open')
    expect(opened.text()).toContain('The complete first message')
    expect(opened.text()).toContain('Alice')

    await opened.get('[aria-label="Collapse message"]').trigger('click')
    expect(wrapper.find('.ni-thread-message-open').exists()).toBe(false)
    expect(wrapper.get('.ni-thread-message').text()).toContain('The first message')
  })

  it('shows images in an earlier message only when its own sender is trusted', async () => {
    store.traditionalEmails[0].isPriority = true
    useSendersStore().known['friend@example.com'] = 'accepted'
    store.messageBodies.set('today-1', {
      html: null,
      text: 'Body',
      thread: [
        { id: 'older', from_address: 'stranger@example.com', sent_at: '2026-01-01' },
        { id: 'today-1', from_address: 'sender-today-1@example.com', sent_at: '2026-01-02' },
        { id: 'newer', from_address: 'Friend@Example.com', sent_at: '2026-01-03' },
      ],
      attachments: [],
    })
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    const shown = wrapper
      .findAllComponents({ name: 'ThreadMessage' })
      .map((message) => [message.props('message').id, message.props('showImages')])
    expect(shown).toEqual([
      ['newer', true],
      ['older', false],
    ])
    wrapper.unmount()
  })

  it('Expand all opens every other message and Collapse all closes them', async () => {
    store.messageBodies.set('today-1', {
      html: null,
      text: 'Body',
      thread: [
        { id: 'older', from_name: 'Alice', snippet: 'First', sent_at: '2026-01-01' },
        { id: 'today-1', from_name: 'Sender today-1', snippet: 'Snippet', sent_at: '2026-01-02' },
        { id: 'newer', from_name: 'Bob', snippet: 'Later', sent_at: '2026-01-03' },
      ],
      attachments: [],
    })
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    const toggleAll = wrapper.get('.ni-thread-toggle-all')
    expect(toggleAll.text()).toBe('Expand all')
    await toggleAll.trigger('click')

    expect(wrapper.findAll('.ni-thread-message-open')).toHaveLength(2)
    expect(toggleAll.text()).toBe('Collapse all')

    await toggleAll.trigger('click')
    expect(wrapper.findAll('.ni-thread-message-open')).toHaveLength(0)
    expect(wrapper.findAll('.ni-thread-message')).toHaveLength(2)
  })

  it('opens a conversation read before on its new messages, and shows the rest on request', async () => {
    const at = (day) => `2026-01-0${day}T09:00:00.000000Z`
    const message = (id, day, extra) => ({ id, sent_at: at(day), received_at: at(day), ...extra })
    for (const id of ['mine', 'reply'])
      store.messageBodies.set(id, { html: null, text: `Body of ${id}`, attachments: [] })
    store.messageBodies.set('today-1', {
      html: null,
      text: 'Body',
      threadId: 'thread-1',
      threadReadThrough: at(1),
      thread: [
        message('read', 1, { snippet: 'Read already' }),
        message('mine', 2, { is_sent: true, snippet: 'My own answer' }),
        message('reply', 3, { from_name: 'Bob' }),
        message('today-1', 4),
      ],
      attachments: [],
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }))
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await flushPromises()

    const toolbar = wrapper.get('.ni-thread-toolbar')
    expect(toolbar.text()).toContain('2 new messages since you last read this')
    expect(wrapper.findAll('.ni-conversation > *')).toHaveLength(2)
    expect(wrapper.get('.ni-thread-message-open').text()).toContain('Body of reply')

    const toggle = wrapper.get('.ni-thread-changes-toggle')
    expect(toggle.text()).toBe('Show all 4 messages')
    await toggle.trigger('click')
    expect(wrapper.findAll('.ni-conversation > *')).toHaveLength(4)
    expect(wrapper.get('.ni-conversation').text()).toContain('My own answer')
    await toggle.trigger('click')
    expect(wrapper.findAll('.ni-conversation > *')).toHaveLength(2)
    wrapper.unmount()
  })
})

describe('TraditionalInboxView Done action (replaces Archive/Delete)', () => {
  let store

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-14T12:00:00Z'))
    setActivePinia(createPinia())
    store = useInboxStore()
    toastStore = useToastStore()
    store.traditionalEmails = [makeEmail('today-1', Date.now() - HOUR)]
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('rows offer a single Done action with a checkbox icon and no Delete or Archive', () => {
    const wrapper = mountView()
    const row = wrapper.find('.ni-row')

    const done = row.find('[title="Done"]')
    expect(done.exists()).toBe(true)
    expect(done.text()).toContain('check_box')
    expect(row.find('[title="Delete"]').exists()).toBe(false)
    expect(row.find('[title="Archive"]').exists()).toBe(false)
  })

  it('clicking Done archives the email', async () => {
    vi.spyOn(useInboxStore(), 'archiveEmail')
    const wrapper = mountView()

    await wrapper.find('.ni-row [title="Done"]').trigger('click')

    expect(store.archiveEmail).toHaveBeenCalledTimes(1)
    expect(store.archiveEmail.mock.calls[0][0].id).toBe('today-1')
  })

  it('shows an empty inbox message after the last email is marked Done', async () => {
    const wrapper = mountView()

    expect(wrapper.find('.ni-inbox-zero').exists()).toBe(false)
    await wrapper.find('.ni-row [title="Done"]').trigger('click')

    const inboxZero = wrapper.find('.ni-inbox-zero')
    expect(inboxZero.attributes('role')).toBe('status')
    expect(inboxZero.get('.empty-inbox-title').text()).toBe('No emails in your inbox.')
    expect(inboxZero.get('.empty-inbox-subtitle').text()).toBe(
      'Nothing to do here but nap. New mail that needs you will show up on its own.',
    )
    expect(inboxZero.find('svg[role="img"]').exists()).toBe(true)
  })

  it('the reader topbar offers Minimise, then Done, Snooze and Star, a divider and More', async () => {
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    const topbar = wrapper.find('.ni-reader-topbar')
    const buttons = topbar.findAll('.ni-reader-btn')
    // Minimise sits alone at the left; the triage actions stay on the right.
    expect(buttons.map((button) => button.attributes('title'))).toEqual([
      'Minimise to a tab',
      'Done',
      'Snooze',
      'Star',
      'More',
    ])
    expect(buttons[0].text()).toContain('horizontal_rule')
    expect(buttons[1].text()).toContain('check_box')
    expect(buttons[2].text()).toContain('schedule')
    expect(buttons[3].text()).toContain('star_border')
    expect(buttons[4].text()).toContain('more_horiz')
    expect(topbar.find('[title="Category"]').exists()).toBe(false)
    expect(topbar.find('.ni-reader-divider').exists()).toBe(true)
    expect(topbar.find('[title="Delete"]').exists()).toBe(false)
    expect(topbar.find('[title="Archive"]').exists()).toBe(false)
    expect(topbar.find('[title="Reschedule"]').exists()).toBe(false)
  })

  it('keeps non-triage actions behind the More menu with labels', async () => {
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    const topbar = wrapper.find('.ni-reader-topbar')
    expect(topbar.find('.ni-more-menu').exists()).toBe(false)
    expect(topbar.find('[title="Report spam"]').exists()).toBe(false)
    expect(topbar.find('[aria-label="Mute thread"]').exists()).toBe(false)

    await openMoreMenu(wrapper)

    const menu = topbar.find('.ni-more-menu')
    expect(menu.attributes('role')).toBe('menu')
    expect(topbar.find('[title="More"]').attributes('aria-expanded')).toBe('true')
    const items = menu.findAll('.ni-more-item')
    expect(items.map((item) => item.text())).toEqual([
      expect.stringContaining('Add label'),
      expect.stringContaining('Set category'),
      expect.stringContaining('Mute thread'),
      expect.stringContaining('Report spam'),
    ])
    // Remind me only applies to sent mail; Unsubscribe only to newsletters.
    expect(menu.find('[title="Remind me if no reply"]').exists()).toBe(false)
    expect(menu.find('[title="Unsubscribe"]').exists()).toBe(false)

    await openMoreMenu(wrapper)
    expect(topbar.find('.ni-more-menu').exists()).toBe(false)
  })

  it('the More menu hands off to the label menu', async () => {
    store.labels = [{ id: 'l1', name: 'Newsletters', color: '#c2410c', kind: 'user' }]
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await openMoreMenu(wrapper)

    await wrapper.get('.ni-more-menu [title="Tag"]').trigger('click')

    const topbar = wrapper.find('.ni-reader-topbar')
    expect(topbar.find('.ni-more-menu').exists()).toBe(false)
    const tagMenu = topbar.find('.ni-more-wrap .ni-tag-menu')
    expect(tagMenu.exists()).toBe(true)
    expect(tagMenu.text()).toContain('Newsletters')
  })

  it('the More menu hands off to the category menu', async () => {
    store.categories = [{ id: 'c1', name: 'Projects', color: '#5e6ad2' }]
    vi.spyOn(store, 'setMessageCategory').mockResolvedValue()
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await openMoreMenu(wrapper)

    await wrapper.get('.ni-more-menu [aria-label="Set category"]').trigger('click')

    const topbar = wrapper.find('.ni-reader-topbar')
    expect(topbar.find('.ni-more-menu').exists()).toBe(false)
    const menu = topbar.find('.ni-more-wrap .ni-tag-menu')
    expect(menu.exists()).toBe(true)
    const projects = menu
      .findAll('[role="menuitemradio"]')
      .find((item) => item.text().includes('Projects'))
    await projects.trigger('click')

    expect(store.setMessageCategory).toHaveBeenCalledTimes(1)
    expect(store.setMessageCategory.mock.calls[0][1].id).toBe('c1')
    expect(topbar.find('.ni-tag-menu').exists()).toBe(false)
  })

  it('the More menu offers Report spam with the report icon for inbound mail', async () => {
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await openMoreMenu(wrapper)

    const spam = wrapper.find('.ni-reader-topbar [title="Report spam"]')
    expect(spam.exists()).toBe(true)
    expect(spam.text()).toContain('report')
    expect(spam.attributes('aria-checked')).toBe('false')
    expect(wrapper.find('.ni-reader-topbar [title="Not spam"]').exists()).toBe(false)
  })

  it('offers Not important only for mail that classification put in Important', async () => {
    store.traditionalEmails = [{ ...makeEmail('priority-1', Date.now() - HOUR), isPriority: true }]
    const markNotImportant = vi.spyOn(store, 'markNotImportant').mockResolvedValue(true)
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await openMoreMenu(wrapper)

    const item = wrapper
      .findAll('.ni-reader-topbar .ni-more-item')
      .find((button) => button.text().includes('Not important'))
    expect(item).toBeDefined()
    expect(item.text()).toContain('low_priority')
    await item.trigger('click')
    expect(markNotImportant).toHaveBeenCalledWith(expect.objectContaining({ id: 'priority-1' }))
    expect(wrapper.find('.ni-reader-topbar .ni-more-menu').exists()).toBe(false)
  })

  it('offers Not important for mail in a category named Important, but not for other mail', async () => {
    const important = { id: 'c-imp', name: 'Important', color: '#d93025' }
    store.categories = [important]
    store.traditionalEmails = [{ ...makeEmail('cat-1', Date.now() - HOUR), category: important }]
    let wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await openMoreMenu(wrapper)
    expect(wrapper.find('.ni-reader-topbar .ni-more-menu').text()).toContain('Not important')
    wrapper.unmount()

    store.categories = []
    store.traditionalEmails = [makeEmail('plain-1', Date.now() - HOUR)]
    store.openEmailId = null
    wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await openMoreMenu(wrapper)
    expect(wrapper.find('.ni-reader-topbar .ni-more-menu').text()).not.toContain('Not important')
  })

  it('hides Report spam and Snooze for sent mail', async () => {
    store.traditionalEmails = [{ ...makeEmail('sent-1', Date.now() - HOUR), isSent: true }]
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await openMoreMenu(wrapper)

    expect(wrapper.find('.ni-reader-topbar [title="Report spam"]').exists()).toBe(false)
    expect(wrapper.find('.ni-reader-topbar [title="Snooze"]').exists()).toBe(false)
  })

  it('clicking Report spam records the verdict and advances to the next email', async () => {
    store.traditionalEmails = [
      makeEmail('today-1', Date.now() - HOUR),
      makeEmail('today-2', Date.now() - 2 * HOUR),
    ]
    store.isInboxLoaded = true
    vi.spyOn(store, 'setSpam')
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await openMoreMenu(wrapper)

    await wrapper.find('.ni-reader-topbar [title="Report spam"]').trigger('click')

    expect(store.setSpam).toHaveBeenCalledTimes(1)
    expect(store.setSpam.mock.calls[0][0].id).toBe('today-1')
    expect(store.setSpam.mock.calls[0][1]).toBe(true)
    expect(store.traditionalEmails.map((e) => e.id)).toEqual(['today-2'])
    expect(store.openEmailId).toBe('today-2')
  })

  it('keeps the reader on the row in Starred, without marking it read again', async () => {
    await router.replace({ path: '/inbox', query: { filter: 'starred' } })
    vi.spyOn(store, 'loadStarredEmails').mockResolvedValue()
    store.starredEmails = [{ ...makeEmail('star-1', Date.now() - HOUR), starred: true }]
    store.isStarredLoaded = true
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    store.starredEmails[0].unread = true
    const setUnread = vi.spyOn(store, 'setUnread')
    await openMoreMenu(wrapper)

    await wrapper.find('.ni-reader-topbar [title="Report spam"]').trigger('click')

    expect(store.openEmailId).toBe('star-1')
    expect(store.starredEmails[0].isSpam).toBe(true)
    expect(store.starredEmails[0].unread).toBe(true)
    expect(setUnread).not.toHaveBeenCalled()
    expect(wrapper.find('.ni-reader-topbar [title="Not spam"]').exists()).toBe(true)
  })

  it('offers Not spam with the report_off icon in the Spam folder', async () => {
    await router.replace({ path: '/inbox', query: { filter: 'spam' } })
    vi.spyOn(store, 'loadSpamEmails').mockResolvedValue()
    store.spamEmails = [{ ...makeEmail('spam-1', Date.now() - HOUR), isSpam: true }]
    store.isSpamLoaded = true
    vi.spyOn(store, 'setSpam')
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await openMoreMenu(wrapper)

    const notSpam = wrapper.find('.ni-reader-topbar [title="Not spam"]')
    expect(notSpam.exists()).toBe(true)
    expect(notSpam.text()).toContain('report_off')
    expect(notSpam.attributes('aria-checked')).toBe('true')

    await notSpam.trigger('click')

    expect(store.setSpam.mock.calls[0][0].id).toBe('spam-1')
    expect(store.setSpam.mock.calls[0][1]).toBe(false)
    expect(store.spamEmails).toEqual([])
  })

  it('the reader Star action stars the open email', async () => {
    vi.spyOn(store, 'toggleStar')
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    await wrapper.find('.ni-reader-topbar [title="Star"]').trigger('click')

    expect(store.toggleStar).toHaveBeenCalledTimes(1)
    expect(store.toggleStar.mock.calls[0][0].id).toBe('today-1')
  })

  it('the reader Snooze action schedules the email for Tomorrow', async () => {
    vi.spyOn(store, 'authHeaders').mockResolvedValue({})
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    await wrapper.find('.ni-reader-topbar [title="Snooze"]').trigger('click')
    const choices = wrapper.findAll('.ni-reader-topbar .ni-schedule-menu [role="menuitem"]')
    // scheduleChoices drops a preset that names the same day as another
    // (on a Friday "This weekend" is "Tomorrow"), so the expected list is
    // whatever today's presets are, plus Smart Snooze and the picker.
    expect(choices.map((choice) => choice.text())).toEqual([
      ...scheduleChoices().map(({ label }) => expect.stringContaining(label)),
      expect.stringContaining('Smart Snooze'),
      expect.stringContaining('Pick date & time'),
    ])
    await choices[1].trigger('click')

    await vi.waitFor(() => {
      const patchRequest = fetch.mock.calls.find(([, options]) => {
        if (options?.method !== 'PATCH') return false
        return Object.hasOwn(JSON.parse(options.body), 'scheduled_for')
      })
      expect(JSON.parse(patchRequest[1].body)).toMatchObject({
        id: 'today-1',
        scheduled_for: expect.any(String),
      })
    })
    await vi.waitFor(() => {
      expect(toastStore.toasts.some((toast) => toast.message === 'Scheduled for Tomorrow.')).toBe(
        true,
      )
      expect(store.traditionalEmails).toHaveLength(0)
    })
  })

  it('the reader custom picker schedules the selected local date and time', async () => {
    vi.spyOn(store, 'authHeaders').mockResolvedValue({})
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    await wrapper.find('.ni-reader-topbar [title="Snooze"]').trigger('click')
    const custom = wrapper
      .findAll('.ni-reader-topbar .ni-schedule-menu [role="menuitem"]')
      .find((choice) => choice.text().includes('Pick date & time'))
    await custom.trigger('click')
    const target = new Date(Date.now() + 3 * DAY)
    target.setHours(14, 30, 0, 0)
    const pad = (n) => String(n).padStart(2, '0')
    const localValue = `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}T14:30`
    await wrapper.find('.ni-schedule-custom input').setValue(localValue)
    await wrapper.find('.ni-schedule-custom').trigger('submit')

    await vi.waitFor(() => {
      const patchRequest = fetch.mock.calls.find(([, options]) => {
        if (options?.method !== 'PATCH') return false
        return Object.hasOwn(JSON.parse(options.body), 'scheduled_for')
      })
      expect(JSON.parse(patchRequest[1].body)).toMatchObject({
        id: 'today-1',
        scheduled_for: target.toISOString(),
      })
    })
  })
})

describe('TraditionalInboxView AI summary', () => {
  let store
  let wrapper

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    toastStore = useToastStore()
    const email = makeEmail('11111111-1111-1111-1111-111111111111', Date.now() - HOUR)
    email.unread = false
    email.labels = [{ name: 'Projects', color: '#7c3aed' }]
    store.traditionalEmails = [email]
    vi.spyOn(store, 'fetchMessageBody').mockResolvedValue(null)
    vi.spyOn(store, 'authHeaders').mockResolvedValue({ 'Content-Type': 'application/json' })
  })

  afterEach(() => {
    wrapper?.unmount()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('automatically shows a one-line live thread summary beneath the subject', async () => {
    let resolveSummary
    vi.stubGlobal(
      'fetch',
      vi.fn().mockReturnValue(
        new Promise((resolve) => {
          resolveSummary = resolve
        }),
      ),
    )
    const email = store.traditionalEmails[0]
    const body = {
      threadId: 'thread-1',
      threadLatestMessageId: email.id,
      thread: [
        {
          id: 'earlier',
          from_name: 'Contractor',
          from_address: 'contractor@example.com',
          snippet: 'Earlier update',
          sent_at: new Date(Date.now() - 2 * HOUR).toISOString(),
        },
        { id: email.id },
      ],
    }
    store.messageBodies.set(email.id, body)
    store.fetchMessageBody.mockResolvedValue(body)
    wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    await vi.waitFor(() => expect(store.isOpenSummaryLoading).toBe(true))
    const summary = wrapper.find('.ni-reader-subject + .ni-thread-summary')
    expect(summary.text()).toContain('Summarizing thread…')
    expect(summary.find('.ni-summary-spinner').exists()).toBe(true)
    expect(wrapper.find('.ni-summarize-btn').exists()).toBe(false)

    resolveSummary({
      ok: true,
      json: async () => ({
        summary: 'The contractor confirmed the Tuesday delivery.\nNo reply is needed.',
        threadId: 'thread-1',
        latestMessageId: email.id,
      }),
    })
    await vi.waitFor(() => expect(store.isOpenSummaryLoading).toBe(false))

    expect(summary.exists()).toBe(true)
    expect(summary.find('.ni-thread-summary-text').text()).toBe(
      'The contractor confirmed the Tuesday delivery. No reply is needed.',
    )
    expect(wrapper.find('.ni-reader-subject .ni-ai-generated-icon').text()).toBe('auto_awesome')
    expect(wrapper.find('.ni-row .ni-ai-generated-icon').text()).toBe('auto_awesome')
  })

  it('restores a fresh saved thread summary without requesting it again', async () => {
    const email = store.traditionalEmails[0]
    const body = {
      threadId: 'thread-1',
      threadLatestMessageId: email.id,
      thread: [
        {
          id: 'earlier',
          from_name: 'Contractor',
          from_address: 'contractor@example.com',
          snippet: 'Earlier update',
          sent_at: new Date(Date.now() - 2 * HOUR).toISOString(),
        },
        { id: email.id },
      ],
    }
    store.messageBodies.set(email.id, body)
    store.threadSummaries.set('thread-1', 'A previously saved summary.')
    store.fetchMessageBody.mockResolvedValue(body)
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ drafts: [] }) }),
    )
    wrapper = mountView()

    await wrapper.find('.ni-row').trigger('click')

    const summary = wrapper.find('.ni-thread-summary')
    expect(summary.text()).toContain('A previously saved summary.')
    expect(fetch.mock.calls.some(([url]) => url === `${AI_API_URL}/summarize`)).toBe(false)
  })
})

describe('TraditionalInboxView placeholder controls (rage-click fix)', () => {
  let store

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    toastStore = useToastStore()
    store.traditionalEmails = [makeEmail('today-1', Date.now() - HOUR)]
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('rows offer no Snooze action', () => {
    const wrapper = mountView()

    expect(wrapper.find('.ni-row [title="Snooze"]').exists()).toBe(false)
  })

  it('shows remote images by default only for Important mail', async () => {
    store.traditionalEmails = [
      { ...makeEmail('plain-1', Date.now() - HOUR), hasHtml: true },
      { ...makeEmail('urgent-1', Date.now() - 2 * HOUR), hasHtml: true, isPriority: true },
    ]
    const wrapper = mountView()

    // The Important tab is exclusive, so open each email directly rather
    // than through whichever tab lists it.
    store.openReader(store.traditionalEmails[0])
    await nextTick()
    expect(wrapper.findComponent(EmailBody).props('showImages')).toBe(false)

    store.openReader(store.traditionalEmails[1])
    await nextTick()
    expect(wrapper.findComponent(EmailBody).props('showImages')).toBe(true)
  })

  it('shows remote images by default for mail from an accepted sender', async () => {
    store.traditionalEmails = [
      { ...makeEmail('known-1', Date.now() - HOUR), hasHtml: true },
      {
        ...makeEmail('held-1', Date.now() - 2 * HOUR),
        hasHtml: true,
        screeningStatus: 'held',
      },
    ]
    const senders = useSendersStore()
    const wrapper = mountView()

    store.openReader(store.traditionalEmails[0])
    await nextTick()
    expect(wrapper.findComponent(EmailBody).props('showImages')).toBe(false)
    // The reader's sender lookup resolves to an accepted (domain) decision.
    senders.known['sender-known-1@example.com'] = 'accepted'
    await nextTick()
    expect(wrapper.findComponent(EmailBody).props('showImages')).toBe(true)

    // Held mail stays blocked even if its sender reads as accepted.
    senders.known['sender-held-1@example.com'] = 'accepted'
    store.openReader(store.traditionalEmails[1])
    await nextTick()
    expect(wrapper.findComponent(EmailBody).props('showImages')).toBe(false)
  })

  it('the reader offers Forward beside Reply', async () => {
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    const reader = wrapper.find('.ni-reader')
    expect(reader.find('[title="Forward"]').exists()).toBe(true)

    const pills = reader.findAll('.ni-reader-footer .ni-pill-btn')
    expect(pills).toHaveLength(3)
    expect(pills[0].text()).toContain('Reply')
    expect(pills[1].text()).toContain('Forward')
    expect(pills[2].text()).toContain('Ask ChatGPT')
  })

  it('keeps Ask ChatGPT disabled until the full body has loaded', async () => {
    const email = store.traditionalEmails[0]
    store.messageBodies.delete(email.id)
    vi.spyOn(store, 'fetchMessageBody').mockReturnValue(new Promise(() => {}))
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    const header = wrapper.find('.ni-reader [aria-label="Ask ChatGPT"]')
    const pill = wrapper
      .findAll('.ni-reader-footer .ni-pill-btn')
      .find((button) => button.text().includes('Ask ChatGPT'))
    expect(header.attributes('disabled')).toBeDefined()
    expect(pill.attributes('disabled')).toBeDefined()
    expect(pill.attributes('title')).toContain('loading')
    await pill.trigger('click')
    expect(open).not.toHaveBeenCalled()

    store.messageBodies.set(email.id, { html: null, text: 'Full body', attachments: [] })
    await nextTick()
    expect(pill.attributes('disabled')).toBeUndefined()
    await pill.trigger('click')
    expect(open).toHaveBeenCalledTimes(1)
    expect(new URL(open.mock.calls[0][0]).searchParams.get('prompt')).toContain('Full body')
    open.mockRestore()
  })

  it('Ask ChatGPT opens a new tab with the open email prefilled', async () => {
    const email = store.traditionalEmails[0]
    store.messageBodies.set(email.id, {
      html: '<p>Original <strong>message</strong></p>',
      text: 'Original message',
      attachments: [],
    })
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    expect(wrapper.find('.ni-reader [title="Ask ChatGPT"]').exists()).toBe(true)
    const ask = wrapper
      .findAll('.ni-reader-footer .ni-pill-btn')
      .find((button) => button.text().includes('Ask ChatGPT'))
    await ask.trigger('click')

    expect(open).toHaveBeenCalledTimes(1)
    const [href, target, features] = open.mock.calls[0]
    expect(target).toBe('_blank')
    expect(features).toBe('noopener')
    const url = new URL(href)
    expect(url.origin).toBe('https://chatgpt.com')
    const prompt = url.searchParams.get('prompt')
    expect(prompt).toContain(`Subject: ${email.subject}`)
    expect(prompt).toContain('Original message')
    expect(prompt).not.toContain('<strong>')
    expect(store.isComposerActive).toBe(false)
    open.mockRestore()
  })

  it('opens a forward draft with a quoted body and downloadable attachments', async () => {
    const email = store.traditionalEmails[0]
    store.messageBodies.set(email.id, {
      html: '<p>Original <strong>message</strong></p><script>alert(1)</script>',
      text: 'Original message',
      attachments: [
        {
          id: 'att-1',
          filename: 'plan.pdf',
          content_type: 'application/pdf',
          size_bytes: 2048,
          downloadable: true,
        },
        {
          id: 'legacy-att',
          filename: 'legacy.txt',
          downloadable: false,
        },
      ],
    })
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    const forward = wrapper
      .findAll('.ni-reader-footer .ni-pill-btn')
      .find((button) => button.text().includes('Forward'))
    await forward.trigger('click')

    expect(store.isComposerActive).toBe(true)
    expect(store.composerTo).toBe('')
    expect(store.composerSubject).toBe(`Fwd: ${email.subject}`)
    expect(store.composerTextArea).toContain('---------- Forwarded message ----------')
    expect(store.composerTextArea).toContain('> Original message')
    expect(store.composerHtml).toContain('<blockquote><p>Original <strong>message</strong></p>')
    expect(store.composerHtml).not.toContain('<script')
    expect(store.composerAttachments).toEqual([
      expect.objectContaining({ id: 'att-1', filename: 'plan.pdf' }),
    ])
  })

  it('keeps an existing draft as a tab, and never creates a truncated forward', async () => {
    const email = store.traditionalEmails[0]
    store.messageBodies.set(email.id, { html: null, text: 'Original', attachments: [] })
    store.openComposer()
    store.composerSubject = 'My draft'
    store.composerHtml = '<p>My draft</p>'
    store.composerTextArea = 'My draft'
    const notify = vi.spyOn(toastStore, 'notify')
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    const forward = wrapper
      .findAll('.ni-reader-footer .ni-pill-btn')
      .find((button) => button.text().includes('Forward'))

    await forward.trigger('click')

    // The forward takes the composer; the draft waits in the window dock.
    expect(store.composerSubject).toBe(`Fwd: ${email.subject}`)
    expect(store.dockTabs.map((tab) => tab.snapshot?.html ?? null)).toEqual([
      '<p>My draft</p>',
      null,
    ])

    store.closeComposer()
    store.messageBodies.delete(email.id)
    vi.spyOn(store, 'fetchMessageBody').mockResolvedValue(null)
    await forward.trigger('click')

    expect(store.isComposerActive).toBe(false)
    expect(notify).toHaveBeenCalledWith('Could not load the original email to forward.', 'error')
    // This file shares one pinia: the tab must not outlive the test.
    store.dockTabs = []
  })

  it('keeps the working reader controls', async () => {
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    const reader = wrapper.find('.ni-reader')
    expect(reader.find('[title="Reply"]').exists()).toBe(true)
    // Reply all only appears for messages with more than one contact.
    expect(reader.find('[title="Reply all"]').exists()).toBe(false)
    expect(reader.find('[title="Star"]').exists()).toBe(true)
    expect(reader.find('[title="Done"]').exists()).toBe(true)
    expect(reader.find('[title="Snooze"]').exists()).toBe(true)
    expect(reader.find('[title="More"]').exists()).toBe(true)
    expect(reader.find('[title="Close"]').exists()).toBe(false)
    expect(reader.find('[title="Previous"]').exists()).toBe(false)
    expect(reader.find('[title="Next"]').exists()).toBe(false)
  })
})

describe("TraditionalInboxView 'd' archive shortcut", () => {
  let store
  let wrapper

  function pressD(init = {}) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true, ...init }))
  }

  beforeEach(async () => {
    setActivePinia(createPinia())
    store = useInboxStore()
    toastStore = useToastStore()
    store.traditionalEmails = [makeEmail('today-1', Date.now() - HOUR)]
    vi.spyOn(store, 'archiveEmail')
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
    wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
  })

  afterEach(() => {
    wrapper.unmount()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("archives the open email when 'd' is pressed and closes the reader when it was the only email", () => {
    pressD()

    expect(store.archiveEmail).toHaveBeenCalledTimes(1)
    expect(store.archiveEmail.mock.calls[0][0].id).toBe('today-1')
    expect(store.openEmailId).toBe(null)
  })

  it('keeps the reader open when the keyboard shortcuts help is closed by a click', () => {
    // The help's close button and backdrop are outside the reader; closing it
    // unmounts it, so the exemption must hold for a click that removes it.
    const overlay = document.createElement('div')
    overlay.className = 'ks-overlay'
    const close = document.createElement('button')
    overlay.append(close)
    document.body.append(overlay)
    close.addEventListener('click', () => overlay.remove())

    close.click()
    expect(store.openEmailId).toBe('today-1')

    document.body.click()
    expect(store.openEmailId).toBe(null)
  })

  it('keeps the reader open for clicks on the bucket and its header button', () => {
    // A bucket row opens an email by the time this listener sees the same
    // click, and a glance at the bucket should not close what is being read.
    const panel = document.createElement('section')
    panel.className = 'bucket-panel'
    const row = document.createElement('a')
    panel.append(row)
    const trigger = document.createElement('button')
    trigger.className = 'bucket-trigger'
    document.body.append(panel, trigger)

    row.click()
    trigger.click()
    expect(store.openEmailId).toBe('today-1')

    document.body.click()
    expect(store.openEmailId).toBe(null)
    panel.remove()
    trigger.remove()
  })

  it("keeps 'd' working when a message is opened while a text field was focused", async () => {
    // Reproduces opening a search result: focus is in the search input, and the
    // clicked row is a non-focusable div, so focus would otherwise stay there
    // and swallow 'd' as typing.
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()

    await wrapper.find('.ni-row').trigger('click') // opens the reader

    // The keydown originates from whatever is focused now.
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }))
    expect(store.archiveEmail).toHaveBeenCalled()

    input.remove()
  })

  it("archives the open email when 'd' is pressed inside its HTML body", async () => {
    await vi.waitFor(() => expect(store.bodyLoadingId).toBe(null))
    store.messageBodies.set('today-1', {
      html: '<p><a href="https://example.com">Open link</a></p>',
      text: 'Open link',
    })
    await wrapper.vm.$nextTick()

    const forwarded = new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true })
    wrapper.findComponent(EmailBody).vm.$emit('keydown', forwarded)

    expect(store.archiveEmail).toHaveBeenCalledTimes(1)
    expect(store.archiveEmail.mock.calls[0][0].id).toBe('today-1')
    // COOKIE-WEB-1M: shortcut guards call target.closest(), which only an
    // element has.
    expect(forwarded.target).toBeInstanceOf(Element)
  })

  it('advances to the next email in the list after archiving', async () => {
    store.traditionalEmails = [
      makeEmail('today-1', Date.now() - HOUR),
      makeEmail('today-2', Date.now() - 2 * HOUR),
      makeEmail('today-3', Date.now() - 3 * HOUR),
    ]
    await wrapper.vm.$nextTick()
    await wrapper.findAll('.ni-row')[0].trigger('click')

    pressD()

    expect(store.archiveEmail.mock.calls[0][0].id).toBe('today-1')
    expect(store.openEmailId).toBe('today-2')
  })

  it('expands the date group when auto-advance crosses into another day', async () => {
    store.traditionalEmails = [
      makeEmail('today-1', Date.now() - HOUR),
      makeEmail('yesterday-1', Date.now() - DAY),
    ]
    await wrapper.vm.$nextTick()

    const yesterdayHeader = wrapper
      .findAll('.ni-group-header')
      .find((header) => header.text().includes('Yesterday'))
    expect(yesterdayHeader.attributes('aria-expanded')).toBe('false')
    await wrapper.find('.ni-row').trigger('click')

    pressD()
    await wrapper.vm.$nextTick()

    expect(store.openEmailId).toBe('yesterday-1')
    expect(yesterdayHeader.attributes('aria-expanded')).toBe('true')
    expect(wrapper.findAll('.ni-row').map((row) => row.text())).toContainEqual(
      expect.stringContaining('Subject yesterday-1'),
    )
  })

  it('falls back to the previous email when the archived one was last', async () => {
    store.traditionalEmails = [
      makeEmail('today-1', Date.now() - HOUR),
      makeEmail('today-2', Date.now() - 2 * HOUR),
    ]
    await wrapper.vm.$nextTick()
    await wrapper.findAll('.ni-row')[1].trigger('click')

    pressD()

    expect(store.archiveEmail.mock.calls[0][0].id).toBe('today-2')
    expect(store.openEmailId).toBe('today-1')
  })

  it('does nothing when no email is open', () => {
    store.closeReader()

    pressD()

    expect(store.archiveEmail).not.toHaveBeenCalled()
  })

  it("ignores 'd' typed into an input or textarea", () => {
    const textarea = document.createElement('textarea')
    document.body.appendChild(textarea)
    try {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }))
    } finally {
      textarea.remove()
    }

    expect(store.archiveEmail).not.toHaveBeenCalled()
  })

  it("ignores 'd' while the command palette is open", () => {
    store.isCommandPaletteOpen = true

    pressD()

    expect(store.archiveEmail).not.toHaveBeenCalled()
  })

  it("ignores auto-repeated 'd' events from a held key (one press = one archive)", async () => {
    // With auto-advance, each archive opens the next (unseen) email — a held
    // key must not chain-archive mail the user never looked at.
    store.traditionalEmails = [
      makeEmail('today-1', Date.now() - HOUR),
      makeEmail('today-2', Date.now() - 2 * HOUR),
      makeEmail('today-3', Date.now() - 3 * HOUR),
    ]
    await wrapper.vm.$nextTick()
    await wrapper.findAll('.ni-row')[0].trigger('click')

    pressD()
    pressD({ repeat: true })
    pressD({ repeat: true })

    expect(store.archiveEmail).toHaveBeenCalledTimes(1)
    expect(store.openEmailId).toBe('today-2')
  })

  it("ignores 'd' with a modifier key held (browser shortcuts like Cmd+D)", () => {
    pressD({ metaKey: true })
    pressD({ ctrlKey: true })
    pressD({ altKey: true })

    expect(store.archiveEmail).not.toHaveBeenCalled()
  })
})

describe('TraditionalInboxView as a reader without its list', () => {
  let store
  let wrapper

  function press(key) {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  }

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    toastStore = useToastStore()
    store.traditionalEmails = [
      makeEmail('inbox-1', Date.now() - HOUR),
      makeEmail('inbox-2', Date.now() - 2 * HOUR),
    ]
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
  })

  afterEach(() => {
    wrapper.unmount()
    vi.restoreAllMocks()
  })

  it('shows only the reading panel and loads no list of its own', async () => {
    store.traditionalEmails = []
    const load = vi.spyOn(store, 'loadEmails').mockResolvedValue()
    wrapper = mountView({ props: { readerOnly: true } })

    expect(load).not.toHaveBeenCalled()
    expect(wrapper.find('#traditionalInboxView').exists()).toBe(false)
    expect(wrapper.find('.ni-tabs-row').exists()).toBe(false)
    expect(wrapper.find('.ni-list').exists()).toBe(false)
    expect(wrapper.find('.ni-inbox-zero').exists()).toBe(false)
    expect(wrapper.find('.ni-reader').exists()).toBe(false)

    store.openReader(makeEmail('found-1', Date.now() - 30 * DAY), { linked: true })
    await nextTick()
    expect(wrapper.get('.ni-reader').text()).toContain('Subject found-1')
    expect(wrapper.find('.ni-row').exists()).toBe(false)
  })

  it('closes after Done rather than moving on to inbox mail', async () => {
    wrapper = mountView({ props: { readerOnly: true } })
    store.openReader(store.traditionalEmails[0], { linked: true })
    await nextTick()

    press('d')

    expect(store.traditionalEmails.map((email) => email.id)).toEqual(['inbox-2'])
    expect(store.openEmailId).toBe(null)
  })

  it('leaves the arrow and Enter keys to the page while nothing is open', () => {
    // Views left mounted by earlier tests still listen on the document, so
    // this one's own listener is called instead of dispatching the keys.
    const listen = vi.spyOn(document, 'addEventListener')
    wrapper = mountView({ props: { readerOnly: true } })
    const onKeydown = listen.mock.calls.find(([type]) => type === 'keydown')[1]

    for (const key of ['ArrowDown', 'Enter']) {
      const event = new KeyboardEvent('keydown', { key, cancelable: true })
      onKeydown(event)
      expect(event.defaultPrevented).toBe(false)
    }
    expect(store.openEmailId).toBe(null)
  })

  it('does not step through inbox mail with the arrow keys, and Escape closes it', async () => {
    wrapper = mountView({ props: { readerOnly: true } })
    store.openReader(store.traditionalEmails[0], { linked: true })
    await nextTick()

    press('ArrowDown')
    expect(store.openEmailId).toBe('inbox-1')

    press('Escape')
    expect(store.openEmailId).toBe(null)
  })

  it('keeps reading an email that moves to another inbox tab', async () => {
    const [first] = store.traditionalEmails
    store.inboxTab = 'other'
    wrapper = mountView({ props: { readerOnly: true } })
    store.openReader(first)
    await nextTick()

    // Reclassified while open, it leaves the Other tab for Important: with
    // the list on show the reader would close along with its row.
    first.isPriority = true
    await nextTick()

    expect(store.openEmailId).toBe('inbox-1')
    expect(wrapper.find('.ni-reader').exists()).toBe(true)
  })
})

describe('reader recipient tooltip', () => {
  it.each([false, true])('shows full To addresses for isSent=%s', async (isSent) => {
    setActivePinia(createPinia())
    const store = useInboxStore()
    toastStore = useToastStore()
    const email = {
      ...makeEmail('recipient-tooltip', Date.now() - HOUR),
      isSent,
      recipients: {
        to: [
          { name: 'Billing', address: 'billing@example.com' },
          { name: 'Accounts', address: 'accounts@example.com' },
        ],
        cc: [{ name: 'Other', address: 'other@example.com' }],
      },
    }
    store.traditionalEmails = [email]
    store.messageBodies.set(email.id, { thread: [], attachments: [] })
    const wrapper = mountView()
    try {
      store.openReader(email)
      await flushPromises()
      expect(wrapper.get('.ni-email-to').attributes('title')).toBe(
        'billing@example.com, accounts@example.com',
      )
    } finally {
      wrapper.unmount()
    }
  })
})

describe('TraditionalInboxView list and reader action coverage', () => {
  let store
  let wrapper
  const label = { id: 'home', name: 'Home', color: '#123456' }
  const category = { id: 'work', name: 'Work', color: '#654321' }

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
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
  async function reader() {
    wrapper = mountView()
    await wrapper.get('.ni-row').trigger('click')
    await flushPromises()
  }

  it('toggles an applied reader label and clears its category', async () => {
    store.labels = [label]
    store.traditionalEmails[0].labels = [label]
    store.traditionalEmails[0].category = category
    store.categories = [category]
    vi.spyOn(store, 'toggleMessageLabel').mockResolvedValue()
    vi.spyOn(store, 'setMessageCategory').mockResolvedValue()
    await reader()
    await openMoreMenu(wrapper)
    await wrapper.get('[title="Tag"]').trigger('click')
    const applied = wrapper.get('[role="menuitemcheckbox"]')
    expect(applied.attributes('aria-checked')).toBe('true')
    await applied.trigger('click')
    expect(store.toggleMessageLabel).toHaveBeenCalledWith(store.openEmail, label)
    await openMoreMenu(wrapper)
    await wrapper.get('[aria-label="Set category"]').trigger('click')
    await button(wrapper.get('.ni-tag-menu'), 'No category').trigger('click')
    expect(store.setMessageCategory).toHaveBeenCalledWith(store.openEmail, null)
  })

  it.each(['set', 'clear'])(
    'reports a failed %s reminder without losing the reader',
    async (action) => {
      store.traditionalEmails[0].isSent = true
      store.traditionalEmails[0].followUpAt = new Date(Date.now() + DAY).toISOString()
      vi.spyOn(store, 'setMessageFollowUp').mockRejectedValue(new Error('Unavailable'))
      await reader()
      await openMoreMenu(wrapper)
      await button(wrapper.get('.ni-more-menu'), 'Remind me').trigger('click')
      if (action === 'set')
        await button(wrapper.get('.ni-more-wrap .ni-schedule-menu'), 'Tomorrow').trigger('click')
      else
        await button(wrapper.get('.ni-more-wrap .ni-schedule-menu'), 'Clear reminder').trigger(
          'click',
        )
      await flushPromises()
      expect(toastStore.notify).toHaveBeenCalledWith(
        action === 'set'
          ? 'Failed to set reminder. The thread may already have a reply.'
          : 'Failed to clear reminder.',
        'error',
      )
      expect(store.openEmailId).toBe('one')
    },
  )

  it('downloads only available message attachments', async () => {
    const available = {
      id: 'a1',
      filename: 'invoice.pdf',
      content_type: 'application/pdf',
      size_bytes: 2048,
      downloadable: true,
    }
    const unavailable = { id: 'a2', filename: '', downloadable: false }
    store.messageBodies.set('one', {
      text: 'Body',
      attachments: [available, unavailable],
      thread: [],
    })
    vi.spyOn(store, 'downloadAttachment').mockResolvedValue()
    await reader()
    const attachments = wrapper.findAll('.ni-attachment')
    expect(attachments[0].text()).toContain('invoice.pdf')
    expect(attachments[1].text()).toContain('Attachment')
    // The box sits above the conversation, not at the foot of the email's card.
    expect(wrapper.find('.ni-email-card .ni-attachments').exists()).toBe(false)
    const box = wrapper.get('.ni-attachments').element
    const thread = wrapper.get('.ni-conversation').element
    const position = box.compareDocumentPosition(thread)
    expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await attachments[0].trigger('click')
    await attachments[1].trigger('click')
    expect(store.downloadAttachment).toHaveBeenCalledExactlyOnceWith(available)
  })

  it('keeps the reader open for a click inside the Save to Documents picker, which sits outside it', async () => {
    await reader()
    const dialog = document.createElement('dialog')
    dialog.className = 'save-documents-dialog'
    dialog.innerHTML = '<button type="button">Projects</button>'
    document.body.append(dialog)

    dialog.querySelector('button').click()
    await nextTick()

    expect(store.openEmailId).not.toBeNull()
    dialog.remove()
  })

  it('offers Save to Documents beside a stored attachment of the open email only', async () => {
    store.messageBodies.set('one', {
      text: 'Body',
      attachments: [
        { id: 'a1', filename: 'invoice.pdf', size_bytes: 2048, downloadable: true },
        { id: 'a2', filename: 'lost.pdf', downloadable: false },
      ],
      thread: [],
    })
    vi.spyOn(store, 'downloadAttachment').mockResolvedValue()
    await reader()

    const groups = wrapper.findAll('.ni-attachments-top .ni-attachment-group')
    expect(groups).toHaveLength(2)
    const save = groups[0].get('.save-documents-button')
    expect(save.attributes('aria-label')).toBe('Save invoice.pdf to Documents')
    expect(groups[1].find('.save-documents-button').exists()).toBe(false)
    // Saving is its own button: pressing it does not download the file.
    await save.trigger('click')
    expect(store.downloadAttachment).not.toHaveBeenCalled()
  })
})
