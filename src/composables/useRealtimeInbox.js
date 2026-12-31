import { onScopeDispose, unref, watch } from 'vue'
import {
  browserNotificationPermission,
  browserNotificationsEnabled,
  showNewEmailNotification,
  showPushNotification,
  showReminderNotification,
} from '../features/mail/browserNotifications'
import { NOTIFICATIONS_API_URL } from '../lib/apiWorkers'
import { onReconnect } from '../lib/connectivity'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { mapEmailRow } from '../stores/mailboxModel'

const DEBOUNCE_MS = 1500
const NOTIFICATION_CLAIM_RETRIES = 60
// A tab hidden for less than this was alt-tabbed, not frozen: its WebSocket
// stayed up and delivered every ping, so resuming has nothing to catch up on.
// Browsers only start freezing background tabs after minutes.
/** @internal */
export const RESUME_REFRESH_AFTER_MS = 60_000

// Pings are coalesced into at most one refresh per interval, hidden tab or
// not, so a burst of pings costs the API a refetch every few seconds, not one
// per ping.
/** @internal */
export const BROADCAST_REFRESH_INTERVAL_MS = 5000
// While the socket is not SUBSCRIBED, the inbox is refreshed at this interval
// and the connection is retried with a fresh ticket, so mail still arrives
// when realtime is down.
/** @internal */
export const REALTIME_FALLBACK_INTERVAL_MS = 3 * 60 * 1000
// Each INSERT ping may name an event to claim. Cap how many claims one refresh
// may POST, so a burst of pings cannot flood the notification endpoint. Real
// inserts rarely burst past it.
/** @internal */
export const MAX_PENDING_NOTIFICATION_EVENTS = 10
const PING_OPS = new Set(['INSERT', 'UPDATE', 'DELETE', 'REMINDER', 'PUSH'])
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// The server only ever sends {op, event_id?}; anything else on the socket is
// not ours, so it parses to null and is ignored.
function parsePing(payload) {
  const op = payload?.op
  if (!PING_OPS.has(op)) return null
  if (payload.event_id === undefined) return { op, eventId: null }
  const eventId = String(payload.event_id)
  return UUID_RE.test(eventId) ? { op, eventId } : null
}

// Connects to the authenticated user's content-free InboxHub WebSocket and
// refreshes the inbox store through the normal Auth0-protected API when a ping
// arrives. Requires: authenticated, a known store.userId (set from GET
// /emails), and a non-null realtime client. Each connect first exchanges the
// user's Auth0 access token for a single-use upgrade ticket via POST
// /ws-ticket. Until the socket is SUBSCRIBED, a fallback timer refreshes the
// inbox and retries with a fresh ticket; transient disconnects also retry on
// exponential backoff. Reconnects whenever userId or auth state changes, and
// cleans up on scope dispose.
export function useRealtimeInbox(store, realtimeRef, isAuthenticated, router) {
  let socket = null
  let joinAttempt = 0
  let fallbackTimer = null
  let reconnectTimer = null
  let reconnectAttempt = 0
  let debounceTimer = null
  let refreshPromise = null
  let refreshUserId = null
  let refreshQueued = false
  let lastBroadcastRefreshAt = -Infinity
  // An UPDATE ping (flags, labels, AI drafts) rarely touches the open
  // thread's body; an INSERT/DELETE, or a catch-up after missed pings, may.
  let openThreadDirty = false
  let wasDisconnected = false
  let hiddenAt = document.hidden ? Date.now() : null
  let lifecycleVersion = 0
  let disposed = false
  const pendingNotificationEventIds = new Set()
  const notificationRetryTimers = new Set()

  function client() {
    return unref(realtimeRef)
  }

  // A background *tab* reliably reports document.hidden. An installed
  // standalone PWA (its own window, no tabs) only goes hidden when minimized
  // or fully occluded — switching focus to another app while it sits visible
  // on screen leaves document.hidden false, so document.hidden alone never
  // fires notifications for an installed app the user isn't looking at.
  // hasFocus() catches that case too.
  function isBackgrounded() {
    return document.hidden || !document.hasFocus()
  }

  function canShowBrowserNotification(userId, version, reminder) {
    // Cookie Desktop already delivers native new-mail notifications via the
    // Dock badge / latestMail bridge; skip duplicate browser notifications.
    if (!reminder && globalThis.window?.__cookieDesktop) return false
    return (
      !disposed &&
      version === lifecycleVersion &&
      isAuthenticated.value &&
      store.userId === userId &&
      (reminder || isBackgrounded()) &&
      browserNotificationPermission() === 'granted' &&
      browserNotificationsEnabled(userId)
    )
  }

  async function postNotificationEvent(endpoint, body, responseType) {
    const headers = await store.authHeaders({ 'Content-Type': 'application/json' })
    return jsonRequest(`${NOTIFICATIONS_API_URL}/${endpoint}`, {
      ...UNTRACKED,
      method: 'POST',
      headers,
      body,
      responseType,
    })
  }

  // The loaded list may show search results or predate categorisation.
  // While paused only notify for confirmed Important inbox messages.
  async function isImportantArrival(messageId) {
    if (!messageId) return false
    try {
      const { emails } = await store.fetchEmailPage()
      const row = emails.find((email) => email.id === messageId)
      if (!row) return false
      const email = mapEmailRow(row)
      return email.screeningStatus === 'allowed' && store.isImportantEmail(email)
    } catch {
      return false
    }
  }

  async function claimNotificationEvent(
    eventId,
    userId,
    version,
    retriesRemaining = NOTIFICATION_CLAIM_RETRIES,
    kind = 'email',
  ) {
    const immediate = kind === 'reminder' || kind === 'push'
    if (!canShowBrowserNotification(userId, version, immediate)) return
    try {
      const endpoint =
        kind === 'reminder'
          ? 'reminder-event'
          : kind === 'push'
            ? 'push-event'
            : 'notification-event'
      let claimed
      try {
        claimed = await postNotificationEvent(endpoint, { action: 'claim', eventId })
      } catch (error) {
        if (!immediate && (error.status === 423 || error.status === 425) && retriesRemaining > 0) {
          const parsedRetry = Number.parseInt(error.headers?.get?.('Retry-After') || '30', 10)
          const retryAfter = Number.isFinite(parsedRetry) ? Math.max(1, parsedRetry) : 30
          const timer = setTimeout(() => {
            notificationRetryTimers.delete(timer)
            claimNotificationEvent(eventId, userId, version, retriesRemaining - 1)
          }, retryAfter * 1000)
          notificationRetryTimers.add(timer)
          return
        }
        if (error.status === 404) return
        throw error
      }
      // 204: nothing left to claim.
      if (claimed === null) return
      if (!immediate && store.inboxPause && !(await isImportantArrival(claimed.message?.id))) return
      if (!canShowBrowserNotification(userId, version, immediate)) return
      const openPath = (path) => {
        if (!disposed && isAuthenticated.value && store.userId === userId) router?.push(path)
      }
      const notification =
        kind === 'reminder'
          ? showReminderNotification(claimed, openPath)
          : kind === 'push'
            ? showPushNotification(claimed, openPath)
            : await showNewEmailNotification(claimed.message, openPath)
      if (!notification) return

      // A refused ack is left alone; only a lost connection is reported.
      await postNotificationEvent(
        endpoint,
        { action: 'ack', eventId: claimed.eventId, claimToken: claimed.claimToken },
        'none',
      ).catch((error) => {
        if (!error.status) throw error
      })
    } catch (error) {
      console.error('Failed to process browser notification event:', error)
    }
  }

  // Lightweight signature of the open email's metadata (never serializing full
  // body text), looked up across all loaded folders so non-inbox folders do not
  // needlessly refetch full bodies on every unrelated mailbox UPDATE ping.
  function openRowSignature() {
    const id = store.openEmailId
    const row = id
      ? (store.emailById?.(id) ?? store.traditionalEmails.find((email) => email.id === id))
      : null
    if (!row) return null
    return JSON.stringify([
      row.unread,
      row.starred,
      row.isArchived,
      row.isSpam,
      row.scheduledFor,
      row.followUpAt,
      row.readAt,
      row.sentAt,
      row.threadCount,
      row.aiSummary,
      row.category?.id ?? null,
      row.labels?.map((label) => label.name),
    ])
  }

  // Refetch the open body only when the thread may have changed: always for
  // a structural ping or catch-up, otherwise only when the refreshed inbox
  // page changed the open email's row.
  function refreshStore(threadDirty) {
    if (store.activeSearchQuery) return Promise.resolve(store.refreshOpenThread())
    const before = openRowSignature()
    const inboxRefresh = Promise.resolve(store.refreshInbox())
    const threadRefresh =
      threadDirty || before === null
        ? Promise.resolve(store.refreshOpenThread())
        : inboxRefresh.then(() =>
            openRowSignature() === before ? undefined : store.refreshOpenThread(),
          )
    return Promise.all([inboxRefresh, threadRefresh])
  }

  // Visibility/reconnect catch-ups may have missed any kind of ping.
  function catchUp() {
    openThreadDirty = true
    store.realtimeVersion = (store.realtimeVersion ?? 0) + 1
    refreshNow()
  }

  function refreshNow() {
    if (!client() || !isAuthenticated.value || !store.userId) return
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    if (refreshPromise && refreshUserId === store.userId) {
      refreshQueued = true
      return refreshPromise
    }

    const userId = store.userId
    const version = lifecycleVersion
    const notificationEventIds = [...pendingNotificationEventIds]
    pendingNotificationEventIds.clear()
    const threadDirty = openThreadDirty
    openThreadDirty = false
    const storeRefresh = refreshStore(threadDirty)
    const refresh = notificationEventIds.length
      ? storeRefresh.then(() =>
          Promise.all(
            notificationEventIds.map((eventId) => claimNotificationEvent(eventId, userId, version)),
          ),
        )
      : storeRefresh
    refreshPromise = refresh
    refreshUserId = userId
    const finishRefresh = () => {
      if (refreshPromise !== refresh) return
      refreshPromise = null
      refreshUserId = null
      if (refreshQueued) {
        refreshQueued = false
        refreshNow()
      }
    }
    refresh.then(finishRefresh, finishRefresh)
    return refresh
  }

  function broadcastRefresh() {
    lastBroadcastRefreshAt = Date.now()
    refreshNow()
  }

  function scheduleRefresh() {
    // A refresh is already scheduled; it picks this ping up too.
    if (debounceTimer) return
    // Background tabs throttle timers aggressively. If the WebSocket delivered
    // the ping before suspension, refresh immediately so the unread count (and
    // tab title badge) can update without waiting on the visible-tab debounce —
    // unless a broadcast refresh ran within the last interval.
    const sinceLast = Date.now() - lastBroadcastRefreshAt
    const wait = Math.max(
      document.hidden ? 0 : DEBOUNCE_MS,
      BROADCAST_REFRESH_INTERVAL_MS - sinceLast,
    )
    if (wait <= 0) {
      broadcastRefresh()
      return
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      broadcastRefresh()
    }, wait)
  }

  function startFallback() {
    fallbackTimer ??= setInterval(fallbackTick, REALTIME_FALLBACK_INTERVAL_MS)
  }

  function stopFallback() {
    clearInterval(fallbackTimer)
    fallbackTimer = null
  }

  function stopReconnect() {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }

  function scheduleReconnect(userId) {
    if (disposed || reconnectTimer !== null || !isAuthenticated.value || !client()) return
    const delay = client().reconnectDelayMs?.(reconnectAttempt) ?? 1_000
    reconnectAttempt += 1
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      if (!disposed && isAuthenticated.value && store.userId === userId && client()) {
        subscribe(userId)
      }
    }, delay)
  }

  // Runs while the socket is not SUBSCRIBED. It retries with a fresh ticket
  // and refreshes the inbox. The open thread is refetched only if its row
  // changed, not on every tick, because this runs every few minutes for as
  // long as realtime is down.
  function fallbackTick() {
    const userId = store.userId
    if (isAuthenticated.value && userId && client()) subscribe(userId)
    refreshNow()
  }

  function detachSocket() {
    stopReconnect()
    if (socket) {
      socket.close()
      socket = null
    }
  }

  function teardown() {
    lifecycleVersion += 1
    joinAttempt += 1
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    detachSocket()
    stopFallback()
    reconnectAttempt = 0
    wasDisconnected = false
    refreshQueued = false
    openThreadDirty = false
    pendingNotificationEventIds.clear()
    for (const timer of notificationRetryTimers) clearTimeout(timer)
    notificationRetryTimers.clear()
  }

  // Exchanges the Auth0 access token for a single-use ticket and opens the
  // user's InboxHub WebSocket. Without a ticket nothing is opened, and the
  // fallback timer keeps running.
  async function subscribe(userId) {
    const attempt = (joinAttempt += 1)
    detachSocket()
    startFallback()
    try {
      const realtime = client()
      if (!realtime) return
      const response = await realtime.fetchTicket(store.authHeaders)
      const ticket = response?.ticket
      if (attempt !== joinAttempt || client() !== realtime) return
      if (!ticket) {
        wasDisconnected = true
        scheduleReconnect(userId)
        return
      }

      const created = realtime.connect({
        userId: response.userId ?? userId,
        ticket,
        onMessage(payload) {
          const ping = parsePing(payload)
          if (!ping || socket !== created) return
          store.realtimeVersion = (store.realtimeVersion ?? 0) + 1
          // Reminders and automation pushes are time-sensitive even in a
          // focused tab and have no mail to refresh or classify.
          if (ping.op === 'REMINDER') {
            if (ping.eventId)
              void claimNotificationEvent(ping.eventId, userId, lifecycleVersion, 0, 'reminder')
            return
          }
          if (ping.op === 'PUSH') {
            if (ping.eventId)
              void claimNotificationEvent(ping.eventId, userId, lifecycleVersion, 0, 'push')
            return
          }
          if (ping.op !== 'UPDATE') openThreadDirty = true
          if (
            ping.op === 'INSERT' &&
            ping.eventId &&
            pendingNotificationEventIds.size < MAX_PENDING_NOTIFICATION_EVENTS
          ) {
            pendingNotificationEventIds.add(ping.eventId)
          }
          scheduleRefresh()
        },
        onStatus(status) {
          if (socket !== created) return
          if (status === 'SUBSCRIBED') {
            stopFallback()
            stopReconnect()
            reconnectAttempt = 0
            // Catch pings missed while offline/reconnecting.
            if (wasDisconnected) catchUp()
            wasDisconnected = false
          } else {
            wasDisconnected = true
            startFallback()
            scheduleReconnect(userId)
          }
        },
      })
      socket = created
    } catch (error) {
      if (attempt !== joinAttempt) return
      console.error('Failed to connect to the inbox realtime socket:', error)
      wasDisconnected = true
      scheduleReconnect(userId)
    }
  }

  watch(
    () => [isAuthenticated.value, store.userId, client()],
    ([authenticated, userId, realtime]) => {
      teardown()
      if (authenticated && userId && realtime) subscribe(userId)
    },
    { immediate: true },
  )

  // A meeting ending changes folder membership without a database write.
  // Re-arm for long waits without overflowing the browser timer.
  watch(
    [() => store.nextMeetingWake, isAuthenticated],
    ([wake, authenticated], _, onCleanup) => {
      if (!authenticated || !wake || !Number.isFinite(Date.parse(wake))) return
      let timer
      function arm() {
        const remaining = Date.parse(wake) - Date.now()
        if (remaining > 0) timer = setTimeout(arm, Math.min(remaining + 250, 2_000_000_000))
        else {
          // Keep checking until the server advances the timestamp. The
          // device clock can be fast or the first refresh can be offline.
          timer = setTimeout(arm, 30_000)
          store.realtimeVersion = (store.realtimeVersion ?? 0) + 1
          if (!store.activeSearchQuery) void Promise.resolve(store.refreshInbox()).catch(() => {})
        }
      }
      arm()
      onCleanup(() => clearTimeout(timer))
    },
    { immediate: true },
  )

  // Browsers may freeze a background tab without reporting a WebSocket
  // disconnect. In that case pings sent while suspended cannot be replayed,
  // so refetch once when the tab resumes — but only after a spell long enough
  // to have been a suspension, not every alt-tab.
  function onVisibilityChange() {
    if (document.hidden) {
      hiddenAt = Date.now()
    } else if (hiddenAt !== null) {
      const hiddenFor = Date.now() - hiddenAt
      hiddenAt = null
      if (hiddenFor >= RESUME_REFRESH_AFTER_MS) catchUp()
    }
  }

  document.addEventListener('visibilitychange', onVisibilityChange)
  const stopConnectivity = onReconnect(() => {
    if (disposed || !isAuthenticated.value) return
    const userId = store.userId
    if (!userId || !client()) return
    if (wasDisconnected || !socket) {
      reconnectAttempt = 0
      stopReconnect()
      subscribe(userId)
    } else {
      catchUp()
    }
  })

  onScopeDispose(() => {
    disposed = true
    stopConnectivity()
    document.removeEventListener('visibilitychange', onVisibilityChange)
    teardown()
  })
}
