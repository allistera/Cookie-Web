// The inline reply in a tab older than the current deploy (21 Dec 2026): the
// send code is fetched as the reply opens, a missing chunk never reloads the
// page under the reply, and the reply comes back after the reload that fixes
// it, ready to send once.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

import { useInboxStore } from '../../stores/inbox'
import { useToastStore } from '../../stores/toasts'
import { DRAFTS_API_URL, SEND_API_URL } from '../../lib/apiWorkers'
import { installStaleChunkReload } from '../../lib/staleChunkReload'
import { replaceChunkLoader } from '../../features/mail/sendingChunks'
import { resetDraftRequests } from '../../stores/drafts'
import { HOUR, mountView, makeEmail, setupInboxViewTests } from './inboxViewHarness'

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

setupInboxViewTests()

describe('an inline reply when the send code is from an older deploy', () => {
  let store
  let wrapper
  let reload
  let uninstall
  let posts
  let restoreChunk

  beforeEach(() => {
    setActivePinia(createPinia())
    restoreChunk = replaceChunkLoader('mailSending', goneChunk)
    store = useInboxStore()
    store.composeOwnerSub = 'owner-1'
    store.traditionalEmails = [makeEmail('stale-1', Date.now() - HOUR)]
    reload = vi.fn()
    uninstall = installStaleChunkReload({ reload, storage: window.sessionStorage })
    posts = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, options = {}) => {
        if (url === `${SEND_API_URL}/send`) {
          posts.push(JSON.parse(options.body))
          return Response.json({ id: 'sent-1' })
        }
        if (String(url).startsWith(`${DRAFTS_API_URL}/drafts`) && options.method === 'POST') {
          return Response.json({ draft: { id: 'draft-1', updatedAt: '2026-07-14T12:00:00Z' } })
        }
        return Response.json({ message: {}, drafts: [] })
      }),
    )
  })

  afterEach(() => {
    restoreChunk()
    wrapper?.unmount()
    // No autosave timer may outlive the stubbed fetch.
    resetDraftRequests(store)
    uninstall()
    window.sessionStorage.clear()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function openReply(text) {
    wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await wrapper.find('.ni-reader-footer .ni-pill-btn').trigger('click')
    const editor = wrapper.find('.ni-reply-box .composer-editor')
    editor.element.innerHTML = text
    await editor.trigger('input')
    await flushPromises()
  }

  it('warms the send code as the reply opens, and says so at once when it is missing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await openReply('Sounds good!')

    expect(reload).not.toHaveBeenCalled()
    await vi.waitFor(() =>
      expect(useToastStore().toasts.at(-1)?.message).toBe(
        'Cookie was updated. Reload before sending — your reply will be kept.',
      ),
    )
  })

  it('keeps the reply and tells the person, without reloading or sending', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const recovery = vi.spyOn(store, 'persistComposerRecovery')
    await openReply('Sounds good!')

    await wrapper.find('.ni-reply-footer .btn-primary').trigger('click')
    await vi.waitFor(() =>
      expect(useToastStore().toasts.at(-1)?.message).toBe(
        'Cookie was updated, so your reply was not sent. Reload to send it — it is kept.',
      ),
    )

    expect(useToastStore().toasts.at(-1).action).toMatchObject({ label: 'Reload', undo: false })
    expect(reload).not.toHaveBeenCalled()
    expect(posts).toHaveLength(0)
    expect(consoleError).toHaveBeenCalledWith('Failed to send reply:', expect.anything())
    // Still open with what was typed, and its recovery copy was written.
    expect(wrapper.find('.ni-reply-box .composer-editor').text()).toBe('Sounds good!')
    expect(recovery).toHaveBeenCalledWith(expect.objectContaining({ text: 'Sounds good!' }), -1)
    expect(store.draftRecoveries.some((entry) => entry.snapshot.text === 'Sounds good!')).toBe(true)
  })

  it('saves the reply and marks it to reopen before the Reload action reloads', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const assign = vi.fn()
    vi.stubGlobal('location', { href: 'https://cookie.example/inbox?filter=starred', assign })
    await openReply('Sounds good!')
    await wrapper.find('.ni-reply-footer .btn-primary').trigger('click')
    const toasts = useToastStore()
    await vi.waitFor(() => expect(toasts.toasts.at(-1)?.message).toMatch(/was not sent/))

    await toasts.runToastAction(toasts.toasts.at(-1).id)

    expect(assign).toHaveBeenCalledWith('https://cookie.example/inbox?filter=starred&open=stale-1')
    expect(JSON.parse(window.sessionStorage.getItem('cookie-resume-reply'))).toMatchObject({
      owner: 'owner-1',
      draftId: 'draft-1',
    })
  })

  it('does not reload when the reply could not be saved to its row', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const location = { href: 'https://cookie.example/inbox', assign: vi.fn(), reload: vi.fn() }
    vi.stubGlobal('location', location)
    const drafts = vi.fn(async () => Response.json({ error: 'Unavailable' }, { status: 503 }))
    const worker = globalThis.fetch
    vi.stubGlobal(
      'fetch',
      vi.fn((url, options = {}) =>
        String(url).startsWith(`${DRAFTS_API_URL}/drafts`) && options.method
          ? drafts()
          : worker(url, options),
      ),
    )
    await openReply('Sounds good!')
    await wrapper.find('.ni-reply-footer .btn-primary').trigger('click')
    const toasts = useToastStore()
    await vi.waitFor(() => expect(toasts.toasts.at(-1)?.message).toMatch(/was not sent/))

    await toasts.runToastAction(toasts.toasts.at(-1).id)

    expect(drafts).toHaveBeenCalled()
    expect(location.assign).not.toHaveBeenCalled()
    expect(location.reload).not.toHaveBeenCalled()
    expect(window.sessionStorage.getItem('cookie-resume-reply')).toBeNull()
    expect(toasts.toasts.at(-1).message).toBe(
      'Your message could not be saved, so Cookie did not reload.',
    )
    expect(wrapper.find('.ni-reply-box .composer-editor').text()).toBe('Sounds good!')
  })

  it('reopens the newer local recovery copy rather than an older row', async () => {
    restoreChunk()
    window.sessionStorage.setItem(
      'cookie-resume-reply',
      JSON.stringify({ owner: 'owner-1', draftId: 'draft-1', recoveryId: 'rec-1' }),
    )
    store.drafts = [
      {
        id: 'draft-1',
        replyToMessageId: 'stale-1',
        to: 'sender-stale-1@example.com',
        subject: 'Re: Subject stale-1',
        text: 'Sounds',
        html: '<p>Sounds</p>',
        updatedAt: new Date(Date.now() - HOUR).toISOString(),
      },
    ]
    vi.spyOn(store, 'loadDrafts').mockResolvedValue()
    vi.spyOn(store, 'loadDraftRecoveries').mockImplementation(async () => {
      store.draftRecoveries = [
        {
          id: 'rec-1',
          owner: 'owner-1',
          savedAt: Date.now(),
          snapshot: {
            to: 'sender-stale-1@example.com',
            text: 'Sounds good, see you Tuesday!',
            html: '<p>Sounds good, see you Tuesday!</p>',
            replyToMessageId: 'stale-1',
            recoveryId: 'rec-1',
          },
        },
      ]
    })
    wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await flushPromises()

    expect(wrapper.find('.ni-reply-box .composer-editor').text()).toBe(
      'Sounds good, see you Tuesday!',
    )
    expect(store.replyRecoveryId).toBe('rec-1')
  })

  it('reopens the kept reply after the reload and sends it once with its identity', async () => {
    restoreChunk()
    const identity = { requestId: 'request-kept', fingerprint: 'unused', outgoing: {} }
    window.sessionStorage.setItem(
      'cookie-resume-reply',
      JSON.stringify({
        owner: 'owner-1',
        draftId: 'draft-1',
        recoveryId: 'rec-1',
        sendIdentity: identity,
      }),
    )
    store.drafts = [
      {
        id: 'draft-1',
        replyToMessageId: 'stale-1',
        to: 'sender-stale-1@example.com',
        subject: 'Re: Subject stale-1',
        text: 'Sounds good!',
        html: '<p>Sounds good!</p>',
        attachments: [{ id: 'file-1', filename: 'plan.pdf', size: 10 }],
      },
    ]
    vi.spyOn(store, 'loadDrafts').mockResolvedValue()
    const send = vi.spyOn(store, 'sendMail')
    wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await flushPromises()

    expect(wrapper.find('.ni-reply-box .composer-editor').text()).toBe('Sounds good!')
    expect(wrapper.find('.ni-ai-reply-label').exists()).toBe(false)
    expect(window.sessionStorage.getItem('cookie-resume-reply')).toBeNull()
    expect(store.replyRecoveryId).toBe('rec-1')

    await wrapper.find('.ni-reply-footer .btn-primary').trigger('click')
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    expect(send.mock.calls[0][0]).toMatchObject({
      to: 'sender-stale-1@example.com',
      attachments: [expect.objectContaining({ id: 'file-1' })],
      recoveryId: 'rec-1',
      sendIdentity: identity,
    })
  })

  it('sends a reply once the send code can be had', async () => {
    restoreChunk()
    // jsdom keeps no IndexedDB, so the recovery copy is taken as written.
    vi.spyOn(store, 'persistComposerRecovery').mockImplementation(async (snapshot) => {
      snapshot.recoveryId ??= 'rec-2'
      return { durable: true }
    })
    await openReply('Sounds good!')
    await wrapper.find('.ni-reply-footer .btn-primary').trigger('click')
    await vi.waitFor(() => expect(posts).toHaveLength(1))
    expect(reload).not.toHaveBeenCalled()
  })
})
