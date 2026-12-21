// The composer in a tab older than the current deploy (21 Dec 2026): it
// fetches the send code as it opens, offers a Reload that keeps the message
// when the code is gone, and after the reload sends the message as the same
// request it already was.
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'

import ComposerWindow from '../ComposerWindow.vue'
import { useInboxStore } from '../../stores/inbox'
import { useToastStore } from '../../stores/toasts'
import { DRAFTS_API_URL, SEND_API_URL } from '../../lib/apiWorkers'
import { replaceChunkLoader } from '../../features/mail/sendingChunks'
import { resetDraftRequests } from '../../stores/drafts'

const gone = () =>
  Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/old.js'))

let wrapper
let store
let restoreChunk
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  if (store) resetDraftRequests(store)
  restoreChunk?.()
  restoreChunk = null
  window.sessionStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('warming the send code', () => {
  let loads
  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    loads = 0
    restoreChunk = replaceChunkLoader('mailSending', async () => {
      loads += 1
      return {}
    })
  })

  it('fetches the send code as the composer opens, and only once', async () => {
    store.isComposerActive = true
    wrapper = mount(ComposerWindow)
    await flushPromises()
    expect(loads).toBe(1)
    store.isComposerActive = false
    await nextTick()
    store.isComposerActive = true
    await flushPromises()
    expect(loads).toBe(1)
    expect(useToastStore().toasts).toHaveLength(0)
  })

  it('offers a reload as soon as the send code turns out to be missing', async () => {
    restoreChunk()
    restoreChunk = replaceChunkLoader('mailSending', gone)
    store.isComposerActive = true
    wrapper = mount(ComposerWindow)
    await flushPromises()

    const toast = useToastStore().toasts.at(-1)
    expect(toast.message).toBe(
      'Cookie was updated. Reload before sending — your email will be kept.',
    )
    expect(toast.action).toMatchObject({ label: 'Reload', undo: false })
  })

  it('does not reload when the email could not be saved first', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const location = { reload: vi.fn(), assign: vi.fn() }
    vi.stubGlobal('location', location)
    vi.spyOn(store, 'flushComposerDraft').mockResolvedValue(false)
    store.isComposerActive = true
    wrapper = mount(ComposerWindow)
    store.composerAppUpdated = 'sent'
    await flushPromises()
    const toasts = useToastStore()
    expect(toasts.toasts.at(-1).message).toBe(
      'Cookie was updated, so your email was not sent. Reload to try again — it is kept.',
    )

    await toasts.runToastAction(toasts.toasts.at(-1).id)

    expect(location.reload).not.toHaveBeenCalled()
    expect(toasts.toasts.at(-1).message).toBe(
      'Your message could not be saved, so Cookie did not reload.',
    )
    expect(window.sessionStorage.getItem('cookie-resume-composer')).toBeNull()
  })
})

describe('an email whose earlier delivery is unconfirmed, across a Reload', () => {
  const CONTENT = {
    to: 'alex@example.com',
    subject: 'Hello',
    text: 'Hi Alex',
    html: '<p>Hi Alex</p>',
  }
  let posts
  let sendFails

  function setup() {
    setActivePinia(createPinia())
    store = useInboxStore()
    store.composeOwnerSub = 'owner-1'
    vi.spyOn(store, 'authHeaders').mockResolvedValue({})
    vi.spyOn(store, 'persistComposerRecovery').mockImplementation(async (snapshot) => {
      if (snapshot) snapshot.recoveryId ??= 'rec-1'
      return { durable: true }
    })
  }

  beforeEach(() => {
    posts = []
    sendFails = true
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, options = {}) => {
        if (url === `${SEND_API_URL}/send`) {
          posts.push(JSON.parse(options.body))
          if (sendFails) throw new TypeError('Network connection lost')
          return Response.json({ id: 'sent-1' })
        }
        if (String(url).startsWith(`${DRAFTS_API_URL}/drafts`) && options.method) {
          return Response.json({ draft: { id: 'draft-1', updatedAt: '2026-12-21T12:40:00Z' } })
        }
        return Response.json({ drafts: [] })
      }),
    )
  })

  it('sends it once more as the same request, not as a second email', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const location = { href: 'https://cookie.example/inbox', reload: vi.fn(), assign: vi.fn() }
    vi.stubGlobal('location', location)

    // Before the deploy: the send goes out but no answer comes back.
    setup()
    Object.assign(store, {
      composerTo: CONTENT.to,
      composerSubject: CONTENT.subject,
      composerTextArea: CONTENT.text,
      composerHtml: CONTENT.html,
    })
    store.openComposer()
    wrapper = mount(ComposerWindow)
    await flushPromises()
    await store.sendEmail()
    await store.commitPendingSend()
    const requestId = store.composerSendIdentity.requestId
    expect(posts).toHaveLength(1)

    // After the deploy: the send code is gone; Send hands the email back.
    restoreChunk = replaceChunkLoader('mailSending', gone)
    await store.sendEmail()
    await store.commitPendingSend()
    expect(posts).toHaveLength(1)
    await flushPromises()
    const toasts = useToastStore()
    await toasts.runToastAction(toasts.toasts.at(-1).id)
    await vi.waitFor(() => expect(location.reload).toHaveBeenCalledOnce())
    wrapper.unmount()
    resetDraftRequests(store)

    // The reloaded page: its dock tab reopens the draft row, which holds no
    // identity; the composer takes it back from what the Reload kept.
    restoreChunk()
    restoreChunk = null
    sendFails = false
    setup()
    await store.openDraft({ id: 'draft-1', ...CONTENT, updatedAt: '2026-12-21T12:40:00Z' })
    wrapper = mount(ComposerWindow)
    await flushPromises()
    expect(store.composerSendIdentity?.requestId).toBe(requestId)
    expect(window.sessionStorage.getItem('cookie-resume-composer')).toBeNull()

    await store.sendEmail()
    await store.commitPendingSend()
    expect(posts).toHaveLength(2)
    expect(posts[1].requestId).toBe(requestId)
  })
})
