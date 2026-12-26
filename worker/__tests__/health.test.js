// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

import { BACKENDS } from '../../api/_lib/health.js'
import { createHealthHandler, HEALTH_CACHE_MS, probeFetch } from '../health.js'

const OK = { status: 'ok', checks: { database: { status: 'ok' } } }
const DEGRADED = { status: 'degraded', checks: { database: { status: 'error' } } }
const request = (method = 'GET') =>
  new Request('https://mail.infinitywave.online/api/health', { method })

describe('GET /api/health on Workers', () => {
  it('reports readiness, and the same status without a body for HEAD', async () => {
    const ready = await createHealthHandler({ probe: async () => OK })(request())
    expect(ready.status).toBe(200)
    expect(ready.headers.get('Cache-Control')).toBe('no-store')
    expect(await ready.json()).toEqual(OK)

    const head = await createHealthHandler({ probe: async () => DEGRADED })(request('HEAD'))
    expect(head.status).toBe(503)
    expect(await head.text()).toBe('')
  })

  it('reuses a finished result for 30 seconds, then probes again', async () => {
    let clock = 1_000
    const probe = vi.fn().mockResolvedValueOnce(OK).mockResolvedValueOnce(DEGRADED)
    const health = createHealthHandler({ probe, now: () => clock })
    await health(request())
    clock += HEALTH_CACHE_MS - 1
    expect((await health(request())).status).toBe(200)
    expect(probe).toHaveBeenCalledOnce()
    clock += 1
    expect((await health(request())).status).toBe(503)
    expect(probe).toHaveBeenCalledTimes(2)
  })

  // Workers cancel a request that waits on another request's I/O.
  it('does not make one request wait on a probe another started', async () => {
    const probe = vi.fn().mockReturnValueOnce(new Promise(() => {}))
    probe.mockResolvedValueOnce(OK)
    const health = createHealthHandler({ probe })
    void health(request())
    expect((await health(request())).status).toBe(200)
  })

  it('refuses other methods without probing', async () => {
    const probe = vi.fn()
    const response = await createHealthHandler({ probe })(request('POST'))
    expect(response.status).toBe(405)
    expect(response.headers.get('Allow')).toBe('GET, HEAD')
    expect(probe).not.toHaveBeenCalled()
  })
})

describe('probe routing', () => {
  it('uses the service binding for each API Worker and fetch for the rest', async () => {
    const send = vi.fn()
    const env = Object.fromEntries(
      Object.keys(BACKENDS).map((name) => [name.toUpperCase(), { fetch: vi.fn() }]),
    )
    const probe = probeFetch(env, send)
    for (const [name, origin] of Object.entries(BACKENDS)) {
      probe(`${origin}/health`, { redirect: 'error' })
      expect(env[name.toUpperCase()].fetch).toHaveBeenCalledExactlyOnceWith(`${origin}/health`, {
        redirect: 'manual',
      })
    }
    expect(send).not.toHaveBeenCalled()
    probe('https://meilisearch.infinitywave.online/health', { redirect: 'error' })
    expect(send).toHaveBeenCalledExactlyOnceWith('https://meilisearch.infinitywave.online/health', {
      redirect: 'manual',
    })
  })

  it('routes the Meilisearch probe over MEILISEARCH_VPC using http when bound', () => {
    const send = vi.fn()
    const vpcFetch = vi.fn()
    const probe = probeFetch({ MEILISEARCH_VPC: { fetch: vpcFetch } }, send)
    probe('https://meilisearch.infinitywave.online/health', { redirect: 'error' })
    expect(send).not.toHaveBeenCalled()
    expect(vpcFetch).toHaveBeenCalledOnce()
    const [calledUrl, calledInit] = vpcFetch.mock.calls[0]
    expect(calledUrl.href).toBe('http://meilisearch.infinitywave.online/health')
    expect(calledInit).toEqual({ redirect: 'manual' })
  })
})
