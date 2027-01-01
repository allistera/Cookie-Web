import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHandler, HEALTH_CACHE_MS } from '../health.js'
import * as apiWorkers from '../../src/lib/apiWorkers.js'
import { createHealthChecks, HEALTH_TIMEOUT_MS, runHealthChecks } from '../_lib/health.js'
import { responseRecorder } from './sendTestResponse.js'

afterEach(() => vi.useRealTimers())

describe('GET /api/health', () => {
  it('returns fresh readiness status when every dependency succeeds', async () => {
    const database = vi.fn(async () => {})
    const res = responseRecorder()
    await createHandler({ checks: { database } })({ method: 'GET' }, res)
    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.body)).toEqual({ status: 'ok', checks: { database: { status: 'ok' } } })
    expect(res.headers['Cache-Control']).toBe('no-store')
    expect(database).toHaveBeenCalledOnce()
  })
  it('returns 503 without leaking dependency errors', async () => {
    const res = responseRecorder()
    await createHandler({
      checks: {
        database: async () => {
          throw new Error('postgres://private:secret@database')
        },
        tasks: async () => {},
      },
    })({ method: 'GET' }, res)
    expect(res.statusCode).toBe(503)
    expect(JSON.parse(res.body)).toEqual({
      status: 'degraded',
      checks: { database: { status: 'error' }, tasks: { status: 'ok' } },
    })
    expect(res.body).not.toContain('secret')
  })
  it('supports HEAD with the same readiness status and no body', async () => {
    const res = responseRecorder()
    await createHandler({
      checks: {
        database: async () => {
          throw new Error('down')
        },
      },
    })({ method: 'HEAD' }, res)
    expect(res.statusCode).toBe(503)
    expect(res.body).toBeUndefined()
  })
  it('answers from one run for 30 seconds, then probes again', async () => {
    let clock = 1_000
    let healthy = true
    const database = vi.fn(async () => {
      if (!healthy) throw new Error('down')
    })
    const handler = createHandler({ checks: { database }, now: () => clock })
    const get = async (method = 'GET') => {
      const res = responseRecorder()
      await handler({ method }, res)
      return res
    }
    const [first, second] = await Promise.all([get(), get()])
    healthy = false
    clock += HEALTH_CACHE_MS - 1
    const cached = await get('HEAD')
    expect(database).toHaveBeenCalledOnce()
    expect([first.statusCode, second.statusCode, cached.statusCode]).toEqual([200, 200, 200])
    expect(JSON.parse(second.body)).toEqual({
      status: 'ok',
      checks: { database: { status: 'ok' } },
    })
    clock += 1
    const fresh = await get()
    expect(database).toHaveBeenCalledTimes(2)
    expect(fresh.statusCode).toBe(503)
    expect(JSON.parse(fresh.body)).toEqual({
      status: 'degraded',
      checks: { database: { status: 'error' } },
    })
  })
  it.each(['POST', 'PUT', 'DELETE', 'OPTIONS'])('rejects %s without probing', async (method) => {
    const database = vi.fn()
    const res = responseRecorder()
    await createHandler({ checks: { database } })({ method }, res)
    expect(res.statusCode).toBe(405)
    expect(res.headers.Allow).toBe('GET, HEAD')
    expect(database).not.toHaveBeenCalled()
  })
  it('accepts a slow Worker response just before the ten-second deadline', async () => {
    vi.useFakeTimers()
    const search = () =>
      new Promise((resolve) => {
        setTimeout(resolve, 9_999)
      })
    const pending = runHealthChecks({ search })
    await vi.advanceTimersByTimeAsync(9_999)
    expect((await pending).status).toBe('ok')
  })
  it('runs checks concurrently and aborts stalled probes at ten seconds', async () => {
    vi.useFakeTimers()
    const signals = []
    const hanging = vi.fn((signal) => {
      signals.push(signal)
      return new Promise(() => {})
    })
    const pending = runHealthChecks({ search: hanging, tasks: hanging, database: async () => {} })
    await vi.advanceTimersByTimeAsync(0)
    expect(hanging).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await pending).toEqual({
      status: 'degraded',
      checks: {
        search: { status: 'error' },
        tasks: { status: 'error' },
        database: { status: 'ok' },
      },
    })
    expect(signals.every((signal) => signal.aborted)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('production health probes', () => {
  it('uses read-only SQL and all fixed backend health URLs without credentials', async () => {
    const sql = vi.fn(async () => [{ '?column?': 1 }])
    const send = vi.fn(async (url) =>
      Response.json({ status: String(url).includes('meilisearch') ? 'available' : 'ok' }),
    )
    const checks = createHealthChecks({
      fetch: send,
      getSql: () => sql,
      env: { DATABASE_URL: 'configured' },
    })
    const result = await runHealthChecks(checks)
    expect(result.status).toBe('ok')
    // Every API Worker the app has an address for, so that one added later is
    // not left out.
    const workers = Object.values(apiWorkers)
    expect(send.mock.calls.map(([url]) => String(url))).toEqual(
      expect.arrayContaining(workers.map((origin) => `${origin}/health`)),
    )
    expect(Object.keys(result.checks)).toHaveLength(workers.length + 2)
    expect(sql.mock.calls[0][0].join('')).toBe('SELECT 1')
    expect(send).toHaveBeenCalledTimes(workers.length + 1)
    for (const [url, options] of send.mock.calls) {
      expect(new URL(url).pathname).toBe('/health')
      expect(options).toMatchObject({ method: 'GET', redirect: 'error', cache: 'no-store' })
      expect(options.headers).toBeUndefined()
    }
  })
  it('reports a missing database setting without attempting a connection', async () => {
    const getSql = vi.fn()
    const { database } = createHealthChecks({ getSql, env: {} })
    expect((await runHealthChecks({ database })).status).toBe('degraded')
    expect(getSql).not.toHaveBeenCalled()
  })
  it('cancels a database probe when its deadline expires without unhandled rejections', async () => {
    vi.useFakeTimers()
    const query = Object.assign(new Promise(() => {}), {
      cancel: vi.fn(() => Promise.reject(new Error('already closed'))),
    })
    const { database } = createHealthChecks({
      getSql: () => () => query,
      env: { DATABASE_URL: 'configured' },
    })
    const pending = runHealthChecks({ database })
    await vi.advanceTimersByTimeAsync(HEALTH_TIMEOUT_MS)
    expect((await pending).status).toBe('degraded')
    expect(query.cancel).toHaveBeenCalledOnce()
  })
  it.each([
    async () => new Response('private upstream details', { status: 503 }),
    async () => Response.json({ status: 'unavailable' }),
    async () => new Response('<html>not a health response</html>'),
    async () => {
      throw new Error('private connection details')
    },
  ])('rejects unhealthy and invalid HTTP probe responses', async (send) => {
    const { search } = createHealthChecks({ fetch: send })
    expect(await runHealthChecks({ search })).toEqual({
      status: 'degraded',
      checks: { search: { status: 'error' } },
    })
  })
  it('bounds a response whose headers arrive but whose JSON body stalls', async () => {
    vi.useFakeTimers()
    const { search } = createHealthChecks({
      fetch: async () => ({ ok: true, json: () => new Promise(() => {}) }),
    })
    const pending = runHealthChecks({ search })
    await vi.advanceTimersByTimeAsync(HEALTH_TIMEOUT_MS)
    expect((await pending).status).toBe('degraded')
  })
})
