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

  it('routes Done and Snooze notification clicks to an open tab without stealing focus', async () => {
    const listeners = {}
    const origin = 'https://cookie.example'
    const appClient = {
      url: `${origin}/tasks`,
      focused: false,
      focus: vi.fn(async () => {}),
      postMessage: vi.fn(),
    }
    const openWindow = vi.fn(async () => {})
    runInNewContext(readFileSync(join(ROOT, 'public/sw.js'), 'utf8'), {
      URL,
      encodeURIComponent,
      self: {
        location: new URL(origin),
        clients: {
          matchAll: vi.fn(async () => [appClient]),
          openWindow,
        },
        addEventListener: (type, listener) => (listeners[type] = listener),
      },
    })

    const close = vi.fn()
    const pending = []
    listeners.notificationclick({
      action: 'done',
      notification: { data: { type: 'email', messageId: 'm1' }, close },
      waitUntil: (promise) => pending.push(promise),
    })
    await Promise.all(pending)
    expect(close).toHaveBeenCalledOnce()
    expect(appClient.focus).not.toHaveBeenCalled()
    expect(appClient.postMessage).toHaveBeenCalledWith({
      type: 'NOTIFICATION_ACTION',
      action: 'done',
      messageId: 'm1',
    })
    expect(openWindow).not.toHaveBeenCalled()

    // Reply focuses the window before delivering the action.
    const replyPending = []
    listeners.notificationclick({
      action: 'reply',
      notification: { data: { type: 'email', messageId: 'm1' }, close },
      waitUntil: (promise) => replyPending.push(promise),
    })
    await Promise.all(replyPending)
    expect(appClient.focus).toHaveBeenCalledOnce()
    expect(appClient.postMessage).toHaveBeenLastCalledWith({
      type: 'NOTIFICATION_ACTION',
      action: 'reply',
      messageId: 'm1',
    })
  })

  it('opens the inbox with the notification action query when no app window is open', async () => {
    const listeners = {}
    const origin = 'https://cookie.example'
    const openWindow = vi.fn(async () => {})
    runInNewContext(readFileSync(join(ROOT, 'public/sw.js'), 'utf8'), {
      URL,
      encodeURIComponent,
      self: {
        location: new URL(origin),
        clients: {
          matchAll: vi.fn(async () => []),
          openWindow,
        },
        addEventListener: (type, listener) => (listeners[type] = listener),
      },
    })

    const pending = []
    listeners.notificationclick({
      action: 'snooze',
      notification: { data: { type: 'email', messageId: 'm2' }, close: vi.fn() },
      waitUntil: (promise) => pending.push(promise),
    })
    await Promise.all(pending)
    expect(openWindow).toHaveBeenCalledWith('/inbox?open=m2&action=snooze')
  })
})
