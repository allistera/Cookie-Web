// A tab older than the current deploy presses Send: the send code's chunk is
// gone from the server (21 Dec 2026). Nothing may reload the page under the
// message; the person is told, the message is kept, and the send that
// follows goes once, with the identity it already had.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import { useInboxStore } from '../inbox'
import { useToastStore } from '../toasts'
import { SEND_API_URL } from '../../lib/apiWorkers'
import { APP_UPDATED, installStaleChunkReload } from '../../lib/staleChunkReload'
import { replaceChunkLoader } from '../../features/mail/sendingChunks'

// What Vite's preload helper does when a chunk is gone from the server:
// announce it, then throw unless a handler took it over (the stale-chunk
// reload does, and reloads).
function goneChunk() {
  const failure = new TypeError(
    'Failed to fetch dynamically imported module: https://cookie.example/assets/mailSending-old.js',
  )
  const event = new Event('vite:preloadError', { cancelable: true })
  event.payload = failure
  window.dispatchEvent(event)
  if (!event.defaultPrevented) return Promise.reject(failure)
  return Promise.resolve(undefined)
}

const MESSAGE = {
  to: 'alex@example.com',
  subject: 'Hello',
  text: 'Hi Alex',
  html: '<p>Hi Alex</p>',
}

describe('sending from a tab older than the current deploy', () => {
  let store
  let reload
  let uninstall
  let posts
  let restoreChunk

  beforeEach(() => {
    setActivePinia(createPinia())
    restoreChunk = replaceChunkLoader('mailSending', goneChunk)
    store = useInboxStore()
    vi.spyOn(store, 'authHeaders').mockResolvedValue({})
    vi.spyOn(store, 'persistComposerRecovery').mockResolvedValue({ durable: true })
    reload = vi.fn()
    uninstall = installStaleChunkReload({ reload, storage: window.sessionStorage })
    posts = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, options) => {
        if (url === `${SEND_API_URL}/send`) posts.push(JSON.parse(options.body))
        return new Response(JSON.stringify({ id: 'sent-1' }), {
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )
  })

  afterEach(() => {
    restoreChunk()
    uninstall()
    window.sessionStorage.clear()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('fails loudly without reloading, then sends once with the same identity', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const identity = {
      requestId: 'request-kept',
      fingerprint: JSON.stringify(MESSAGE),
      outgoing: { ...MESSAGE },
    }
    const draft = { ...MESSAGE, sendIdentity: identity, owner: undefined }

    store.pendingSend = { ...draft, secondsLeft: 0, paused: false }
    await store.commitPendingSend()

    expect(reload).not.toHaveBeenCalled()
    expect(posts).toHaveLength(0)
    // The composer, given the message back, offers the Reload (ComposerWindow).
    expect(store.composerAppUpdated).toBe('sent')
    expect(useToastStore().toasts).toHaveLength(0)
    expect(consoleError).toHaveBeenCalledWith(
      'Failed to send email:',
      expect.objectContaining({ code: APP_UPDATED }),
    )
    // The message is back in the composer with the identity it had.
    expect(store.isComposerActive).toBe(true)
    expect(store.composerTextArea).toBe('Hi Alex')
    expect(store.composerSendIdentity).toEqual(identity)

    // The chunk can be had now (after the reload, or a retry once it is back).
    restoreChunk()
    await expect(
      store.sendMail({ ...MESSAGE, sendIdentity: store.composerSendIdentity }),
    ).resolves.toEqual({
      id: 'sent-1',
    })
    expect(posts).toHaveLength(1)
    expect(posts[0].requestId).toBe('request-kept')
    expect(reload).not.toHaveBeenCalled()
  })

  // A view this tab has not loaded is opened: its chunk is gone too.
  function openStaleView() {
    const event = new Event('vite:preloadError', { cancelable: true })
    event.payload = new TypeError('Failed to fetch dynamically imported module: /assets/view.js')
    window.dispatchEvent(event)
  }

  it('waits for a send counting down to Undo before reloading for a stale view', async () => {
    vi.useFakeTimers()
    restoreChunk()
    store.startPendingSend({ ...MESSAGE })

    openStaleView()
    expect(reload).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(10_000)
    expect(posts).toHaveLength(1)
    expect(reload).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })

  it('reloads for a stale view once the send is undone', async () => {
    vi.useFakeTimers()
    store.startPendingSend({ ...MESSAGE })
    openStaleView()
    expect(reload).not.toHaveBeenCalled()

    store.undoPendingSend()
    await vi.advanceTimersByTimeAsync(0)

    expect(posts).toHaveLength(0)
    expect(store.composerTextArea).toBe('Hi Alex')
    expect(reload).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })

  it('reports an offline send as a failed send, not as an update', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
    restoreChunk()
    restoreChunk = replaceChunkLoader('mailSending', () =>
      Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/x.js')),
    )

    store.pendingSend = { ...MESSAGE, secondsLeft: 0, paused: false }
    await store.commitPendingSend()

    expect(store.composerAppUpdated).toBeNull()
    expect(useToastStore().toasts.at(-1).message).toBe(
      'Sending was not confirmed. Retry this unchanged draft.',
    )
    expect(reload).not.toHaveBeenCalled()
  })
})
