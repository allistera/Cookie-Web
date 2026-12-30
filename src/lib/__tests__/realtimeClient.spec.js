import { afterEach, describe, expect, it, vi } from 'vitest'
import { setAuth0Client } from '../../auth0-client'
import { createRealtimeClient, getRealtimeClient, realtimeWsUrl } from '../realtimeClient'
import { NOTIFICATIONS_API_URL } from '../apiWorkers'

function makeFakeSocket() {
  const listeners = new Map()
  return {
    readyState: 1,
    send: vi.fn(),
    close: vi.fn(),
    addEventListener: vi.fn((type, cb) => listeners.set(type, cb)),
    emit(type, event = {}) {
      listeners.get(type)?.(event)
    },
  }
}

describe('realtimeClient', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('builds a wss:// /ws URL with user and ticket query params', () => {
    expect(realtimeWsUrl('https://notifications-api.infinitywave.online', 'user-1', 'abc')).toBe(
      'wss://notifications-api.infinitywave.online/ws?user=user-1&ticket=abc',
    )
    expect(realtimeWsUrl('http://localhost:8787', 'user-1', 'abc')).toBe(
      'ws://localhost:8787/ws?user=user-1&ticket=abc',
    )
  })

  it('exchanges auth headers for a single-use ticket via POST /ws-ticket', async () => {
    const fetchMock = vi.fn(async () => Response.json({ ticket: 'a'.repeat(64), userId: 'user-1' }))
    vi.stubGlobal('fetch', fetchMock)
    const client = createRealtimeClient()
    const result = await client.fetchTicket(async (extra) => ({
      Authorization: 'Bearer test',
      ...extra,
    }))
    expect(result).toEqual({ ticket: 'a'.repeat(64), userId: 'user-1' })
    expect(fetchMock).toHaveBeenCalledWith(
      `${NOTIFICATIONS_API_URL}/ws-ticket`,
      expect.objectContaining({
        method: 'POST',
        headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
      }),
    )
  })

  it('sends ping heartbeats, ignores pong and malformed frames, and reports status', () => {
    vi.useFakeTimers()
    const ws = makeFakeSocket()
    const onMessage = vi.fn()
    const onStatus = vi.fn()
    const client = createRealtimeClient({ WebSocketImpl: () => ws, heartbeatIntervalMs: 1000 })

    const conn = client.connect({ userId: 'user-1', ticket: 't', onMessage, onStatus })
    ws.emit('open')
    expect(onStatus).toHaveBeenCalledWith('SUBSCRIBED')

    vi.advanceTimersByTime(2500)
    expect(ws.send).toHaveBeenCalledTimes(2)
    expect(ws.send).toHaveBeenCalledWith('ping')

    ws.emit('message', { data: 'pong' })
    ws.emit('message', { data: '{bad json' })
    ws.emit('message', { data: JSON.stringify({ op: 'UPDATE' }) })
    expect(onMessage).toHaveBeenCalledTimes(1)
    expect(onMessage).toHaveBeenCalledWith({ op: 'UPDATE' })

    ws.emit('error')
    ws.emit('close')
    expect(onStatus).toHaveBeenCalledWith('CHANNEL_ERROR')
    expect(onStatus).toHaveBeenCalledWith('CLOSED')

    vi.advanceTimersByTime(5000)
    expect(ws.send).toHaveBeenCalledTimes(2)
    conn.close()
    expect(ws.close).toHaveBeenCalledWith(1000, 'client closing')
  })

  it('does not emit CLOSED or CHANNEL_ERROR after explicit close()', () => {
    const ws = makeFakeSocket()
    const onStatus = vi.fn()
    const client = createRealtimeClient({ WebSocketImpl: () => ws })
    const conn = client.connect({ userId: 'user-1', ticket: 't', onStatus })
    conn.close()
    ws.emit('error')
    ws.emit('close')
    expect(onStatus).not.toHaveBeenCalled()
  })

  it('closes a zombie socket when a ping receives no pong before heartbeatTimeoutMs', () => {
    vi.useFakeTimers()
    const ws = makeFakeSocket()
    const onStatus = vi.fn()
    const client = createRealtimeClient({
      WebSocketImpl: () => ws,
      heartbeatIntervalMs: 1000,
      heartbeatTimeoutMs: 400,
    })

    client.connect({ userId: 'user-1', ticket: 't', onStatus })
    ws.emit('open')
    vi.advanceTimersByTime(1000)
    expect(ws.send).toHaveBeenCalledWith('ping')

    // Answering with pong keeps the socket alive.
    ws.emit('message', { data: 'pong' })
    vi.advanceTimersByTime(500)
    expect(ws.close).not.toHaveBeenCalled()

    // Next ping goes unanswered -> closes with 4000 and notifies CLOSED once.
    vi.advanceTimersByTime(500)
    expect(ws.send).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(400)
    expect(ws.close).toHaveBeenCalledWith(4000, 'heartbeat timeout')
    ws.emit('close')
    expect(onStatus.mock.calls.filter(([s]) => s === 'CLOSED')).toHaveLength(1)
  })

  it('caps jittered exponential reconnect backoff at reconnectMaxMs', () => {
    const mid = createRealtimeClient({
      reconnectBaseMs: 1000,
      reconnectMaxMs: 5000,
      jitter: () => 0.5,
    })
    expect(mid.reconnectDelayMs(0)).toBe(1000)
    expect(mid.reconnectDelayMs(1)).toBe(2000)
    expect(mid.reconnectDelayMs(2)).toBe(4000)
    expect(mid.reconnectDelayMs(3)).toBe(5000)
    expect(mid.reconnectDelayMs(20)).toBe(5000)

    const low = createRealtimeClient({
      reconnectBaseMs: 1000,
      reconnectMaxMs: 5000,
      jitter: () => 0,
    })
    const high = createRealtimeClient({
      reconnectBaseMs: 1000,
      reconnectMaxMs: 5000,
      jitter: () => 1,
    })
    expect(low.reconnectDelayMs(0)).toBe(750)
    expect(high.reconnectDelayMs(0)).toBe(1250)
    expect(high.reconnectDelayMs(2)).toBe(5000)
  })

  it('returns null when Auth0 is not configured and memoizes when configured', async () => {
    setAuth0Client(null)
    await expect(getRealtimeClient()).resolves.toBeNull()
    setAuth0Client({})
    const first = await getRealtimeClient()
    const second = await getRealtimeClient()
    expect(first).not.toBeNull()
    expect(first).toBe(second)
  })
})
