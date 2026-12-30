import { getAuth0 } from '../auth0-client.js'
import { NOTIFICATIONS_API_URL } from './apiWorkers.js'
import { jsonRequest, UNTRACKED } from './jsonRequest.js'

// Live inbox WebSocket client backed by cookie-web-notifications' InboxHub
// Durable Object (WebSocket Hibernation API). Replaces @supabase/realtime-js.
//
// Each connection first exchanges the user's normal Auth0 access token for a
// single-use 256-bit hex ticket over POST /ws-ticket, so no bearer token ever
// appears in a WebSocket URL or server log. The client sends a plain "ping"
// heartbeat that the Durable Object answers with "pong" via its Hibernation
// auto-response without waking the isolate.
const HEARTBEAT_INTERVAL_MS = 25_000
const HEARTBEAT_TIMEOUT_MS = 10_000
const RECONNECT_BASE_MS = 1_000
const RECONNECT_MAX_MS = 30_000

/** @internal */
export function realtimeWsUrl(baseUrl, userId, ticket) {
  const target = new URL('/ws', baseUrl)
  target.protocol = target.protocol === 'http:' ? 'ws:' : 'wss:'
  target.searchParams.set('user', userId)
  target.searchParams.set('ticket', ticket)
  return target.href
}

/** @internal */
export function createRealtimeClient({
  baseUrl = NOTIFICATIONS_API_URL,
  WebSocketImpl = (...args) => new WebSocket(...args),
  heartbeatIntervalMs = HEARTBEAT_INTERVAL_MS,
  heartbeatTimeoutMs = HEARTBEAT_TIMEOUT_MS,
  reconnectBaseMs = RECONNECT_BASE_MS,
  reconnectMaxMs = RECONNECT_MAX_MS,
  jitter = Math.random,
} = {}) {
  return {
    async fetchTicket(authHeaders) {
      const headers = await authHeaders({ 'Content-Type': 'application/json' })
      return jsonRequest(`${baseUrl}/ws-ticket`, {
        ...UNTRACKED,
        method: 'POST',
        headers,
      })
    },
    connect({ userId, ticket, onMessage, onStatus }) {
      let closed = false
      let notifiedClosed = false
      let awaitingPong = false
      let heartbeatTimer = null
      let pongTimer = null
      const ws = WebSocketImpl(realtimeWsUrl(baseUrl, userId, ticket))
      const clearPongTimer = () => {
        if (pongTimer !== null) {
          clearTimeout(pongTimer)
          pongTimer = null
        }
      }
      const stopHeartbeat = () => {
        if (heartbeatTimer !== null) {
          clearInterval(heartbeatTimer)
          heartbeatTimer = null
        }
        clearPongTimer()
        awaitingPong = false
      }
      const emitClosed = () => {
        stopHeartbeat()
        if (!closed && !notifiedClosed) {
          notifiedClosed = true
          onStatus?.('CLOSED')
        }
      }
      ws.addEventListener('open', () => {
        if (closed) return
        onStatus?.('SUBSCRIBED')
        stopHeartbeat()
        heartbeatTimer = setInterval(() => {
          if (ws.readyState !== 1) return
          awaitingPong = true
          ws.send('ping')
          if (pongTimer === null) {
            pongTimer = setTimeout(() => {
              pongTimer = null
              if (closed || !awaitingPong) return
              try {
                ws.close(4000, 'heartbeat timeout')
              } catch {
                // Already closed.
              }
              emitClosed()
            }, heartbeatTimeoutMs)
          }
        }, heartbeatIntervalMs)
      })
      ws.addEventListener('message', (event) => {
        if (closed) return
        awaitingPong = false
        clearPongTimer()
        if (event.data === 'pong') return
        try {
          onMessage?.(JSON.parse(event.data))
        } catch {
          // Ignore malformed frames.
        }
      })
      ws.addEventListener('close', () => {
        emitClosed()
      })
      ws.addEventListener('error', () => {
        if (!closed && !notifiedClosed) onStatus?.('CHANNEL_ERROR')
      })
      return {
        close() {
          closed = true
          stopHeartbeat()
          try {
            ws.close(1000, 'client closing')
          } catch {
            // Already closed.
          }
        },
      }
    },
    reconnectDelayMs(attempt) {
      const base = Math.min(reconnectMaxMs, reconnectBaseMs * 2 ** Math.min(attempt, 10))
      const factor = 0.75 + 0.5 * jitter()
      return Math.min(reconnectMaxMs, Math.max(1, Math.round(base * factor)))
    },
  }
}

let client

export function getRealtimeClient() {
  // Return null when Auth0 is unavailable (E2E/dev fixture mode) so the app
  // never calls the production notifications Worker without a real session.
  if (!getAuth0()) return Promise.resolve(null)
  if (!client) client = createRealtimeClient()
  return Promise.resolve(client)
}
