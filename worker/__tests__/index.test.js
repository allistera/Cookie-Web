// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createWorker } from '../index.js'

const ORIGIN = 'https://mail.infinitywave.online'
const IMMUTABLE = 'public, max-age=31536000, immutable'
const worker = createWorker({ health: async () => new Response('health') })

function assets(body, contentType) {
  return {
    ASSETS: {
      fetch: vi.fn(
        async () =>
          new Response(body, {
            headers: { 'Content-Type': contentType, 'Cache-Control': IMMUTABLE },
          }),
      ),
    },
  }
}

const send = (path, init, env = assets('<html></html>', 'text/html')) =>
  worker.fetch(new Request(`${ORIGIN}${path}`, init), env, {})

afterEach(() => vi.unstubAllGlobals())

describe('build assets', () => {
  it('serves an existing chunk as it is', async () => {
    const response = await send(
      '/assets/index-a.js',
      {},
      assets('export {}', 'text/javascript; charset=utf-8'),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe(IMMUTABLE)
    expect(await response.text()).toBe('export {}')
  })

  // index.html under a script URL would be kept for a year, and an open tab
  // could not tell that the chunk is gone.
  it('answers a missing chunk with an uncached 404 rather than index.html', async () => {
    const response = await send('/assets/index-missing.js')
    expect(response.status).toBe(404)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('Content-Type')).not.toContain('text/html')
  })

  it('passes on a not-modified answer, which has no content type', async () => {
    const env = { ASSETS: { fetch: async () => new Response(null, { status: 304 }) } }
    expect((await send('/assets/index-a.js', {}, env)).status).toBe(304)
  })
})

describe('Sentry tunnel', () => {
  it('forwards an envelope to the fixed Sentry endpoint without cookies or address', async () => {
    const upstream = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', upstream)
    const response = await send('/monitoring', {
      method: 'POST',
      body: 'envelope',
      headers: {
        'Content-Type': 'text/plain;charset=UTF-8',
        Cookie: 'session=private',
        'CF-Connecting-IP': '192.0.2.1',
        Authorization: 'Bearer private',
      },
    })
    expect(response.status).toBe(200)
    const [url, init] = upstream.mock.calls[0]
    expect(url).toMatch(/^https:\/\/o\d+\.ingest\.de\.sentry\.io\/api\/\d+\/envelope\/$/u)
    expect(init.method).toBe('POST')
    expect([...init.headers.keys()]).toEqual(['content-type'])
    expect(await new Response(init.body).text()).toBe('envelope')
  })

  it('refuses other methods and reports an unreachable Sentry', async () => {
    const upstream = vi.fn(async () => {
      throw new Error('private connection details')
    })
    vi.stubGlobal('fetch', upstream)
    expect((await send('/monitoring')).status).toBe(405)
    expect(upstream).not.toHaveBeenCalled()
    const failed = await send('/monitoring', { method: 'POST', body: 'x' })
    expect(failed.status).toBe(502)
    expect(await failed.text()).not.toContain('private')
  })
})

describe('API paths', () => {
  it('redirects old read receipts with their query', async () => {
    const response = await send('/api/read-receipts?token=a%2Bb')
    expect(response.status).toBe(307)
    expect(response.headers.get('Location')).toBe(
      'https://receipts-api.infinitywave.online/read-receipts?token=a%2Bb',
    )
  })

  it('routes health and answers any other API path with a 404', async () => {
    expect(await (await send('/api/health')).text()).toBe('health')
    expect((await send('/api/send')).status).toBe(404)
  })

  it('leaves everything else to the static assets', async () => {
    expect(await (await send('/inbox')).text()).toBe('<html></html>')
  })
})
