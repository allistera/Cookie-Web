import { effectScope, nextTick, ref } from 'vue'
import { setActivePinia, createPinia } from 'pinia'
import { describe, beforeEach, afterEach, it, expect, vi } from 'vitest'

import {
  BROADCAST_REFRESH_INTERVAL_MS,
  MAX_PENDING_NOTIFICATION_EVENTS,
  REALTIME_FALLBACK_INTERVAL_MS,
  RESUME_REFRESH_AFTER_MS,
  useRealtimeInbox,
} from '../useRealtimeInbox'
import { useTitleUnreadBadge } from '../useTitleUnreadBadge'
import { useInboxStore } from '../../stores/inbox'
import { saveBrowserNotificationsEnabled } from '../../features/mail/browserNotifications'
import { pauseInbox, resumeInbox } from '../../features/mail/inboxPause'
import { NOTIFICATIONS_API_URL } from '../../lib/apiWorkers'

const BASE_TITLE = 'Cookie AI Inbox - Workspace Intelligence'

// Minimal stand-in for the realtime-js client the composable uses: setAuth(token),
// channel(topic, options).on('broadcast', ...).subscribe(statusCb) and
// removeChannel(channel). Every channel() call returns the same channel object.
function makeMockClient() {
  let onBroadcast
  let onStatus
  const channelObj = {
    on: vi.fn((type, _filter, cb) => {
      if (type === 'broadcast') onBroadcast = cb
      return channelObj
    }),
    subscribe: vi.fn((cb) => {
      onStatus = cb
      return channelObj
    }),
  }
  return {
    setAuth: vi.fn(() => Promise.resolve()),
    channel: vi.fn(() => channelObj),
    removeChannel: vi.fn(),
    channelObj,
    ping(payload = { op: 'UPDATE' }) {
      onBroadcast?.({ payload })
    },
    setStatus(status) {
      onStatus?.(status)
    },
  }
}

// Lets the composable's async join (token, setAuth, subscribe) run to completion.
async function flushAsync() {
  for (let i = 0; i < 20; i += 1) await Promise.resolve()
}

describe('useRealtimeInbox', () => {
  let store
  let scope
  let originalHiddenDescriptor

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    vi.spyOn(store, 'refreshInbox').mockResolvedValue(undefined)
    vi.spyOn(store, 'refreshOpenThread').mockResolvedValue(undefined)
    vi.spyOn(store, 'authHeaders').mockResolvedValue({})
    vi.useFakeTimers()
    scope = effectScope()
    localStorage.clear()
    originalHiddenDescriptor = Object.getOwnPropertyDescriptor(document, 'hidden')
  })

  afterEach(() => {
    scope.stop()
    if (originalHiddenDescriptor) {
      Object.defineProperty(document, 'hidden', originalHiddenDescriptor)
    } else {
      delete document.hidden
    }
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  // Mounts the composable and lets its first join settle.
  async function mount(
    client,
    isAuthenticated = ref(true),
    getAccessToken = () => Promise.resolve('token-1'),
  ) {
    scope.run(() => useRealtimeInbox(store, client, isAuthenticated, getAccessToken))
    await flushAsync()
  }

  function setHidden(hidden, dispatch = true) {
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      value: hidden,
    })
    if (dispatch) document.dispatchEvent(new Event('visibilitychange'))
  }

  it('refreshes at the next meeting end and replaces the timer on a reschedule', async () => {
    store.userId = 'user-1'
    await mount(makeMockClient())
    store.nextMeetingWake = new Date(Date.now() + 1000).toISOString()
    await nextTick()
    store.nextMeetingWake = new Date(Date.now() + 3000).toISOString()
    await nextTick()
    vi.advanceTimersByTime(2000)
    expect(store.refreshInbox).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1500)
    expect(store.refreshInbox).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(30_000)
    expect(store.refreshInbox).toHaveBeenCalledTimes(2)
    store.nextMeetingWake = null
    await nextTick()
    vi.advanceTimersByTime(30_000)
    expect(store.refreshInbox).toHaveBeenCalledTimes(2)
  })

  it('refreshes the inbox after a debounce once a ping arrives', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    await mount(client)

    expect(client.channel).toHaveBeenCalledWith('inbox:user-1', { config: { private: true } })
    client.ping()
    expect(store.refreshInbox).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1499)
    expect(store.refreshInbox).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(store.refreshInbox).toHaveBeenCalledTimes(1)
  })

  // Regression check for the debounce itself: a naive implementation that
  // refreshes immediately on every ping (no debounce) would fail this
  // "one refresh for many rapid pings" assertion.
  it('collapses multiple rapid pings into a single refresh', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    await mount(client)

    client.ping()
    vi.advanceTimersByTime(500)
    client.ping()
    vi.advanceTimersByTime(500)
    client.ping()
    vi.advanceTimersByTime(1500)

    expect(store.refreshInbox).toHaveBeenCalledTimes(1)
  })

  it('refreshes and badges the title without a timer when a ping arrives while hidden', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    store.unreadInboxCount = 3
    document.title = BASE_TITLE
    store.refreshInbox.mockImplementation(async () => {
      store.unreadInboxCount = 4
    })
    await mount(client)
    scope.run(() => useTitleUnreadBadge(store))

    setHidden(true)
    client.ping()
    await nextTick()

    expect(store.refreshInbox).toHaveBeenCalledTimes(1)
    expect(document.title).toBe(`(1) ${BASE_TITLE}`)
  })

  it('shows a focused, opted-in reminder, acknowledges it and opens the item without refreshing mail', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    const eventId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const claimToken = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const reminder = { title: 'Task due', body: 'Review', path: '/tasks?task=1' }
    const NotificationMock = vi.fn(function Notification() {
      this.close = vi.fn()
    })
    NotificationMock.permission = 'granted'
    vi.stubGlobal('Notification', NotificationMock)
    vi.spyOn(window, 'focus').mockImplementation(() => {})
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ eventId, claimToken, reminder }),
        })
        .mockResolvedValueOnce({ ok: true, status: 204 }),
    )
    const router = { push: vi.fn() }
    scope.run(() => useRealtimeInbox(store, client, ref(true), async () => 'test', router))
    await flushAsync()
    setHidden(false)
    const ping = () => client.ping({ op: 'REMINDER', event_id: eventId })
    ping()
    await flushAsync()
    expect(fetch).not.toHaveBeenCalled()
    saveBrowserNotificationsEnabled(store.userId, true)
    ping()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    expect(NotificationMock).toHaveBeenCalledWith(
      'Task due',
      expect.objectContaining({
        body: 'Review',
        tag: `cookie-reminder-${eventId}`,
      }),
    )
    expect(fetch).toHaveBeenLastCalledWith(
      `${NOTIFICATIONS_API_URL}/reminder-event`,
      expect.objectContaining({
        body: JSON.stringify({ action: 'ack', eventId, claimToken }),
      }),
    )
    NotificationMock.mock.instances[0].onclick()
    expect(router.push).toHaveBeenCalledWith(reminder.path)
    vi.advanceTimersByTime(2000)
    expect(store.refreshInbox).not.toHaveBeenCalled()
  })

  it('claims an inbound insert event and acknowledges a browser notification while hidden', async () => {
    const client = makeMockClient()
    store.userId = '11111111-1111-1111-1111-111111111111'
    localStorage.setItem(
      `cookie-browser-notifications:${store.userId}`,
      JSON.stringify({ enabled: true }),
    )
    const close = vi.fn()
    const NotificationMock = vi.fn(function Notification(title, options) {
      this.title = title
      this.options = options
      this.close = close
    })
    NotificationMock.permission = 'granted'
    vi.stubGlobal('Notification', NotificationMock)
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            eventId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            claimToken: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            message: { id: 'message-1', sender: 'City Construction', subject: 'Kitchen update' },
          }),
        })
        .mockResolvedValueOnce({ ok: true, status: 204 }),
    )
    await mount(client)

    setHidden(true)
    client.ping({ op: 'INSERT', event_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' })
    await vi.waitFor(() => expect(NotificationMock).toHaveBeenCalledTimes(1))

    expect(NotificationMock).toHaveBeenCalledWith('New email from City Construction', {
      body: 'Kitchen update',
      icon: '/icons/icon-192.png',
      tag: 'cookie-email-message-1',
    })
    expect(fetch).toHaveBeenNthCalledWith(
      1,
      `${NOTIFICATIONS_API_URL}/notification-event`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          action: 'claim',
          eventId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        }),
      }),
    )
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      `${NOTIFICATIONS_API_URL}/notification-event`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          action: 'ack',
          eventId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          claimToken: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        }),
      }),
    )
  })

  it('keeps quiet about mail a paused inbox is holding, unless it turns out important', async () => {
    const Notification = Object.assign(vi.fn(), { permission: 'granted' })
    vi.stubGlobal('Notification', Notification)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          eventId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          claimToken: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          message: { id: 'new', sender: 'Shop', subject: 'Sale' },
        }),
      ),
    )
    const client = makeMockClient()
    store.userId = 'user-1'
    saveBrowserNotificationsEnabled('user-1', true)
    pauseInbox('user-1')
    const row = { id: 'new', sent_at: new Date(Date.now() + 1000).toISOString() }
    const page = vi.spyOn(store, 'fetchEmailPage').mockResolvedValue({ emails: [row] })
    store.activeSearchQuery = 'something else'
    setHidden(true)
    await mount(client)
    const ping = async () => {
      client.ping({ op: 'INSERT', event_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' })
      await vi.advanceTimersByTimeAsync(BROADCAST_REFRESH_INTERVAL_MS)
      await flushAsync()
    }

    await ping()
    expect(fetch).toHaveBeenCalledOnce()
    expect(Notification).not.toHaveBeenCalled()

    page.mockResolvedValue({ emails: [{ ...row, priority: 'high' }] })
    await ping()
    expect(Notification).toHaveBeenCalledOnce()

    // An unknown or screened sender must not bypass Important-only mode.
    page.mockResolvedValue({ emails: [{ ...row, priority: 'high', screening_status: 'held' }] })
    await ping()
    page.mockResolvedValue({ emails: [] })
    await ping()
    page.mockRejectedValue(new Error('offline'))
    await ping()
    expect(Notification).toHaveBeenCalledOnce()
    resumeInbox('user-1')
    await ping()
    expect(Notification).toHaveBeenCalledTimes(2)
  })

  it('retries a browser notification claim while categorisation is pending', async () => {
    const client = makeMockClient()
    store.userId = '11111111-1111-1111-1111-111111111111'
    localStorage.setItem(
      `cookie-browser-notifications:${store.userId}`,
      JSON.stringify({ enabled: true }),
    )
    const NotificationMock = vi.fn(function Notification() {
      this.close = vi.fn()
    })
    NotificationMock.permission = 'granted'
    vi.stubGlobal('Notification', NotificationMock)
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          status: 425,
          headers: new Headers({ 'Retry-After': '1' }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            eventId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            claimToken: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            message: { id: 'message-1', sender: 'Ana', subject: 'Ready' },
          }),
        })
        .mockResolvedValueOnce({ ok: true, status: 204 }),
    )
    await mount(client)

    setHidden(true)
    client.ping({ op: 'INSERT', event_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' })
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(1000)

    expect(NotificationMock).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('never requests browser notification content for an update ping', async () => {
    const client = makeMockClient()
    store.userId = '11111111-1111-1111-1111-111111111111'
    localStorage.setItem(
      `cookie-browser-notifications:${store.userId}`,
      JSON.stringify({ enabled: true }),
    )
    vi.stubGlobal('Notification', Object.assign(vi.fn(), { permission: 'granted' }))
    vi.stubGlobal('fetch', vi.fn())
    await mount(client)

    setHidden(true)
    client.ping({ op: 'UPDATE', event_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' })
    await Promise.resolve()
    await Promise.resolve()

    expect(fetch).not.toHaveBeenCalled()
    expect(Notification).not.toHaveBeenCalled()
  })

  // Regression check for an installed standalone PWA: its window can sit
  // visible on screen (document.hidden stays false) while the user works in
  // another app, so hasFocus() — not just document.hidden — must also gate
  // notifications, or an installed app never notifies at all.
  it('shows a notification when the window is visible but unfocused', async () => {
    const client = makeMockClient()
    store.userId = '11111111-1111-1111-1111-111111111111'
    localStorage.setItem(
      `cookie-browser-notifications:${store.userId}`,
      JSON.stringify({ enabled: true }),
    )
    const NotificationMock = vi.fn(function Notification(title, options) {
      this.title = title
      this.options = options
      this.close = vi.fn()
    })
    NotificationMock.permission = 'granted'
    vi.stubGlobal('Notification', NotificationMock)
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            eventId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            claimToken: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            message: { id: 'message-1', sender: 'City Construction', subject: 'Kitchen update' },
          }),
        })
        .mockResolvedValueOnce({ ok: true, status: 204 }),
    )
    await mount(client)

    setHidden(false)
    client.ping({ op: 'INSERT', event_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' })
    await vi.advanceTimersByTimeAsync(1500)

    await vi.waitFor(() => expect(NotificationMock).toHaveBeenCalledTimes(1))
  })

  it('does not show a notification while the window is visible and focused', async () => {
    const client = makeMockClient()
    store.userId = '11111111-1111-1111-1111-111111111111'
    localStorage.setItem(
      `cookie-browser-notifications:${store.userId}`,
      JSON.stringify({ enabled: true }),
    )
    vi.stubGlobal('Notification', Object.assign(vi.fn(), { permission: 'granted' }))
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          eventId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          claimToken: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          message: { id: 'message-1', sender: 'City Construction', subject: 'Kitchen update' },
        }),
      }),
    )
    await mount(client)

    setHidden(false)
    client.ping({ op: 'INSERT', event_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' })
    await vi.advanceTimersByTimeAsync(1500)

    expect(Notification).not.toHaveBeenCalled()
  })

  // A burst of pings must not turn into a refetch per ping, visible tab or hidden.
  it('coalesces a flood of pings into one refresh per interval while hidden', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    await mount(client)

    setHidden(true)
    for (let i = 0; i < 20; i += 1) client.ping()
    expect(store.refreshInbox).toHaveBeenCalledTimes(1)

    // The async advance also settles the first refresh, so the timer-driven
    // one below really refetches rather than queueing behind it.
    await vi.advanceTimersByTimeAsync(BROADCAST_REFRESH_INTERVAL_MS - 1)
    for (let i = 0; i < 20; i += 1) client.ping()
    expect(store.refreshInbox).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1)
    expect(store.refreshInbox).toHaveBeenCalledTimes(2)
  })

  it('spaces visible-tab broadcast refreshes by the interval', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    await mount(client)

    client.ping()
    await vi.advanceTimersByTimeAsync(1500)
    expect(store.refreshInbox).toHaveBeenCalledTimes(1)

    client.ping()
    await vi.advanceTimersByTimeAsync(BROADCAST_REFRESH_INTERVAL_MS - 1)
    expect(store.refreshInbox).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(store.refreshInbox).toHaveBeenCalledTimes(2)
  })

  it('caps notification claims from a burst of insert pings', async () => {
    const client = makeMockClient()
    store.userId = '11111111-1111-1111-1111-111111111111'
    localStorage.setItem(
      `cookie-browser-notifications:${store.userId}`,
      JSON.stringify({ enabled: true }),
    )
    vi.stubGlobal('Notification', Object.assign(vi.fn(), { permission: 'granted' }))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 204 }))
    await mount(client)

    setHidden(true)
    for (let i = 0; i < 50; i += 1) {
      const suffix = String(i).padStart(12, '0')
      client.ping({ op: 'INSERT', event_id: `aaaaaaaa-aaaa-4aaa-8aaa-${suffix}` })
    }
    await vi.advanceTimersByTimeAsync(BROADCAST_REFRESH_INTERVAL_MS)

    // The first ping refreshes immediately with its own claim; the other 49
    // coalesce into one timed refresh that claims at most the cap.
    expect(store.refreshInbox).toHaveBeenCalledTimes(2)
    expect(fetch).toHaveBeenCalledTimes(1 + MAX_PENDING_NOTIFICATION_EVENTS)
  })

  it('ignores malformed pings', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    vi.stubGlobal('fetch', vi.fn())
    await mount(client)

    setHidden(true)
    client.ping(null)
    client.ping('INSERT')
    client.ping({})
    client.ping({ op: 'TRUNCATE' })
    client.ping({ op: 'INSERT', event_id: 'not-a-uuid' })
    client.ping({ op: 'INSERT', event_id: 42 })

    expect(store.refreshInbox).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('skips the open body refetch when an update ping leaves the open row unchanged', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    store.traditionalEmails = [{ id: 'message-1', unread: false }]
    store.openEmailId = 'message-1'
    await mount(client)

    client.ping({ op: 'UPDATE' })
    await vi.advanceTimersByTimeAsync(1500)

    expect(store.refreshInbox).toHaveBeenCalledTimes(1)
    expect(store.refreshOpenThread).not.toHaveBeenCalled()
  })

  it('refetches the open body when the refreshed page changed the open row', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    store.traditionalEmails = [{ id: 'message-1', unread: false }]
    store.openEmailId = 'message-1'
    store.refreshInbox.mockImplementation(async () => {
      store.traditionalEmails[0].unread = true
    })
    await mount(client)

    client.ping({ op: 'UPDATE' })
    await vi.advanceTimersByTimeAsync(1500)

    expect(store.refreshOpenThread).toHaveBeenCalledTimes(1)
  })

  it('refetches the open body for an insert ping', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    store.traditionalEmails = [{ id: 'message-1', unread: false }]
    store.openEmailId = 'message-1'
    await mount(client)

    client.ping({ op: 'INSERT' })
    await vi.advanceTimersByTimeAsync(1500)

    expect(store.refreshOpenThread).toHaveBeenCalledTimes(1)
  })

  it('does not refresh while a search is active', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    store.activeSearchQuery = 'birthday'
    await mount(client)

    client.ping()
    vi.advanceTimersByTime(2000)

    expect(store.refreshInbox).not.toHaveBeenCalled()
  })

  it('refreshes an open thread while search results remain stable', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    store.openEmailId = 'message-1'
    store.activeSearchQuery = 'kitchen'
    await mount(client)

    client.ping({ op: 'INSERT' })
    vi.advanceTimersByTime(1500)

    expect(store.refreshInbox).not.toHaveBeenCalled()
    expect(store.refreshOpenThread).toHaveBeenCalledTimes(1)
  })

  it('refreshes once when the channel reaches SUBSCRIBED after being disconnected', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    await mount(client)

    client.setStatus('SUBSCRIBED')
    expect(store.refreshInbox).not.toHaveBeenCalled()

    client.setStatus('CHANNEL_ERROR')
    client.setStatus('SUBSCRIBED')
    expect(store.refreshInbox).toHaveBeenCalledTimes(1)
  })

  it('does nothing when the supabase client is null', async () => {
    store.userId = 'user-1'
    await mount(null)
    expect(store.refreshInbox).not.toHaveBeenCalled()
  })

  it('subscribes when a deferred client becomes available and removes its channel on logout', async () => {
    const client = makeMockClient()
    const clientRef = ref(null)
    const isAuthenticated = ref(true)
    store.userId = 'user-1'
    await mount(clientRef, isAuthenticated)

    expect(client.channel).not.toHaveBeenCalled()
    clientRef.value = client
    await nextTick()
    await flushAsync()
    expect(client.channel).toHaveBeenCalledWith('inbox:user-1', { config: { private: true } })

    isAuthenticated.value = false
    clientRef.value = null
    await nextTick()
    expect(client.removeChannel).toHaveBeenCalledWith(client.channelObj)
  })

  it('does not subscribe when unauthenticated or userId is unknown', async () => {
    const client = makeMockClient()
    await mount(client, ref(false))
    expect(client.channel).not.toHaveBeenCalled()
  })

  it('catches up once when a suspended background tab becomes visible', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    await mount(client)

    setHidden(true)
    vi.advanceTimersByTime(RESUME_REFRESH_AFTER_MS)
    setHidden(false)
    setHidden(false)

    expect(store.refreshInbox).toHaveBeenCalledTimes(1)
  })

  it('cancels a pending broadcast refresh when visibility catch-up refreshes immediately', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    await mount(client)

    client.ping()
    setHidden(true)
    vi.advanceTimersByTime(RESUME_REFRESH_AFTER_MS)
    setHidden(false)
    vi.advanceTimersByTime(1500)

    expect(store.refreshInbox).toHaveBeenCalledTimes(1)
  })

  it('serializes visibility and reconnect catch-up refreshes', async () => {
    let finishVisibilityRefresh
    store.refreshInbox.mockImplementationOnce(
      () => new Promise((resolve) => (finishVisibilityRefresh = resolve)),
    )
    const client = makeMockClient()
    store.userId = 'user-1'
    await mount(client)

    setHidden(true)
    vi.advanceTimersByTime(RESUME_REFRESH_AFTER_MS)
    setHidden(false)
    client.setStatus('CHANNEL_ERROR')
    client.setStatus('SUBSCRIBED')

    expect(store.refreshInbox).toHaveBeenCalledTimes(1)

    finishVisibilityRefresh()
    await Promise.resolve()
    await Promise.resolve()

    expect(store.refreshInbox).toHaveBeenCalledTimes(2)
  })

  it('runs a trailing refresh when a broadcast arrives during a slow catch-up', async () => {
    let finishCatchUp
    store.refreshInbox.mockImplementationOnce(
      () => new Promise((resolve) => (finishCatchUp = resolve)),
    )
    const client = makeMockClient()
    store.userId = 'user-1'
    await mount(client)

    setHidden(true)
    vi.advanceTimersByTime(RESUME_REFRESH_AFTER_MS)
    setHidden(false)
    client.ping()
    vi.advanceTimersByTime(1500)
    expect(store.refreshInbox).toHaveBeenCalledTimes(1)

    finishCatchUp()
    await Promise.resolve()
    await Promise.resolve()

    expect(store.refreshInbox).toHaveBeenCalledTimes(2)
  })

  // Alt-tabbing away and back is not a suspension: the broadcast channel
  // stayed connected, so nothing was missed and nothing needs refetching.
  it('does not refetch when the tab was hidden only briefly', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    await mount(client)

    setHidden(true)
    vi.advanceTimersByTime(RESUME_REFRESH_AFTER_MS - 1)
    setHidden(false)

    expect(store.refreshInbox).not.toHaveBeenCalled()
    expect(store.refreshOpenThread).not.toHaveBeenCalled()
  })

  it('refetches when the tab was hidden long enough to have been frozen', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    await mount(client)

    setHidden(true)
    vi.advanceTimersByTime(RESUME_REFRESH_AFTER_MS)
    setHidden(false)

    expect(store.refreshInbox).toHaveBeenCalledTimes(1)
    expect(store.refreshOpenThread).toHaveBeenCalledTimes(1)
  })

  it('runs a trailing refresh when the tab resumes during a slow broadcast refresh', async () => {
    let finishBroadcastRefresh
    store.refreshInbox.mockImplementationOnce(
      () => new Promise((resolve) => (finishBroadcastRefresh = resolve)),
    )
    const client = makeMockClient()
    store.userId = 'user-1'
    await mount(client)

    client.ping()
    vi.advanceTimersByTime(1500)
    setHidden(true)
    vi.advanceTimersByTime(RESUME_REFRESH_AFTER_MS)
    setHidden(false)
    expect(store.refreshInbox).toHaveBeenCalledTimes(1)

    finishBroadcastRefresh()
    await Promise.resolve()
    await Promise.resolve()

    expect(store.refreshInbox).toHaveBeenCalledTimes(2)
  })

  it('runs a trailing refresh after a second resume episode during a slow catch-up', async () => {
    let finishFirstCatchUp
    store.refreshInbox.mockImplementationOnce(
      () => new Promise((resolve) => (finishFirstCatchUp = resolve)),
    )
    const client = makeMockClient()
    store.userId = 'user-1'
    await mount(client)

    setHidden(true)
    vi.advanceTimersByTime(RESUME_REFRESH_AFTER_MS)
    setHidden(false)
    setHidden(true)
    vi.advanceTimersByTime(RESUME_REFRESH_AFTER_MS)
    setHidden(false)
    expect(store.refreshInbox).toHaveBeenCalledTimes(1)

    finishFirstCatchUp()
    await Promise.resolve()
    await Promise.resolve()

    expect(store.refreshInbox).toHaveBeenCalledTimes(2)
  })

  it("does not let an old user's slow refresh suppress a new user's catch-up", async () => {
    let finishOldRefresh
    store.refreshInbox.mockImplementationOnce(
      () => new Promise((resolve) => (finishOldRefresh = resolve)),
    )
    const client = makeMockClient()
    store.userId = 'user-1'
    await mount(client)

    setHidden(true)
    vi.advanceTimersByTime(RESUME_REFRESH_AFTER_MS)
    setHidden(false)
    store.userId = 'user-2'
    setHidden(true)
    vi.advanceTimersByTime(RESUME_REFRESH_AFTER_MS)
    setHidden(false)

    expect(store.refreshInbox).toHaveBeenCalledTimes(2)
    finishOldRefresh()
  })

  it('sets the access token before joining the private channel', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    await mount(client)

    expect(client.channel).toHaveBeenCalledWith('inbox:user-1', { config: { private: true } })
    expect(client.setAuth).toHaveBeenCalledWith('token-1')
    expect(client.setAuth.mock.invocationCallOrder[0]).toBeLessThan(
      client.channelObj.subscribe.mock.invocationCallOrder[0],
    )
  })

  it('re-applies a fresh token on every re-subscribe', async () => {
    const client = makeMockClient()
    const isAuthenticated = ref(true)
    const tokens = ['token-1', 'token-2']
    store.userId = 'user-1'
    await mount(client, isAuthenticated, async () => tokens.shift())

    isAuthenticated.value = false
    await nextTick()
    isAuthenticated.value = true
    await nextTick()
    await flushAsync()

    expect(client.setAuth).toHaveBeenNthCalledWith(1, 'token-1')
    expect(client.setAuth).toHaveBeenNthCalledWith(2, 'token-2')
    expect(client.channelObj.subscribe).toHaveBeenCalledTimes(2)
  })

  it('joins nothing without a token and refreshes on the fallback interval', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    await mount(client, ref(true), () => Promise.reject(new Error('no session')))

    expect(client.channel).not.toHaveBeenCalled()
    vi.advanceTimersByTime(REALTIME_FALLBACK_INTERVAL_MS - 1)
    expect(store.refreshInbox).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(store.refreshInbox).toHaveBeenCalledTimes(1)
  })

  it('keeps the fallback running after a channel error until SUBSCRIBED', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    await mount(client)

    client.setStatus('CHANNEL_ERROR')
    vi.advanceTimersByTime(REALTIME_FALLBACK_INTERVAL_MS)
    expect(store.refreshInbox).toHaveBeenCalledTimes(1)
    await flushAsync()
    expect(client.channelObj.subscribe).toHaveBeenCalledTimes(2)

    client.setStatus('SUBSCRIBED')
    expect(store.refreshInbox).toHaveBeenCalledTimes(2)

    vi.advanceTimersByTime(REALTIME_FALLBACK_INTERVAL_MS * 2)
    expect(store.refreshInbox).toHaveBeenCalledTimes(2)
  })

  it('leaves the fallback idle once the channel is SUBSCRIBED', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    await mount(client)

    client.setStatus('SUBSCRIBED')
    vi.advanceTimersByTime(REALTIME_FALLBACK_INTERVAL_MS * 2)
    expect(store.refreshInbox).not.toHaveBeenCalled()
  })

  it('stops the fallback when the scope is disposed', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    await mount(client, ref(true), () => Promise.reject(new Error('no session')))

    scope.stop()
    vi.advanceTimersByTime(REALTIME_FALLBACK_INTERVAL_MS * 2)
    expect(store.refreshInbox).not.toHaveBeenCalled()
  })

  it('removes the visibility listener on scope dispose', async () => {
    const client = makeMockClient()
    store.userId = 'user-1'
    await mount(client)
    scope.stop()

    setHidden(true)
    setHidden(false)

    expect(store.refreshInbox).not.toHaveBeenCalled()
  })
})
