import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'

import { describe, expect, it, vi } from 'vitest'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..')

describe('service worker shell', () => {
  // The worker matches cached requests by their whole URL, so the precached
  // bridge must carry the same ?v= as the URL the reader frame loads.
  it('precaches the email body bridge at the URL the reader requests', () => {
    const reader = readFileSync(join(ROOT, 'src/components/EmailBody.vue'), 'utf8')
    const bridgeUrl = reader.match(/const emailBodyBridgeUrl = '([^']+)'/)?.[1]
    expect(bridgeUrl).toMatch(/^\/email-body-bridge\.js\?v=\d+$/)
    const worker = readFileSync(join(ROOT, 'public/sw.js'), 'utf8')
    expect(worker).toContain(`'${bridgeUrl}',`)
  })

  it('refreshes a runtime entry without ever removing it', async () => {
    const listeners = {}
    const cached = { clone: () => 'copy' }
    const runtime = {
      match: vi.fn(async () => cached),
      put: vi.fn(async () => {}),
      delete: vi.fn(),
    }
    const shell = { match: vi.fn(async () => undefined) }
    const origin = 'https://cookie.example'
    runInNewContext(readFileSync(join(ROOT, 'public/sw.js'), 'utf8'), {
      URL,
      caches: { open: async (name) => (name.startsWith('cookie-runtime') ? runtime : shell) },
      self: {
        location: new URL(origin),
        addEventListener: (type, listener) => (listeners[type] = listener),
      },
    })

    const request = { method: 'GET', url: `${origin}/assets/chunk.js`, destination: 'script' }
    const background = []
    let response
    listeners.fetch({
      request,
      respondWith: (value) => (response = value),
      waitUntil: (value) => background.push(value),
    })
    await expect(response).resolves.toBe(cached)
    await Promise.all(background)
    expect(runtime.put).toHaveBeenCalledExactlyOnceWith(request, 'copy')
    expect(runtime.delete).not.toHaveBeenCalled()
  })
})
