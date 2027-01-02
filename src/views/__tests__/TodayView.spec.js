import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'

import TodayView from '../TodayView.vue'
import { resetTodayCalendarEventsForTests } from '../../composables/useTodayCalendarEvents'
import {
  acknowledgeAway,
  clearAwayPresence,
  recordActivity,
} from '../../features/mail/awayPresence'
import { useInboxStore } from '../../stores/inbox'
import { useTaskItemsStore } from '../../stores/taskItems'
import { useToastStore } from '../../stores/toasts'

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/today', component: TodayView },
      { path: '/today/away', component: { template: '<div />' } },
      { path: '/today/briefing', component: { template: '<div />' } },
      { path: '/commitments', component: { template: '<div />' } },
      { path: '/inbox', component: { template: '<div />' } },
      { path: '/mail/inbox', component: { template: '<div />' } },
      { path: '/tasks', name: 'tasks', component: { template: '<div />' } },
      { path: '/plan/calendar', name: 'calendar', component: { template: '<div />' } },
    ],
  })
}

describe('TodayView live state', () => {
  let wrapper
  let inbox
  let toasts
  let taskPayloads
  let messagePatches
  let taskPatches

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 6, 14, 9, 20))
    setActivePinia(createPinia())
    inbox = useInboxStore()
    toasts = useToastStore()
    vi.spyOn(inbox, 'authHeaders').mockResolvedValue({})
    vi.spyOn(useTaskItemsStore(), 'authHeaders').mockResolvedValue({})
    taskPayloads = []
    messagePatches = []
    taskPatches = []

    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init = {}) => {
        const url = String(input)
        const method = String(init.method ?? 'GET').toUpperCase()
        if (url.includes('/tasks?') || url.endsWith('/tasks')) {
          const next = taskPayloads.length > 1 ? taskPayloads.shift() : taskPayloads[0]
          return Response.json(next ?? { tasks: [], digest: null, live: { codes: [], mail: [] } })
        }
        if (url.includes('/messages/commitments')) {
          return Response.json({ commitments: [] })
        }
        if (url.includes('/calendar-events')) {
          return Response.json({
            events: [
              {
                id: 'ev-1',
                title: 'Standup',
                date: '2026-07-14',
                start: '09:30',
                duration: 30,
              },
            ],
          })
        }
        if (url.includes('/messages') && method === 'PATCH') {
          messagePatches.push(JSON.parse(init.body))
          return new Response(null, { status: 204 })
        }
        if (url.includes('/task-items') && method === 'PATCH') {
          const body = JSON.parse(init.body)
          taskPatches.push(body)
          return Response.json({
            item: {
              id: body.id,
              content: 'Pay electricity bill',
              dueDate: body.dueDate,
              dueTime: body.dueTime,
              timeZone: body.timeZone,
              durationMinutes: 30,
            },
          })
        }
        return Response.json({})
      }),
    )
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    clearAwayPresence('user-1')
    localStorage.clear()
    resetTodayCalendarEventsForTests()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function renderToday(payload) {
    taskPayloads = Array.isArray(payload) ? [...payload] : [payload]
    const router = makeRouter()
    await router.push('/today')
    await router.isReady()
    wrapper = mount(TodayView, { global: { plugins: [router] } })
    await flushPromises()
    return wrapper
  }

  it('shows live OTP codes, copies and archives them, and schedules unscheduled today tasks onto the calendar', async () => {
    const receivedAt = new Date(2026, 6, 14, 9, 19).toISOString()
    const sentAt = new Date(2026, 6, 14, 9, 15).toISOString()
    await renderToday({
      tasks: [
        {
          id: 't-unscheduled',
          source: 'task',
          content: 'Pay electricity bill',
          description: 'Account ends in 4910.',
          due_date: '2026-07-14',
          due_time: null,
          duration_minutes: 30,
        },
      ],
      digest: null,
      live: {
        codes: [
          {
            message_id: 'm-otp',
            from_name: 'GitHub',
            from_address: 'noreply@github.com',
            subject: '482910 is your GitHub verification code',
            code: '482 910',
            received_at: receivedAt,
          },
        ],
        mail: [
          {
            message_id: 'm-live',
            from_name: 'Maya',
            from_address: 'maya@example.com',
            subject: 'Need numbers before standup',
            preview: 'Can you share Q3?',
            sent_at: sentAt,
            sort_at: sentAt,
            reason: 'important',
            unread: true,
            is_sent: false,
          },
        ],
      },
    })

    // Starting-soon live cue appears for Standup at 09:30 (10 min from 09:20).
    expect(wrapper.find('.live-cue').text()).toBe('In 10 min: Standup')

    // Live OTP card renders with copy and done buttons.
    expect(wrapper.find('.otp-value').text()).toBe('482 910')
    await wrapper.find('.otp-actions .primary').trigger('click')
    await flushPromises()
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('482910')
    expect(wrapper.find('.otp-actions .primary').text()).toBe('Copied')

    await wrapper
      .find('button[aria-label="Archive verification code from GitHub"]')
      .trigger('click')
    await flushPromises()
    expect(wrapper.find('.live-codes').exists()).toBe(false)
    expect(messagePatches).toEqual([{ id: 'm-otp', is_archived: true, is_unread: false }])

    // Live mail leads, followed by the unscheduled today task.
    const items = wrapper.findAll('.action-list > li')
    expect(items).toHaveLength(2)
    expect(items[0].text()).toContain('Need numbers before standup')
    expect(items[0].text()).toContain('5 min ago')
    expect(items[1].text()).toContain('Pay electricity bill')
    expect(items[1].text()).toContain('Today · Not in calendar')

    // Expand the unscheduled task and add it to the next free slot (10:00, right after 09:30-10:00 Standup).
    await items[1].find('.row-toggle').trigger('click')
    const addBtn = items[1].find('.actions .primary')
    expect(addBtn.text()).toBe('Add to calendar (10:00)')
    await addBtn.trigger('click')
    await flushPromises()

    expect(taskPatches[0]).toMatchObject({
      id: 't-unscheduled',
      dueDate: '2026-07-14',
      dueTime: '10:00',
    })
    expect(items[1].text()).toContain('In calendar · 10:00')
    expect(wrapper.find('aside').text()).toContain('Pay electricity bill')
    expect(toasts.toasts.some((toast) => toast.message.includes('10:00'))).toBe(true)
  })

  it('refreshes live signals immediately when a realtime ping arrives', async () => {
    const receivedAt = new Date(2026, 6, 14, 9, 20).toISOString()
    await renderToday([
      { tasks: [], digest: null, live: { codes: [], mail: [] } },
      {
        tasks: [],
        digest: null,
        live: {
          codes: [
            {
              message_id: 'm-otp-live',
              from_name: 'Stripe',
              from_address: 'support@stripe.com',
              subject: 'Your login code: 991827',
              code: '991827',
              received_at: receivedAt,
            },
          ],
          mail: [],
        },
      },
    ])

    expect(wrapper.find('.live-codes').exists()).toBe(false)

    // Simulate an incoming InboxHub WebSocket ping.
    inbox.realtimeVersion += 1
    await vi.advanceTimersByTimeAsync(250)
    await flushPromises()

    expect(wrapper.find('.live-codes').exists()).toBe(true)
    expect(wrapper.find('.otp-value').text()).toBe('991827')
    expect(wrapper.find('.otp-sender').text()).toBe('Stripe')
  })

  it('shows a New senders link beside Daily briefing only when held senders exist', async () => {
    await renderToday({ tasks: [], digest: null, live: { codes: [], mail: [] } })
    expect(wrapper.find('.more a[href="/mail/inbox?filter=screening"]').exists()).toBe(false)

    inbox.screeningCount = 2
    await flushPromises()

    const links = wrapper.findAll('.more a')
    expect(links.map((link) => link.text())).toEqual([
      'Daily briefing',
      'New senders (2)',
      'Commitments',
    ])
    expect(links[1].attributes('href')).toBe('/mail/inbox?filter=screening')
  })

  it('shows Catch up on time away only after returning from 12 or more hours away', async () => {
    const start = Date.parse('2026-07-13T18:00:00Z')
    inbox.setComposeOwner('user-1')
    recordActivity('user-1', start)
    await renderToday({ tasks: [], digest: null, live: { codes: [], mail: [] } })

    expect(wrapper.find('a[href="/today/away"]').exists()).toBe(false)

    // Under 12 hours away stays hidden.
    recordActivity('user-1', start + 11 * 60 * 60 * 1000)
    await flushPromises()
    expect(wrapper.find('a[href="/today/away"]').exists()).toBe(false)

    // 12+ hours after the previous activity shows the link.
    recordActivity('user-1', start + 23 * 60 * 60 * 1000)
    await flushPromises()
    const awayLink = wrapper.find('a[href="/today/away"]')
    expect(awayLink.exists()).toBe(true)
    expect(awayLink.text()).toBe('Catch up on time away')

    // Acknowledging the away period hides it again.
    acknowledgeAway('user-1', start + 23 * 60 * 60 * 1000)
    await flushPromises()
    expect(wrapper.find('a[href="/today/away"]').exists()).toBe(false)
  })
})
