import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { AUTH0_INJECTION_KEY } from '@auth0/auth0-vue'

import AIInboxView from '../AIInboxView.vue'
import { useInboxStore } from '../../stores/inbox'
import { useToastStore } from '../../stores/toasts'
import {
  CALENDARS_ENDPOINT,
  calendarEventsUrl,
  resetCalendarsStateForTests,
} from '../../composables/useCalendars'
import { resetTodayCalendarEventsForTests } from '../../composables/useTodayCalendarEvents'

// Triage rows link into the inbox, so the view needs a router to render.
function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'ai-inbox', component: { template: '<div />' } },
      { path: '/inbox', name: 'traditional-inbox', component: { template: '<div />' } },
      { path: '/commitments', name: 'commitments', component: { template: '<div />' } },
      { path: '/tasks', name: 'tasks', component: { template: '<div />' } },
      { path: '/calendar', name: 'calendar', component: { template: '<div />' } },
    ],
  })
}

// Every view is torn down after its test: the today's-events state is shared
// at module level, so a view left mounted would keep reacting to the next
// test's events and fetch stub (and load the calendar list on its behalf).
let mounted = []
afterEach(() => {
  mounted.splice(0).forEach((wrapper) => {
    if (!wrapper.vm.$.isUnmounted) wrapper.unmount()
  })
})

function mountView({ user = { name: 'Allister Antosik' }, ...options } = {}) {
  // useAuth0() is inject()-based, so providing under its key feeds the view a
  // signed-in user through the real interface.
  const wrapper = mount(AIInboxView, {
    global: {
      plugins: [makeRouter()],
      provide: { [AUTH0_INJECTION_KEY]: { user: ref(user) } },
    },
    ...options,
  })
  mounted.push(wrapper)
  return wrapper
}

function rowsOf(wrapper) {
  return wrapper.get('[data-testid="task-rows"]').findAll('.todo-row')
}

// A fresh copy per test: completing a priority group mutates its items.
const DIGEST = () => ({
  overview: 'One reply needs you and one message is worth reviewing.',
  created_at: '2026-08-03T05:00:00.000Z',
  topics: [
    {
      emoji: '↩️',
      title: 'Reply Needed',
      items: [
        {
          message_id: 'msg-1',
          headline: 'Contractor needs the floor-plan choice',
          note: 'They need a decision today. Suggested: confirm the bay-window option.',
          unread: true,
        },
        { message_id: 'msg-2', headline: 'Claim', note: 'Processed.', unread: false },
      ],
    },
    {
      emoji: '👀',
      title: 'Review',
      items: [
        { message_id: 'msg-3', headline: 'Practice moved', note: 'West Side Park.', unread: false },
      ],
    },
  ],
  noise: {
    count: 3,
    categories: [
      { category: 'marketing', count: 2 },
      { category: 'automated', count: 1 },
    ],
  },
})

describe('AIInboxView (AI Today)', () => {
  it('shows a loading state while the day is being prepared', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {})),
    )
    vi.spyOn(store, 'authHeaders').mockResolvedValue({})
    store.tasksLoaded = false

    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.find('[data-testid="today-loading"]').exists()).toBe(true)
  })

  it('shows an error with a retry when the day fails to load', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))
    vi.spyOn(store, 'authHeaders').mockResolvedValue({})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    store.tasksLoaded = false

    const wrapper = mountView()
    await flushPromises()

    const error = wrapper.get('[data-testid="today-error"]')
    expect(error.text()).toContain('Could not load')
    const loadTasks = vi.spyOn(store, 'loadTasks').mockResolvedValue()
    await error.get('button').trigger('click')
    expect(loadTasks).toHaveBeenCalledWith({ force: true })
  })

  let store

  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    store = useInboxStore()
    // Short-circuit onMounted's loadTasks() so it never hits the network.
    store.tasksLoaded = true
    store.tasks = []
    store.digest = null
    store.news = null
  })

  it('greets the signed-in user by first name with the counters', () => {
    store.tasks = [{ id: 'task-1', source: 'task', content: 'Book dentist', url: null }]
    store.digest = DIGEST()

    const greeting = mountView().get('.ai-greeting').text()
    expect(greeting).toContain('Hi Allister!')
    expect(greeting).not.toContain('Antosik')
    expect(greeting).toContain('1 to-dos')
    expect(greeting).toContain('2 priority groups')
  })

  it('greets by nickname when Auth0 filled name with the email address', () => {
    const greeting = mountView({
      user: { name: 'allisteraall@gmail.com', nickname: 'Allister' },
    })
      .get('.ai-greeting')
      .text()

    expect(greeting).toContain('Hi Allister!')
    expect(greeting).not.toContain('@')
  })

  it('greets without a name rather than printing an email address', () => {
    const greeting = mountView({ user: { name: 'allisteraall@gmail.com' } })
      .get('.ai-greeting')
      .text()

    expect(greeting).toContain('Hi!')
    expect(greeting).not.toContain('@')
  })

  it('hides the to-dos card entirely when nothing was gathered', () => {
    const wrapper = mountView()
    expect(wrapper.find('[data-testid="todo-card"]').exists()).toBe(false)
    expect(wrapper.get('.ai-greeting').text()).not.toContain('to-dos')
  })

  // The counters are the headline, so a zero has nothing to say.
  it('drops the whole sentence when both counters are zero', () => {
    const greeting = mountView().get('.ai-greeting').text()

    expect(greeting).toContain('Hi Allister!')
    expect(greeting).not.toContain('You have')
    expect(greeting).not.toContain('0')
  })

  it('names only the to-dos when there are no priority groups', () => {
    store.tasks = [{ id: 'task-1', source: 'task', content: 'Book dentist', url: null }]
    const greeting = mountView().get('.ai-greeting').text()

    expect(greeting).toContain('You have')
    expect(greeting).toContain('1 to-dos')
    expect(greeting).toContain('to work through')
    expect(greeting).not.toContain('priority group')
    expect(greeting).not.toContain('and')
  })

  it('names only the priority groups when there are no to-dos', () => {
    store.digest = DIGEST()
    const greeting = mountView().get('.ai-greeting').text()

    expect(greeting).toContain('2 priority groups')
    expect(greeting).not.toContain('to-dos')
  })

  it('renders the priority tiers with a source count and unread dots', () => {
    store.digest = DIGEST()
    const wrapper = mountView()

    const titles = wrapper.findAll('.topic-title').map((t) => t.text())
    expect(titles).toEqual(['↩️ Reply Needed', '👀 Review'])
    expect(wrapper.get('.ai-greeting').text()).toContain('2 priority groups')

    const replyNeeded = wrapper.findAll('.topic-section')[0]
    expect(replyNeeded.text()).toContain(
      'Contractor needs the floor-plan choice – They need a decision today. Suggested: confirm the bay-window option.',
    )
    expect(replyNeeded.get('.topic-meta').text()).toContain('2 sources')
    // Only the still-unread message keeps a dot.
    expect(replyNeeded.findAll('.unread-dot')).toHaveLength(1)

    // Already-read mail can still be marked Done.
    const review = wrapper.findAll('.topic-section')[1]
    expect(review.get('.topic-meta').text()).toContain('1 source')
    expect(review.get('.topic-action-btn').text()).toBe('Mark all emails as Done')
  })

  it('explains the triage and summarizes Noise without listing those messages', () => {
    store.digest = DIGEST()
    const wrapper = mountView()

    expect(wrapper.get('.triage-overview').text()).toBe(
      'One reply needs you and one message is worth reviewing.',
    )
    const noise = wrapper.get('[data-testid="triage-noise"]').text()
    expect(noise).toContain('3 emails classified as Noise')
    expect(noise).toContain('2 marketing · 1 automated')
    expect(noise).toContain('nothing was archived or deleted')
  })

  it('hides the triage card entirely when no digest has been written', () => {
    const wrapper = mountView()
    expect(wrapper.find('[data-testid="triage-card"]').exists()).toBe(false)
    expect(wrapper.get('.ai-greeting').text()).not.toContain('priority group')
  })

  // Noise-only and overview-only digests still have something to say, so the
  // card stays even with no priority group in it.
  it('keeps the triage card for a digest that is only noise', () => {
    store.digest = { ...DIGEST(), overview: null, topics: [] }
    const wrapper = mountView()

    expect(wrapper.find('[data-testid="triage-card"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="triage-noise"]').text()).toContain('3 emails')
  })

  it('renders the news round-up with links, notes and meta', () => {
    store.news = {
      created_at: '2026-08-04T05:00:00.000Z',
      sections: [
        {
          emoji: '📰',
          title: 'UK headlines',
          items: [
            {
              title: 'Storm warning',
              url: 'https://bbc.co.uk/news/9',
              description: 'Wind',
              note: '',
              meta: '10:00',
            },
          ],
        },
        {
          emoji: '💻',
          title: 'GitHub',
          items: [
            {
              title: 'acme/rocket',
              url: 'https://github.com/acme/rocket',
              description: 'Fast things',
              note: 'Rust, which you follow',
              meta: 'Rust · ★ 1200',
            },
          ],
        },
      ],
    }

    const wrapper = mountView()
    const sections = wrapper.get('[data-testid="news-sections"]').findAll('.topic-section')
    expect(sections.map((s) => s.get('.topic-title').text())).toEqual([
      '📰 UK headlines',
      '💻 GitHub',
    ])

    // Headlines carry no personalisation note, since they are never ranked.
    expect(sections[0].find('.news-note').exists()).toBe(false)

    const link = sections[1].get('a.news-link')
    expect(link.attributes('href')).toBe('https://github.com/acme/rocket')
    expect(link.attributes('target')).toBe('_blank')
    expect(link.attributes('rel')).toContain('noopener')
    expect(sections[1].text()).toContain('Fast things')
    expect(sections[1].get('.news-note').text()).toBe('Rust, which you follow')
    expect(sections[1].get('.news-meta').text()).toBe('Rust · ★ 1200')
  })

  it('collapses The World Today with an accessible header control', async () => {
    store.news = {
      sections: [
        {
          emoji: '💻',
          title: 'GitHub',
          items: [{ title: 'acme/rocket', url: 'https://github.com/acme/rocket' }],
        },
      ],
    }
    const wrapper = mountView()
    const toggle = wrapper.get('[data-testid="world-today-toggle"]')

    expect(toggle.text()).toContain('The World Today')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(wrapper.find('[data-testid="news-sections"]').exists()).toBe(true)

    await toggle.trigger('click')

    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(toggle.attributes('aria-label')).toBe('Expand The World Today')
    expect(wrapper.find('[data-testid="news-sections"]').exists()).toBe(false)
  })

  it('restores The World Today collapsed state on the next visit', async () => {
    const firstVisit = mountView()
    await firstVisit.get('[data-testid="world-today-toggle"]').trigger('click')
    expect(localStorage.getItem('cookie-world-today-collapsed')).toBe('true')
    firstVisit.unmount()

    const nextVisit = mountView()

    expect(nextVisit.get('[data-testid="world-today-toggle"]').attributes('aria-expanded')).toBe(
      'false',
    )
    expect(nextVisit.find('[data-testid="news-empty"]').exists()).toBe(false)
  })

  it('still mounts and toggles The World Today when storage is blocked', async () => {
    const blocked = () => {
      throw new DOMException('Storage disabled', 'SecurityError')
    }
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked)

    try {
      const wrapper = mountView()
      const toggle = wrapper.get('[data-testid="world-today-toggle"]')
      expect(toggle.attributes('aria-expanded')).toBe('true')

      await toggle.trigger('click')
      expect(toggle.attributes('aria-expanded')).toBe('false')
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('shows a news empty state pointing at the settings pane', () => {
    const wrapper = mountView()
    expect(wrapper.find('[data-testid="news-sections"]').exists()).toBe(false)
    const empty = wrapper.get('[data-testid="news-empty"]').text()
    expect(empty).toContain('Settings → Personalisation')
    expect(empty).toContain('News Picks in Automations')
  })

  it('marks a group done, including read mail, and hides it', async () => {
    store.digest = DIGEST()
    const updateMessage = vi.spyOn(store, 'updateMessage').mockResolvedValue({ ok: true })
    const notify = vi.spyOn(useToastStore(), 'notify')
    const wrapper = mountView()
    await wrapper.findAll('.topic-section')[0].get('.topic-action-btn').trigger('click')
    await flushPromises()
    expect(updateMessage).toHaveBeenCalledTimes(2)
    expect(updateMessage).toHaveBeenCalledWith('msg-2', { is_archived: true, is_unread: false })
    expect(notify).toHaveBeenCalledWith('Marked 2 emails done.')
    expect(wrapper.findAll('.topic-title').map((t) => t.text())).toEqual(['👀 Review'])
  })

  it('hides pending group actions and restores failed rows for retry', async () => {
    store.digest = DIGEST()
    let rejectUpdate
    const pending = new Promise((_, reject) => {
      rejectUpdate = reject
    })
    const updateMessage = vi.spyOn(store, 'updateMessage').mockReturnValue(pending)
    const wrapper = mountView()
    await wrapper.findAll('.topic-section')[0].get('.topic-action-btn').trigger('click')
    expect(
      wrapper.find('[aria-label="Mark done: Contractor needs the floor-plan choice"]').exists(),
    ).toBe(false)
    expect(wrapper.findAll('.topic-title').map((t) => t.text())).toEqual(['👀 Review'])
    expect(updateMessage).toHaveBeenCalledTimes(2)
    rejectUpdate(new Error('offline'))
    await flushPromises()
    expect(wrapper.findAll('.topic-section')[0].findAll('.topic-catchup-row')).toHaveLength(2)
    expect(
      wrapper.find('[aria-label="Mark done: Contractor needs the floor-plan choice"]').exists(),
    ).toBe(true)
  })

  it('keeps failed emails visible when completing a group partially succeeds', async () => {
    store.digest = DIGEST()
    vi.spyOn(store, 'updateMessage').mockImplementation(async (id) => {
      if (id === 'msg-2') throw new Error('boom')
      return { ok: true }
    })
    const notify = vi.spyOn(useToastStore(), 'notify')
    const wrapper = mountView()
    await wrapper.findAll('.topic-section')[0].get('.topic-action-btn').trigger('click')
    await flushPromises()
    expect(notify).toHaveBeenCalledWith('Some emails could not be marked done.', 'error')
    const rows = wrapper.findAll('.topic-section')[0].findAll('.topic-catchup-row')
    expect(rows).toHaveLength(1)
    expect(rows[0].get('a.email-link').attributes('href')).toBe('/inbox?open=msg-2')
  })

  it('excludes already-Done emails returned by an older server', () => {
    store.digest = DIGEST()
    store.digest.topics[1].items[0].done = true
    const wrapper = mountView()
    expect(wrapper.findAll('.topic-title').map((t) => t.text())).toEqual(['↩️ Reply Needed'])
    expect(wrapper.get('.ai-greeting').text()).toContain('1 priority group')
  })

  it('marks an individual email done and hides its row', async () => {
    store.digest = DIGEST()
    const updateMessage = vi.spyOn(store, 'updateMessage').mockResolvedValue({ ok: true })
    const wrapper = mountView()
    await wrapper.findAll('.topic-catchup-row')[0].get('.todo-check-btn').trigger('click')
    await flushPromises()
    expect(updateMessage).toHaveBeenCalledWith('msg-1', { is_archived: true, is_unread: false })
    expect(wrapper.find('a.email-link[href="/inbox?open=msg-1"]').exists()).toBe(false)
    expect(wrapper.findAll('.topic-section')[0].findAll('.topic-catchup-row')).toHaveLength(1)
  })

  it('drops a group when its last email is completed', async () => {
    store.digest = DIGEST()
    vi.spyOn(store, 'completeTopicItem').mockResolvedValue(undefined)
    const wrapper = mountView()
    await wrapper.findAll('.topic-section')[1].get('.todo-check-btn').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.topic-title').map((t) => t.text())).toEqual(['↩️ Reply Needed'])
    expect(wrapper.get('.ai-greeting').text()).toContain('1 priority group')
  })

  it('unticks a topic item when marking it done fails', async () => {
    store.digest = DIGEST()
    vi.spyOn(store, 'completeTopicItem').mockRejectedValue(new Error('boom'))
    const notify = vi.spyOn(useToastStore(), 'notify')

    const wrapper = mountView()
    const kitchen = wrapper.findAll('.topic-section')[0]
    await kitchen.findAll('.topic-catchup-row')[0].get('.todo-check-btn').trigger('click')
    await flushPromises()

    expect(notify).toHaveBeenCalledWith('Failed to mark email done.', 'error')
    const kitchenAfter = wrapper.findAll('.topic-section')[0]
    expect(kitchenAfter.findAll('.topic-catchup-row')).toHaveLength(2)
    const row = kitchenAfter.findAll('.topic-catchup-row')[0]
    expect(row.classes()).not.toContain('topic-done-row')
    expect(row.get('.todo-check-btn').attributes('aria-label')).toBe(
      'Mark done: Contractor needs the floor-plan choice',
    )
  })

  it('reschedules a triage item to another day, hiding it and notifying', async () => {
    store.digest = DIGEST()
    const rescheduleDigestItem = vi
      .spyOn(store, 'rescheduleDigestItem')
      .mockResolvedValue(undefined)
    const notify = vi.spyOn(useToastStore(), 'notify')

    const wrapper = mountView()
    const kitchen = wrapper.findAll('.topic-section')[0]
    await kitchen.findAll('.topic-catchup-row')[0].get('[title="Reschedule"]').trigger('click')

    const tomorrow = wrapper
      .findAll('.ni-schedule-menu [role="menuitem"]')
      .find((item) => item.text().includes('Tomorrow'))
    await tomorrow.trigger('click')
    await flushPromises()

    expect(rescheduleDigestItem).toHaveBeenCalledTimes(1)
    const [item, scheduledFor] = rescheduleDigestItem.mock.calls[0]
    expect(item.message_id).toBe('msg-1')
    expect(Number.isFinite(Date.parse(scheduledFor))).toBe(true)
    expect(notify).toHaveBeenCalledWith(
      'Moved "Contractor needs the floor-plan choice" to tomorrow.',
    )
    const kitchenAfter = wrapper.findAll('.topic-section')[0]
    expect(kitchenAfter.findAll('.topic-catchup-row')).toHaveLength(1)
  })

  it('rolls a triage item back into view when rescheduling fails', async () => {
    store.digest = DIGEST()
    vi.spyOn(store, 'rescheduleDigestItem').mockRejectedValue(new Error('boom'))
    const notify = vi.spyOn(useToastStore(), 'notify')

    const wrapper = mountView()
    const kitchen = wrapper.findAll('.topic-section')[0]
    await kitchen.findAll('.topic-catchup-row')[0].get('[title="Reschedule"]').trigger('click')

    const tomorrow = wrapper
      .findAll('.ni-schedule-menu [role="menuitem"]')
      .find((item) => item.text().includes('Tomorrow'))
    await tomorrow.trigger('click')
    await flushPromises()

    expect(notify).toHaveBeenCalledWith('Failed to reschedule email.', 'error')
    const kitchenAfter = wrapper.findAll('.topic-section')[0]
    expect(kitchenAfter.findAll('.topic-catchup-row')).toHaveLength(2)
  })

  it('renders gathered tasks in API order with source-appropriate actions', () => {
    store.tasks = [
      {
        id: 'task-1',
        source: 'task',
        content: 'Renew car insurance',
        description: 'Policy expires Friday',
        url: null,
      },
      {
        id: 'task-3',
        source: 'email',
        content: 'Reply to Apple',
        description: 'From an email',
        message_id: 'message-1',
        reply_to: 'apple@example.com',
        message_subject: 'Your support request',
        url: null,
      },
      {
        id: 'task-2',
        source: 'email',
        content: 'Book dentist',
        description: null,
        message_id: null,
        url: null,
      },
    ]

    const wrapper = mountView()
    const rows = rowsOf(wrapper)
    // One list, kept in the order the API returned (most pressing first).
    expect(rows).toHaveLength(3)
    expect(rows.map((r) => r.get('strong').text())).toEqual([
      'Renew car insurance',
      'Reply to Apple',
      'Book dentist',
    ])

    // Title is bold, description sits beside it.
    expect(rows[0].text()).toContain('Renew car insurance – Policy expires Friday')
    expect(rows[0].text()).toContain('From: Tasks')
    expect(rows[1].text()).toContain('From: Email')

    // A built-in task gets a router link into the Tasks app.
    const openLink = rows[0].get('a.action-pill-btn')
    expect(openLink.attributes('href')).toBe('/tasks?project=today&task=task-1')
    // A task with neither a task source nor a message_id gets no Open/Draft
    // action, but every row still offers Reschedule.
    expect(rows[2].find('a.action-pill-btn').exists()).toBe(false)
    expect(rows[2].findAll('.action-pill-btn').map((el) => el.text())).toEqual([
      expect.stringContaining('Reschedule'),
    ])

    // An email-sourced task offers a follow-up draft instead.
    expect(rows[1].get('.action-pill-btn').text()).toContain('Draft')

    expect(wrapper.get('.ai-greeting').text()).toContain('3 to-dos')
  })

  it('generates a follow-up draft from an email task', async () => {
    const task = {
      id: 'task-email',
      source: 'email',
      content: 'Follow up with the contractor',
      description: 'Confirm the Tuesday delivery',
      message_id: 'message-1',
      reply_to: 'contractor@example.com',
      message_subject: 'Delivery date',
    }
    store.tasks = [task]
    const draftFollowUp = vi.spyOn(store, 'draftFollowUp').mockResolvedValue(true)
    const notify = vi.spyOn(useToastStore(), 'notify')

    const wrapper = mountView()
    await wrapper.get('[data-testid="task-rows"] .action-pill-btn').trigger('click')
    await flushPromises()

    expect(draftFollowUp).toHaveBeenCalledWith(task)
    expect(notify).toHaveBeenCalledWith('Follow-up draft ready to review.')
  })

  it('completing a built-in task persists it, hides it, and updates the counter', async () => {
    store.tasks = [
      {
        id: 'task-1',
        source: 'task',
        content: 'Renew car insurance',
        description: 'x',
        url: null,
      },
    ]
    const completeTask = vi.spyOn(store, 'completeTask').mockResolvedValue({ ok: true })

    const wrapper = mountView()
    expect(wrapper.get('.ai-greeting').text()).toContain('1 to-dos')

    await wrapper.get('[data-testid="task-rows"] .todo-check-btn').trigger('click')
    await flushPromises()

    expect(completeTask).toHaveBeenCalledWith('task-1')
    // Emptying the list takes the whole card with it.
    expect(wrapper.find('[data-testid="todo-card"]').exists()).toBe(false)
    expect(wrapper.get('.ai-greeting').text()).not.toContain('to-dos')
  })

  it('rolls a built-in task back into the list when completion fails', async () => {
    store.tasks = [
      {
        id: 'task-1',
        source: 'task',
        content: 'Renew car insurance',
        description: 'x',
        url: null,
      },
    ]
    vi.spyOn(store, 'completeTask').mockRejectedValue(new Error('boom'))
    const notify = vi.spyOn(useToastStore(), 'notify')

    const wrapper = mountView()
    await wrapper.get('[data-testid="task-rows"] .todo-check-btn').trigger('click')
    await flushPromises()

    // The row returns and the counter is restored.
    expect(rowsOf(wrapper)).toHaveLength(1)
    expect(wrapper.get('.ai-greeting').text()).toContain('1 to-dos')
    expect(notify).toHaveBeenCalledWith('Failed to mark task done.', 'error')
  })

  it('reschedules a to-do to a future day, hiding it and notifying', async () => {
    store.tasks = [
      {
        id: 'task-1',
        source: 'task',
        content: 'Renew car insurance',
        description: null,
        url: null,
      },
    ]
    const rescheduleTask = vi.spyOn(store, 'rescheduleTask').mockResolvedValue({ ok: true })
    const notify = vi.spyOn(useToastStore(), 'notify')

    const wrapper = mountView()
    const toggle = rowsOf(wrapper)[0]
      .findAll('.action-pill-btn')
      .find((btn) => btn.text().includes('Reschedule'))
    await toggle.trigger('click')

    const tomorrow = wrapper
      .findAll('.ni-schedule-menu [role="menuitem"]')
      .find((item) => item.text().includes('Tomorrow'))
    await tomorrow.trigger('click')
    await flushPromises()

    expect(rescheduleTask).toHaveBeenCalledTimes(1)
    const [id, dueDate] = rescheduleTask.mock.calls[0]
    expect(id).toBe('task-1')
    // Compare against the local (not UTC) calendar day, matching the view's fix.
    const todayLocal = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${String(new Date().getDate()).padStart(2, '0')}`
    expect(dueDate).not.toBe(todayLocal)
    expect(notify).toHaveBeenCalledWith('Moved "Renew car insurance" to tomorrow.')
    // Emptying the list takes the whole card with it.
    expect(wrapper.find('[data-testid="todo-card"]').exists()).toBe(false)
    expect(wrapper.get('.ai-greeting').text()).not.toContain('to-dos')
  })

  it('keeps the reschedule choices scrollable inside a short dashboard', async () => {
    store.tasks = [{ id: 'task-1', source: 'task', content: 'Book dentist', url: null }]
    const wrapper = mountView()
    const anchor = wrapper.get('.ni-schedule-wrap')
    vi.spyOn(wrapper.element, 'getBoundingClientRect').mockReturnValue({ top: 50, bottom: 300 })
    vi.spyOn(anchor.element, 'getBoundingClientRect').mockReturnValue({ top: 200, bottom: 230 })
    await anchor.get('button').trigger('click')
    expect(anchor.classes()).toContain('ni-schedule-wrap-upward')
    const menu = anchor.get('.ni-schedule-menu').element
    expect(menu.style.maxHeight).toBe('142px')
    expect(menu.style.overflowY).toBe('auto')
  })

  // Attached to the document so the toggle's own click really reaches the
  // document listener: a guard that missed it would open the menu and close it
  // again in the same click, which an unattached mount can never show.
  it('closes an open reschedule menu on a click outside it, but not on its own', async () => {
    store.tasks = [{ id: 'task-1', source: 'task', content: 'Renew car insurance', url: null }]

    const wrapper = mountView({ attachTo: document.body })
    try {
      const toggle = rowsOf(wrapper)[0]
        .findAll('.action-pill-btn')
        .find((btn) => btn.text().includes('Reschedule'))
      await toggle.trigger('click')
      expect(wrapper.find('.ni-schedule-menu').exists()).toBe(true)

      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await flushPromises()
      expect(wrapper.find('.ni-schedule-menu').exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('keeps a to-do visible when rescheduled to later today', async () => {
    store.tasks = [
      {
        id: 'task-1',
        source: 'task',
        content: 'Renew car insurance',
        description: null,
        url: null,
      },
    ]
    const rescheduleTask = vi.spyOn(store, 'rescheduleTask').mockResolvedValue({ ok: true })

    const wrapper = mountView()
    const toggle = rowsOf(wrapper)[0]
      .findAll('.action-pill-btn')
      .find((btn) => btn.text().includes('Reschedule'))
    await toggle.trigger('click')

    const laterToday = wrapper
      .findAll('.ni-schedule-menu [role="menuitem"]')
      .find((item) => item.text().includes('Later today'))
    await laterToday.trigger('click')
    await flushPromises()

    const [, dueDate] = rescheduleTask.mock.calls[0]
    const todayLocal = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${String(new Date().getDate()).padStart(2, '0')}`
    expect(dueDate).toBe(todayLocal)
    expect(rowsOf(wrapper)).toHaveLength(1)
  })

  it('rolls a to-do back into view when rescheduling fails', async () => {
    store.tasks = [
      {
        id: 'task-1',
        source: 'task',
        content: 'Renew car insurance',
        description: null,
        url: null,
      },
    ]
    vi.spyOn(store, 'rescheduleTask').mockRejectedValue(new Error('boom'))
    const notify = vi.spyOn(useToastStore(), 'notify')

    const wrapper = mountView()
    const toggle = rowsOf(wrapper)[0]
      .findAll('.action-pill-btn')
      .find((btn) => btn.text().includes('Reschedule'))
    await toggle.trigger('click')

    const tomorrow = wrapper
      .findAll('.ni-schedule-menu [role="menuitem"]')
      .find((item) => item.text().includes('Tomorrow'))
    await tomorrow.trigger('click')
    await flushPromises()

    expect(notify).toHaveBeenCalledWith('Failed to reschedule task.', 'error')
    expect(rowsOf(wrapper)).toHaveLength(1)
  })

  it('omits the update timestamp and manual refresh control', () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
    store.tasks = [
      {
        id: 'task-1',
        source: 'task',
        content: 'Renew car insurance',
        url: null,
        gathered_at: twoHoursAgo,
      },
    ]
    const wrapper = mountView()
    expect(wrapper.find('.status-time').exists()).toBe(false)
    expect(wrapper.find('.ai-update-status').exists()).toBe(false)
    expect(wrapper.find('.refresh-icon').exists()).toBe(false)
  })

  it('omits the status when no task carries a gathered_at', () => {
    store.tasks = [{ id: 'task-1', source: 'task', content: 'Book dentist', url: null }]
    expect(mountView().find('.status-time').exists()).toBe(false)
  })
})

// The triage row names the email it is about; that name should take you to it.
describe('triage rows link to their email', () => {
  it('links each row to its own message', async () => {
    const store = useInboxStore()
    store.digest = DIGEST()
    const wrapper = mountView()
    await flushPromises()

    const links = wrapper.findAll('[data-testid="topic-sections"] .email-link')
    expect(links.length).toBeGreaterThan(0)
    expect(links[0].attributes('href')).toBe('/inbox?open=msg-1')
  })

  it('gives every row a distinct link', async () => {
    const store = useInboxStore()
    store.digest = DIGEST()
    const wrapper = mountView()
    await flushPromises()

    const hrefs = wrapper
      .findAll('[data-testid="topic-sections"] .email-link')
      .map((link) => link.attributes('href'))
    expect(new Set(hrefs).size).toBe(hrefs.length)
    expect(hrefs.every((href) => href.startsWith('/inbox?open='))).toBe(true)
  })
})

describe("Today's Events card", () => {
  let store
  const TODAY = '2026-11-03'
  const calendars = [
    { id: 'work', name: 'Work', color: '#4f7c6b' },
    { id: 'holidays', name: 'Holidays', color: '#d15c4e' },
  ]

  function respond(events) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        if (url === calendarEventsUrl('2026-10-27', TODAY))
          return { ok: true, json: async () => ({ events }) }
        if (String(url).split('?')[0] === CALENDARS_ENDPOINT)
          return { ok: true, json: async () => ({ calendars }) }
        return { ok: true, json: async () => ({}) }
      }),
    )
  }

  const event = (id, title, start, extra = {}) => ({
    id,
    title,
    start,
    date: TODAY,
    duration: 30,
    calendar: 'work',
    ...extra,
  })

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 10, 3, 10, 0))
    resetCalendarsStateForTests()
    resetTodayCalendarEventsForTests()
    setActivePinia(createPinia())
    store = useInboxStore()
    vi.spyOn(store, 'authHeaders').mockResolvedValue({})
    store.tasksLoaded = true
    store.tasks = [{ id: 'task-1', source: 'task', content: 'Book dentist', url: null }]
    store.digest = null
    store.news = null
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('opens the review at 18:00 and returns to the morning dashboard at local midnight', async () => {
    vi.setSystemTime(new Date(2026, 10, 3, 17, 59, 45))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => ({
        ok: true,
        json: async () =>
          String(url).includes('/tasks/evening?')
            ? {
                completed: 1,
                cleared: 2,
                outstanding: 1,
                reserved: [],
                candidates: [],
                reminder: null,
              }
            : String(url).includes('/tasks?')
              ? { tasks: store.tasks, digest: store.digest, news: store.news }
              : { events: [] },
      })),
    )
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.find('.edition-toggle').exists()).toBe(false)
    expect(wrapper.find('.evening-review').exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(15000)
    await flushPromises()
    expect(wrapper.find('.edition-toggle').exists()).toBe(true)
    expect(wrapper.get('.evening-review').text()).toContain('1 commitment remains outstanding.')
    vi.setSystemTime(new Date(2026, 10, 4, 0, 0))
    await vi.advanceTimersByTimeAsync(15000)
    await flushPromises()
    expect(wrapper.find('.edition-toggle').exists()).toBe(false)
    expect(wrapper.find('.evening-review').exists()).toBe(false)
  })

  it('reloads tasks when the local day changes', async () => {
    store.tasks = [{ id: 'task-old', source: 'task', content: 'Yesterday task', url: null }]
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => ({
        ok: true,
        json: async () =>
          String(url).includes('/tasks?')
            ? {
                tasks: [{ id: 'task-new', source: 'task', content: 'Today task', url: null }],
                digest: null,
                news: null,
              }
            : { events: [] },
      })),
    )
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.text()).toContain('Yesterday task')
    expect(wrapper.text()).not.toContain('Today task')

    vi.setSystemTime(new Date(2026, 10, 4, 0, 0, 5))
    await vi.advanceTimersByTimeAsync(15000)
    await flushPromises()

    expect(wrapper.text()).toContain('Today task')
    expect(wrapper.text()).not.toContain('Yesterday task')
  })

  it('lists the day’s events above the to-dos, all-day first, with their calendars', async () => {
    respond([
      event('sync', 'Team sync', '14:00'),
      event('standup', 'Standup', '09:00'),
      event('holiday', 'Company Holiday', '00:00', { duration: 1440, calendar: 'holidays' }),
      event('tomorrow', 'Tomorrow', '09:00', { date: '2026-11-04' }),
    ])
    const wrapper = mountView()
    await flushPromises()

    const cards = wrapper.findAll('.ai-card')
    expect(cards[0].classes()).toContain('events-card')
    expect(cards[0].get('.card-header h2').text()).toBe("Today's Events")
    expect(cards[1].classes()).toContain('todo-card')

    const rows = wrapper.get('[data-testid="event-rows"]').findAll('.todo-row')
    expect(rows.map((row) => row.get('.event-time').text())).toEqual([
      'All day',
      '09:00 – 09:30',
      '14:00 – 14:30',
    ])
    expect(rows.map((row) => row.get('strong').text())).toEqual([
      'Company Holiday',
      'Standup',
      'Team sync',
    ])
    expect(rows[0].text()).toContain('Calendar: Holidays')
    expect(rows[0].get('.event-dot').attributes('style')).toContain('#d15c4e')
    expect(rows[1].classes()).toContain('event-row-past')
    expect(rows[2].classes()).not.toContain('event-row-past')
    const open = rows[2].get('a.action-pill-btn')
    expect(open.attributes('href')).toBe(`/calendar?date=${TODAY}&event=sync`)
    expect(open.attributes('aria-label')).toBe('Open in Calendar: Team sync')
    // The to-dos keep their own card and counter.
    expect(rowsOf(wrapper)).toHaveLength(1)
    expect(wrapper.get('.ai-greeting').text()).toContain('1 to-dos')
  })

  it('lists the part of an event that started on an earlier day', async () => {
    respond([
      event('trip', 'Trip', '00:00', { date: '2026-10-31', duration: 6 * 1440 }),
      event('night', 'Night shift', '22:00', { date: '2026-11-02', duration: 10 * 60 }),
      event('past', 'Past trip', '00:00', { date: '2026-10-28', duration: 2 * 1440 }),
    ])
    const wrapper = mountView()
    await flushPromises()

    const rows = wrapper.get('[data-testid="event-rows"]').findAll('.todo-row')
    expect(rows.map((row) => row.get('strong').text())).toEqual(['Trip', 'Night shift'])
    expect(rows.map((row) => row.get('.event-time').text())).toEqual(['All day', '00:00 – 08:00'])
    expect(rows[1].classes()).toContain('event-row-past')
    expect(rows[1].get('a.action-pill-btn').attributes('href')).toBe(
      '/calendar?date=2026-11-02&event=night',
    )
  })

  it('shows no card without events and never asks for the calendar list', async () => {
    respond([])
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.find('[data-testid="events-card"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain("Today's Events")
    expect(fetch.mock.calls.some(([url]) => String(url).split('?')[0] === CALENDARS_ENDPOINT)).toBe(
      false,
    )
  })

  it('disappears once a refresh finds no events left', async () => {
    vi.useFakeTimers()
    try {
      respond([event('sync', 'Team sync', '14:00')])
      const wrapper = mountView()
      await flushPromises()
      expect(wrapper.find('[data-testid="events-card"]').exists()).toBe(true)

      respond([])
      await vi.advanceTimersByTimeAsync(30_000)
      window.dispatchEvent(new Event('focus'))
      await flushPromises()
      expect(wrapper.find('[data-testid="events-card"]').exists()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})
