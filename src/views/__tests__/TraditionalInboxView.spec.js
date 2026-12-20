import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import { createPinia, getActivePinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { AUTH0_INJECTION_KEY } from '@auth0/auth0-vue'

import TraditionalInboxView from '../TraditionalInboxView.vue'
import EmailBody from '../../components/EmailBody.vue'
import { useInboxStore } from '../../stores/inbox'
import { useAppBusStore } from '../../stores/appBus'
import { useToastStore } from '../../stores/toasts'
import { useBucketsStore } from '../../stores/buckets'
import { useSendersStore } from '../../stores/senders'
import { useContactInsightsStore } from '../../stores/contactInsights'
import { AI_API_URL, MESSAGES_API_URL } from '../../lib/apiWorkers'
import { calendarEventsUrl } from '../../composables/useCalendars'
import { rememberEmailCalendarEvent } from '../../lib/emailCalendarEvents'
import { scheduleChoices } from '../../utils/schedule'
import { setAuth0Client } from '../../auth0-client'

// Bound with each test's inbox store: a late action from an earlier test can
// switch the active Pinia, so these are not looked up again mid-test.
let appBus
let toastStore

// The store's authHeaders sees no Auth0 client, matching stubbed-auth mode.
setAuth0Client(null)

// The view reads route.query.filter; tests that need a filter set it with
// `await router.replace({ path: '/inbox', query: {...} })` before mounting.
// `routerPush` spies on the real router's push so navigations don't resolve.
let router
let routerPush

// The signed-in account's address; reply-all leaves it out of the recipients.
const SELF_EMAIL = 'me@example.com'

// The reader keeps only daily triage actions (Done, Snooze, Star, Category)
// in the toolbar; everything else lives behind its More menu.
async function openMoreMenu(wrapper) {
  await wrapper.get('.ni-reader-topbar [title="More"]').trigger('click')
}

function mountView(options = {}) {
  // useAuth0() is inject()-based, so providing under its key feeds the view a
  // signed-in user through the real interface. The test's Pinia is installed
  // as in the app, so a lazily loaded component (The Feed) reaches the same
  // stores as the view however late its chunk arrives: views left mounted by
  // earlier tests can switch the active Pinia in the meantime.
  return mount(TraditionalInboxView, {
    ...options,
    global: {
      plugins: [router, getActivePinia()],
      provide: { [AUTH0_INJECTION_KEY]: { user: ref({ email: SELF_EMAIL }) } },
    },
  })
}

// View tests exercise optimistic store actions, but authentication and the
// network belong to the store's own unit suite. Give incidental background
// requests a deterministic success response; tests that care about a request
// replace this stub with a purpose-built mock.
beforeEach(async () => {
  // Reply Coverage asks Cookie AI before a reply goes; these tests are about
  // everything else a reply does (components/__tests__/SendChecks.spec.js
  // covers it).
  localStorage.setItem('cookie.replyCoverage.off', '1')
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }))
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/inbox', name: 'traditional-inbox', component: { template: '<div />' } },
      { path: '/calendar', name: 'calendar', component: { template: '<div />' } },
    ],
  })
  await router.push('/inbox')
  await router.isReady()
  routerPush = vi.spyOn(router, 'push').mockResolvedValue()
})

afterEach(() => {
  vi.unstubAllGlobals()
  // Mail-to-Calendar links are remembered in localStorage.
  localStorage.clear()
})

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

describe('reader thread muting', () => {
  let store
  let wrapper

  beforeEach(async () => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    store.traditionalEmails = [makeEmail('mute-1', Date.now() - HOUR)]
    store.messageBodies.set('mute-1', {
      threadId: 'thread-1',
      threadMuted: false,
      thread: [],
      attachments: [],
    })
    wrapper = mountView()
    store.openReader(store.traditionalEmails[0])
    await flushPromises()
  })

  afterEach(() => {
    wrapper.unmount()
    vi.restoreAllMocks()
  })

  it('offers accessible mute and unmute actions for the open conversation', async () => {
    const toggle = vi.spyOn(store, 'setThreadMuted').mockResolvedValue()
    await openMoreMenu(wrapper)
    const mute = wrapper.get('[aria-label="Mute thread"]')
    expect(mute.attributes('role')).toBe('menuitemcheckbox')
    expect(mute.attributes('aria-checked')).toBe('false')
    await mute.trigger('click')
    expect(toggle).toHaveBeenCalledWith('mute-1', true)

    store.messageBodies.get('mute-1').threadMuted = true
    await nextTick()
    const unmute = wrapper.get('[aria-label="Unmute thread"]')
    expect(unmute.attributes('aria-checked')).toBe('true')
    await unmute.trigger('click')
    expect(toggle).toHaveBeenLastCalledWith('mute-1', false)
  })

  it('disables the action until thread metadata is loaded and while saving', async () => {
    store.mutingThreadIds.add('thread-1')
    await openMoreMenu(wrapper)
    expect(wrapper.get('[aria-label="Mute thread"]').element.disabled).toBe(true)
    store.mutingThreadIds.clear()
    store.messageBodies.delete('mute-1')
    await nextTick()
    expect(wrapper.get('[aria-label="Mute thread"]').element.disabled).toBe(true)
  })
})

describe('inline AI reply button', () => {
  let store
  let wrapper
  let finishGeneration
  let requests

  beforeEach(async () => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    store.traditionalEmails = [makeEmail('reply-1', Date.now() - HOUR)]
    vi.spyOn(store, 'loadDrafts').mockResolvedValue()
    vi.spyOn(store, 'sendMail').mockResolvedValue({})
    requests = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, options) => {
        if (url === `${AI_API_URL}/compose`) {
          requests.push(JSON.parse(options.body))
          return new Promise((resolve) => {
            finishGeneration = resolve
          })
        }
        return { ok: true, json: async () => ({ message: {} }) }
      }),
    )
    wrapper = mountView({ attachTo: document.body })
    store.openReader(store.traditionalEmails[0])
    await flushPromises()
    await wrapper.get('.ni-email-card [title="Reply"]').trigger('click')
  })

  afterEach(() => {
    wrapper.unmount()
    vi.restoreAllMocks()
  })

  async function typeReply(text) {
    const editor = wrapper.get('.ni-reply-box .composer-editor')
    editor.element.textContent = text
    await editor.trigger('input')
  }

  async function clickAi() {
    await wrapper.get('.ni-reply-ai-btn').trigger('click')
    // The reply action loads on demand. Wait for its observable request,
    // rather than assuming a promise flush also finishes the module import.
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(0))
    await flushPromises()
  }

  it('writes the reply recovery copy when the focus leaves the reply box or the page hides', async () => {
    const flush = vi.spyOn(store, 'flushReplyRecovery').mockResolvedValue(null)
    const outside = document.createElement('button')
    document.body.append(outside)
    const editor = wrapper.get('.ni-reply-box .composer-editor')

    await editor.trigger('focusout', { relatedTarget: wrapper.get('.ni-reply-box button').element })
    expect(flush).not.toHaveBeenCalled()
    await editor.trigger('focusout', { relatedTarget: outside })
    expect(flush).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new Event('pagehide'))
    expect(flush).toHaveBeenCalledTimes(2)
    outside.remove()
  })

  it('inserts an editable response to the current email and schedules autosave without sending', async () => {
    const save = vi.spyOn(store, 'scheduleReplyDraftSave')
    await typeReply('Please ask about the price.')
    await clickAi()
    expect(requests[0]).toMatchObject({
      replyToMessageId: 'reply-1',
      to: 'sender-reply-1@example.com',
      subject: 'Re: Subject reply-1',
      existingText: 'Please ask about the price.',
    })
    finishGeneration(
      Response.json({
        draft: {
          text: 'Could you confirm the price for <2 items>?',
          subject: 'Ignore this subject',
        },
      }),
    )
    await flushPromises()
    expect(wrapper.get('.ni-reply-box .composer-editor').text()).toBe(
      'Could you confirm the price for <2 items>?',
    )
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'Could you confirm the price for <2 items>?',
        subject: 'Re: Subject reply-1',
      }),
    )
    expect(store.isComposerActive).toBe(false)
    expect(store.sendMail).not.toHaveBeenCalled()
  })

  it('shows progress and prevents duplicate requests or sending during generation', async () => {
    await typeReply('Keep this while waiting.')
    await clickAi()
    await clickAi()
    expect(requests).toHaveLength(1)
    expect(wrapper.get('.ni-reply-ai-btn').text()).toContain('Generating…')
    expect(wrapper.get('.ni-reply-ai-btn').attributes('aria-busy')).toBe('true')
    expect(wrapper.get('.ni-reply-footer .btn-primary').attributes()).toHaveProperty('disabled')
    expect(wrapper.get('.ni-reply-box .composer-editor').text()).toBe('Keep this while waiting.')
    finishGeneration(Response.json({ draft: { text: 'Generated reply' } }))
    await flushPromises()
    expect(wrapper.get('.ni-reply-ai-btn').attributes()).not.toHaveProperty('disabled')
    expect(wrapper.get('.ni-reply-footer .btn-primary').attributes()).not.toHaveProperty('disabled')
  })

  it.each(['unavailable', 'empty', 'malformed'])(
    'preserves the current reply when generation is %s',
    async (failure) => {
      await typeReply('My current reply')
      await clickAi()
      finishGeneration(
        failure === 'unavailable'
          ? new Response('', { status: 503 })
          : Response.json({ draft: { text: failure === 'malformed' ? 123 : ' ' } }),
      )
      await flushPromises()
      expect(wrapper.get('.ni-reply-box .composer-editor').text()).toBe('My current reply')
      expect(toastStore.toasts.some((toast) => toast.kind === 'error')).toBe(true)
      expect(wrapper.get('.ni-reply-ai-btn').attributes()).not.toHaveProperty('disabled')
    },
  )

  it('keeps edits made while AI is generating', async () => {
    await clickAi()
    await typeReply('I wrote this while waiting.')
    finishGeneration(Response.json({ draft: { text: 'Late generated reply' } }))
    await flushPromises()
    expect(wrapper.get('.ni-reply-box .composer-editor').text()).toBe('I wrote this while waiting.')
  })

  it('shows the generated response when the editor has focus while waiting', async () => {
    await clickAi()
    const editor = wrapper.get('.ni-reply-box .composer-editor')
    editor.element.focus()
    expect(document.activeElement).toBe(editor.element)
    finishGeneration(Response.json({ draft: { text: 'Visible generated reply' } }))
    await flushPromises()
    expect(editor.text()).toBe('Visible generated reply')
    await wrapper.get('.ni-reply-footer .btn-primary').trigger('click')
    await flushPromises()
    expect(store.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'Visible generated reply',
        html: '<p>Visible generated reply</p>',
      }),
    )
  })

  it('offers the signature checkbox only when a signature is saved', async () => {
    expect(wrapper.find('.ni-reply-signature').exists()).toBe(false)
    store.signatureHtml = '<p>Best, Sam</p>'
    await nextTick()
    expect(wrapper.get('.ni-reply-signature').text()).toBe('Include signature')
  })

  it('adds the signature on send only while the checkbox is ticked, and remembers the choice', async () => {
    store.composeOwnerSub = 'user-1'
    store.signatureHtml = '<p>Best, Sam</p>'
    await typeReply('Sounds good.')
    const checkbox = wrapper.get('.ni-reply-signature input')
    expect(checkbox.element.checked).toBe(false)
    await checkbox.setValue(true)
    // The box and its autosaved draft stay the message alone.
    expect(wrapper.get('.ni-reply-box .composer-editor').text()).toBe('Sounds good.')
    expect(localStorage.getItem('cookie-reply-signature:user-1')).toBe('true')
    await wrapper.get('.ni-reply-footer .btn-primary').trigger('click')
    await flushPromises()
    expect(store.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'Sounds good.\n\nBest, Sam',
        html: expect.stringMatching(/Sounds good\..*<p><br><\/p><p>Best, Sam<\/p>$/),
      }),
    )
  })

  it('sends the reply without the signature while the checkbox is clear', async () => {
    store.signatureHtml = '<p>Best, Sam</p>'
    await typeReply('Sounds good.')
    await wrapper.get('.ni-reply-footer .btn-primary').trigger('click')
    await flushPromises()
    expect(store.sendMail).toHaveBeenCalledWith(expect.objectContaining({ text: 'Sounds good.' }))
  })

  it.each(['discard', 'navigate'])(
    'ignores late responses after %s and reopening the same email',
    async (action) => {
      await clickAi()
      if (action === 'discard') {
        await wrapper
          .findAll('.ni-reply-footer button')
          .find((button) => button.text() === 'Discard')
          .trigger('click')
      } else {
        store.closeReader()
        await flushPromises()
        store.openReader(store.traditionalEmails[0])
        await flushPromises()
      }
      await wrapper.get('.ni-email-card [title="Reply"]').trigger('click')
      finishGeneration(Response.json({ draft: { text: 'Late generated reply' } }))
      await flushPromises()
      expect(wrapper.get('.ni-reply-box .composer-editor').text()).toBe('')
      expect(wrapper.get('.ni-reply-ai-btn').attributes()).not.toHaveProperty('disabled')
    },
  )
})

describe('automatic priority reply drafts', () => {
  let store
  const draft = {
    id: 'priority-draft',
    replyToMessageId: 'priority-1',
    isAiGenerated: true,
    to: 'sender-priority-1@example.com',
    subject: 'Re: Subject priority-1',
    text: 'Thanks for the plan. Which section should I review first?',
    html: null,
    attachments: [],
    followUpAt: null,
  }

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    store.traditionalEmails = [{ ...makeEmail('priority-1', Date.now() - HOUR), isPriority: true }]
    vi.spyOn(store, 'loadDrafts').mockResolvedValue()
  })

  it('loads an AI draft summary before displaying or autosaving its reply', async () => {
    store.drafts = [
      {
        id: draft.id,
        replyToMessageId: draft.replyToMessageId,
        isAiGenerated: true,
        isSummary: true,
        preview: 'Thanks',
      },
    ]
    let finish
    vi.spyOn(store, 'loadDraftContent').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const wrapper = mountView()
    store.openReader(store.traditionalEmails[0])
    await flushPromises()
    expect(wrapper.find('.ni-reply-box').exists()).toBe(false)
    finish(draft)
    await flushPromises()
    expect(wrapper.get('.ni-reply-box .composer-editor').text()).toBe(draft.text)
    expect(store.replyDraftId).toBe(draft.id)
    wrapper.unmount()
  })

  it('ignores a loaded AI draft if the reader changes while it is fetching', async () => {
    store.drafts = [{ ...draft, isSummary: true }]
    let finish
    vi.spyOn(store, 'loadDraftContent').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const wrapper = mountView()
    store.openReader(store.traditionalEmails[0])
    await flushPromises()
    store.openEmailId = null
    await flushPromises()
    finish(draft)
    await flushPromises()
    expect(store.replyDraftId).not.toBe(draft.id)
    wrapper.unmount()
  })

  it('shows the saved AI reply above the email with Send enabled, without sending it', async () => {
    store.drafts = [{ ...draft }]
    const send = vi.spyOn(store, 'sendMail').mockResolvedValue({})
    const wrapper = mountView()
    store.openReader(store.traditionalEmails[0])
    await flushPromises()
    // Test utils wrap the box in a transition stub, so compare document order
    // rather than siblings.
    const replyBox = wrapper.get('.ni-reply-box').element
    const conversation = wrapper.get('.ni-conversation').element
    expect(replyBox.compareDocumentPosition(conversation)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(wrapper.get('.ni-reply-box').text()).toContain('AI draft')
    expect(wrapper.get('.ni-reply-box .composer-editor').text()).toBe(draft.text)
    expect(wrapper.get('.ni-reply-footer .btn-primary').attributes('disabled')).toBeUndefined()
    expect(store.replyDraftId).toBe('priority-draft')
    expect(send).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  // A 409 on autosave hands back the server's draft; the open reply box
  // shows it in place of what it held.
  it('loads the newer draft from another tab into the reply box on a save conflict', async () => {
    store.drafts = [{ ...draft }]
    vi.spyOn(store, 'scheduleReplyDraftSave').mockImplementation(() => {})
    const wrapper = mountView()
    store.openReader(store.traditionalEmails[0])
    await flushPromises()
    const session = store.replySessionId

    store.replyDraftConflict = {
      session: session - 1,
      draft: { ...draft, text: 'Stale session', updatedAt: '2026-10-02T10:00:00Z' },
    }
    await flushPromises()
    expect(store.replyDraftConflict).toBeNull()
    expect(wrapper.get('.ni-reply-box .composer-editor').text()).toBe(draft.text)

    store.replyDraftConflict = {
      session,
      draft: { ...draft, text: 'Edited in another tab', updatedAt: '2026-10-02T10:01:00Z' },
    }
    await flushPromises()
    expect(store.replyDraftConflict).toBeNull()
    expect(wrapper.get('.ni-reply-box .composer-editor').text()).toBe('Edited in another tab')
    expect(store.replyDraftId).toBe(draft.id)
    wrapper.unmount()
  })

  it('opens a generated draft arriving after the reader, and keeps the user’s edits on refresh', async () => {
    const wrapper = mountView()
    store.openReader(store.traditionalEmails[0])
    await flushPromises()
    store.drafts = [{ ...draft }]
    await flushPromises()
    const editor = wrapper.get('.ni-reply-box .composer-editor')
    editor.element.innerHTML = '<p>My edited reply</p>'
    await editor.trigger('input')
    store.drafts = [{ ...draft, text: 'Older server snapshot' }]
    await flushPromises()
    expect(editor.text()).toBe('My edited reply')
    wrapper.unmount()
  })

  it('does not save a generated draft again just for opening it', async () => {
    store.drafts = [{ ...draft }]
    const schedule = vi.spyOn(store, 'scheduleReplyDraftSave').mockImplementation(() => {})
    const wrapper = mountView()
    store.openReader(store.traditionalEmails[0])
    await flushPromises()
    expect(wrapper.find('.ni-reply-box').exists()).toBe(true)
    expect(schedule).not.toHaveBeenCalled()

    const editor = wrapper.get('.ni-reply-box .composer-editor')
    editor.element.innerHTML = '<p>My edited reply</p>'
    await editor.trigger('input')
    expect(schedule).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('does not replace a reply the user has already started', async () => {
    const wrapper = mountView()
    store.openReader(store.traditionalEmails[0])
    await flushPromises()
    await wrapper.get('.ni-email-card [title="Reply"]').trigger('click')
    const editor = wrapper.get('.ni-reply-box .composer-editor')
    editor.element.innerHTML = '<p>Already writing</p>'
    await editor.trigger('input')
    store.drafts = [{ ...draft }]
    await flushPromises()
    expect(editor.text()).toBe('Already writing')
    expect(store.replyDraftId).not.toBe('priority-draft')
    wrapper.unmount()
  })

  it('sends only after clicking Send and removes the saved AI draft', async () => {
    store.drafts = [{ ...draft }]
    const send = vi.spyOn(store, 'sendMail').mockResolvedValue({})
    const wrapper = mountView()
    store.openReader(store.traditionalEmails[0])
    await flushPromises()
    await wrapper.get('.ni-reply-footer .btn-primary').trigger('click')
    await flushPromises()
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: draft.to,
        text: draft.text,
        replyToMessageId: 'priority-1',
      }),
    )
    expect(store.drafts).toEqual([])
    expect(wrapper.find('.ni-reply-box').exists()).toBe(false)
    wrapper.unmount()
  })

  it('saves edits to the original draft when switching to another priority email', async () => {
    store.drafts = [{ ...draft }, { ...draft, id: 'second-draft', replyToMessageId: 'priority-2' }]
    store.traditionalEmails.push({
      ...makeEmail('priority-2', Date.now() - HOUR),
      isPriority: true,
    })
    const persist = vi.spyOn(store, 'persistDraft').mockImplementation(async (id, payload) => {
      store.rememberDraft({ ...payload, id })
      return id
    })
    const wrapper = mountView()
    store.openReader(store.traditionalEmails[0])
    await flushPromises()
    const editor = wrapper.get('.ni-reply-box .composer-editor')
    editor.element.innerHTML = '<p>My reply to the first email</p>'
    await editor.trigger('input')
    store.openReader(store.traditionalEmails[1])
    await flushPromises()
    expect(persist).toHaveBeenCalledWith(
      'priority-draft',
      expect.objectContaining({
        text: 'My reply to the first email',
        replyToMessageId: 'priority-1',
      }),
    )
    expect(store.replyDraftId).toBe('second-draft')
    expect(store.drafts.find((entry) => entry.id === 'priority-draft').text).toBe(
      'My reply to the first email',
    )
    wrapper.unmount()
  })

  it('reopens the latest unsent reply after a failed send and navigation', async () => {
    store.drafts = [{ ...draft }]
    vi.spyOn(store, 'sendMail').mockRejectedValue(new Error('Delivery failed'))
    vi.spyOn(store, 'persistDraft').mockImplementation(async (id, payload) => {
      store.rememberDraft({ ...payload, id })
      return id
    })
    const wrapper = mountView()
    store.openReader(store.traditionalEmails[0])
    await flushPromises()
    const editor = wrapper.get('.ni-reply-box .composer-editor')
    editor.element.innerHTML = '<p>My latest unsent reply</p>'
    await editor.trigger('input')
    await wrapper.get('.ni-reply-footer .btn-primary').trigger('click')
    await flushPromises()
    store.closeReader()
    await flushPromises()
    store.openReader(store.traditionalEmails[0])
    await flushPromises()
    expect(wrapper.get('.ni-reply-box .composer-editor').text()).toBe('My latest unsent reply')
    expect(store.replyDraftId).toBe('priority-draft')
    wrapper.unmount()
  })

  it('keeps the recipient and subject changed in the full composer when reopening the AI draft', async () => {
    store.drafts = [{ ...draft, to: 'other@example.com', subject: 'Updated plan' }]
    const send = vi.spyOn(store, 'sendMail').mockResolvedValue({})
    const wrapper = mountView()
    store.openReader(store.traditionalEmails[0])
    await flushPromises()
    expect(wrapper.get('.ni-reply-header').text()).toContain('other@example.com')
    await wrapper.get('.ni-reply-footer .btn-primary').trigger('click')
    await flushPromises()
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'other@example.com', subject: 'Updated plan' }),
    )
    wrapper.unmount()
  })
})

function makeEmail(id, sentAt) {
  return {
    id,
    sender: `Sender ${id}`,
    address: `sender-${id}@example.com`,
    subject: `Subject ${id}`,
    snippet: 'Snippet',
    body: 'Body',
    date: '10:00',
    sentAt: new Date(sentAt).toISOString(),
    unread: true,
    starred: false,
    labels: [],
  }
}

describe('TraditionalInboxView day accordion', () => {
  let store

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    store.traditionalEmails = [
      makeEmail('today-1', Date.now() - HOUR),
      makeEmail('yesterday-1', Date.now() - DAY),
      makeEmail('earlier-1', Date.now() - 10 * DAY),
    ]
  })

  function groupHeader(wrapper, label) {
    return wrapper.findAll('.ni-group-header').find((header) => header.text().includes(label))
  }

  it('shows only Today expanded by default', () => {
    const wrapper = mountView()

    const headers = wrapper.findAll('.ni-group-header').map((h) => h.text())
    expect(headers).toHaveLength(3)
    expect(headers[0]).toContain('Today')
    expect(headers[1]).toContain('Yesterday')
    expect(headers[2]).toContain('Earlier')

    const rows = wrapper.findAll('.ni-row')
    expect(rows).toHaveLength(1)
    expect(rows[0].text()).toContain('Subject today-1')

    expect(groupHeader(wrapper, 'Today').attributes('aria-expanded')).toBe('true')
    expect(groupHeader(wrapper, 'Yesterday').attributes('aria-expanded')).toBe('false')
  })

  it.each([
    ['Yesterday', 1],
    ['Last seven days', 3],
    ['Earlier', 10],
  ])('opens %s when it is the first available group', (label, daysAgo) => {
    store.traditionalEmails = [makeEmail('first', Date.now() - daysAgo * DAY)]
    const wrapper = mountView()

    expect(groupHeader(wrapper, label).attributes('aria-expanded')).toBe('true')
    expect(wrapper.findAll('.ni-row')).toHaveLength(1)
    wrapper.unmount()
  })

  it('opens the first group when emails arrive after mounting and respects manual collapse', async () => {
    store.traditionalEmails = []
    const wrapper = mountView()
    store.traditionalEmails = [
      makeEmail('yesterday', Date.now() - DAY),
      makeEmail('earlier', Date.now() - 10 * DAY),
    ]
    await nextTick()

    expect(groupHeader(wrapper, 'Yesterday').attributes('aria-expanded')).toBe('true')
    expect(groupHeader(wrapper, 'Earlier').attributes('aria-expanded')).toBe('false')
    expect(wrapper.findAll('.ni-row')).toHaveLength(1)
    await groupHeader(wrapper, 'Yesterday').trigger('click')
    store.traditionalEmails = [...store.traditionalEmails]
    await nextTick()
    expect(groupHeader(wrapper, 'Yesterday').attributes('aria-expanded')).toBe('false')
    expect(wrapper.findAll('.ni-row')).toHaveLength(0)
    await groupHeader(wrapper, 'Yesterday').trigger('click')
    expect(wrapper.findAll('.ni-row')).toHaveLength(1)
    wrapper.unmount()
  })

  it('shows auto_awesome before the subject only when an email has an AI summary', async () => {
    store.traditionalEmails[0].hasAiSummary = true
    const plainEmail = makeEmail('today-plain', Date.now() - 2 * HOUR)
    plainEmail.labels = [{ name: 'AI Generated', color: '#7c3aed' }]
    store.traditionalEmails.splice(1, 0, plainEmail)
    const wrapper = mountView()

    const generatedRow = wrapper
      .findAll('.ni-row')
      .find((row) => row.text().includes('Subject today-1'))
    const rowSubject = generatedRow.find('.ni-subject')
    expect(rowSubject.find('.ni-ai-generated-icon').text()).toBe('auto_awesome')
    expect(rowSubject.text()).toContain('auto_awesomeSubject today-1')

    const plainRow = wrapper
      .findAll('.ni-row')
      .find((row) => row.text().includes('Subject today-plain'))
    expect(plainRow.find('.ni-ai-generated-icon').exists()).toBe(false)

    await generatedRow.trigger('click')

    const readerSubject = wrapper.find('.ni-reader-subject')
    expect(readerSubject.find('.ni-ai-generated-icon').text()).toBe('auto_awesome')
    expect(readerSubject.text()).toContain('auto_awesomeSubject today-1')
  })

  it('offers to add a detected email event to the calendar', async () => {
    const eventEmail = makeEmail('event-offer', Date.now() - HOUR)
    eventEmail.sender = 'Campus Tours'
    eventEmail.subject = 'Confirmation: 2099-08-12 guided tour at 10:00 AM'
    eventEmail.snippet = 'Meet at the Visitor Center.'
    store.traditionalEmails.unshift(eventEmail)
    const wrapper = mountView()

    await wrapper
      .findAll('.ni-row')
      .find((row) => row.text().includes('guided tour'))
      .trigger('click')

    expect(wrapper.get('.ni-calendar-suggestion').text()).toContain('Event detected')
    expect(wrapper.get('.ni-calendar-suggestion').text()).toContain('Add to calendar')
    // Adding waits for the day's calendar check so a quick click cannot
    // duplicate an event the response is about to reveal.
    expect(wrapper.get('.ni-calendar-suggestion-action').element.disabled).toBe(true)
    await flushPromises()
    expect(wrapper.get('.ni-calendar-suggestion-action').element.disabled).toBe(false)
    await wrapper.get('.ni-calendar-suggestion-action').trigger('click')

    expect(appBus.calendarNewEventDraft).toMatchObject({
      title: '2099-08-12 guided tour at 10:00 AM',
      date: '2099-08-12',
      start: '10:00',
      end: '11:00',
      sourceMessageId: 'event-offer',
    })
    expect(routerPush).toHaveBeenCalledWith({ name: 'calendar' })
  })

  it('recognises the event Calendar created from the email even after it was renamed and moved', async () => {
    const eventEmail = makeEmail('event-linked', Date.now() - HOUR)
    eventEmail.sender = 'Campus Tours'
    eventEmail.subject = 'Confirmation: 2099-08-12 guided tour at 10:00 AM'
    eventEmail.snippet = 'Meet at the Visitor Center.'
    store.traditionalEmails.unshift(eventEmail)
    rememberEmailCalendarEvent('event-linked', { id: 'tour-9', date: '2099-08-14' })
    // The window widens from the suggested day to the day the event moved to.
    const rangeUrl = calendarEventsUrl('2099-08-12', '2099-08-14')
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url) => ({
        ok: true,
        json: async () =>
          url === rangeUrl
            ? {
                events: [
                  {
                    id: 'tour-9',
                    calendar: 'personal',
                    title: 'Campus visit with Sam',
                    date: '2099-08-14',
                    start: '09:30',
                    duration: 90,
                  },
                ],
              }
            : {},
      })),
    )
    const wrapper = mountView()

    await wrapper
      .findAll('.ni-row')
      .find((row) => row.text().includes('guided tour'))
      .trigger('click')
    await flushPromises()

    expect(fetch.mock.calls.filter(([url]) => url === rangeUrl)).toHaveLength(1)
    const suggestion = wrapper.get('.ni-calendar-suggestion')
    expect(suggestion.text()).toContain('Already on your calendar')
    await suggestion.get('.ni-calendar-suggestion-action').trigger('click')
    expect(routerPush).toHaveBeenCalledWith({
      name: 'calendar',
      query: { date: '2099-08-14', event: 'tour-9' },
    })
  })

  it('offers to go to the event once it is already on the calendar', async () => {
    const eventEmail = makeEmail('event-added', Date.now() - HOUR)
    eventEmail.sender = 'Campus Tours'
    eventEmail.subject = 'Confirmation: 2099-08-12 guided tour at 10:00 AM'
    eventEmail.snippet = 'Meet at the Visitor Center.'
    store.traditionalEmails.unshift(eventEmail)
    const dayUrl = calendarEventsUrl('2099-08-12', '2099-08-12')
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url) => ({
        ok: true,
        json: async () =>
          url === dayUrl
            ? {
                events: [
                  {
                    id: 'tour-1',
                    calendar: 'personal',
                    title: '2099-08-12 Guided Tour at 10:00 am',
                    date: '2099-08-12',
                    start: '10:00:00',
                    duration: 60,
                  },
                ],
              }
            : {},
      })),
    )
    const wrapper = mountView()

    await wrapper
      .findAll('.ni-row')
      .find((row) => row.text().includes('guided tour'))
      .trigger('click')
    await flushPromises()

    const suggestion = wrapper.get('.ni-calendar-suggestion')
    expect(suggestion.classes()).toContain('ni-calendar-suggestion-added')
    expect(suggestion.text()).toContain('Already on your calendar')
    expect(suggestion.text()).not.toContain('Add to calendar')
    await suggestion.get('.ni-calendar-suggestion-action').trigger('click')

    expect(appBus.calendarNewEventDraft).toBeNull()
    expect(routerPush).toHaveBeenCalledWith({
      name: 'calendar',
      query: { date: '2099-08-12', event: 'tour-1' },
    })
  })

  it('re-checks the calendar each time an email for that day opens', async () => {
    // The calendar can change in another tab between reads, so a reopened
    // email must not reuse the day's events from the previous open.
    const eventEmail = makeEmail('event-reopen', Date.now() - HOUR)
    eventEmail.subject = 'Confirmation: 2099-08-12 guided tour at 10:00 AM'
    store.traditionalEmails.unshift(eventEmail)
    const dayUrl = calendarEventsUrl('2099-08-12', '2099-08-12')
    const wrapper = mountView()
    const openRow = () =>
      wrapper
        .findAll('.ni-row')
        .find((row) => row.text().includes('guided tour'))
        .trigger('click')

    await openRow()
    await flushPromises()
    expect(fetch.mock.calls.filter(([url]) => url === dayUrl)).toHaveLength(1)
    expect(wrapper.get('.ni-calendar-suggestion').text()).toContain('Add to calendar')

    store.closeReader()
    await flushPromises()
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          events: [
            {
              id: 'tour-1',
              title: '2099-08-12 guided tour at 10:00 AM',
              date: '2099-08-12',
              start: '10:00',
            },
          ],
        }),
      }),
    )
    await openRow()
    await flushPromises()
    expect(fetch.mock.calls.filter(([url]) => url === dayUrl)).toHaveLength(1)
    expect(wrapper.get('.ni-calendar-suggestion').text()).toContain('Already on your calendar')
  })

  it('still offers to add the event when the calendar holds a different one at that time', async () => {
    const eventEmail = makeEmail('event-clash', Date.now() - HOUR)
    eventEmail.sender = 'Campus Tours'
    eventEmail.subject = 'Confirmation: 2099-08-12 guided tour at 10:00 AM'
    eventEmail.snippet = 'Meet at the Visitor Center.'
    store.traditionalEmails.unshift(eventEmail)
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          events: [{ id: 'dentist', title: 'Dentist', date: '2099-08-12', start: '10:00' }],
        }),
      }),
    )
    const wrapper = mountView()

    await wrapper
      .findAll('.ni-row')
      .find((row) => row.text().includes('guided tour'))
      .trigger('click')
    await flushPromises()

    const suggestion = wrapper.get('.ni-calendar-suggestion')
    expect(suggestion.classes()).not.toContain('ni-calendar-suggestion-added')
    expect(suggestion.text()).toContain('Event detected')
    expect(suggestion.text()).toContain('Add to calendar')
  })

  it('detects calendar details after the full message body loads on demand', async () => {
    const eventEmail = makeEmail('event-body', Date.now() - HOUR)
    eventEmail.sender = 'Campus Tours'
    eventEmail.subject = 'Guided tour confirmation'
    eventEmail.snippet = 'Your booking is confirmed.'
    eventEmail.body = undefined
    store.traditionalEmails.unshift(eventEmail)
    const wrapper = mountView()

    await wrapper
      .findAll('.ni-row')
      .find((row) => row.text().includes('Guided tour'))
      .trigger('click')
    expect(wrapper.find('.ni-calendar-suggestion').exists()).toBe(false)

    store.messageBodies.set('event-body', {
      html: null,
      text: 'Meet at the Visitor Center for the August 12th 2099 tour at 10:00 AM.',
    })
    await wrapper.vm.$nextTick()

    expect(wrapper.get('.ni-calendar-suggestion').text()).toContain('Event detected')
  })

  it('uses a cached structured invite and keeps its 30-minute end time', async () => {
    // Tomorrow, not a fixed date: the suggestion is suppressed once the
    // invite has ended, so a hardcoded date turned into a time bomb.
    const tomorrow = new Date()
    tomorrow.setDate(tomorrow.getDate() + 1)
    const inviteStart = new Date(
      tomorrow.getFullYear(),
      tomorrow.getMonth(),
      tomorrow.getDate(),
      15,
      0,
    )
    const inviteEnd = new Date(
      tomorrow.getFullYear(),
      tomorrow.getMonth(),
      tomorrow.getDate(),
      15,
      30,
    )
    const pad2 = (n) => String(n).padStart(2, '0')
    const inviteDate = `${inviteStart.getFullYear()}-${pad2(inviteStart.getMonth() + 1)}-${pad2(inviteStart.getDate())}`
    const eventEmail = makeEmail('event-invite', Date.now() - HOUR)
    eventEmail.subject = 'Booking confirmation'
    eventEmail.body = 'Your booking is confirmed.'
    store.traditionalEmails.unshift(eventEmail)
    const wrapper = mountView()

    await wrapper
      .findAll('.ni-row')
      .find((row) => row.text().includes('Booking confirmation'))
      .trigger('click')

    // Let the open-reader fetch settle before supplying the cached API result.
    await new Promise((resolve) => setTimeout(resolve, 0))
    store.messageBodies.set('event-invite', {
      html: null,
      text: 'Your booking is confirmed.',
      calendarInvite: {
        title: 'Whitburn Recycling Centre',
        description: 'Booking 1292383',
        location: 'Whitburn Recycling Centre',
        start_at: inviteStart.toISOString(),
        end_at: inviteEnd.toISOString(),
      },
    })
    await wrapper.vm.$nextTick()

    expect(wrapper.get('.ni-calendar-suggestion').text()).toContain('Event detected')
    await flushPromises()
    await wrapper.get('.ni-calendar-suggestion-action').trigger('click')
    expect(appBus.calendarNewEventDraft).toMatchObject({
      title: 'Whitburn Recycling Centre',
      description: 'Booking 1292383',
      location: 'Whitburn Recycling Centre',
      date: inviteDate,
      start: '15:00',
      end: '15:30',
    })
  })

  describe('a calendar invitation in the reader', () => {
    const tomorrow = new Date(Date.now() + DAY)
    const start = new Date(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), 15, 0)
    const end = new Date(start.getTime() + HOUR)
    const calendarInvite = {
      title: 'Team sync',
      description: '',
      location: 'Room 4',
      start_at: start.toISOString(),
      end_at: end.toISOString(),
    }
    const calendarInvitation = (overrides = {}) => ({
      id: 'invitation-1',
      status: 'active',
      current: true,
      title: 'Team sync',
      location: 'Room 4',
      start_at: start.toISOString(),
      end_at: end.toISOString(),
      all_day: false,
      recurring: false,
      occurrence: false,
      organizer: { name: 'Olive Organiser', address: 'olive@example.com' },
      attendee: 'me@cookie.test',
      sender: 'me@cookie.test',
      can_reply: true,
      reply_blocked: null,
      response: null,
      responded_at: null,
      event: null,
      ...overrides,
    })

    async function openInvitation(invitation) {
      const email = makeEmail('invitation-mail', Date.now() - HOUR)
      email.subject = 'Invitation: Team sync'
      email.body = 'You have been invited.'
      store.traditionalEmails.unshift(email)
      const wrapper = mountView()
      await wrapper
        .findAll('.ni-row')
        .find((row) => row.text().includes('Invitation: Team sync'))
        .trigger('click')
      // Let the open-reader fetch settle before supplying the cached API result.
      await new Promise((resolve) => setTimeout(resolve, 0))
      store.messageBodies.set('invitation-mail', {
        html: null,
        text: 'You have been invited.',
        calendarInvite,
        calendarInvitation: invitation,
      })
      // The card is its own chunk, loaded when an invitation is first open.
      await vi.waitFor(() => wrapper.get('[data-testid="invitation-card"]'))
      return wrapper
    }

    it('offers Accept, Maybe and Decline in place of the plain event offer', async () => {
      const wrapper = await openInvitation(calendarInvitation())

      const card = wrapper.get('[data-testid="invitation-card"]')
      expect(card.text()).toContain('Olive Organiser invited you')
      expect(card.findAll('.invitation-card-response')).toHaveLength(3)
      expect(wrapper.find('.ni-calendar-suggestion').exists()).toBe(false)
    })

    it('sends the answer once and shows the answer that was recorded', async () => {
      const wrapper = await openInvitation(calendarInvitation())
      let finish
      const respond = vi.spyOn(store, 'respondToInvitation').mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = () => {
              store.messageBodies.set('invitation-mail', {
                ...store.messageBodies.get('invitation-mail'),
                calendarInvitation: calendarInvitation({
                  response: 'accepted',
                  responded_at: new Date().toISOString(),
                  event: { id: 'event-1', date: '2026-12-01' },
                }),
              })
              resolve({ ok: true, error: '' })
            }
          }),
      )
      const buttons = () => wrapper.findAll('.invitation-card-response')

      await buttons()[0].trigger('click')
      // A second press while the first is in flight sends nothing more.
      await buttons()[2].trigger('click')
      expect(respond).toHaveBeenCalledExactlyOnceWith('invitation-1', 'accepted')
      expect(buttons().every((button) => button.element.disabled)).toBe(true)

      finish()
      await flushPromises()

      expect(buttons()[0].attributes('aria-pressed')).toBe('true')
      expect(wrapper.get('[data-testid="invitation-answer"]').text()).toContain('You accepted.')
      expect(buttons().every((button) => !button.element.disabled)).toBe(true)

      await wrapper.get('.invitation-card-event').trigger('click')
      expect(routerPush).toHaveBeenCalledWith({
        name: 'calendar',
        query: { date: '2026-12-01', event: 'event-1' },
      })
    })

    it('shows why a reply could not be sent and lets it be tried again', async () => {
      const wrapper = await openInvitation(calendarInvitation())
      const respond = vi
        .spyOn(store, 'respondToInvitation')
        .mockResolvedValueOnce({
          ok: false,
          error: 'The reply is still being sent. Try again shortly.',
        })
        .mockResolvedValueOnce({ ok: true, error: '' })

      await wrapper.findAll('.invitation-card-response')[1].trigger('click')
      await flushPromises()
      expect(wrapper.get('[role="alert"]').text()).toBe(
        'The reply is still being sent. Try again shortly.',
      )

      await wrapper.findAll('.invitation-card-response')[1].trigger('click')
      await flushPromises()
      expect(respond).toHaveBeenCalledTimes(2)
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    })

    it('explains an invitation sent to another address and keeps the plain event offer', async () => {
      const wrapper = await openInvitation(
        calendarInvitation({
          can_reply: false,
          reply_blocked: 'alias',
          attendee: 'alex@personal.example',
        }),
      )

      expect(wrapper.get('[data-testid="invitation-blocked"]').text()).toContain(
        'This invitation was sent to alex@personal.example.',
      )
      expect(wrapper.findAll('.invitation-card-response')).toHaveLength(0)
      expect(wrapper.get('.ni-calendar-suggestion').text()).toContain('Event detected')
    })

    it('shows a cancelled invitation without any offer to add it', async () => {
      const wrapper = await openInvitation(
        calendarInvitation({ status: 'cancelled', can_reply: false, reply_blocked: 'cancelled' }),
      )

      expect(wrapper.get('[data-testid="invitation-card"]').text()).toContain(
        'Olive Organiser cancelled this event',
      )
      expect(wrapper.find('.ni-calendar-suggestion').exists()).toBe(false)
    })
  })

  it('shows due scheduled emails in an expanded Due Today group above Today', () => {
    const due = makeEmail('due-1', Date.now() - 5 * DAY)
    due.scheduledFor = new Date(Date.now() - HOUR).toISOString()
    store.traditionalEmails.unshift(due)
    // Due mail lands in the Important tab, so give it a Today row to sit above.
    store.traditionalEmails[1].isPriority = true

    const wrapper = mountView()
    const headers = wrapper.findAll('.ni-group-header').map((header) => header.text())

    expect(headers[0]).toContain('Due Today')
    expect(headers[1]).toContain('Today')
    expect(groupHeader(wrapper, 'Due Today').attributes('aria-expanded')).toBe('true')
    expect(wrapper.findAll('.ni-row')[0].text()).toContain('Subject due-1')
  })

  it('shows due sent follow-ups in Due Today with a visible reminder badge', () => {
    const followUp = makeEmail('follow-up-1', Date.now() - 5 * DAY)
    followUp.isSent = true
    followUp.unread = false
    followUp.followUpAt = new Date(Date.now() - HOUR).toISOString()
    store.traditionalEmails.unshift(followUp)

    const wrapper = mountView()

    expect(groupHeader(wrapper, 'Due Today').attributes('aria-expanded')).toBe('true')
    const row = wrapper
      .findAll('.ni-row')
      .find((item) => item.text().includes('Subject follow-up-1'))
    expect(row.get('.ni-follow-up-status').text()).toContain('Follow up')
  })

  it('does not render Due Today when no scheduled emails are due', () => {
    const wrapper = mountView()

    expect(groupHeader(wrapper, 'Due Today')).toBeUndefined()
  })

  it('expands a closed group on header click', async () => {
    const wrapper = mountView()

    await groupHeader(wrapper, 'Yesterday').trigger('click')

    const rows = wrapper.findAll('.ni-row').map((r) => r.text())
    expect(rows).toHaveLength(2)
    expect(rows.some((text) => text.includes('Subject yesterday-1'))).toBe(true)
  })

  it('collapses Today on header click', async () => {
    const wrapper = mountView()

    await groupHeader(wrapper, 'Today').trigger('click')

    expect(wrapper.findAll('.ni-row')).toHaveLength(0)
    expect(groupHeader(wrapper, 'Today').attributes('aria-expanded')).toBe('false')
  })

  it('shows the unread count in a group header', () => {
    const wrapper = mountView()

    expect(groupHeader(wrapper, 'Yesterday').find('.ni-group-count').text()).toBe('1')
  })

  it('counts only unread emails, not the group total', () => {
    store.traditionalEmails = [
      { ...makeEmail('y-unread', Date.now() - DAY), unread: true },
      { ...makeEmail('y-read', Date.now() - DAY), unread: false },
    ]
    const wrapper = mountView()

    expect(groupHeader(wrapper, 'Yesterday').find('.ni-group-count').text()).toBe('1')
  })

  it('hides the count badge when a group has no unread emails', () => {
    store.traditionalEmails = [{ ...makeEmail('y-read', Date.now() - DAY), unread: false }]
    const wrapper = mountView()

    expect(groupHeader(wrapper, 'Yesterday').find('.ni-group-count').exists()).toBe(false)
  })
})

describe('TraditionalInboxView group Mark Read tooltip', () => {
  let store

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    store.traditionalEmails = [
      { ...makeEmail('y-unread-1', Date.now() - DAY), unread: true },
      { ...makeEmail('y-unread-2', Date.now() - DAY - HOUR), unread: true },
      { ...makeEmail('y-read', Date.now() - DAY - 2 * HOUR), unread: false },
    ]
    store.unreadInboxCount = 2
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function header(wrapper, label) {
    return wrapper.findAll('.ni-group-header').find((h) => h.text().includes(label))
  }

  it('renders a Mark Read tooltip button inside the unread count badge', () => {
    const wrapper = mountView()

    const markRead = header(wrapper, 'Yesterday').find('.ni-group-mark-read')
    expect(markRead.exists()).toBe(true)
    expect(markRead.text()).toContain('Mark Read')
    expect(markRead.attributes('role')).toBe('button')
  })

  it('clicking Mark Read marks every unread email of that day as read', async () => {
    const wrapper = mountView()

    await header(wrapper, 'Yesterday').find('.ni-group-mark-read').trigger('click')

    expect(store.traditionalEmails.every((e) => !e.unread)).toBe(true)
    expect(store.unreadInboxCount).toBe(0)
    // The badge (and with it the tooltip) disappears once nothing is unread.
    await wrapper.vm.$nextTick()
    expect(header(wrapper, 'Yesterday').find('.ni-group-count').exists()).toBe(false)
  })

  it('clicking Mark Read does not toggle the group accordion', async () => {
    const wrapper = mountView()

    expect(header(wrapper, 'Yesterday').attributes('aria-expanded')).toBe('true')
    await header(wrapper, 'Yesterday').find('.ni-group-mark-read').trigger('click')
    expect(header(wrapper, 'Yesterday').attributes('aria-expanded')).toBe('true')
  })

  it('only touches emails of its own day group', async () => {
    store.traditionalEmails.push({ ...makeEmail('today-unread', Date.now() - HOUR), unread: true })
    store.unreadInboxCount = 3
    const wrapper = mountView()

    await header(wrapper, 'Yesterday').find('.ni-group-mark-read').trigger('click')

    expect(store.traditionalEmails.find((e) => e.id === 'today-unread').unread).toBe(true)
    expect(store.traditionalEmails.find((e) => e.id === 'y-unread-1').unread).toBe(false)
    expect(store.unreadInboxCount).toBe(1)
  })
})

describe('TraditionalInboxView filtered views', () => {
  let store

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 6, 14, 12))
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    const starred = makeEmail('starred-1', Date.now() - HOUR)
    starred.starred = true
    const labeled = makeEmail('labeled-1', Date.now() - HOUR)
    labeled.labels = [{ name: 'Home', color: '#ff0000' }]
    store.traditionalEmails = [makeEmail('plain-1', Date.now() - HOUR), starred, labeled]
    store.starredEmails = [starred]
    store.labelEmails = [labeled]
    vi.spyOn(store, 'loadStarredEmails').mockResolvedValue()
    vi.spyOn(store, 'loadLabelEmails').mockResolvedValue()
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  describe('New senders review', () => {
    const held = (id, minutesAgo) => ({
      ...makeEmail(id, Date.now() - minutesAgo * 60 * 1000),
      screeningStatus: 'held',
    })

    async function selectInReview(emails, ids) {
      store.screeningEmails = emails
      store.isScreeningLoaded = true
      await router.replace({ path: '/inbox', query: { filter: 'screening' } })
      const wrapper = mountView()
      const rows = wrapper.findAll('.ni-row')
      for (const id of ids) {
        await rows
          .find((row) => row.text().includes(`Subject ${id}`))
          .find('.ni-checkbox')
          .trigger('click')
      }
      vi.spyOn(store, 'refreshSenderMail').mockResolvedValue()
      vi.spyOn(toastStore, 'notify').mockImplementation(() => {})
      return wrapper
    }

    const pill = (wrapper, name) =>
      wrapper.findAll('.ni-bulk-pill').find((button) => button.text().includes(name))

    it('accepts every selected sender once, skipping the same contact covered by another', async () => {
      const senders = useSendersStore()
      const decided = []
      vi.spyOn(senders, 'update').mockImplementation(async (body) => {
        decided.push(body)
        // Deciding a covers b's address too: the same contact.
        senders.lastRelated =
          body.address === 'sender-a@example.com' ? ['sender-b@example.com'] : []
        return true
      })
      const second = { ...held('a2', 4), address: 'Sender-A@example.com' }
      const wrapper = await selectInReview(
        [held('a', 1), held('b', 2), held('c', 3), second],
        ['a', 'b', 'c', 'a2'],
      )
      const unread = vi.spyOn(store, 'setUnread').mockResolvedValue()

      await pill(wrapper, 'Accept').trigger('click')
      await flushPromises()

      expect(decided).toEqual([
        { action: 'accept', address: 'sender-a@example.com', messageId: 'a' },
        { action: 'accept', address: 'sender-c@example.com', messageId: 'c' },
      ])
      // Approved mail is read, including mail covered by another's decision.
      expect(unread.mock.calls.map(([email, value]) => [email.id, value])).toEqual([
        ['a', false],
        ['b', false],
        ['c', false],
        ['a2', false],
      ])
      expect(store.refreshSenderMail).toHaveBeenCalledTimes(1)
      expect(toastStore.notify).toHaveBeenCalledWith('Accepted 2 senders.')
      expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
    })

    it('marks accepted mail read before the lists reload, leaving a failed sender unread', async () => {
      const senders = useSendersStore()
      vi.spyOn(senders, 'update').mockImplementation(async (body) => {
        senders.lastRelated = []
        if (body.address === 'sender-b@example.com') {
          senders.error = 'Could not change this sender.'
          return false
        }
        return true
      })
      const wrapper = await selectInReview([held('a', 1), held('b', 2)], ['a', 'b'])
      const order = []
      let settle
      vi.spyOn(store, 'setUnread').mockImplementation(
        (email) =>
          new Promise((resolve) => {
            order.push(`read:${email.id}`)
            settle = resolve
          }),
      )
      store.refreshSenderMail.mockImplementation(async () => {
        order.push('refresh')
      })

      await pill(wrapper, 'Accept').trigger('click')
      await flushPromises()
      expect(order).toEqual(['read:a'])

      settle()
      await flushPromises()
      expect(order).toEqual(['read:a', 'refresh'])
    })

    it('blocks the selection and reports any sender that could not be changed', async () => {
      const senders = useSendersStore()
      vi.spyOn(senders, 'update').mockImplementation(async (body) => {
        senders.lastRelated = []
        if (body.address === 'sender-b@example.com') {
          senders.error = 'Could not change this sender.'
          return false
        }
        return true
      })
      const wrapper = await selectInReview([held('a', 1), held('b', 2)], ['a', 'b'])
      const unread = vi.spyOn(store, 'setUnread')

      await pill(wrapper, 'Block').trigger('click')
      await flushPromises()

      expect(senders.update).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'block', address: 'sender-a@example.com' }),
      )
      expect(unread).not.toHaveBeenCalled()
      expect(toastStore.notify).toHaveBeenCalledWith(
        'Blocked 1 sender; 1 sender could not be changed. Could not change this sender.',
        'error',
      )
    })

    it('shows a spinner and disables Accept and Block until every sender is decided', async () => {
      const senders = useSendersStore()
      let finish
      vi.spyOn(senders, 'update').mockImplementation(
        () =>
          new Promise((resolve) => {
            senders.lastRelated = []
            finish = resolve
          }),
      )
      const wrapper = await selectInReview([held('a', 1), held('b', 2)], ['a', 'b'])

      await pill(wrapper, 'Accept').trigger('click')

      const accept = pill(wrapper, 'Accepting')
      expect(accept.find('.ni-bulk-spinner').exists()).toBe(true)
      expect(accept.attributes('aria-busy')).toBe('true')
      expect(accept.attributes('disabled')).toBeDefined()
      expect(pill(wrapper, 'Block').attributes('disabled')).toBeDefined()

      finish(true)
      await flushPromises()
      finish(true)
      await flushPromises()

      expect(senders.update).toHaveBeenCalledTimes(2)
      expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
    })

    it('restores only the selected message without accepting its sender', async () => {
      const senders = useSendersStore()
      vi.spyOn(senders, 'update').mockResolvedValue(true)
      const wrapper = await selectInReview([held('a', 1), held('b', 2)], ['a'])
      await pill(wrapper, 'Restore this message only').trigger('click')
      await flushPromises()
      expect(senders.update).toHaveBeenCalledExactlyOnceWith({
        action: 'restore',
        address: 'sender-a@example.com',
        messageId: 'a',
      })
      expect(store.refreshSenderMail).toHaveBeenCalledTimes(1)
      expect(toastStore.notify).toHaveBeenCalledWith(
        'Message restored without accepting its sender.',
      )
      expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
      wrapper.unmount()
    })

    it.each(['Could not confirm the change.', ''])(
      'preserves the selection and offers retry when restoring fails (%s)',
      async (error) => {
        const senders = useSendersStore()
        senders.error = error
        vi.spyOn(senders, 'update').mockResolvedValue(false)
        const wrapper = await selectInReview([held('a', 1)], ['a'])
        await pill(wrapper, 'Restore this message only').trigger('click')
        await flushPromises()
        expect(store.refreshSenderMail).not.toHaveBeenCalled()
        expect(toastStore.notify).toHaveBeenCalledWith(
          error || 'Could not restore this message.',
          'error',
        )
        expect(pill(wrapper, 'Restore this message only').element.disabled).toBe(false)
        expect(wrapper.get('.ni-checkbox').attributes('aria-checked')).toBe('true')
        wrapper.unmount()
      },
    )

    it('offers single-message release only for one selected held message', async () => {
      const wrapper = await selectInReview([held('a', 1), held('b', 2)], ['a', 'b'])
      expect(pill(wrapper, 'Restore this message only')).toBeUndefined()
      wrapper.unmount()
    })

    it('prevents sender decisions during a release and shows progress', async () => {
      let finish
      const senders = useSendersStore()
      vi.spyOn(senders, 'update').mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = resolve
          }),
      )
      const wrapper = await selectInReview([held('a', 1)], ['a'])
      await pill(wrapper, 'Restore this message only').trigger('click')
      expect(pill(wrapper, 'Restoring').attributes('aria-busy')).toBe('true')
      expect(pill(wrapper, 'Accept').element.disabled).toBe(true)
      expect(pill(wrapper, 'Block').element.disabled).toBe(true)
      finish(true)
      await flushPromises()
      expect(senders.update).toHaveBeenCalledTimes(1)
      wrapper.unmount()
    })

    it('offers Accept and Block only in New senders', async () => {
      const wrapper = mountView()
      await wrapper.findAll('.ni-row .ni-checkbox')[0].trigger('click')

      expect(pill(wrapper, 'Accept')).toBeUndefined()
      expect(pill(wrapper, 'Block')).toBeUndefined()
    })

    // Opens one held email from New senders in the reader.
    async function openInReview(emails, openId) {
      store.screeningEmails = emails
      store.isScreeningLoaded = true
      await router.replace({ path: '/inbox', query: { filter: 'screening' } })
      const wrapper = mountView()
      await wrapper
        .findAll('.ni-row')
        .find((row) => row.text().includes(`Subject ${openId}`))
        .trigger('click')
      expect(store.openEmailId).toBe(openId)
      vi.spyOn(toastStore, 'notify').mockImplementation(() => {})
      return wrapper
    }

    const readerPill = (wrapper, name) =>
      wrapper
        .findAll('.ni-reader-topbar .ni-reader-pill')
        .find((button) => button.text().includes(name))

    // The decision reloads the lists without the sender's held mail.
    function releaseOnRefresh(emails, remainingIds) {
      vi.spyOn(store, 'refreshSenderMail').mockImplementation(async () => {
        store.openEmailId = null
        store.screeningEmails = emails.filter((email) => remainingIds.includes(email.id))
      })
    }

    function decideFromStore(related = []) {
      const senders = useSendersStore()
      vi.spyOn(senders, 'update').mockImplementation(async () => {
        senders.lastRelated = related
        return true
      })
      return senders
    }

    it('accepts the open sender from the reader and opens the next email awaiting review', async () => {
      const senders = decideFromStore()
      const emails = [held('a', 1), held('b', 2), held('c', 3)]
      const wrapper = await openInReview(emails, 'a')
      releaseOnRefresh(emails, ['b', 'c'])
      // Opening marked it read; flagging it unread again does not survive Accept.
      emails[0].unread = true
      const unread = vi.spyOn(store, 'setUnread').mockResolvedValue()

      await readerPill(wrapper, 'Accept').trigger('click')
      await flushPromises()

      expect(senders.update).toHaveBeenCalledExactlyOnceWith({
        action: 'accept',
        address: 'sender-a@example.com',
        messageId: 'a',
      })
      // The first read update is the approval; opening the next email adds its own.
      expect(unread.mock.calls[0]).toEqual([emails[0], false])
      expect(store.refreshSenderMail).toHaveBeenCalledTimes(1)
      expect(toastStore.notify).toHaveBeenCalledWith('Accepted sender-a@example.com.')
      expect(store.openEmailId).toBe('b')
      wrapper.unmount()
    })

    it('blocks from the reader and opens the new last email when the decided one was last', async () => {
      const senders = decideFromStore()
      const emails = [held('a', 1), held('b', 2), held('c', 3)]
      const wrapper = await openInReview(emails, 'c')
      releaseOnRefresh(emails, ['a', 'b'])
      const unread = vi.spyOn(store, 'setUnread')

      await readerPill(wrapper, 'Block').trigger('click')
      await flushPromises()

      expect(senders.update).toHaveBeenCalledExactlyOnceWith({
        action: 'block',
        address: 'sender-c@example.com',
        messageId: 'c',
      })
      // Only opening the next email touches read state; blocking does not.
      expect(unread.mock.calls.map(([email]) => email.id)).toEqual(['b'])
      expect(toastStore.notify).toHaveBeenCalledWith('Blocked sender-c@example.com.')
      expect(store.openEmailId).toBe('b')
      wrapper.unmount()
    })

    it('leaves the reader closed when nothing else awaits review', async () => {
      decideFromStore()
      const emails = [held('a', 1)]
      const wrapper = await openInReview(emails, 'a')
      releaseOnRefresh(emails, [])

      await readerPill(wrapper, 'Accept').trigger('click')
      await flushPromises()

      expect(store.openEmailId).toBeNull()
      expect(wrapper.find('.ni-reader').exists()).toBe(false)
      wrapper.unmount()
    })

    it('mentions the other senders on the same domain a reader decision covered', async () => {
      decideFromStore(['billing@example.com', 'news@example.com'])
      const emails = [held('a', 1)]
      const wrapper = await openInReview(emails, 'a')
      releaseOnRefresh(emails, [])

      await readerPill(wrapper, 'Accept').trigger('click')
      await flushPromises()

      expect(toastStore.notify).toHaveBeenCalledWith(
        'Accepted sender-a@example.com. Also accepted billing@example.com, news@example.com on the same domain.',
      )
      wrapper.unmount()
    })

    it('keeps the reader where it is when a held email is decided outside New senders', async () => {
      decideFromStore()
      const heldInInbox = held('a', 1)
      store.traditionalEmails = [heldInInbox, ...store.traditionalEmails]
      const wrapper = mountView()
      await wrapper.find('.ni-row').trigger('click')
      expect(store.openEmailId).toBe('a')
      vi.spyOn(toastStore, 'notify').mockImplementation(() => {})
      vi.spyOn(store, 'refreshSenderMail').mockImplementation(async () => {
        store.openEmailId = null
      })

      await readerPill(wrapper, 'Block').trigger('click')
      await flushPromises()

      expect(store.refreshSenderMail).toHaveBeenCalledTimes(1)
      expect(store.openEmailId).toBeNull()
      wrapper.unmount()
    })

    it.each(['Could not change this sender.', ''])(
      'keeps the held email open and reports a failed reader decision (%s)',
      async (error) => {
        const senders = useSendersStore()
        senders.error = error
        vi.spyOn(senders, 'update').mockResolvedValue(false)
        const wrapper = await openInReview([held('a', 1)], 'a')
        vi.spyOn(store, 'refreshSenderMail').mockResolvedValue()

        await readerPill(wrapper, 'Accept').trigger('click')
        await flushPromises()

        expect(store.refreshSenderMail).not.toHaveBeenCalled()
        expect(toastStore.notify).toHaveBeenCalledWith(
          error || 'Could not change this sender.',
          'error',
        )
        expect(store.openEmailId).toBe('a')
        expect(readerPill(wrapper, 'Accept').element.disabled).toBe(false)
        expect(readerPill(wrapper, 'Block').element.disabled).toBe(false)
        wrapper.unmount()
      },
    )

    it('shows progress and disables both reader decisions while one is in flight', async () => {
      let finish
      const senders = useSendersStore()
      vi.spyOn(senders, 'update').mockImplementation(
        () =>
          new Promise((resolve) => {
            senders.lastRelated = []
            finish = resolve
          }),
      )
      const wrapper = await openInReview([held('a', 1)], 'a')
      vi.spyOn(store, 'refreshSenderMail').mockResolvedValue()

      await readerPill(wrapper, 'Accept').trigger('click')

      const accept = readerPill(wrapper, 'Accepting')
      expect(accept.find('.ni-bulk-spinner').exists()).toBe(true)
      expect(accept.attributes('aria-busy')).toBe('true')
      expect(accept.attributes('disabled')).toBeDefined()
      expect(readerPill(wrapper, 'Block').attributes('disabled')).toBeDefined()
      // A second press while in flight is ignored.
      await readerPill(wrapper, 'Block').trigger('click')

      finish(true)
      await flushPromises()

      expect(senders.update).toHaveBeenCalledTimes(1)
      // The stubbed refresh leaves the email held, so the pills come back.
      expect(readerPill(wrapper, 'Accept').element.disabled).toBe(false)
      expect(readerPill(wrapper, 'Block').element.disabled).toBe(false)
      wrapper.unmount()
    })
  })

  it('offers Accept and Block in the reader only for held mail', async () => {
    const ordinaryWrapper = mountView()
    await ordinaryWrapper.findAll('.ni-row')[0].trigger('click')
    expect(ordinaryWrapper.find('.sender-controls').exists()).toBe(false)
    expect(ordinaryWrapper.find('.ni-reader-pill').exists()).toBe(false)

    ordinaryWrapper.unmount()
    store.screeningEmails = [{ ...makeEmail('held-1', Date.now() - HOUR), screeningStatus: 'held' }]
    store.isScreeningLoaded = true
    await router.replace({ path: '/inbox', query: { filter: 'screening' } })
    const screeningWrapper = mountView()
    await screeningWrapper.find('.ni-row').trigger('click')
    expect(screeningWrapper.find('.sender-controls').exists()).toBe(false)
    const pills = screeningWrapper.findAll('.ni-reader-topbar .ni-reader-pill')
    // The label span only: the icon span carries a ligature name.
    expect(pills.map((pill) => pill.find('span:not([class])').text())).toEqual(['Accept', 'Block'])
    expect(pills[0].attributes('title')).toBe('Accept sender')
    expect(pills[1].attributes('title')).toBe('Block sender')
  })

  it('filter=starred shows only starred emails with a Starred header', async () => {
    await router.replace({ path: '/inbox', query: { filter: 'starred' } })
    const wrapper = mountView()

    expect(wrapper.find('.ni-header h1').text()).toBe('Starred')
    const rows = wrapper.findAll('.ni-row')
    expect(rows).toHaveLength(1)
    expect(rows[0].text()).toContain('Subject starred-1')
  })

  it('hides starred emails from the inbox', () => {
    const wrapper = mountView()

    const rows = wrapper.findAll('.ni-row').map((row) => row.text())
    expect(rows).toHaveLength(2)
    expect(rows.some((text) => text.includes('Subject starred-1'))).toBe(false)
  })

  it('moves an email from the inbox to the Starred folder as soon as it is starred', async () => {
    store.isStarredLoaded = true
    let wrapper = mountView()

    await wrapper.find('.ni-row [title="Star"]').trigger('click')

    expect(wrapper.findAll('.ni-row').map((row) => row.text())).not.toContain(
      expect.stringContaining('Subject plain-1'),
    )
    expect(store.starredEmails.some((email) => email.id === 'plain-1')).toBe(true)

    wrapper.unmount()
    await router.replace({ path: '/inbox', query: { filter: 'starred' } })
    wrapper = mountView()

    expect(wrapper.findAll('.ni-row').map((row) => row.text())).toContainEqual(
      expect.stringContaining('Subject plain-1'),
    )
  })

  it('keeps starred matches visible in search results', () => {
    store.activeSearchQuery = 'starred'

    const wrapper = mountView()

    expect(wrapper.findAll('.ni-row').map((row) => row.text())).toContainEqual(
      expect.stringContaining('Subject starred-1'),
    )
  })

  it('closes the reader when its email is starred from outside the row', async () => {
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    store.toggleStar(store.openEmail)
    await wrapper.vm.$nextTick()

    expect(store.openEmailId).toBe(null)
    expect(wrapper.find('.ni-reader').exists()).toBe(false)
  })

  it.each([false, true])(
    'shows a spinner until the label fetch completes (has emails: %s)',
    async (hasEmails) => {
      store.loadLabelEmails.mockRestore()
      let completeFetch
      vi.spyOn(store, 'fetchEmailPage').mockImplementation(
        () =>
          new Promise((resolve) => {
            completeFetch = resolve
          }),
      )
      await router.replace({ path: '/inbox', query: { filter: 'label', label: 'Home' } })
      const wrapper = mountView()
      expect(wrapper.get('[role="status"][aria-label="Loading emails"] .spinner').exists()).toBe(
        true,
      )
      expect(wrapper.text()).not.toContain('No emails with this label.')
      completeFetch({
        emails: hasEmails
          ? [
              {
                id: 'label-loaded',
                subject: 'Loaded label email',
                from_address: 'sender@example.com',
                sent_at: new Date().toISOString(),
              },
            ]
          : [],
        nextCursor: null,
      })
      await flushPromises()
      expect(wrapper.find('[aria-label="Loading emails"]').exists()).toBe(false)
      expect(wrapper.text().includes('No emails with this label.')).toBe(!hasEmails)
      expect(wrapper.findAll('.ni-row')).toHaveLength(hasEmails ? 1 : 0)
      wrapper.unmount()
    },
  )

  it('filter=label shows only emails carrying that label', async () => {
    await router.replace({ path: '/inbox', query: { filter: 'label', label: 'Home' } })
    const wrapper = mountView()

    expect(wrapper.find('.ni-header h1').text()).toBe('Home')
    const rows = wrapper.findAll('.ni-row')
    expect(rows).toHaveLength(1)
    expect(rows[0].text()).toContain('Subject labeled-1')
  })

  it('loads more from the Starred and label folders', async () => {
    store.hasMoreStarred = true
    vi.spyOn(store, 'loadMoreStarredEmails').mockResolvedValue()
    await router.replace({ path: '/inbox', query: { filter: 'starred' } })
    let wrapper = mountView()
    await wrapper.find('.ni-load-more').trigger('click')
    expect(store.loadMoreStarredEmails).toHaveBeenCalledTimes(1)
    wrapper.unmount()

    store.hasMoreLabel = true
    vi.spyOn(store, 'loadMoreLabelEmails').mockResolvedValue()
    await router.replace({ path: '/inbox', query: { filter: 'label', label: 'Home' } })
    wrapper = mountView()
    await wrapper.find('.ni-load-more').trigger('click')
    expect(store.loadMoreLabelEmails).toHaveBeenCalledTimes(1)
  })

  it('filter=snoozed groups future emails by snooze target with both groups open', async () => {
    await router.replace({ path: '/inbox', query: { filter: 'snoozed' } })
    const choices = scheduleChoices()
    const tomorrow = choices.find(({ id }) => id === 'tomorrow')
    const nextWeek = choices.find(({ id }) => id === 'next-week')
    const tomorrowEmail = makeEmail('tomorrow-1', Date.now() - 10 * DAY)
    tomorrowEmail.scheduledFor = tomorrow.date.toISOString()
    const nextWeekEmail = makeEmail('next-week-1', Date.now() - HOUR)
    nextWeekEmail.scheduledFor = nextWeek.date.toISOString()
    store.snoozedEmails = [nextWeekEmail, tomorrowEmail]
    vi.spyOn(store, 'loadSnoozedEmails').mockResolvedValue()
    const wrapper = mountView()

    expect(wrapper.find('.ni-header h1').text()).toBe('Snoozed')
    expect(store.loadSnoozedEmails).toHaveBeenCalledTimes(1)
    const headers = wrapper.findAll('.ni-group-header')
    expect(headers.map((header) => header.text())).toEqual([
      expect.stringContaining('Tomorrow'),
      expect.stringContaining('Next Week'),
    ])
    expect(headers.every((header) => header.attributes('aria-expanded') === 'true')).toBe(true)
    expect(wrapper.findAll('.ni-row').map((row) => row.text())).toEqual([
      expect.stringContaining('Subject tomorrow-1'),
      expect.stringContaining('Subject next-week-1'),
    ])
  })

  it('filter=done loads the hidden Done mailbox and opens completed emails', async () => {
    await router.replace({ path: '/inbox', query: { filter: 'done' } })
    store.doneEmails = [makeEmail('done-1', Date.now() - HOUR)]
    vi.spyOn(store, 'loadDonePage').mockResolvedValue()
    const wrapper = mountView()

    expect(wrapper.find('.ni-header h1').text()).toBe('Done')
    expect(store.loadDonePage).toHaveBeenCalledWith(0)
    expect(wrapper.findAll('.ni-row')).toHaveLength(1)
    expect(wrapper.find('.ni-row').text()).toContain('Subject done-1')
    // Done groups by calendar day.
    expect(wrapper.find('.ni-group-header').text()).toContain('Today')
    expect(wrapper.find('.ni-row [title="Done"]').exists()).toBe(false)

    await wrapper.find('.ni-row').trigger('click')

    expect(wrapper.find('.ni-reader-subject').text()).toBe('Subject done-1')
    expect(wrapper.find('.ni-reader [title="Done"]').exists()).toBe(false)
    expect(wrapper.find('.ni-reader [title="Reschedule"]').exists()).toBe(false)
    // Pinning it to the bucket records the folder, so the bucket's row can
    // bring the Done list back before looking for the email.
    expect(useBucketsStore().candidate).toMatchObject({
      kind: 'email',
      id: 'done-1',
      meta: { folder: 'done', label: '' },
    })
  })

  it('shows opened status in sent rows and the reader', async () => {
    await router.replace({ path: '/inbox', query: { filter: 'sent' } })
    const sent = makeEmail('sent-opened', Date.now() - HOUR)
    sent.isSent = true
    sent.to = 'reader@example.com'
    sent.unread = false
    sent.readAt = '2026-07-14T10:30:00.000Z'
    store.sentEmails = [sent]
    vi.spyOn(store, 'loadSentEmails').mockResolvedValue()

    const wrapper = mountView()

    const rowStatus = wrapper.get('.ni-row .ni-read-status')
    expect(rowStatus.text()).toContain('Opened')
    expect(rowStatus.attributes('title')).toContain('Opened 14 Jul')

    await wrapper.get('.ni-row').trigger('click')
    expect(wrapper.get('.ni-reader .ni-read-status').text()).toContain('Opened 14 Jul')
  })

  it('sets and clears a follow-up reminder from the sent-message reader', async () => {
    await router.replace({ path: '/inbox', query: { filter: 'sent' } })
    const sent = makeEmail('sent-reminder', Date.now() - HOUR)
    sent.isSent = true
    sent.to = 'reader@example.com'
    sent.unread = false
    store.sentEmails = [sent]
    vi.spyOn(store, 'loadSentEmails').mockResolvedValue()
    const setFollowUp = vi
      .spyOn(store, 'setMessageFollowUp')
      .mockImplementation(async (email, followUpAt) => {
        email.followUpAt = followUpAt
        return { id: email.id, followUpAt }
      })

    const wrapper = mountView()
    await wrapper.get('.ni-row').trigger('click')
    await openMoreMenu(wrapper)
    await wrapper.get('.ni-reader-topbar [title="Remind me if no reply"]').trigger('click')
    const tomorrow = wrapper
      .findAll('.ni-reader-topbar .ni-schedule-menu [role="menuitem"]')
      .find((choice) => choice.text().includes('Tomorrow'))
    await tomorrow.trigger('click')

    expect(setFollowUp).toHaveBeenCalledWith(sent, expect.any(String))
    await openMoreMenu(wrapper)
    await wrapper.get('.ni-reader-topbar [title^="Follow-up reminder:"]').trigger('click')
    const clear = wrapper
      .findAll('.ni-reader-topbar .ni-schedule-menu [role="menuitem"]')
      .find((choice) => choice.text().includes('Clear reminder'))
    await clear.trigger('click')

    expect(setFollowUp).toHaveBeenLastCalledWith(sent, null)
  })

  it('an unknown filter falls back to the unstarred inbox', async () => {
    await router.replace({ path: '/inbox', query: { filter: 'bogus' } })
    const wrapper = mountView()

    expect(wrapper.find('.ni-header').exists()).toBe(false)
    expect(wrapper.findAll('.ni-row')).toHaveLength(2)
  })
})

describe('TraditionalInboxView AI summary marker across email lists', () => {
  let store

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    vi.spyOn(store, 'loadSentEmails').mockResolvedValue()
    vi.spyOn(store, 'loadSpamEmails').mockResolvedValue()
    vi.spyOn(store, 'loadSnoozedEmails').mockResolvedValue()
    vi.spyOn(store, 'loadStarredEmails').mockResolvedValue()
    vi.spyOn(store, 'loadLabelEmails').mockResolvedValue()
    vi.spyOn(store, 'loadDonePage').mockResolvedValue()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    ['Inbox', {}, 'traditionalEmails'],
    ['Starred', { filter: 'starred' }, 'starredEmails'],
    ['Label', { filter: 'label', label: 'Projects' }, 'labelEmails'],
    ['Sent', { filter: 'sent' }, 'sentEmails'],
    ['Spam', { filter: 'spam' }, 'spamEmails'],
    ['Snoozed', { filter: 'snoozed' }, 'snoozedEmails'],
    ['Done', { filter: 'done' }, 'doneEmails'],
    ['Search', {}, 'traditionalEmails'],
  ])('shows the AI icon in the %s list', async (_name, query, listName) => {
    await router.replace({ path: '/inbox', query })
    const email = makeEmail(`summary-${listName}`, Date.now() - HOUR)
    email.hasAiSummary = true
    if (query.filter === 'starred') email.starred = true
    if (query.filter === 'label') email.labels = [{ name: 'Projects', color: '#7c3aed' }]
    if (query.filter === 'snoozed') email.scheduledFor = new Date(Date.now() + DAY).toISOString()
    store[listName] = [email]
    if (_name === 'Search') store.activeSearchQuery = 'summary'

    const wrapper = mountView()

    expect(wrapper.find('.ni-row .ni-ai-generated-icon').text()).toBe('auto_awesome')
    wrapper.unmount()
  })
})

describe('TraditionalInboxView reading panel', () => {
  let store

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    store.traditionalEmails = [makeEmail('today-1', Date.now() - HOUR)]
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('clicking a row opens the reader through the store', async () => {
    const wrapper = mountView()

    await wrapper.find('.ni-row').trigger('click')
    expect(store.openEmailId).toBe('today-1')
    expect(wrapper.find('.ni-reader').exists()).toBe(true)
  })

  it('closes the reader when the open email is archived from outside the view', async () => {
    const wrapper = mountView()

    await wrapper.find('.ni-row').trigger('click')
    store.archiveEmail(store.openEmail)
    await wrapper.vm.$nextTick()

    expect(store.openEmailId).toBe(null)
    expect(wrapper.find('.ni-reader').exists()).toBe(false)
  })

  it('renders the whole conversation around the open email, latest first and collapsed', async () => {
    store.messageBodies.set('today-1', {
      html: null,
      text: 'Body',
      thread: [
        { id: 'older', from_name: 'Alice', snippet: 'The first message', sent_at: '2026-01-01' },
        { id: 'today-1', from_name: 'Sender today-1', snippet: 'Snippet', sent_at: '2026-01-02' },
        { id: 'newer', from_name: 'Bob', snippet: 'A later reply', sent_at: '2026-01-03' },
      ],
      attachments: [],
    })
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    expect(wrapper.get('.ni-thread-toolbar').text()).toContain('3 messages')
    const cards = wrapper.findAll('.ni-conversation > *')
    expect(cards.map((card) => card.classes().includes('ni-email-card'))).toEqual([
      false,
      true,
      false,
    ])
    expect(cards[0].text()).toContain('A later reply')
    expect(cards[2].text()).toContain('The first message')
    expect(wrapper.findAll('.ni-thread-message-open')).toHaveLength(0)
  })

  it('expands a conversation message to its fetched body and collapses it again', async () => {
    store.messageBodies.set('today-1', {
      html: null,
      text: 'Body',
      thread: [
        { id: 'older', from_name: 'Alice', snippet: 'The first message', sent_at: '2026-01-01' },
        { id: 'today-1', from_name: 'Sender today-1', snippet: 'Snippet', sent_at: '2026-01-02' },
      ],
      attachments: [],
    })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'older', body_html: null, body_text: 'The complete first message' }),
    })
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    await wrapper.get('.ni-thread-message').trigger('click')
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledWith(
      `${MESSAGES_API_URL}/messages?id=older&calendar=deferred`,
      expect.anything(),
    )
    const opened = wrapper.get('.ni-thread-message-open')
    expect(opened.text()).toContain('The complete first message')
    expect(opened.text()).toContain('Alice')

    await opened.get('[aria-label="Collapse message"]').trigger('click')
    expect(wrapper.find('.ni-thread-message-open').exists()).toBe(false)
    expect(wrapper.get('.ni-thread-message').text()).toContain('The first message')
  })

  it('shows images in an earlier message only when its own sender is trusted', async () => {
    store.traditionalEmails[0].isPriority = true
    useSendersStore().known['friend@example.com'] = 'accepted'
    store.messageBodies.set('today-1', {
      html: null,
      text: 'Body',
      thread: [
        { id: 'older', from_address: 'stranger@example.com', sent_at: '2026-01-01' },
        { id: 'today-1', from_address: 'sender-today-1@example.com', sent_at: '2026-01-02' },
        { id: 'newer', from_address: 'Friend@Example.com', sent_at: '2026-01-03' },
      ],
      attachments: [],
    })
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    const shown = wrapper
      .findAllComponents({ name: 'ThreadMessage' })
      .map((message) => [message.props('message').id, message.props('showImages')])
    expect(shown).toEqual([
      ['newer', true],
      ['older', false],
    ])
    wrapper.unmount()
  })

  it('Expand all opens every other message and Collapse all closes them', async () => {
    store.messageBodies.set('today-1', {
      html: null,
      text: 'Body',
      thread: [
        { id: 'older', from_name: 'Alice', snippet: 'First', sent_at: '2026-01-01' },
        { id: 'today-1', from_name: 'Sender today-1', snippet: 'Snippet', sent_at: '2026-01-02' },
        { id: 'newer', from_name: 'Bob', snippet: 'Later', sent_at: '2026-01-03' },
      ],
      attachments: [],
    })
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    const toggleAll = wrapper.get('.ni-thread-toggle-all')
    expect(toggleAll.text()).toBe('Expand all')
    await toggleAll.trigger('click')

    expect(wrapper.findAll('.ni-thread-message-open')).toHaveLength(2)
    expect(toggleAll.text()).toBe('Collapse all')

    await toggleAll.trigger('click')
    expect(wrapper.findAll('.ni-thread-message-open')).toHaveLength(0)
    expect(wrapper.findAll('.ni-thread-message')).toHaveLength(2)
  })

  it('opens a conversation read before on its new messages, and shows the rest on request', async () => {
    const at = (day) => `2026-01-0${day}T09:00:00.000000Z`
    const message = (id, day, extra) => ({ id, sent_at: at(day), received_at: at(day), ...extra })
    for (const id of ['mine', 'reply'])
      store.messageBodies.set(id, { html: null, text: `Body of ${id}`, attachments: [] })
    store.messageBodies.set('today-1', {
      html: null,
      text: 'Body',
      threadId: 'thread-1',
      threadReadThrough: at(1),
      thread: [
        message('read', 1, { snippet: 'Read already' }),
        message('mine', 2, { is_sent: true, snippet: 'My own answer' }),
        message('reply', 3, { from_name: 'Bob' }),
        message('today-1', 4),
      ],
      attachments: [],
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }))
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await flushPromises()

    const toolbar = wrapper.get('.ni-thread-toolbar')
    expect(toolbar.text()).toContain('2 new messages since you last read this')
    expect(wrapper.findAll('.ni-conversation > *')).toHaveLength(2)
    expect(wrapper.get('.ni-thread-message-open').text()).toContain('Body of reply')

    const toggle = wrapper.get('.ni-thread-changes-toggle')
    expect(toggle.text()).toBe('Show all 4 messages')
    await toggle.trigger('click')
    expect(wrapper.findAll('.ni-conversation > *')).toHaveLength(4)
    expect(wrapper.get('.ni-conversation').text()).toContain('My own answer')
    await toggle.trigger('click')
    expect(wrapper.findAll('.ni-conversation > *')).toHaveLength(2)
    wrapper.unmount()
  })
})

describe('TraditionalInboxView reply send button', () => {
  let store
  let wrapper

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    store.traditionalEmails = [makeEmail('today-1', Date.now() - HOUR)]
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
  })

  afterEach(() => {
    wrapper?.unmount()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function openReplyBox() {
    wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await wrapper.find('.ni-reader-footer .ni-pill-btn').trigger('click')
    // The reply body is the shared rich compose editor (contenteditable), not
    // a textarea — set content and fire input like a user typing.
    const editor = wrapper.find('.ni-reply-box .composer-editor')
    editor.element.innerHTML = 'Sounds good!'
    await editor.trigger('input')
    return wrapper.find('.ni-reply-footer .btn-primary')
  }

  it('disables the Send button while the reply is in flight', async () => {
    let resolveSend
    vi.spyOn(store, 'sendMail').mockReturnValue(
      new Promise((resolve) => {
        resolveSend = resolve
      }),
    )
    const sendButton = await openReplyBox()
    expect(sendButton.attributes()).not.toHaveProperty('disabled')

    await sendButton.trigger('click')

    expect(sendButton.attributes()).toHaveProperty('disabled')
    expect(sendButton.attributes('aria-busy')).toBe('true')
    expect(sendButton.text()).toContain('Sending…')

    resolveSend()
    await vi.waitFor(() => expect(wrapper.find('.ni-reply-box').exists()).toBe(false))
  })

  it('holds a reply that mentions a missing attachment until it is sent anyway', async () => {
    vi.spyOn(store, 'sendMail').mockResolvedValue({})
    const sendButton = await openReplyBox()
    const editor = wrapper.find('.ni-reply-box .composer-editor')
    editor.element.innerHTML = '<p>The report is attached.</p>'
    await editor.trigger('input')

    await sendButton.trigger('click')
    await vi.waitFor(() => expect(wrapper.find('.send-checks').exists()).toBe(true))
    expect(wrapper.get('.send-checks').text()).toContain('nothing is attached')
    expect(store.sendMail).not.toHaveBeenCalled()

    await wrapper.get('.send-checks .btn-text').trigger('click')
    await vi.waitFor(() => expect(store.sendMail).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(wrapper.find('.ni-reply-box').exists()).toBe(false))
  })

  it('sends only once when Send is clicked twice in quick succession', async () => {
    vi.spyOn(store, 'sendMail').mockReturnValue(new Promise(() => {}))
    const sendButton = await openReplyBox()

    await sendButton.trigger('click')
    await sendButton.trigger('click')

    expect(store.sendMail).toHaveBeenCalledTimes(1)
  })

  it('re-enables the Send button after a failed send so the user can retry', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(store, 'sendMail').mockRejectedValue(new Error('boom'))
    const sendButton = await openReplyBox()

    await sendButton.trigger('click')
    await vi.waitFor(() => {
      expect(toastStore.toasts.some((toast) => toast.kind === 'error')).toBe(true)
    })

    expect(sendButton.attributes()).not.toHaveProperty('disabled')
    expect(sendButton.text()).toContain('Send')
    expect(wrapper.find('.ni-reply-box').exists()).toBe(true)
    expect(consoleError).toHaveBeenCalledWith('Failed to send reply:', expect.any(Error))
  })

  it('tells the user to check the recipients when the reply is rejected', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(store, 'sendMail').mockRejectedValue(
      Object.assign(new Error('Rejected'), { code: 'DELIVERY_REJECTED' }),
    )
    const sendButton = await openReplyBox()

    await sendButton.trigger('click')
    await vi.waitFor(() => {
      expect(toastStore.toasts.at(-1)?.message).toBe(
        'The reply was rejected. Check the recipients, then send it again.',
      )
    })
  })

  it('inserts a picked emoji as an emoticon in the reply body', async () => {
    vi.spyOn(store, 'sendMail').mockResolvedValue({})
    const sendButton = await openReplyBox()

    await wrapper.get('.ni-reply-footer .composer-emoji-btn').trigger('click')
    await wrapper.get('.composer-emoji-item[aria-label="thumbs up"]').trigger('click')

    expect(wrapper.find('.composer-emoji-popover').exists()).toBe(false)
    expect(wrapper.get('.ni-reply-box .composer-editor').text()).toContain('+1')

    await sendButton.trigger('click')
    expect(store.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining('+1'),
        html: expect.stringContaining('+1'),
      }),
    )
  })

  it('sends the reply as sanitized html alongside its plain text', async () => {
    vi.spyOn(store, 'sendMail').mockResolvedValue({})
    const sendButton = await openReplyBox()

    await sendButton.trigger('click')

    expect(store.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'sender-today-1@example.com',
        text: 'Sounds good!',
        html: expect.stringContaining('Sounds good!'),
      }),
    )
  })

  it('locks the reply editor and Discard while the reply is in flight', async () => {
    vi.spyOn(store, 'sendMail').mockReturnValue(new Promise(() => {}))
    const sendButton = await openReplyBox()
    const discard = wrapper
      .findAll('.ni-reply-footer .btn-text')
      .find((b) => b.text() === 'Discard')
    expect(discard.attributes()).not.toHaveProperty('disabled')
    expect(wrapper.get('.ni-reply-compose').attributes()).not.toHaveProperty('inert')

    await sendButton.trigger('click')

    expect(discard.attributes()).toHaveProperty('disabled')
    expect(wrapper.get('.ni-reply-compose').attributes()).toHaveProperty('inert')
  })

  it('locks the reply attachments while the reply is in flight', async () => {
    vi.spyOn(store, 'sendMail').mockReturnValue(new Promise(() => {}))
    vi.spyOn(store, 'uploadAttachmentFiles').mockResolvedValue([
      { id: 'att-1', filename: 'notes.pdf', size_bytes: 10 },
    ])
    const discardUpload = vi.spyOn(store, 'discardUploadedAttachment').mockResolvedValue()
    const sendButton = await openReplyBox()
    await wrapper.get('.ni-reply-box .composer-attach-input').trigger('change')
    await flushPromises()
    const remove = wrapper.get('.composer-attachment-remove')
    const attach = wrapper.get('.ni-reply-attach-btn')
    expect(remove.attributes()).not.toHaveProperty('disabled')
    expect(attach.attributes()).not.toHaveProperty('disabled')

    await sendButton.trigger('click')

    expect(remove.attributes()).toHaveProperty('disabled')
    expect(attach.attributes()).toHaveProperty('disabled')
    expect(store.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ attachments: [expect.objectContaining({ id: 'att-1' })] }),
    )
    expect(discardUpload).not.toHaveBeenCalled()
  })

  it('closes an open follow-up menu once the reply is in flight', async () => {
    vi.spyOn(store, 'sendMail').mockReturnValue(new Promise(() => {}))
    const sendButton = await openReplyBox()
    await wrapper.get('.ni-follow-up-btn').trigger('click')
    expect(wrapper.find('.ni-reply-footer .ni-schedule-menu').exists()).toBe(true)

    await sendButton.trigger('click')

    expect(wrapper.find('.ni-reply-footer .ni-schedule-menu').exists()).toBe(false)
  })

  it('sends what was typed to the original sender when the reader moves on mid-save', async () => {
    store.traditionalEmails.push(makeEmail('today-2', Date.now() - 2 * HOUR))
    const send = vi.spyOn(store, 'sendMail').mockResolvedValue({})
    // The reply's first autosave is still in flight when Send is pressed.
    let finishSave
    vi.spyOn(store, 'settleReplyHandoff').mockReturnValue(
      new Promise((resolve) => {
        finishSave = resolve
      }),
    )
    const sendButton = await openReplyBox()

    await sendButton.trigger('click')
    store.openReader(store.traditionalEmails[1])
    await nextTick()
    finishSave('reply-draft-1')
    await flushPromises()

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'sender-today-1@example.com',
        text: 'Sounds good!',
        html: expect.stringContaining('Sounds good!'),
        replyToMessageId: 'today-1',
      }),
    )
  })

  it('leaves a reply opened on another email alone when an earlier send succeeds', async () => {
    store.traditionalEmails.push(makeEmail('today-2', Date.now() - 2 * HOUR))
    let finishSend
    vi.spyOn(store, 'sendMail').mockReturnValue(
      new Promise((resolve) => {
        finishSend = resolve
      }),
    )
    const sendButton = await openReplyBox()
    await sendButton.trigger('click')

    store.openReader(store.traditionalEmails[1])
    await nextTick()
    await wrapper.find('.ni-reader-footer .ni-pill-btn').trigger('click')
    const editor = wrapper.get('.ni-reply-box .composer-editor')
    editor.element.innerHTML = 'A new reply'
    await editor.trigger('input')
    finishSend({})
    await flushPromises()

    expect(store.openEmailId).toBe('today-2')
    expect(wrapper.get('.ni-reply-box .composer-editor').text()).toBe('A new reply')
  })

  it('keeps a failed reply in its own draft without overwriting the reply now open', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    store.traditionalEmails.push(makeEmail('today-2', Date.now() - 2 * HOUR))
    let failSend
    vi.spyOn(store, 'sendMail').mockReturnValue(
      new Promise((resolve, reject) => {
        failSend = reject
      }),
    )
    const persist = vi.spyOn(store, 'persistDraft').mockResolvedValue('failed-draft')
    const sendButton = await openReplyBox()
    await sendButton.trigger('click')

    store.openReader(store.traditionalEmails[1])
    await nextTick()
    await wrapper.find('.ni-reader-footer .ni-pill-btn').trigger('click')
    const editor = wrapper.get('.ni-reply-box .composer-editor')
    editor.element.innerHTML = 'A new reply'
    await editor.trigger('input')
    failSend(new Error('boom'))
    await flushPromises()

    expect(persist).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ text: 'Sounds good!', replyToMessageId: 'today-1' }),
    )
    expect(store.replyDraftId).toBe(null)
    expect(wrapper.get('.ni-reply-box .composer-editor').text()).toBe('A new reply')
  })

  it('warns about an unresolved snippet in an inline reply and sends after completion', async () => {
    const send = vi.spyOn(store, 'sendMail').mockResolvedValue({})
    const sendButton = await openReplyBox()
    const editor = wrapper.get('.ni-reply-box .composer-editor')
    editor.element.innerHTML = '<p>Hi {{fill:topic}}</p>'
    await editor.trigger('input')

    expect(wrapper.get('.ni-reply-box [role="alert"]').text()).toContain('topic')
    await sendButton.trigger('click')
    expect(send).not.toHaveBeenCalled()
    expect(wrapper.find('.ni-reply-box').exists()).toBe(true)

    editor.element.innerHTML = '<p>Hi about the launch</p>'
    await editor.trigger('input')
    await sendButton.trigger('click')
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('keeps an inline reply unsent while its snippet preview is open', async () => {
    const send = vi.spyOn(store, 'sendMail').mockResolvedValue({})
    const sendButton = await openReplyBox()
    const editor = wrapper.findComponent({ name: 'ComposerEditor' })
    editor.vm.$emit('previewState', true)
    await nextTick()

    expect(sendButton.attributes()).toHaveProperty('disabled')
    await sendButton.trigger('click')
    expect(send).not.toHaveBeenCalled()
    expect(wrapper.find('.ni-reply-box').exists()).toBe(true)

    editor.vm.$emit('previewState', false)
    await nextTick()
    expect(sendButton.attributes()).not.toHaveProperty('disabled')
    await sendButton.trigger('click')
    expect(send).toHaveBeenCalledTimes(1)
  })

  function seedGroupEmail() {
    store.traditionalEmails = [
      {
        ...makeEmail('today-1', Date.now() - HOUR),
        recipients: {
          to: [
            { name: 'Me', address: SELF_EMAIL },
            { name: 'Bea', address: 'bea@example.com' },
          ],
          cc: [
            { name: null, address: 'cara@example.com' },
            // Same person as the sender, differing only in case.
            { name: null, address: 'Sender-Today-1@example.com' },
          ],
        },
      },
    ]
  }

  it('replies to everyone except the signed-in account from the reply-all icon', async () => {
    seedGroupEmail()
    vi.spyOn(store, 'sendMail').mockResolvedValue({})
    wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    await wrapper.get('.ni-reader [title="Reply all"]').trigger('click')
    // The original's Cc list stays on Cc; the heading names who is written to.
    expect(wrapper.get('.ni-reply-header span:last-child').text()).toBe(
      'Reply all to Sender today-1, Bea',
    )
    expect(wrapper.get('.ni-reply-header .material-symbols-outlined').text()).toBe('reply_all')

    const editor = wrapper.find('.ni-reply-box .composer-editor')
    editor.element.innerHTML = 'Sounds good!'
    await editor.trigger('input')
    await wrapper.find('.ni-reply-footer .btn-primary').trigger('click')

    expect(store.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'sender-today-1@example.com, bea@example.com',
        cc: 'cara@example.com',
        subject: 'Re: Subject today-1',
        replyToMessageId: 'today-1',
      }),
    )
  })

  it('shows the reply-all Cc list on a Cc line that can be edited', async () => {
    seedGroupEmail()
    vi.spyOn(store, 'sendMail').mockResolvedValue({})
    vi.spyOn(store, 'loadContacts').mockResolvedValue()
    wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await wrapper.get('.ni-reader [title="Reply all"]').trigger('click')

    await vi.waitFor(() => expect(wrapper.find('[data-copy="cc"] input').exists()).toBe(true))
    const cc = wrapper.get('[data-copy="cc"] input')
    expect(cc.element.value).toBe('cara@example.com')
    await cc.setValue('cara@example.com, dev@example.com')

    const editor = wrapper.find('.ni-reply-box .composer-editor')
    editor.element.innerHTML = 'Sounds good!'
    await editor.trigger('input')
    await wrapper.find('.ni-reply-footer .btn-primary').trigger('click')

    // jsdom drops the space after the comma in an email input's value.
    const sent = expect.stringMatching(/^cara@example\.com, ?dev@example\.com$/)
    expect(store.sendMail).toHaveBeenCalledWith(expect.objectContaining({ cc: sent }))
  })

  it('adds a Bcc to a plain reply and blocks Send while it is not an address', async () => {
    vi.spyOn(store, 'sendMail').mockResolvedValue({})
    vi.spyOn(store, 'loadContacts').mockResolvedValue()
    const sendButton = await openReplyBox()

    await vi.waitFor(() => expect(wrapper.find('[aria-label="Add Bcc"]').exists()).toBe(true))
    await wrapper.get('[aria-label="Add Bcc"]').trigger('click')
    await nextTick()
    const bcc = wrapper.get('[data-copy="bcc"] input')
    await bcc.setValue('finance')
    expect(sendButton.attributes()).toHaveProperty('disabled')

    await bcc.setValue('finance@example.com')
    expect(sendButton.attributes()).not.toHaveProperty('disabled')
    await sendButton.trigger('click')

    expect(store.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ cc: '', bcc: 'finance@example.com' }),
    )
  })

  it('switching between Reply and Reply all keeps the draft and changes only the recipients', async () => {
    seedGroupEmail()
    vi.spyOn(store, 'sendMail').mockResolvedValue({})
    wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    await wrapper.get('.ni-reader [title="Reply all"]').trigger('click')
    const editor = wrapper.find('.ni-reply-box .composer-editor')
    editor.element.innerHTML = 'Sounds good!'
    await editor.trigger('input')

    await wrapper.get('.ni-reader [title="Reply"]').trigger('click')
    expect(wrapper.get('.ni-reply-header span:last-child').text()).toBe('Reply to Sender today-1')
    expect(wrapper.get('.ni-reply-box .composer-editor').text()).toContain('Sounds good!')

    await wrapper.find('.ni-reply-footer .btn-primary').trigger('click')
    expect(store.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'sender-today-1@example.com', cc: '' }),
    )
  })

  it('hides Reply all when the message went to a single contact', async () => {
    store.traditionalEmails = [
      {
        ...makeEmail('today-1', Date.now() - HOUR),
        recipients: { to: [{ name: null, address: SELF_EMAIL }], cc: [] },
      },
    ]
    wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    expect(wrapper.find('.ni-reader [title="Reply"]').exists()).toBe(true)
    expect(wrapper.find('.ni-reader [title="Reply all"]').exists()).toBe(false)
  })

  it('shows Reply all for a message sent to someone else, such as a list', async () => {
    store.traditionalEmails = [
      {
        ...makeEmail('today-1', Date.now() - HOUR),
        recipients: { to: [{ name: null, address: 'team@example.com' }], cc: [] },
      },
    ]
    wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    expect(wrapper.find('.ni-reader [title="Reply all"]').exists()).toBe(true)
  })

  it('shows Reply all when the second contact is only on the Cc line', async () => {
    store.traditionalEmails = [
      {
        ...makeEmail('today-1', Date.now() - HOUR),
        recipients: {
          to: [{ name: null, address: SELF_EMAIL }],
          cc: [{ name: null, address: 'cara@example.com' }],
        },
      },
    ]
    wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    expect(wrapper.find('.ni-reader [title="Reply all"]').exists()).toBe(true)
  })

  it('hides Reply all when the only other addresses are the sender and the signed-in account', async () => {
    store.traditionalEmails = [
      {
        ...makeEmail('today-1', Date.now() - HOUR),
        recipients: {
          to: [{ name: null, address: SELF_EMAIL }],
          cc: [
            { name: 'Me', address: SELF_EMAIL.toUpperCase() },
            { name: null, address: 'Sender-Today-1@example.com' },
          ],
        },
      },
    ]
    wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    expect(wrapper.find('.ni-reader [title="Reply all"]').exists()).toBe(false)
  })

  it('carries the reply-all recipients into the composer for an AI draft', async () => {
    seedGroupEmail()
    vi.spyOn(store, 'openComposer').mockImplementation(() => {})
    vi.spyOn(store, 'openAiDraft').mockImplementation(() => {})
    wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    await wrapper.get('.ni-reader [title="Reply all"]').trigger('click')
    wrapper.findComponent({ name: 'ComposerEditor' }).vm.$emit('generate')
    await nextTick()

    expect(store.composerTo).toBe('sender-today-1@example.com, bea@example.com')
    expect(store.composerCc).toBe('cara@example.com')
    expect(store.composerReplyToMessageId).toBe('today-1')
    expect(store.openComposer).toHaveBeenCalled()
  })

  it('sends the selected follow-up reminder with an inline reply', async () => {
    vi.spyOn(store, 'sendMail').mockResolvedValue({})
    const sendButton = await openReplyBox()

    await wrapper.get('.ni-follow-up-btn').trigger('click')
    const tomorrow = wrapper
      .findAll('.ni-reply-footer .ni-schedule-menu [role="menuitem"]')
      .find((choice) => choice.text().includes('Tomorrow'))
    await tomorrow.trigger('click')
    await sendButton.trigger('click')

    expect(store.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        followUpAt: expect.any(String),
      }),
    )
  })

  it('offers slash commands, including saved snippets, in the reply editor', async () => {
    store.snippets = [{ id: 's1', name: 'thanks', html: '<p>Thanks!</p>' }]
    wrapper = mountView({ attachTo: document.body })
    await wrapper.find('.ni-row').trigger('click')
    await wrapper.find('.ni-reader-footer .ni-pill-btn').trigger('click')

    const editor = wrapper.find('.ni-reply-box .composer-editor')
    editor.element.textContent = '/'
    editor.element.focus()
    const range = document.createRange()
    range.setStart(editor.element.firstChild, 1)
    range.collapse(true)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    await editor.trigger('input')

    const menu = wrapper.find('.ni-reply-box .composer-slash-menu')
    expect(menu.exists()).toBe(true)
    expect(menu.text()).toContain('thanks')
    expect(menu.text()).toContain('Generate Message')
    expect(menu.text()).toContain('Bullet list')
  })
})

describe('TraditionalInboxView multi-select', () => {
  let store

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-14T12:00:00Z'))
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    store.traditionalEmails = [
      makeEmail('today-1', Date.now() - HOUR),
      makeEmail('today-2', Date.now() - 2 * HOUR),
      makeEmail('today-3', Date.now() - 3 * HOUR),
    ]
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function checkbox(wrapper, index) {
    return wrapper.findAll('.ni-row .ni-checkbox')[index]
  }

  it('clicking a row checkbox selects it without opening the reader', async () => {
    const wrapper = mountView()

    await checkbox(wrapper, 0).trigger('click')

    expect(checkbox(wrapper, 0).attributes('aria-checked')).toBe('true')
    expect(checkbox(wrapper, 0).classes()).toContain('checked')
    expect(store.openEmailId).toBe(null)
    expect(wrapper.find('.ni-bulk-bar').text()).toContain('1 selected')
  })

  it('selecting several shows the count and the three bulk pills', async () => {
    const wrapper = mountView()

    await checkbox(wrapper, 0).trigger('click')
    await checkbox(wrapper, 1).trigger('click')

    const bar = wrapper.find('.ni-bulk-bar')
    expect(bar.text()).toContain('2 selected')
    const pills = bar.findAll('.ni-bulk-pill').map((p) => p.text())
    expect(pills.some((t) => t.includes('Star'))).toBe(true)
    expect(pills.some((t) => t.includes('Done'))).toBe(true)
    expect(pills.some((t) => t.includes('Reschedule'))).toBe(true)
  })

  it('the bulk Reschedule pill offers richer presets and a custom picker', async () => {
    const wrapper = mountView()
    await checkbox(wrapper, 0).trigger('click')

    await wrapper
      .findAll('.ni-bulk-pill')
      .find((pill) => pill.text().includes('Reschedule'))
      .trigger('click')

    const choices = wrapper.findAll('.ni-schedule-menu [role="menuitem"]')
    // scheduleChoices drops a preset that names the same day as another
    // (on a Friday "This weekend" is "Tomorrow"), so the expected list is
    // whatever today's presets are, plus the picker.
    expect(choices.map((choice) => choice.text())).toEqual([
      ...scheduleChoices().map(({ label }) => expect.stringContaining(label)),
      expect.stringContaining('Pick date & time'),
    ])
  })

  it('the Done pill archives every selected email and hides the bar', async () => {
    vi.spyOn(useInboxStore(), 'archiveEmail')
    const wrapper = mountView()

    await checkbox(wrapper, 0).trigger('click')
    await checkbox(wrapper, 1).trigger('click')
    await wrapper
      .findAll('.ni-bulk-pill')
      .find((p) => p.text().includes('Done'))
      .trigger('click')

    expect(store.archiveEmail).toHaveBeenCalledTimes(2)
    const ids = store.archiveEmail.mock.calls.map(([email]) => email.id)
    expect(ids.sort()).toEqual(['today-1', 'today-2'])
    expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
  })

  it('the Star pill stars every selected email and clears the selection', async () => {
    const wrapper = mountView()

    await checkbox(wrapper, 0).trigger('click')
    await checkbox(wrapper, 1).trigger('click')
    await wrapper
      .findAll('.ni-bulk-pill')
      .find((p) => p.text().includes('Star'))
      .trigger('click')

    expect(store.traditionalEmails.find((e) => e.id === 'today-1').starred).toBe(true)
    expect(store.traditionalEmails.find((e) => e.id === 'today-2').starred).toBe(true)
    expect(store.traditionalEmails.find((e) => e.id === 'today-3').starred).toBe(false)
    expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
  })

  it('drops the selection when the inbox tab changes', async () => {
    store.traditionalEmails[2].isPriority = true
    store.inboxTab = 'other'
    const wrapper = mountView()
    await checkbox(wrapper, 0).trigger('click')
    expect(wrapper.find('.ni-bulk-bar').exists()).toBe(true)

    const tab = (name) =>
      wrapper.findAll('.ni-tab').find((t) => t.find('.ni-tab-name').text() === name)
    await tab('Important').trigger('click')
    await tab('Other').trigger('click')

    expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
    expect(checkbox(wrapper, 0).attributes('aria-checked')).toBe('false')
    wrapper.unmount()
  })

  it('ignores a selection that has left the list when handling shortcuts', async () => {
    const archive = vi.spyOn(store, 'archiveEmail')
    const wrapper = mountView()
    await wrapper.findAll('.ni-row')[2].trigger('click')
    await checkbox(wrapper, 0).trigger('click')
    // Starring hides the selected row from the inbox.
    store.traditionalEmails.find((e) => e.id === 'today-1').starred = true
    await nextTick()
    expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)

    // Escape goes straight to closing the reader: nothing visible is checked.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    expect(store.openEmailId).toBe(null)

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true }))
    await nextTick()
    expect(archive).not.toHaveBeenCalled()
    expect(toastStore.toasts.some((toast) => toast.message?.includes('marked done'))).toBe(false)
    wrapper.unmount()
  })

  it('Escape in the reply being typed leaves the reader open', async () => {
    const wrapper = mountView({ attachTo: document.body })
    await wrapper.find('.ni-row').trigger('click')
    await wrapper.get('.ni-email-card [title="Reply"]').trigger('click')
    const editor = wrapper.get('.ni-reply-box .composer-editor').element

    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()

    expect(store.openEmailId).not.toBeNull()
    expect(wrapper.find('.ni-reply-box').exists()).toBe(true)
    wrapper.unmount()
  })

  it('Escape clears the selection first and only then closes the reader', async () => {
    const wrapper = mountView()
    await wrapper.findAll('.ni-row')[2].trigger('click')
    await checkbox(wrapper, 0).trigger('click')
    expect(store.openEmailId).toBe('today-3')

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
    expect(checkbox(wrapper, 0).attributes('aria-checked')).toBe('false')
    expect(store.openEmailId).toBe('today-3')

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(store.openEmailId).toBe(null)

    wrapper.unmount()
  })
})

describe('TraditionalInboxView Done action (replaces Archive/Delete)', () => {
  let store

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-14T12:00:00Z'))
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    store.traditionalEmails = [makeEmail('today-1', Date.now() - HOUR)]
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('rows offer a single Done action with a checkbox icon and no Delete or Archive', () => {
    const wrapper = mountView()
    const row = wrapper.find('.ni-row')

    const done = row.find('[title="Done"]')
    expect(done.exists()).toBe(true)
    expect(done.text()).toContain('check_box')
    expect(row.find('[title="Delete"]').exists()).toBe(false)
    expect(row.find('[title="Archive"]').exists()).toBe(false)
  })

  it('clicking Done archives the email', async () => {
    vi.spyOn(useInboxStore(), 'archiveEmail')
    const wrapper = mountView()

    await wrapper.find('.ni-row [title="Done"]').trigger('click')

    expect(store.archiveEmail).toHaveBeenCalledTimes(1)
    expect(store.archiveEmail.mock.calls[0][0].id).toBe('today-1')
  })

  it('shows an empty inbox message after the last email is marked Done', async () => {
    const wrapper = mountView()

    expect(wrapper.find('.ni-inbox-zero').exists()).toBe(false)
    await wrapper.find('.ni-row [title="Done"]').trigger('click')

    const inboxZero = wrapper.find('.ni-inbox-zero')
    expect(inboxZero.attributes('role')).toBe('status')
    expect(inboxZero.text()).toBe('No emails in your inbox.')
    expect(inboxZero.find('img').exists()).toBe(false)
  })

  it('the reader topbar offers Minimise, then Done, Snooze and Star, a divider and More', async () => {
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    const topbar = wrapper.find('.ni-reader-topbar')
    const buttons = topbar.findAll('.ni-reader-btn')
    // Minimise sits alone at the left; the triage actions stay on the right.
    expect(buttons.map((button) => button.attributes('title'))).toEqual([
      'Minimise to a tab',
      'Done',
      'Snooze',
      'Star',
      'More',
    ])
    expect(buttons[0].text()).toContain('horizontal_rule')
    expect(buttons[1].text()).toContain('check_box')
    expect(buttons[2].text()).toContain('schedule')
    expect(buttons[3].text()).toContain('star_border')
    expect(buttons[4].text()).toContain('more_horiz')
    expect(topbar.find('[title="Category"]').exists()).toBe(false)
    expect(topbar.find('.ni-reader-divider').exists()).toBe(true)
    expect(topbar.find('[title="Delete"]').exists()).toBe(false)
    expect(topbar.find('[title="Archive"]').exists()).toBe(false)
    expect(topbar.find('[title="Reschedule"]').exists()).toBe(false)
  })

  it('keeps non-triage actions behind the More menu with labels', async () => {
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    const topbar = wrapper.find('.ni-reader-topbar')
    expect(topbar.find('.ni-more-menu').exists()).toBe(false)
    expect(topbar.find('[title="Report spam"]').exists()).toBe(false)
    expect(topbar.find('[aria-label="Mute thread"]').exists()).toBe(false)

    await openMoreMenu(wrapper)

    const menu = topbar.find('.ni-more-menu')
    expect(menu.attributes('role')).toBe('menu')
    expect(topbar.find('[title="More"]').attributes('aria-expanded')).toBe('true')
    const items = menu.findAll('.ni-more-item')
    expect(items.map((item) => item.text())).toEqual([
      expect.stringContaining('Add label'),
      expect.stringContaining('Set category'),
      expect.stringContaining('Mute thread'),
      expect.stringContaining('Report spam'),
    ])
    // Remind me only applies to sent mail; Unsubscribe only to newsletters.
    expect(menu.find('[title="Remind me if no reply"]').exists()).toBe(false)
    expect(menu.find('[title="Unsubscribe"]').exists()).toBe(false)

    await openMoreMenu(wrapper)
    expect(topbar.find('.ni-more-menu').exists()).toBe(false)
  })

  it('the More menu hands off to the label menu', async () => {
    store.labels = [{ id: 'l1', name: 'Newsletters', color: '#c2410c', kind: 'user' }]
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await openMoreMenu(wrapper)

    await wrapper.get('.ni-more-menu [title="Tag"]').trigger('click')

    const topbar = wrapper.find('.ni-reader-topbar')
    expect(topbar.find('.ni-more-menu').exists()).toBe(false)
    const tagMenu = topbar.find('.ni-more-wrap .ni-tag-menu')
    expect(tagMenu.exists()).toBe(true)
    expect(tagMenu.text()).toContain('Newsletters')
  })

  it('the More menu hands off to the category menu', async () => {
    store.categories = [{ id: 'c1', name: 'Projects', color: '#5e6ad2' }]
    vi.spyOn(store, 'setMessageCategory').mockResolvedValue()
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await openMoreMenu(wrapper)

    await wrapper.get('.ni-more-menu [aria-label="Set category"]').trigger('click')

    const topbar = wrapper.find('.ni-reader-topbar')
    expect(topbar.find('.ni-more-menu').exists()).toBe(false)
    const menu = topbar.find('.ni-more-wrap .ni-tag-menu')
    expect(menu.exists()).toBe(true)
    const projects = menu
      .findAll('[role="menuitemradio"]')
      .find((item) => item.text().includes('Projects'))
    await projects.trigger('click')

    expect(store.setMessageCategory).toHaveBeenCalledTimes(1)
    expect(store.setMessageCategory.mock.calls[0][1].id).toBe('c1')
    expect(topbar.find('.ni-tag-menu').exists()).toBe(false)
  })

  it('the More menu offers Report spam with the report icon for inbound mail', async () => {
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await openMoreMenu(wrapper)

    const spam = wrapper.find('.ni-reader-topbar [title="Report spam"]')
    expect(spam.exists()).toBe(true)
    expect(spam.text()).toContain('report')
    expect(spam.attributes('aria-checked')).toBe('false')
    expect(wrapper.find('.ni-reader-topbar [title="Not spam"]').exists()).toBe(false)
  })

  it('offers Not important only for mail that classification put in Important', async () => {
    store.traditionalEmails = [{ ...makeEmail('priority-1', Date.now() - HOUR), isPriority: true }]
    const markNotImportant = vi.spyOn(store, 'markNotImportant').mockResolvedValue(true)
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await openMoreMenu(wrapper)

    const item = wrapper
      .findAll('.ni-reader-topbar .ni-more-item')
      .find((button) => button.text().includes('Not important'))
    expect(item).toBeDefined()
    expect(item.text()).toContain('low_priority')
    await item.trigger('click')
    expect(markNotImportant).toHaveBeenCalledWith(expect.objectContaining({ id: 'priority-1' }))
    expect(wrapper.find('.ni-reader-topbar .ni-more-menu').exists()).toBe(false)
  })

  it('offers Not important for mail in a category named Important, but not for other mail', async () => {
    const important = { id: 'c-imp', name: 'Important', color: '#d93025' }
    store.categories = [important]
    store.traditionalEmails = [{ ...makeEmail('cat-1', Date.now() - HOUR), category: important }]
    let wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await openMoreMenu(wrapper)
    expect(wrapper.find('.ni-reader-topbar .ni-more-menu').text()).toContain('Not important')
    wrapper.unmount()

    store.categories = []
    store.traditionalEmails = [makeEmail('plain-1', Date.now() - HOUR)]
    store.openEmailId = null
    wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await openMoreMenu(wrapper)
    expect(wrapper.find('.ni-reader-topbar .ni-more-menu').text()).not.toContain('Not important')
  })

  it('hides Report spam and Snooze for sent mail', async () => {
    store.traditionalEmails = [{ ...makeEmail('sent-1', Date.now() - HOUR), isSent: true }]
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await openMoreMenu(wrapper)

    expect(wrapper.find('.ni-reader-topbar [title="Report spam"]').exists()).toBe(false)
    expect(wrapper.find('.ni-reader-topbar [title="Snooze"]').exists()).toBe(false)
  })

  it('clicking Report spam records the verdict and advances to the next email', async () => {
    store.traditionalEmails = [
      makeEmail('today-1', Date.now() - HOUR),
      makeEmail('today-2', Date.now() - 2 * HOUR),
    ]
    store.isInboxLoaded = true
    vi.spyOn(store, 'setSpam')
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await openMoreMenu(wrapper)

    await wrapper.find('.ni-reader-topbar [title="Report spam"]').trigger('click')

    expect(store.setSpam).toHaveBeenCalledTimes(1)
    expect(store.setSpam.mock.calls[0][0].id).toBe('today-1')
    expect(store.setSpam.mock.calls[0][1]).toBe(true)
    expect(store.traditionalEmails.map((e) => e.id)).toEqual(['today-2'])
    expect(store.openEmailId).toBe('today-2')
  })

  it('keeps the reader on the row in Starred, without marking it read again', async () => {
    await router.replace({ path: '/inbox', query: { filter: 'starred' } })
    vi.spyOn(store, 'loadStarredEmails').mockResolvedValue()
    store.starredEmails = [{ ...makeEmail('star-1', Date.now() - HOUR), starred: true }]
    store.isStarredLoaded = true
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    store.starredEmails[0].unread = true
    const setUnread = vi.spyOn(store, 'setUnread')
    await openMoreMenu(wrapper)

    await wrapper.find('.ni-reader-topbar [title="Report spam"]').trigger('click')

    expect(store.openEmailId).toBe('star-1')
    expect(store.starredEmails[0].isSpam).toBe(true)
    expect(store.starredEmails[0].unread).toBe(true)
    expect(setUnread).not.toHaveBeenCalled()
    expect(wrapper.find('.ni-reader-topbar [title="Not spam"]').exists()).toBe(true)
  })

  it('offers Not spam with the report_off icon in the Spam folder', async () => {
    await router.replace({ path: '/inbox', query: { filter: 'spam' } })
    vi.spyOn(store, 'loadSpamEmails').mockResolvedValue()
    store.spamEmails = [{ ...makeEmail('spam-1', Date.now() - HOUR), isSpam: true }]
    store.isSpamLoaded = true
    vi.spyOn(store, 'setSpam')
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await openMoreMenu(wrapper)

    const notSpam = wrapper.find('.ni-reader-topbar [title="Not spam"]')
    expect(notSpam.exists()).toBe(true)
    expect(notSpam.text()).toContain('report_off')
    expect(notSpam.attributes('aria-checked')).toBe('true')

    await notSpam.trigger('click')

    expect(store.setSpam.mock.calls[0][0].id).toBe('spam-1')
    expect(store.setSpam.mock.calls[0][1]).toBe(false)
    expect(store.spamEmails).toEqual([])
  })

  it('the reader Star action stars the open email', async () => {
    vi.spyOn(store, 'toggleStar')
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    await wrapper.find('.ni-reader-topbar [title="Star"]').trigger('click')

    expect(store.toggleStar).toHaveBeenCalledTimes(1)
    expect(store.toggleStar.mock.calls[0][0].id).toBe('today-1')
  })

  it('the reader Snooze action schedules the email for Tomorrow', async () => {
    vi.spyOn(store, 'authHeaders').mockResolvedValue({})
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    await wrapper.find('.ni-reader-topbar [title="Snooze"]').trigger('click')
    const choices = wrapper.findAll('.ni-reader-topbar .ni-schedule-menu [role="menuitem"]')
    // scheduleChoices drops a preset that names the same day as another
    // (on a Friday "This weekend" is "Tomorrow"), so the expected list is
    // whatever today's presets are, plus the picker.
    expect(choices.map((choice) => choice.text())).toEqual([
      ...scheduleChoices().map(({ label }) => expect.stringContaining(label)),
      expect.stringContaining('Pick date & time'),
    ])
    await choices[1].trigger('click')

    await vi.waitFor(() => {
      const patchRequest = fetch.mock.calls.find(([, options]) => {
        if (options?.method !== 'PATCH') return false
        return Object.hasOwn(JSON.parse(options.body), 'scheduled_for')
      })
      expect(JSON.parse(patchRequest[1].body)).toMatchObject({
        id: 'today-1',
        scheduled_for: expect.any(String),
      })
    })
    await vi.waitFor(() => {
      expect(toastStore.toasts.some((toast) => toast.message === 'Scheduled for Tomorrow.')).toBe(
        true,
      )
      expect(store.traditionalEmails).toHaveLength(0)
    })
  })

  it('the reader custom picker schedules the selected local date and time', async () => {
    vi.spyOn(store, 'authHeaders').mockResolvedValue({})
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    await wrapper.find('.ni-reader-topbar [title="Snooze"]').trigger('click')
    const custom = wrapper
      .findAll('.ni-reader-topbar .ni-schedule-menu [role="menuitem"]')
      .find((choice) => choice.text().includes('Pick date & time'))
    await custom.trigger('click')
    const target = new Date(Date.now() + 3 * DAY)
    target.setHours(14, 30, 0, 0)
    const pad = (n) => String(n).padStart(2, '0')
    const localValue = `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}T14:30`
    await wrapper.find('.ni-schedule-custom input').setValue(localValue)
    await wrapper.find('.ni-schedule-custom').trigger('submit')

    await vi.waitFor(() => {
      const patchRequest = fetch.mock.calls.find(([, options]) => {
        if (options?.method !== 'PATCH') return false
        return Object.hasOwn(JSON.parse(options.body), 'scheduled_for')
      })
      expect(JSON.parse(patchRequest[1].body)).toMatchObject({
        id: 'today-1',
        scheduled_for: target.toISOString(),
      })
    })
  })
})

describe('TraditionalInboxView AI summary', () => {
  let store
  let wrapper

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    const email = makeEmail('11111111-1111-1111-1111-111111111111', Date.now() - HOUR)
    email.unread = false
    email.labels = [{ name: 'Projects', color: '#7c3aed' }]
    store.traditionalEmails = [email]
    vi.spyOn(store, 'fetchMessageBody').mockResolvedValue(null)
    vi.spyOn(store, 'authHeaders').mockResolvedValue({ 'Content-Type': 'application/json' })
  })

  afterEach(() => {
    wrapper?.unmount()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('automatically shows a one-line live thread summary beneath the subject', async () => {
    let resolveSummary
    vi.stubGlobal(
      'fetch',
      vi.fn().mockReturnValue(
        new Promise((resolve) => {
          resolveSummary = resolve
        }),
      ),
    )
    const email = store.traditionalEmails[0]
    const body = {
      threadId: 'thread-1',
      threadLatestMessageId: email.id,
      thread: [
        {
          id: 'earlier',
          from_name: 'Contractor',
          from_address: 'contractor@example.com',
          snippet: 'Earlier update',
          sent_at: new Date(Date.now() - 2 * HOUR).toISOString(),
        },
        { id: email.id },
      ],
    }
    store.messageBodies.set(email.id, body)
    store.fetchMessageBody.mockResolvedValue(body)
    wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    await vi.waitFor(() => expect(store.isOpenSummaryLoading).toBe(true))
    const summary = wrapper.find('.ni-reader-subject + .ni-thread-summary')
    expect(summary.text()).toContain('Summarizing thread…')
    expect(summary.find('.ni-summary-spinner').exists()).toBe(true)
    expect(wrapper.find('.ni-summarize-btn').exists()).toBe(false)

    resolveSummary({
      ok: true,
      json: async () => ({
        summary: 'The contractor confirmed the Tuesday delivery.\nNo reply is needed.',
        threadId: 'thread-1',
        latestMessageId: email.id,
      }),
    })
    await vi.waitFor(() => expect(store.isOpenSummaryLoading).toBe(false))

    expect(summary.exists()).toBe(true)
    expect(summary.find('.ni-thread-summary-text').text()).toBe(
      'The contractor confirmed the Tuesday delivery. No reply is needed.',
    )
    expect(wrapper.find('.ni-reader-subject .ni-ai-generated-icon').text()).toBe('auto_awesome')
    expect(wrapper.find('.ni-row .ni-ai-generated-icon').text()).toBe('auto_awesome')
  })

  it('restores a fresh saved thread summary without requesting it again', async () => {
    const email = store.traditionalEmails[0]
    const body = {
      threadId: 'thread-1',
      threadLatestMessageId: email.id,
      thread: [
        {
          id: 'earlier',
          from_name: 'Contractor',
          from_address: 'contractor@example.com',
          snippet: 'Earlier update',
          sent_at: new Date(Date.now() - 2 * HOUR).toISOString(),
        },
        { id: email.id },
      ],
    }
    store.messageBodies.set(email.id, body)
    store.threadSummaries.set('thread-1', 'A previously saved summary.')
    store.fetchMessageBody.mockResolvedValue(body)
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ drafts: [] }) }),
    )
    wrapper = mountView()

    await wrapper.find('.ni-row').trigger('click')

    const summary = wrapper.find('.ni-thread-summary')
    expect(summary.text()).toContain('A previously saved summary.')
    expect(fetch.mock.calls.some(([url]) => url === `${AI_API_URL}/summarize`)).toBe(false)
  })
})

describe('TraditionalInboxView placeholder controls (rage-click fix)', () => {
  let store

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    store.traditionalEmails = [makeEmail('today-1', Date.now() - HOUR)]
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('rows offer no Snooze action', () => {
    const wrapper = mountView()

    expect(wrapper.find('.ni-row [title="Snooze"]').exists()).toBe(false)
  })

  it('shows remote images by default only for Important mail', async () => {
    store.traditionalEmails = [
      { ...makeEmail('plain-1', Date.now() - HOUR), hasHtml: true },
      { ...makeEmail('urgent-1', Date.now() - 2 * HOUR), hasHtml: true, isPriority: true },
    ]
    const wrapper = mountView()

    // The Important tab is exclusive, so open each email directly rather
    // than through whichever tab lists it.
    store.openReader(store.traditionalEmails[0])
    await nextTick()
    expect(wrapper.findComponent(EmailBody).props('showImages')).toBe(false)

    store.openReader(store.traditionalEmails[1])
    await nextTick()
    expect(wrapper.findComponent(EmailBody).props('showImages')).toBe(true)
  })

  it('shows remote images by default for mail from an accepted sender', async () => {
    store.traditionalEmails = [
      { ...makeEmail('known-1', Date.now() - HOUR), hasHtml: true },
      {
        ...makeEmail('held-1', Date.now() - 2 * HOUR),
        hasHtml: true,
        screeningStatus: 'held',
      },
    ]
    const senders = useSendersStore()
    const wrapper = mountView()

    store.openReader(store.traditionalEmails[0])
    await nextTick()
    expect(wrapper.findComponent(EmailBody).props('showImages')).toBe(false)
    // The reader's sender lookup resolves to an accepted (domain) decision.
    senders.known['sender-known-1@example.com'] = 'accepted'
    await nextTick()
    expect(wrapper.findComponent(EmailBody).props('showImages')).toBe(true)

    // Held mail stays blocked even if its sender reads as accepted.
    senders.known['sender-held-1@example.com'] = 'accepted'
    store.openReader(store.traditionalEmails[1])
    await nextTick()
    expect(wrapper.findComponent(EmailBody).props('showImages')).toBe(false)
  })

  it('the reader offers Forward beside Reply', async () => {
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    const reader = wrapper.find('.ni-reader')
    expect(reader.find('[title="Forward"]').exists()).toBe(true)

    const pills = reader.findAll('.ni-reader-footer .ni-pill-btn')
    expect(pills).toHaveLength(3)
    expect(pills[0].text()).toContain('Reply')
    expect(pills[1].text()).toContain('Forward')
    expect(pills[2].text()).toContain('Ask ChatGPT')
  })

  it('keeps Ask ChatGPT disabled until the full body has loaded', async () => {
    const email = store.traditionalEmails[0]
    store.messageBodies.delete(email.id)
    vi.spyOn(store, 'fetchMessageBody').mockReturnValue(new Promise(() => {}))
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    const header = wrapper.find('.ni-reader [aria-label="Ask ChatGPT"]')
    const pill = wrapper
      .findAll('.ni-reader-footer .ni-pill-btn')
      .find((button) => button.text().includes('Ask ChatGPT'))
    expect(header.attributes('disabled')).toBeDefined()
    expect(pill.attributes('disabled')).toBeDefined()
    expect(pill.attributes('title')).toContain('loading')
    await pill.trigger('click')
    expect(open).not.toHaveBeenCalled()

    store.messageBodies.set(email.id, { html: null, text: 'Full body', attachments: [] })
    await nextTick()
    expect(pill.attributes('disabled')).toBeUndefined()
    await pill.trigger('click')
    expect(open).toHaveBeenCalledTimes(1)
    expect(new URL(open.mock.calls[0][0]).searchParams.get('prompt')).toContain('Full body')
    open.mockRestore()
  })

  it('Ask ChatGPT opens a new tab with the open email prefilled', async () => {
    const email = store.traditionalEmails[0]
    store.messageBodies.set(email.id, {
      html: '<p>Original <strong>message</strong></p>',
      text: 'Original message',
      attachments: [],
    })
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    expect(wrapper.find('.ni-reader [title="Ask ChatGPT"]').exists()).toBe(true)
    const ask = wrapper
      .findAll('.ni-reader-footer .ni-pill-btn')
      .find((button) => button.text().includes('Ask ChatGPT'))
    await ask.trigger('click')

    expect(open).toHaveBeenCalledTimes(1)
    const [href, target, features] = open.mock.calls[0]
    expect(target).toBe('_blank')
    expect(features).toBe('noopener')
    const url = new URL(href)
    expect(url.origin).toBe('https://chatgpt.com')
    const prompt = url.searchParams.get('prompt')
    expect(prompt).toContain(`Subject: ${email.subject}`)
    expect(prompt).toContain('Original message')
    expect(prompt).not.toContain('<strong>')
    expect(store.isComposerActive).toBe(false)
    open.mockRestore()
  })

  it('opens a forward draft with a quoted body and downloadable attachments', async () => {
    const email = store.traditionalEmails[0]
    store.messageBodies.set(email.id, {
      html: '<p>Original <strong>message</strong></p><script>alert(1)</script>',
      text: 'Original message',
      attachments: [
        {
          id: 'att-1',
          filename: 'plan.pdf',
          content_type: 'application/pdf',
          size_bytes: 2048,
          downloadable: true,
        },
        {
          id: 'legacy-att',
          filename: 'legacy.txt',
          downloadable: false,
        },
      ],
    })
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    const forward = wrapper
      .findAll('.ni-reader-footer .ni-pill-btn')
      .find((button) => button.text().includes('Forward'))
    await forward.trigger('click')

    expect(store.isComposerActive).toBe(true)
    expect(store.composerTo).toBe('')
    expect(store.composerSubject).toBe(`Fwd: ${email.subject}`)
    expect(store.composerTextArea).toContain('---------- Forwarded message ----------')
    expect(store.composerTextArea).toContain('> Original message')
    expect(store.composerHtml).toContain('<blockquote><p>Original <strong>message</strong></p>')
    expect(store.composerHtml).not.toContain('<script')
    expect(store.composerAttachments).toEqual([
      expect.objectContaining({ id: 'att-1', filename: 'plan.pdf' }),
    ])
  })

  it('keeps an existing draft as a tab, and never creates a truncated forward', async () => {
    const email = store.traditionalEmails[0]
    store.messageBodies.set(email.id, { html: null, text: 'Original', attachments: [] })
    store.openComposer()
    store.composerSubject = 'My draft'
    store.composerHtml = '<p>My draft</p>'
    store.composerTextArea = 'My draft'
    const notify = vi.spyOn(toastStore, 'notify')
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    const forward = wrapper
      .findAll('.ni-reader-footer .ni-pill-btn')
      .find((button) => button.text().includes('Forward'))

    await forward.trigger('click')

    // The forward takes the composer; the draft waits in the window dock.
    expect(store.composerSubject).toBe(`Fwd: ${email.subject}`)
    expect(store.dockTabs.map((tab) => tab.snapshot?.html ?? null)).toEqual([
      '<p>My draft</p>',
      null,
    ])

    store.closeComposer()
    store.messageBodies.delete(email.id)
    vi.spyOn(store, 'fetchMessageBody').mockResolvedValue(null)
    await forward.trigger('click')

    expect(store.isComposerActive).toBe(false)
    expect(notify).toHaveBeenCalledWith('Could not load the original email to forward.', 'error')
    // This file shares one pinia: the tab must not outlive the test.
    store.dockTabs = []
  })

  it('keeps the working reader controls', async () => {
    const wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')

    const reader = wrapper.find('.ni-reader')
    expect(reader.find('[title="Reply"]').exists()).toBe(true)
    // Reply all only appears for messages with more than one contact.
    expect(reader.find('[title="Reply all"]').exists()).toBe(false)
    expect(reader.find('[title="Star"]').exists()).toBe(true)
    expect(reader.find('[title="Done"]').exists()).toBe(true)
    expect(reader.find('[title="Snooze"]').exists()).toBe(true)
    expect(reader.find('[title="More"]').exists()).toBe(true)
    expect(reader.find('[title="Close"]').exists()).toBe(false)
    expect(reader.find('[title="Previous"]').exists()).toBe(false)
    expect(reader.find('[title="Next"]').exists()).toBe(false)
  })
})

describe('TraditionalInboxView newsletter unsubscribe', () => {
  let store
  let wrapper
  let fetchMock

  const UNSUB = { oneClick: true, url: 'https://news.example/unsub', mailto: null }

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    store.traditionalEmails = [makeEmail('news-1', Date.now() - HOUR)]
    // Auth0 is absent in tests; getAccessTokenSilently would throw in jsdom.
    vi.spyOn(store, 'authHeaders').mockResolvedValue({ 'Content-Type': 'application/json' })
    fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) })
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    wrapper?.unmount()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function openReader(unsubscribe) {
    store.messageBodies.set('news-1', { html: null, text: 'Body', unsubscribe })
    wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await openMoreMenu(wrapper)
    return wrapper.find('.ni-reader')
  }

  it('offers Unsubscribe in the More menu when the open email advertises List-Unsubscribe', async () => {
    const reader = await openReader(UNSUB)

    const menu = reader.find('.ni-reader-topbar .ni-more-menu')
    const button = menu.find('[title="Unsubscribe"]')
    expect(button.exists()).toBe(true)
    expect(button.attributes('role')).toBe('menuitem')
    expect(button.text()).toContain('Unsubscribe from sender')
    expect(menu.find('.ni-more-sep').exists()).toBe(true)
    expect(reader.find('.ni-reader-btn[title="Unsubscribe"]').exists()).toBe(false)
  })

  it('shows an Unsubscribe button for a link in the email content', async () => {
    const url = 'https://news.example/preferences/unsubscribe?id=123'
    store.traditionalEmails[0].unread = false
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        body_html: `<p>News</p><p><a href="${url}">Unsubscribe</a></p>`,
        body_text: 'News',
        unsubscribe: null,
      }),
    })
    wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
    await vi.waitFor(() => expect(store.isOpenBodyResolved).toBe(true))
    const emailBody = wrapper.findComponent(EmailBody)
    emailBody.vm.$emit('unsubscribe-link', {
      oneClick: false,
      url,
      href: url,
      mailto: null,
      source: 'content',
    })
    await openMoreMenu(wrapper)
    await vi.waitFor(() => {
      expect(wrapper.find('.ni-reader [title="Unsubscribe"]').exists()).toBe(true)
    })

    const link = wrapper.find('.ni-reader a[title="Unsubscribe"]')
    expect(link.attributes('href')).toBe(url)
    expect(link.attributes('target')).toBe('_blank')
    expect(link.attributes('rel')).toBe('noopener noreferrer')

    await link.trigger('click')
    expect(store.traditionalEmails.some((email) => email.id === 'news-1')).toBe(false)
    expect(store.openEmailId).toBe(null)
  })

  it('hides Unsubscribe and its separator for a regular email', async () => {
    const reader = await openReader(null)

    expect(reader.find('.ni-more-menu').exists()).toBe(true)
    expect(reader.find('[title="Unsubscribe"]').exists()).toBe(false)
    expect(reader.find('.ni-more-sep').exists()).toBe(false)
  })

  it('posts the unsubscribe action, marks the email done, and closes the reader', async () => {
    const reader = await openReader(UNSUB)
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ status: 'unsubscribed', method: 'one-click' }),
    })

    await reader.find('[title="Unsubscribe"]').trigger('click')
    await vi.waitFor(() => {
      expect(toastStore.toasts.some((t) => t.message.includes('Unsubscribed'))).toBe(true)
    })

    expect(store.traditionalEmails.some((email) => email.id === 'news-1')).toBe(false)
    expect(store.openEmailId).toBe(null)

    const [url, options] = fetchMock.mock.calls.find(
      ([requestUrl, options]) =>
        requestUrl === `${MESSAGES_API_URL}/messages` && options.method === 'POST',
    )
    expect(url).toBe(`${MESSAGES_API_URL}/messages`)
    expect(options.method).toBe('POST')
    expect(JSON.parse(options.body)).toEqual({
      id: 'news-1',
      action: 'unsubscribe',
      allow_ai: true,
    })

    expect(wrapper.find('.ni-reader').exists()).toBe(false)
  })

  it('opens the unsubscribe page when the sender only offers a link', async () => {
    const reader = await openReader({
      oneClick: false,
      url: 'https://news.example/unsub',
      mailto: null,
    })
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ status: 'manual', method: 'link', url: 'https://news.example/unsub' }),
    })
    const openSpy = vi.fn()
    vi.stubGlobal('open', openSpy)

    await reader.find('[title="Unsubscribe"]').trigger('click')
    await vi.waitFor(() => {
      expect(openSpy).toHaveBeenCalledWith('https://news.example/unsub', '_blank', 'noopener')
    })
    // Only a confirmed unsubscribe marks the email done — the manual page may
    // still be abandoned, so the email stays in the inbox.
    expect(store.traditionalEmails.some((email) => email.id === 'news-1')).toBe(true)
    expect(store.openEmailId).toBe('news-1')
  })

  it('disables the button and shows a spinner while the unsubscribe is in flight', async () => {
    const reader = await openReader({
      oneClick: false,
      url: 'https://news.example/unsub',
      mailto: null,
    })
    let resolveRequest
    fetchMock.mockReturnValue(new Promise((resolve) => (resolveRequest = resolve)))

    await reader.find('[title="Unsubscribe"]').trigger('click')
    await vi.waitFor(() => {
      expect(store.unsubscribingId).toBe('news-1')
    })
    await wrapper.vm.$nextTick()

    const button = reader.find('[title="Unsubscribe"]')
    expect(button.attributes('disabled')).toBeDefined()
    expect(button.find('.ni-unsub-spinner').exists()).toBe(true)
    expect(button.text()).toContain('Unsubscribing')

    resolveRequest({ ok: true, json: async () => ({ status: 'unsubscribed', method: 'ai' }) })
    await vi.waitFor(() => {
      expect(store.unsubscribingId).toBe(null)
    })
  })

  it('replaces the button with a disabled failed state when the AI attempt fails', async () => {
    const reader = await openReader({
      oneClick: false,
      url: 'https://news.example/unsub',
      mailto: null,
    })
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ status: 'ai_failed', method: 'ai', url: 'https://news.example/unsub' }),
    })

    await reader.find('[title="Unsubscribe"]').trigger('click')
    await vi.waitFor(() => {
      expect(toastStore.toasts.some((t) => t.message.includes('AI could not unsubscribe'))).toBe(
        true,
      )
    })
    await wrapper.vm.$nextTick()

    const button = reader.find('[title="Unsubscribe"]')
    expect(button.text()).toContain('AI Unsubscribe Failed')
    expect(button.attributes('disabled')).toBeDefined()
    expect(button.classes()).toContain('failed')
    // The email is not marked done on failure.
    expect(store.traditionalEmails.some((email) => email.id === 'news-1')).toBe(true)
  })

  it('surfaces an error toast when the unsubscribe request fails', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const reader = await openReader(UNSUB)
    fetchMock.mockImplementation(async (_url, options = {}) => ({
      ok: options.method !== 'POST',
      status: options.method === 'POST' ? 502 : 200,
      json: async () => ({}),
    }))

    await reader.find('[title="Unsubscribe"]').trigger('click')
    await vi.waitFor(() => {
      expect(toastStore.toasts.some((t) => t.kind === 'error')).toBe(true)
    })
    expect(consoleError).toHaveBeenCalledWith('Unsubscribe failed:', expect.any(Error))
  })
})

describe("TraditionalInboxView 'd' archive shortcut", () => {
  let store
  let wrapper

  function pressD(init = {}) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true, ...init }))
  }

  beforeEach(async () => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    store.traditionalEmails = [makeEmail('today-1', Date.now() - HOUR)]
    vi.spyOn(store, 'archiveEmail')
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
    wrapper = mountView()
    await wrapper.find('.ni-row').trigger('click')
  })

  afterEach(() => {
    wrapper.unmount()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("archives the open email when 'd' is pressed and closes the reader when it was the only email", () => {
    pressD()

    expect(store.archiveEmail).toHaveBeenCalledTimes(1)
    expect(store.archiveEmail.mock.calls[0][0].id).toBe('today-1')
    expect(store.openEmailId).toBe(null)
  })

  it('keeps the reader open when the keyboard shortcuts help is closed by a click', () => {
    // The help's close button and backdrop are outside the reader; closing it
    // unmounts it, so the exemption must hold for a click that removes it.
    const overlay = document.createElement('div')
    overlay.className = 'ks-overlay'
    const close = document.createElement('button')
    overlay.append(close)
    document.body.append(overlay)
    close.addEventListener('click', () => overlay.remove())

    close.click()
    expect(store.openEmailId).toBe('today-1')

    document.body.click()
    expect(store.openEmailId).toBe(null)
  })

  it('keeps the reader open for clicks on the bucket and its header button', () => {
    // A bucket row opens an email by the time this listener sees the same
    // click, and a glance at the bucket should not close what is being read.
    const panel = document.createElement('section')
    panel.className = 'bucket-panel'
    const row = document.createElement('a')
    panel.append(row)
    const trigger = document.createElement('button')
    trigger.className = 'bucket-trigger'
    document.body.append(panel, trigger)

    row.click()
    trigger.click()
    expect(store.openEmailId).toBe('today-1')

    document.body.click()
    expect(store.openEmailId).toBe(null)
    panel.remove()
    trigger.remove()
  })

  it("keeps 'd' working when a message is opened while a text field was focused", async () => {
    // Reproduces opening a search result: focus is in the search input, and the
    // clicked row is a non-focusable div, so focus would otherwise stay there
    // and swallow 'd' as typing.
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()

    await wrapper.find('.ni-row').trigger('click') // opens the reader

    // The keydown originates from whatever is focused now.
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }))
    expect(store.archiveEmail).toHaveBeenCalled()

    input.remove()
  })

  it("archives the open email when 'd' is pressed inside its HTML body", async () => {
    await vi.waitFor(() => expect(store.bodyLoadingId).toBe(null))
    store.messageBodies.set('today-1', {
      html: '<p><a href="https://example.com">Open link</a></p>',
      text: 'Open link',
    })
    await wrapper.vm.$nextTick()

    const forwarded = new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true })
    wrapper.findComponent(EmailBody).vm.$emit('keydown', forwarded)

    expect(store.archiveEmail).toHaveBeenCalledTimes(1)
    expect(store.archiveEmail.mock.calls[0][0].id).toBe('today-1')
    // COOKIE-WEB-1M: shortcut guards call target.closest(), which only an
    // element has.
    expect(forwarded.target).toBeInstanceOf(Element)
  })

  it('advances to the next email in the list after archiving', async () => {
    store.traditionalEmails = [
      makeEmail('today-1', Date.now() - HOUR),
      makeEmail('today-2', Date.now() - 2 * HOUR),
      makeEmail('today-3', Date.now() - 3 * HOUR),
    ]
    await wrapper.vm.$nextTick()
    await wrapper.findAll('.ni-row')[0].trigger('click')

    pressD()

    expect(store.archiveEmail.mock.calls[0][0].id).toBe('today-1')
    expect(store.openEmailId).toBe('today-2')
  })

  it('expands the date group when auto-advance crosses into another day', async () => {
    store.traditionalEmails = [
      makeEmail('today-1', Date.now() - HOUR),
      makeEmail('yesterday-1', Date.now() - DAY),
    ]
    await wrapper.vm.$nextTick()

    const yesterdayHeader = wrapper
      .findAll('.ni-group-header')
      .find((header) => header.text().includes('Yesterday'))
    expect(yesterdayHeader.attributes('aria-expanded')).toBe('false')
    await wrapper.find('.ni-row').trigger('click')

    pressD()
    await wrapper.vm.$nextTick()

    expect(store.openEmailId).toBe('yesterday-1')
    expect(yesterdayHeader.attributes('aria-expanded')).toBe('true')
    expect(wrapper.findAll('.ni-row').map((row) => row.text())).toContainEqual(
      expect.stringContaining('Subject yesterday-1'),
    )
  })

  it('falls back to the previous email when the archived one was last', async () => {
    store.traditionalEmails = [
      makeEmail('today-1', Date.now() - HOUR),
      makeEmail('today-2', Date.now() - 2 * HOUR),
    ]
    await wrapper.vm.$nextTick()
    await wrapper.findAll('.ni-row')[1].trigger('click')

    pressD()

    expect(store.archiveEmail.mock.calls[0][0].id).toBe('today-2')
    expect(store.openEmailId).toBe('today-1')
  })

  it('does nothing when no email is open', () => {
    store.closeReader()

    pressD()

    expect(store.archiveEmail).not.toHaveBeenCalled()
  })

  it("ignores 'd' typed into an input or textarea", () => {
    const textarea = document.createElement('textarea')
    document.body.appendChild(textarea)
    try {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }))
    } finally {
      textarea.remove()
    }

    expect(store.archiveEmail).not.toHaveBeenCalled()
  })

  it("ignores 'd' while the command palette is open", () => {
    store.isCommandPaletteOpen = true

    pressD()

    expect(store.archiveEmail).not.toHaveBeenCalled()
  })

  it("ignores auto-repeated 'd' events from a held key (one press = one archive)", async () => {
    // With auto-advance, each archive opens the next (unseen) email — a held
    // key must not chain-archive mail the user never looked at.
    store.traditionalEmails = [
      makeEmail('today-1', Date.now() - HOUR),
      makeEmail('today-2', Date.now() - 2 * HOUR),
      makeEmail('today-3', Date.now() - 3 * HOUR),
    ]
    await wrapper.vm.$nextTick()
    await wrapper.findAll('.ni-row')[0].trigger('click')

    pressD()
    pressD({ repeat: true })
    pressD({ repeat: true })

    expect(store.archiveEmail).toHaveBeenCalledTimes(1)
    expect(store.openEmailId).toBe('today-2')
  })

  it("ignores 'd' with a modifier key held (browser shortcuts like Cmd+D)", () => {
    pressD({ metaKey: true })
    pressD({ ctrlKey: true })
    pressD({ altKey: true })

    expect(store.archiveEmail).not.toHaveBeenCalled()
  })
})

describe('TraditionalInboxView search results', () => {
  let store

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    // Relevance order (from the API) deliberately differs from date order:
    // the most relevant result is the oldest, the least relevant is newest.
    store.traditionalEmails = [
      makeEmail('rel-1', Date.now() - 10 * DAY),
      makeEmail('rel-2', Date.now() - HOUR),
    ]
    store.activeSearchQuery = 'invoice'
  })

  it('preserves the server relevance order instead of bucketing by date', () => {
    const wrapper = mountView()

    // A single flat group, not the Today/Yesterday/Earlier date buckets.
    const headers = wrapper.findAll('.ni-group-header')
    expect(headers).toHaveLength(1)
    expect(headers[0].text()).not.toContain('Today')
    expect(headers[0].text()).not.toContain('Earlier')

    const subjects = wrapper.findAll('.ni-row .ni-subject').map((s) => s.text())
    expect(subjects[0]).toContain('Subject rel-1')
    expect(subjects[1]).toContain('Subject rel-2')
  })
})

// A page that lists mail itself (the /search results) mounts the view for its
// reading panel alone: the inbox is neither shown nor stepped through.
describe('TraditionalInboxView as a reader without its list', () => {
  let store
  let wrapper

  function press(key) {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  }

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    store.traditionalEmails = [
      makeEmail('inbox-1', Date.now() - HOUR),
      makeEmail('inbox-2', Date.now() - 2 * HOUR),
    ]
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
  })

  afterEach(() => {
    wrapper.unmount()
    vi.restoreAllMocks()
  })

  it('shows only the reading panel and loads no list of its own', async () => {
    store.traditionalEmails = []
    const load = vi.spyOn(store, 'loadEmails').mockResolvedValue()
    wrapper = mountView({ props: { readerOnly: true } })

    expect(load).not.toHaveBeenCalled()
    expect(wrapper.find('#traditionalInboxView').exists()).toBe(false)
    expect(wrapper.find('.ni-tabs-row').exists()).toBe(false)
    expect(wrapper.find('.ni-list').exists()).toBe(false)
    expect(wrapper.find('.ni-inbox-zero').exists()).toBe(false)
    expect(wrapper.find('.ni-reader').exists()).toBe(false)

    store.openReader(makeEmail('found-1', Date.now() - 30 * DAY), { linked: true })
    await nextTick()
    expect(wrapper.get('.ni-reader').text()).toContain('Subject found-1')
    expect(wrapper.find('.ni-row').exists()).toBe(false)
  })

  it('closes after Done rather than moving on to inbox mail', async () => {
    wrapper = mountView({ props: { readerOnly: true } })
    store.openReader(store.traditionalEmails[0], { linked: true })
    await nextTick()

    press('d')

    expect(store.traditionalEmails.map((email) => email.id)).toEqual(['inbox-2'])
    expect(store.openEmailId).toBe(null)
  })

  it('leaves the arrow and Enter keys to the page while nothing is open', () => {
    // Views left mounted by earlier tests still listen on the document, so
    // this one's own listener is called instead of dispatching the keys.
    const listen = vi.spyOn(document, 'addEventListener')
    wrapper = mountView({ props: { readerOnly: true } })
    const onKeydown = listen.mock.calls.find(([type]) => type === 'keydown')[1]

    for (const key of ['ArrowDown', 'Enter']) {
      const event = new KeyboardEvent('keydown', { key, cancelable: true })
      onKeydown(event)
      expect(event.defaultPrevented).toBe(false)
    }
    expect(store.openEmailId).toBe(null)
  })

  it('does not step through inbox mail with the arrow keys, and Escape closes it', async () => {
    wrapper = mountView({ props: { readerOnly: true } })
    store.openReader(store.traditionalEmails[0], { linked: true })
    await nextTick()

    press('ArrowDown')
    expect(store.openEmailId).toBe('inbox-1')

    press('Escape')
    expect(store.openEmailId).toBe(null)
  })

  it('keeps reading an email that moves to another inbox tab', async () => {
    const [first] = store.traditionalEmails
    store.inboxTab = 'other'
    wrapper = mountView({ props: { readerOnly: true } })
    store.openReader(first)
    await nextTick()

    // Reclassified while open, it leaves the Other tab for Important: with
    // the list on show the reader would close along with its row.
    first.isPriority = true
    await nextTick()

    expect(store.openEmailId).toBe('inbox-1')
    expect(wrapper.find('.ni-reader').exists()).toBe(true)
  })
})

// The AI Inbox's triage rows link to /inbox?open=<id>, so the view has to open
// that specific email rather than just landing on the list.
describe('opening an email from the route', () => {
  // This file shares one pinia across its tests, so the reader state has to be
  // cleared rather than assumed empty.
  function resetReader() {
    const store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    store.openEmailId = null
    store.traditionalEmails = []
    return store
  }

  it('opens the email named by ?open', async () => {
    const store = resetReader()
    store.traditionalEmails = [
      { id: 'm1', subject: 'First', sender: 'A', unread: true },
      { id: 'm2', subject: 'Second', sender: 'B', unread: true },
    ]
    await router.replace({ path: '/inbox', query: { open: 'm2' } })

    mountView()
    await nextTick()

    expect(store.openEmailId).toBe('m2')
  })

  // A tab in the window dock routes here too. Its email may have been opened
  // from this very route and closed since, so the dock says when it asks.
  it('opens the same email again when the window dock asks for it', async () => {
    const store = resetReader()
    store.traditionalEmails = [{ id: 'm2', subject: 'Second', sender: 'B', unread: true }]
    await router.replace({ path: '/inbox', query: { open: 'm2' } })
    mountView()
    await nextTick()
    store.closeReader()
    await nextTick()
    expect(store.openEmailId).toBeNull()

    appBus.emailOpenRequests += 1
    await nextTick()

    expect(store.openEmailId).toBe('m2')
  })

  it('minimises the open email to a tab in the window dock', async () => {
    const store = resetReader()
    store.dockTabs = []
    store.traditionalEmails = [{ id: 'm2', subject: 'Second', sender: 'B', unread: true }]
    await router.replace({ path: '/inbox' })
    const wrapper = mountView()
    store.openReader(store.traditionalEmails[0])
    await nextTick()

    await wrapper.get('[aria-label="Minimise to a tab"]').trigger('click')

    expect(store.openEmailId).toBeNull()
    expect(store.dockTabs).toEqual([
      {
        key: 'email:m2',
        kind: 'email',
        item: expect.objectContaining({ id: 'm2', title: 'Second' }),
      },
    ])
    // Minimising it again adds nothing.
    store.openReader(store.traditionalEmails[0])
    await nextTick()
    await wrapper.get('[aria-label="Minimise to a tab"]').trigger('click')
    expect(store.dockTabs).toHaveLength(1)
    store.dockTabs = []
  })

  it('leaves the reader closed when no ?open is given', async () => {
    const store = resetReader()
    store.traditionalEmails = [{ id: 'm1', subject: 'First', sender: 'A', unread: true }]
    await router.replace({ path: '/inbox' })

    mountView()
    await nextTick()

    expect(store.openEmailId).toBeNull()
  })

  // The list is usually still in flight when the route lands, so the view must
  // wait for the email to arrive rather than give up on the first miss.
  it('opens the email once the list finishes loading', async () => {
    const store = resetReader()
    await router.replace({ path: '/inbox', query: { open: 'm2' } })

    mountView()
    await nextTick()
    expect(store.openEmailId).toBeNull()

    store.traditionalEmails = [{ id: 'm2', subject: 'Second', sender: 'B', unread: true }]
    await nextTick()

    expect(store.openEmailId).toBe('m2')
  })

  it('marks the opened email read', async () => {
    const store = resetReader()
    store.traditionalEmails = [{ id: 'm2', subject: 'Second', sender: 'B', unread: true }]
    await router.replace({ path: '/inbox', query: { open: 'm2' } })

    mountView()
    await nextTick()

    expect(store.traditionalEmails[0].unread).toBe(false)
  })
})

describe('TraditionalInboxView inbox tabs', () => {
  let store

  function tabTexts(wrapper) {
    return wrapper.findAll('.ni-tab').map((tab) => {
      const count = tab.find('.ni-tab-count')
      return [tab.find('.ni-tab-name').text(), count.exists() ? count.text() : '']
        .filter(Boolean)
        .join(' ')
    })
  }

  function clickTab(wrapper, name) {
    return wrapper
      .findAll('.ni-tab')
      .find((tab) => tab.find('.ni-tab-name').text() === name)
      .trigger('click')
  }

  function rowSubjects(wrapper) {
    return wrapper.findAll('.ni-row').map((row) => row.find('.ni-subject-text').text())
  }

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    store.categories = [
      { id: 'c-team', name: 'Team', color: '#2383e2' },
      { id: 'c-docs', name: 'Docs', color: '#8e4ec6' },
      { id: 'c-finance', name: 'Finance', color: '#2f9e44' },
    ]
    const team = makeEmail('team-1', Date.now() - HOUR)
    team.category = store.categories[0]
    const both = makeEmail('both-1', Date.now() - 2 * HOUR)
    both.category = store.categories[1]
    const plain = makeEmail('plain-1', Date.now() - 3 * HOUR)
    const system = makeEmail('system-1', Date.now() - 4 * HOUR)
    system.labels = [{ name: 'AI Generated', color: '#7c3aed' }]
    // Rated high by the ingest classifier and also carrying the Team category.
    const urgent = makeEmail('urgent-1', Date.now() - 5 * HOUR)
    urgent.category = store.categories[0]
    urgent.isPriority = true
    store.traditionalEmails = [team, both, plain, system, urgent]
  })

  it('lists only populated tabs, with Important first and Other last', () => {
    const wrapper = mountView()

    expect(tabTexts(wrapper)).toEqual(['Important 1', 'Docs 1', 'Team 1', 'Other 2'])
    expect(wrapper.find('.ni-tabs').exists()).toBe(true)
    expect(wrapper.find('.ni-header').exists()).toBe(false)
    const important = wrapper.find('.ni-tab')
    expect(important.classes()).toContain('active')
    expect(important.attributes('aria-selected')).toBe('true')
    expect(rowSubjects(wrapper)).toEqual(['Subject urgent-1'])
  })

  it('keeps only Important, even empty, and restores the selected category on resume', async () => {
    store.userId = 'pause-tabs'
    store.isInboxLoaded = true
    const wrapper = mountView()
    await clickTab(wrapper, 'Team')
    await wrapper.get('[aria-label="Pause inbox"]').trigger('click')
    expect(tabTexts(wrapper)).toEqual(['Important 1'])
    expect(rowSubjects(wrapper)).toEqual(['Subject urgent-1'])
    await clickTab(wrapper, 'Important')

    store.traditionalEmails.find((email) => email.id === 'urgent-1').isPriority = false
    await nextTick()
    expect(tabTexts(wrapper)).toEqual(['Important 0'])
    expect(rowSubjects(wrapper)).toEqual([])
    expect(wrapper.get('.ni-inbox-zero').text()).toBe('No important emails in your inbox.')

    await wrapper.get('[aria-label="Resume inbox"]').trigger('click')
    expect(tabTexts(wrapper)).toEqual(['Docs 1', 'Team 2', 'Other 2'])
    expect(wrapper.get('.ni-tab.active .ni-tab-name').text()).toBe('Team')
  })

  it('shows high-rated mail under Important alone, never under its category', async () => {
    const wrapper = mountView()

    expect(tabTexts(wrapper)).toEqual(['Important 1', 'Docs 1', 'Team 1', 'Other 2'])
    expect(rowSubjects(wrapper)).toEqual(['Subject urgent-1'])

    await clickTab(wrapper, 'Team')
    expect(rowSubjects(wrapper)).toEqual(['Subject team-1'])
  })

  it('bolds category names while they contain unread email', async () => {
    const wrapper = mountView()
    const tab = (name) =>
      wrapper.findAll('.ni-tab').find((item) => item.find('.ni-tab-name').text() === name)

    expect(tab('Team').classes()).toContain('unread')

    store.traditionalEmails.find((email) => email.id === 'team-1').unread = false
    await nextTick()

    expect(tab('Team').classes()).not.toContain('unread')
  })

  it.each(['Important', ' important '])(
    'combines the %s category with priority mail without duplicate tabs or counts',
    async (name) => {
      const category = { id: 'c-important', name, color: '#2383e2' }
      store.categories.push(category)
      store.traditionalEmails[0].category = category
      store.traditionalEmails[1].category = category
      store.inboxTab = 'category:c-important'
      const wrapper = mountView()

      expect(tabTexts(wrapper)).toEqual(['Important 3', 'Other 2'])
      expect(wrapper.find('.ni-tab.active .ni-tab-name').text()).toBe('Important')
      expect(rowSubjects(wrapper)).toEqual(['Subject team-1', 'Subject both-1', 'Subject urgent-1'])

      await clickTab(wrapper, 'Other')
      expect(rowSubjects(wrapper)).toEqual(['Subject plain-1', 'Subject system-1'])
      await clickTab(wrapper, 'Important')
      expect(rowSubjects(wrapper)).toEqual(['Subject team-1', 'Subject both-1', 'Subject urgent-1'])
    },
  )

  it('a category tab narrows the list to emails assigned to that category', async () => {
    const wrapper = mountView()

    await clickTab(wrapper, 'Team')

    expect(rowSubjects(wrapper)).toEqual(['Subject team-1'])
    const team = wrapper.findAll('.ni-tab').find((tab) => tab.text().includes('Team'))
    expect(team.attributes('aria-selected')).toBe('true')
    expect(wrapper.find('.ni-tab').attributes('aria-selected')).toBe('false')
    expect(store.inboxTab).toBe('category:c-team')
  })

  function pressArrow(key, target = document, init = {}) {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
    )
    return nextTick()
  }

  it('Right and Left arrows move to the neighbouring tab and wrap round at the ends', async () => {
    const wrapper = mountView()
    const activeName = () => wrapper.find('.ni-tab.active .ni-tab-name').text()

    await pressArrow('ArrowRight')
    expect(activeName()).toBe('Docs')
    expect(store.inboxTab).toBe('category:c-docs')
    expect(rowSubjects(wrapper)).toEqual(['Subject both-1'])

    await pressArrow('ArrowLeft')
    expect(activeName()).toBe('Important')

    await pressArrow('ArrowLeft')
    expect(activeName()).toBe('Other')

    await pressArrow('ArrowRight')
    expect(activeName()).toBe('Important')
    wrapper.unmount()
  })

  it('leaves the arrows alone while typing or with a modifier held', async () => {
    const wrapper = mountView()
    const activeName = () => wrapper.find('.ni-tab.active .ni-tab-name').text()

    const input = document.createElement('input')
    document.body.appendChild(input)
    await pressArrow('ArrowRight', input)
    input.remove()
    expect(activeName()).toBe('Important')

    await pressArrow('ArrowRight', document, { altKey: true })
    expect(activeName()).toBe('Important')
    wrapper.unmount()
  })

  it.each([
    ['the reader', () => store.openReader(store.traditionalEmails[4])],
    ['the composer', () => (store.isComposerActive = true)],
    ['the command palette', () => (store.isCommandPaletteOpen = true)],
    ['the chat drawer', () => (store.isChatDrawerActive = true)],
    ['the contact drawer', () => (useContactInsightsStore().isOpen = true)],
  ])('leaves the arrows alone while %s is on screen', async (_name, show) => {
    const wrapper = mountView()
    show()
    await nextTick()

    await pressArrow('ArrowRight')

    expect(wrapper.find('.ni-tab.active .ni-tab-name').text()).toBe('Important')
    wrapper.unmount()
  })

  it('leaves the arrows alone while emails are multi-selected', async () => {
    const wrapper = mountView()
    await wrapper.find('.ni-row .ni-checkbox').trigger('click')
    expect(wrapper.find('.ni-bulk-bar').exists()).toBe(true)

    await pressArrow('ArrowRight')

    expect(wrapper.find('.ni-tab.active .ni-tab-name').text()).toBe('Important')
    wrapper.unmount()
  })

  it('hides a selected category when its last email leaves and selects the first populated tab', async () => {
    const wrapper = mountView()
    await clickTab(wrapper, 'Team')
    store.traditionalEmails = store.traditionalEmails.filter(
      (email) => email.category?.id !== 'c-team',
    )
    await nextTick()
    expect(tabTexts(wrapper)).toEqual(['Docs 1', 'Other 2'])
    expect(wrapper.get('.ni-tab.active .ni-tab-name').text()).toBe('Docs')
    expect(rowSubjects(wrapper)).toEqual(['Subject both-1'])
    wrapper.unmount()
  })

  it('shows categories as mail arrives and hides categories containing only starred mail', async () => {
    store.isInboxLoaded = true
    store.traditionalEmails = []
    const wrapper = mountView()
    expect(tabTexts(wrapper)).toEqual([])

    const email = { ...makeEmail('finance-1', Date.now() - HOUR), category: store.categories[2] }
    store.traditionalEmails.push(email)
    await nextTick()
    expect(tabTexts(wrapper)).toEqual(['Finance 1'])
    expect(rowSubjects(wrapper)).toEqual(['Subject finance-1'])

    store.traditionalEmails[0].starred = true
    await nextTick()
    expect(tabTexts(wrapper)).toEqual([])
    expect(wrapper.find('.ni-inbox-zero').exists()).toBe(true)
    wrapper.unmount()
  })

  it('Other collects mail that is neither important nor categorised', async () => {
    const wrapper = mountView()

    await clickTab(wrapper, 'Other')

    expect(rowSubjects(wrapper)).toEqual(['Subject plain-1', 'Subject system-1'])
  })

  it('hides empty Important and Other tabs and falls back from a saved empty tab', () => {
    store.inboxTab = 'priority'
    store.traditionalEmails = store.traditionalEmails.filter((email) => email.id === 'team-1')
    const wrapper = mountView()

    expect(tabTexts(wrapper)).toEqual(['Team 1'])
    expect(wrapper.get('.ni-tab').attributes('aria-selected')).toBe('true')
    expect(rowSubjects(wrapper)).toEqual(['Subject team-1'])
  })

  it('puts scheduled emails that are due, and follow-ups, under Important alone', async () => {
    const due = makeEmail('due-1', Date.now() - 3 * DAY)
    due.scheduledFor = new Date(Date.now() - 60 * 1000).toISOString()
    due.category = store.categories[0]
    const followUp = makeEmail('follow-1', Date.now() - 2 * DAY)
    followUp.followUpAt = new Date(Date.now() + DAY).toISOString()
    const later = makeEmail('later-1', Date.now() - DAY)
    later.scheduledFor = new Date(Date.now() + DAY).toISOString()
    store.traditionalEmails.push(due, followUp, later)
    const wrapper = mountView()

    expect(tabTexts(wrapper)).toEqual(['Important 3', 'Docs 1', 'Team 1', 'Other 3'])
    expect(rowSubjects(wrapper)).toEqual(['Subject due-1', 'Subject follow-1', 'Subject urgent-1'])
    expect(wrapper.find('.ni-group-header').text()).toContain('Due Today')

    // The due email carries the Team category, yet Team shows neither it nor a
    // Due Today group.
    await clickTab(wrapper, 'Team')
    expect(rowSubjects(wrapper)).toEqual(['Subject team-1'])
    expect(wrapper.findAll('.ni-group-header').map((h) => h.text())).not.toContainEqual(
      expect.stringContaining('Due Today'),
    )
  })

  it('hides tabs in filtered views and shows no tabs with an empty inbox', async () => {
    store.isInboxLoaded = true
    await router.replace({ path: '/inbox', query: { filter: 'starred' } })
    let wrapper = mountView()
    expect(wrapper.find('.ni-tabs').exists()).toBe(false)
    wrapper.unmount()

    await router.replace({ path: '/inbox' })
    store.traditionalEmails = []
    wrapper = mountView()
    expect(tabTexts(wrapper)).toEqual([])
    expect(wrapper.find('.ni-inbox-zero').exists()).toBe(true)
  })

  it('moves to a tab holding a linked email that sits outside the saved tab', async () => {
    store.inboxTab = 'category:c-docs'
    await router.replace({ path: '/inbox', query: { open: 'plain-1' } })
    const wrapper = mountView()
    await nextTick()

    expect(store.inboxTab).toBe('other')
    expect(store.openEmailId).toBe('plain-1')
    expect(wrapper.find('.ni-reader').exists()).toBe(true)
    expect(rowSubjects(wrapper)).toEqual(['Subject plain-1', 'Subject system-1'])
  })

  it('keeps the selected category active when its name changes', async () => {
    store.inboxTab = 'category:c-team'
    const wrapper = mountView()

    store.categories[0].name = 'People'
    await nextTick()

    expect(store.inboxTab).toBe('category:c-team')
    expect(wrapper.find('.ni-tab.active').text()).toContain('People')
    expect(rowSubjects(wrapper)).toEqual(['Subject team-1'])
  })

  it('falls back to the first tab once the selected category is deleted', async () => {
    store.inboxTab = 'category:c-team'
    const wrapper = mountView()
    expect(rowSubjects(wrapper)).toEqual(['Subject team-1'])

    store.categories = store.categories.filter((category) => category.id !== 'c-team')
    await nextTick()

    expect(rowSubjects(wrapper)).toEqual(['Subject urgent-1'])
    expect(wrapper.find('.ni-tab').text()).toContain('Important')
    expect(wrapper.find('.ni-tab').classes()).toContain('active')
  })
})

describe('reader recipient tooltip', () => {
  it.each([false, true])('shows full To addresses for isSent=%s', async (isSent) => {
    setActivePinia(createPinia())
    const store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    const email = {
      ...makeEmail('recipient-tooltip', Date.now() - HOUR),
      isSent,
      recipients: {
        to: [
          { name: 'Billing', address: 'billing@example.com' },
          { name: 'Accounts', address: 'accounts@example.com' },
        ],
        cc: [{ name: 'Other', address: 'other@example.com' }],
      },
    }
    store.traditionalEmails = [email]
    store.messageBodies.set(email.id, { thread: [], attachments: [] })
    const wrapper = mountView()
    try {
      store.openReader(email)
      await flushPromises()
      expect(wrapper.get('.ni-email-to').attributes('title')).toBe(
        'billing@example.com, accounts@example.com',
      )
    } finally {
      wrapper.unmount()
    }
  })
})

describe('TraditionalInboxView keyboard highlight', () => {
  let store

  function press(key, target = document, init = {}) {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
    )
    return nextTick()
  }

  function highlighted(wrapper) {
    return wrapper.findAll('.ni-row.highlighted').map((row) => row.find('.ni-subject-text').text())
  }

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    // Seconds apart, so all three stay in the same (open) day group.
    store.traditionalEmails = [
      makeEmail('one', Date.now() - 1000),
      makeEmail('two', Date.now() - 2000),
      makeEmail('three', Date.now() - 3000),
    ]
  })

  it('Down and Up move the highlight through the list without opening anything', async () => {
    const wrapper = mountView()
    expect(highlighted(wrapper)).toEqual([])

    await press('ArrowDown')
    expect(highlighted(wrapper)).toEqual(['Subject one'])

    await press('ArrowDown')
    expect(highlighted(wrapper)).toEqual(['Subject two'])

    await press('ArrowUp')
    await press('ArrowUp')
    expect(highlighted(wrapper)).toEqual(['Subject one'])

    for (let i = 0; i < 5; i++) await press('ArrowDown')
    expect(highlighted(wrapper)).toEqual(['Subject three'])

    expect(store.openEmailId).toBe(null)
    expect(store.traditionalEmails.every((email) => email.unread)).toBe(true)
    wrapper.unmount()
  })

  it('Up with nothing highlighted starts from the last email', async () => {
    const wrapper = mountView()

    await press('ArrowUp')

    expect(highlighted(wrapper)).toEqual(['Subject three'])
    wrapper.unmount()
  })

  it('Enter opens the highlighted email, and nothing when none is highlighted', async () => {
    const wrapper = mountView()

    await press('Enter')
    expect(store.openEmailId).toBe(null)

    await press('ArrowDown')
    await press('ArrowDown')
    await press('Enter')

    expect(store.openEmailId).toBe('two')
    wrapper.unmount()
  })

  it('Space ticks and unticks the highlighted email without opening it', async () => {
    const wrapper = mountView()
    const checked = () =>
      wrapper.findAll('.ni-row.checked').map((row) => row.find('.ni-subject-text').text())

    await press(' ')
    expect(checked()).toEqual([])

    await press('ArrowDown')
    await press('ArrowDown')
    await press(' ')
    expect(checked()).toEqual(['Subject two'])

    await press('ArrowDown')
    await press(' ')
    expect(checked()).toEqual(['Subject two', 'Subject three'])

    await press(' ')
    expect(checked()).toEqual(['Subject two'])
    expect(store.openEmailId).toBe(null)
    wrapper.unmount()
  })

  it('leaves Enter to a focused control that acts on it itself', async () => {
    const wrapper = mountView({ attachTo: document.body })
    await press('ArrowDown')

    await press('Enter', wrapper.find('.ni-tab').element)

    expect(store.openEmailId).toBe(null)
    wrapper.unmount()
  })

  it('leaves the keys alone while typing', async () => {
    const wrapper = mountView()
    await press('ArrowDown')

    const input = document.createElement('input')
    document.body.appendChild(input)
    await press('ArrowDown', input)
    input.remove()
    expect(highlighted(wrapper)).toEqual(['Subject one'])

    store.openReader(store.traditionalEmails[2])
    await nextTick()
    await press('Enter')

    // The highlight followed the opened email; Enter did nothing under the reader.
    expect(highlighted(wrapper)).toEqual(['Subject three'])
    expect(store.openEmailId).toBe('three')
    wrapper.unmount()
  })

  it('Down and Up open the next or previous email while one is open', async () => {
    const wrapper = mountView()
    store.openReader(store.traditionalEmails[0])
    await nextTick()

    const event = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      bubbles: true,
      cancelable: true,
    })
    document.dispatchEvent(event)
    await nextTick()
    expect(event.defaultPrevented).toBe(true)
    expect(store.openEmailId).toBe('two')
    expect(highlighted(wrapper)).toEqual(['Subject two'])

    await press('ArrowDown')
    expect(store.openEmailId).toBe('three')
    // The last email stays open at the end of the list.
    await press('ArrowDown')
    expect(store.openEmailId).toBe('three')

    await press('ArrowUp')
    await press('ArrowUp')
    expect(store.openEmailId).toBe('one')
    await press('ArrowUp')
    expect(store.openEmailId).toBe('one')
    expect(store.traditionalEmails.map((email) => email.unread)).toEqual([false, false, false])

    // Closing the reader leaves the highlight on the email last read.
    await press('Escape')
    expect(store.openEmailId).toBe(null)
    expect(highlighted(wrapper)).toEqual(['Subject one'])
    wrapper.unmount()
  })

  it('keeps the open email while the command palette or a text field has the keys', async () => {
    const wrapper = mountView()
    store.openReader(store.traditionalEmails[0])
    await nextTick()

    store.isCommandPaletteOpen = true
    await press('ArrowDown')
    expect(store.openEmailId).toBe('one')
    store.isCommandPaletteOpen = false

    const textarea = document.createElement('textarea')
    document.body.appendChild(textarea)
    await press('ArrowDown', textarea)
    textarea.remove()
    expect(store.openEmailId).toBe('one')

    await press('ArrowDown', document, { shiftKey: true })
    expect(store.openEmailId).toBe('one')
    wrapper.unmount()
  })

  it('Down gives the highlighted row focus, so Enter opens it after a tab was clicked', async () => {
    const wrapper = mountView({ attachTo: document.body })
    const tab = wrapper.find('.ni-tab').element
    tab.focus()
    expect(document.activeElement).toBe(tab)

    await press('ArrowDown', tab)
    await nextTick()
    expect(highlighted(wrapper)).toEqual(['Subject one'])
    expect(document.activeElement).toBe(wrapper.find('.ni-row.highlighted').element)

    await press('Enter', document.activeElement)
    expect(store.openEmailId).toBe('one')
    wrapper.unmount()
  })

  it('Space on the focused row ticks it rather than opening it', async () => {
    const wrapper = mountView({ attachTo: document.body })
    await press('ArrowDown')
    await nextTick()
    const row = wrapper.find('.ni-row.highlighted').element
    expect(document.activeElement).toBe(row)

    await press(' ', row)
    expect(
      wrapper.findAll('.ni-row.checked').map((r) => r.find('.ni-subject-text').text()),
    ).toEqual(['Subject one'])
    expect(store.openEmailId).toBe(null)
    wrapper.unmount()
  })

  it('a row gaining focus becomes the highlighted one, so the keys continue from it', async () => {
    const wrapper = mountView({ attachTo: document.body })
    wrapper.findAll('.ni-row')[2].element.focus()
    await nextTick()
    expect(highlighted(wrapper)).toEqual(['Subject three'])

    await press('ArrowUp', document.activeElement)
    await nextTick()
    expect(highlighted(wrapper)).toEqual(['Subject two'])
    expect(document.activeElement).toBe(wrapper.find('.ni-row.highlighted').element)
    wrapper.unmount()
  })

  it('opening an email moves the highlight to it, and Escape returns focus to it', async () => {
    const wrapper = mountView({ attachTo: document.body })
    await wrapper.findAll('.ni-row')[1].trigger('click')
    expect(store.openEmailId).toBe('two')
    expect(highlighted(wrapper)).toEqual(['Subject two'])

    await press('Escape')
    await nextTick()
    expect(store.openEmailId).toBe(null)
    expect(document.activeElement).toBe(wrapper.find('.ni-row.highlighted').element)

    await press('ArrowDown', document.activeElement)
    await nextTick()
    expect(highlighted(wrapper)).toEqual(['Subject three'])
    expect(document.activeElement).toBe(wrapper.find('.ni-row.highlighted').element)
    wrapper.unmount()
  })
})

// Exercise the list/reader paths enforced by the per-file coverage gate,
// including failed mutations and menus that keyboard users can reach.
describe('TraditionalInboxView list and reader action coverage', () => {
  let store
  let wrapper
  const label = { id: 'home', name: 'Home', color: '#123456' }
  const category = { id: 'work', name: 'Work', color: '#654321' }

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    toastStore = useToastStore()
    store.traditionalEmails = [
      makeEmail('one', Date.now() - HOUR),
      makeEmail('two', Date.now() - HOUR),
    ]
    vi.spyOn(store, 'loadDrafts').mockResolvedValue()
    vi.spyOn(store, 'fetchMessageBody').mockResolvedValue({
      text: 'Body',
      attachments: [],
      thread: [],
    })
    vi.spyOn(toastStore, 'notify').mockImplementation(() => {})
  })
  afterEach(() => {
    wrapper?.unmount()
    vi.restoreAllMocks()
  })

  const button = (scope, text) => scope.findAll('button').find((item) => item.text().includes(text))
  async function select(count = 2) {
    wrapper = mountView()
    for (const row of wrapper.findAll('.ni-checkbox').slice(0, count)) await row.trigger('click')
  }
  async function reader() {
    wrapper = mountView()
    await wrapper.get('.ni-row').trigger('click')
    await flushPromises()
  }
  async function reply() {
    await reader()
    await wrapper.get('.ni-email-card [title="Reply"]').trigger('click')
  }
  async function key(key, options = {}) {
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }),
    )
    await nextTick()
  }

  it('toggles row read state without opening the reader', async () => {
    const unread = vi.spyOn(store, 'setUnread')
    wrapper = mountView()
    await wrapper.get('.ni-row [title="Mark as read"]').trigger('click')
    await wrapper.get('.ni-row [title="Mark as unread"]').trigger('click')
    expect(unread.mock.calls.map(([, value]) => value)).toEqual([false, true])
    expect(store.openEmailId).toBe(null)
  })

  it.each(['button', 'shortcut'])(
    'marks only unread selected mail read with %s',
    async (action) => {
      store.traditionalEmails[1].unread = false
      const unread = vi.spyOn(store, 'sendMessagesPatchSerialized').mockResolvedValue({
        updated: 1,
        ids: ['one'],
      })
      await select()
      if (action === 'button')
        await button(wrapper.get('.ni-bulk-bar'), 'Mark Read').trigger('click')
      else await key('I', { shiftKey: true })
      expect(unread).toHaveBeenCalledExactlyOnceWith(['one'], { is_unread: false })
      expect(toastStore.notify).toHaveBeenCalledWith('Marked as read.')
      expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
    },
  )

  it('updates selected stars in one batch and rolls back a rejected batch', async () => {
    const update = vi.spyOn(store, 'sendMessagesPatchSerialized').mockResolvedValue({
      updated: 2,
      ids: ['one', 'two'],
    })
    await select()
    await wrapper.get('.ni-bulk-bar [title="Star"]').trigger('click')
    expect(update).toHaveBeenCalledExactlyOnceWith(['one', 'two'], { is_starred: true })
    expect(store.traditionalEmails.map((email) => email.starred)).toEqual([true, true])
  })

  it('rolls selected stars back when the batch request fails', async () => {
    vi.spyOn(store, 'sendMessagesPatchSerialized').mockRejectedValue(
      new Error('offline queue failed'),
    )
    await select()
    await wrapper.get('.ni-bulk-bar [title="Star"]').trigger('click')
    await flushPromises()
    expect(store.traditionalEmails.map((email) => email.starred)).toEqual([false, false])
    expect(toastStore.notify).toHaveBeenCalledWith('Failed to update starred state.', 'error')
  })

  it('adds bulk-starred emails to the loaded starred list', async () => {
    store.isStarredLoaded = true
    store.starredEmails = []
    vi.spyOn(store, 'sendMessagesPatchSerialized').mockResolvedValue({
      updated: 2,
      ids: ['one', 'two'],
    })
    await select()
    await wrapper.get('.ni-bulk-bar [title="Star"]').trigger('click')
    expect(store.starredEmails.map((email) => email.id).sort()).toEqual(['one', 'two'])
  })

  it('removes bulk-unstared emails from the loaded starred list', async () => {
    store.isStarredLoaded = true
    store.traditionalEmails.forEach((email) => {
      email.starred = true
    })
    store.starredEmails = [...store.traditionalEmails]
    await router.replace({ path: '/inbox', query: { filter: 'starred' } })
    await select()
    await wrapper.get('.ni-bulk-bar [title="Star"]').trigger('click')
    expect(store.starredEmails).toEqual([])
  })

  it('restores selected unread state when the batch read request fails', async () => {
    store.traditionalEmails[1].unread = true
    vi.spyOn(store, 'sendMessagesPatchSerialized').mockRejectedValue(new Error('request failed'))
    await select()
    await button(wrapper.get('.ni-bulk-bar'), 'Mark Read').trigger('click')
    await flushPromises()
    expect(store.traditionalEmails.map((email) => email.unread)).toEqual([true, true])
    expect(toastStore.notify).toHaveBeenCalledWith('Failed to mark messages as read.', 'error')
  })

  it('skips the batch request when no selected emails are unread', async () => {
    store.traditionalEmails.forEach((email) => {
      email.unread = false
    })
    const update = vi.spyOn(store, 'sendMessagesPatchSerialized')
    await select()
    await button(wrapper.get('.ni-bulk-bar'), 'Mark Read').trigger('click')
    expect(update).not.toHaveBeenCalled()
    expect(toastStore.notify).toHaveBeenCalledWith('Marked as read.')
  })

  it.each(['button', 'shortcut'])(
    'deletes selected mail with %s and provides a working undo',
    async (action) => {
      const undo = vi.fn().mockResolvedValue()
      vi.spyOn(store, 'deleteEmail').mockImplementation((_email, _notify, actions) =>
        actions.push(undo),
      )
      await select(action === 'button' ? 1 : 2)
      if (action === 'button') await wrapper.get('[title="Delete (#)"]').trigger('click')
      else await key('#')
      expect(store.deleteEmail).toHaveBeenCalledTimes(action === 'button' ? 1 : 2)
      const [message, , toast] = toastStore.notify.mock.calls.at(-1)
      expect(message).toBe(action === 'button' ? '1 email deleted.' : '2 emails deleted.')
      await toast.run()
      expect(undo).toHaveBeenCalledTimes(action === 'button' ? 1 : 2)
      expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
    },
  )

  it('marks a selection done from the keyboard and runs its undo', async () => {
    const undo = vi.fn().mockResolvedValue()
    vi.spyOn(store, 'archiveEmail').mockImplementation((_email, _notify, actions) =>
      actions.push(undo),
    )
    await select(1)
    await key('e')
    expect(toastStore.notify).toHaveBeenCalledWith(
      '1 email marked done.',
      'info',
      expect.any(Object),
    )
    await toastStore.notify.mock.calls.at(-1)[2].run()
    expect(undo).toHaveBeenCalledTimes(1)
  })

  it('adds a bulk label only to messages that do not already have it', async () => {
    store.labels = [label]
    store.traditionalEmails[0].labels = [{ name: 'Home' }]
    const apply = vi
      .spyOn(store, 'sendMessagesPost')
      .mockResolvedValue({ updated: 1, ids: ['two'] })
    await select()
    await button(wrapper.get('.ni-bulk-bar'), 'Category').trigger('click')
    await button(wrapper.get('.ni-bulk-bar'), 'Label').trigger('click')
    expect(wrapper.findAll('.ni-bulk-bar [role="menu"]')).toHaveLength(1)
    await button(wrapper.get('.ni-bulk-bar [role="menu"]'), 'Home').trigger('click')
    expect(apply).toHaveBeenCalledExactlyOnceWith(['two'], 'add_label', { label_id: label.id })
    expect(toastStore.notify).toHaveBeenCalledWith('Label "Home" applied.')
    expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
  })

  it('opens and closes the bulk label menu with its keyboard shortcut', async () => {
    store.labels = [label]
    await select(1)
    await key('l')
    expect(wrapper.get('.ni-bulk-bar [role="menu"]').text()).toContain('Home')
    await key('l')
    expect(wrapper.find('.ni-bulk-bar [role="menu"]').exists()).toBe(false)
  })

  it.each([
    ['Work', 2, 'Category "Work" applied to 2 emails.'],
    ['No category', 1, 'Category cleared from 1 email.'],
    ['Work', 0, null],
  ])(
    'applies bulk category %s and reports %s successful changes',
    async (name, successes, message) => {
      store.categories = [category]
      const update = vi.spyOn(store, 'sendMessagesPatch').mockResolvedValue({
        updated: successes,
        ids: store.traditionalEmails.slice(0, successes).map((email) => email.id),
      })
      await select()
      await button(wrapper.get('.ni-bulk-bar'), 'Label').trigger('click')
      await button(wrapper.get('.ni-bulk-bar'), 'Category').trigger('click')
      expect(wrapper.findAll('.ni-bulk-bar [role="menu"]')).toHaveLength(1)
      await button(wrapper.get('.ni-bulk-bar [role="menu"]'), name).trigger('click')
      await flushPromises()
      expect(update).toHaveBeenCalledExactlyOnceWith(['one', 'two'], {
        category_id: name === 'Work' ? category.id : null,
      })
      expect(toastStore.notify.mock.calls).toEqual(message ? [[message]] : [])
      expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
    },
  )

  it('updates selected categories locally when the batch was queued offline', async () => {
    store.categories = [category]
    vi.spyOn(store, 'sendMessagesPatch').mockResolvedValue({ queued: true })
    await select()
    await button(wrapper.get('.ni-bulk-bar'), 'Label').trigger('click')
    await button(wrapper.get('.ni-bulk-bar'), 'Category').trigger('click')
    await button(wrapper.get('.ni-bulk-bar [role="menu"]'), 'Work').trigger('click')
    await flushPromises()
    expect(store.traditionalEmails.map((email) => email.category)).toEqual([category, category])
    expect(toastStore.notify).toHaveBeenCalledWith('Category "Work" applied to 2 emails.')
  })

  it.each([0, 1, 2])(
    'reports only the %s successful bulk snoozes and provides undo',
    async (successes) => {
      const undo = vi.fn().mockResolvedValue()
      let attempts = 0
      vi.spyOn(store, 'scheduleEmail').mockImplementation(
        async (_email, _date, _label, _notify, actions) => {
          if (attempts++ >= successes) return false
          actions.push(undo)
          return true
        },
      )
      await select()
      await button(wrapper.get('.ni-bulk-bar'), 'Reschedule').trigger('click')
      await button(wrapper.get('.ni-bulk-bar .ni-schedule-menu'), 'Tomorrow').trigger('click')
      await flushPromises()
      expect(store.scheduleEmail).toHaveBeenCalledTimes(2)
      if (successes) {
        await toastStore.notify.mock.calls.at(-1)[2].run()
      }
      const toast = expect.any(Object)
      expect(toastStore.notify.mock.calls).toEqual(
        successes
          ? [
              [
                `${successes} ${successes === 1 ? 'email' : 'emails'} scheduled for Tomorrow.`,
                'info',
                toast,
              ],
            ]
          : [],
      )
      expect(undo).toHaveBeenCalledTimes(successes)
      expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
    },
  )

  it.each([
    ['screening', 'Screening', 'loadMoreFolder'],
    ['blocked', 'Blocked', 'loadMoreFolder'],
    ['sent', 'Sent', 'loadMoreSentEmails'],
    ['spam', 'Spam', 'loadMoreSpamEmails'],
    ['snoozed', 'Snoozed', 'loadMoreSnoozedEmails'],
    ['starred', 'Starred', 'loadMoreStarredEmails'],
    ['label', 'Label', 'loadMoreLabelEmails'],
    [null, 'Emails', 'loadMoreEmails'],
  ])(
    'loads more %s mail and disables pagination while refreshing',
    async (filter, suffix, method) => {
      for (const action of [
        'loadFolder',
        'loadSentEmails',
        'loadSpamEmails',
        'loadSnoozedEmails',
        'loadStarredEmails',
        'loadLabelEmails',
      ])
        vi.spyOn(store, action).mockResolvedValue()
      vi.spyOn(store, method).mockResolvedValue()
      store[`hasMore${suffix}`] = true
      if (filter) await router.replace({ path: '/inbox', query: { filter, label: 'Home' } })
      wrapper = mountView()
      await wrapper.get('.ni-load-more').trigger('click')
      expect(store[method].mock.calls).toEqual(method === 'loadMoreFolder' ? [[filter]] : [[]])
      store[filter ? `is${suffix}Refreshing` : 'isRefreshing'] = true
      await nextTick()
      expect(wrapper.get('.ni-load-more').element.disabled).toBe(true)
      expect(wrapper.get('.ni-load-more').text()).toContain('Loading')
    },
  )

  it('falls back to the inbox for an old Processing link without loading processing mail', async () => {
    vi.spyOn(store, 'loadFolder').mockResolvedValue()
    store.traditionalEmails = [makeEmail('inbox-mail', Date.now() - HOUR)]
    await router.replace({ path: '/inbox', query: { filter: 'processing' } })
    wrapper = mountView()
    expect(store.loadFolder).not.toHaveBeenCalled()
    expect(wrapper.find('.ni-processing-notice').exists()).toBe(false)
    expect(wrapper.find('.ni-header').exists()).toBe(false)
    await wrapper.get('.ni-row').trigger('click')
    expect(store.openEmailId).toBe('inbox-mail')
  })

  it('paginates the Done archive in both directions', async () => {
    vi.spyOn(store, 'loadDonePage').mockResolvedValue()
    vi.spyOn(store, 'nextDonePage').mockResolvedValue()
    vi.spyOn(store, 'prevDonePage').mockResolvedValue()
    store.donePageIndex = 1
    store.doneHasNext = true
    await router.replace({ path: '/inbox', query: { filter: 'done' } })
    wrapper = mountView()
    await button(wrapper, 'Older').trigger('click')
    await button(wrapper, 'Newer').trigger('click')
    expect(store.nextDonePage).toHaveBeenCalledTimes(1)
    expect(store.prevDonePage).toHaveBeenCalledTimes(1)
    store.isDoneRefreshing = true
    await nextTick()
    expect(wrapper.findAll('.ni-pager-btn').every((item) => item.element.disabled)).toBe(true)
  })

  it('uses the label colour in its folder header', async () => {
    store.labels = [label]
    vi.spyOn(store, 'loadLabelEmails').mockResolvedValue()
    await router.replace({ path: '/inbox', query: { filter: 'label', label: 'Home' } })
    wrapper = mountView()
    expect(wrapper.get('.ni-title-icon').attributes('style')).toContain('rgb(18, 52, 86)')
  })

  it('gives the Paper Trail label list its own icon and empty state', async () => {
    const load = vi.spyOn(store, 'loadLabelEmails').mockResolvedValue()
    await router.replace({ path: '/inbox', query: { filter: 'label', label: 'Paper Trail' } })
    wrapper = mountView()
    expect(load).toHaveBeenCalledWith('Paper Trail', { keepsDone: false })
    expect(wrapper.get('.ni-title-icon').text()).toBe('receipt_long')
    expect(wrapper.get('h1').text()).toBe('Paper Trail')
    expect(wrapper.text()).toContain('No receipts or confirmations yet.')

    store.labelEmails = [
      {
        id: 'receipt-1',
        sender: 'Shop',
        address: 'shop@example.com',
        subject: 'Your receipt',
        snippet: 'Thanks for your order',
        sentAt: new Date().toISOString(),
        labels: [{ name: 'Paper Trail', color: '#0f766e', kind: 'system' }],
      },
    ]
    await nextTick()
    expect(wrapper.findAll('.ni-row')).toHaveLength(1)
    expect(wrapper.text()).not.toContain('No receipts or confirmations yet.')
  })

  it("narrows The Feed to today's received newsletters, done or not", async () => {
    const load = vi.spyOn(store, 'loadLabelEmails').mockResolvedValue()
    const feed = { filter: 'label', label: 'Newsletters', received: 'today' }
    await router.replace({ path: '/inbox', query: feed })
    wrapper = mountView()
    expect(load).toHaveBeenCalledWith('Newsletters', { keepsDone: true })
    expect(wrapper.get('.ni-title-icon').text()).toBe('auto_stories')
    expect(wrapper.get('h1').text()).toBe('The Feed')
    // The Feed's own component is a lazy chunk, empty state included.
    await vi.waitFor(() => expect(wrapper.text()).toContain('No newsletters today.'))

    const newsletter = (id, sentAt, extra = {}) => ({
      id,
      sender: 'Daily Bites',
      address: 'newsletter@example.com',
      subject: `Issue ${id}`,
      snippet: 'This week',
      sentAt: new Date(sentAt).toISOString(),
      labels: [{ name: 'Newsletters', color: '#c2410c', kind: 'user' }],
      ...extra,
    })
    const startOfToday = new Date().setHours(0, 0, 0, 0)
    store.labelEmails = [
      newsletter('open', Date.now()),
      newsletter('done', startOfToday, { isArchived: true }),
      newsletter('forwarded', startOfToday, { isSent: true }),
      newsletter('yesterday', startOfToday - 1),
    ]
    store.hasMoreLabel = true
    // The Feed shows posts with their content open, not rows.
    const fetchBody = vi
      .spyOn(store, 'fetchMessageBody')
      .mockImplementation(async (id) => ({ html: null, text: `The whole of ${id}` }))
    await vi.waitFor(() => expect(wrapper.findAll('.feed-post')).toHaveLength(2))
    await flushPromises()
    expect(wrapper.findAll('.feed-post').map((post) => post.get('h2').text())).toEqual([
      'Issue open',
      'Issue done',
    ])
    expect(fetchBody.mock.calls).toEqual([['open'], ['done']])
    expect(wrapper.text()).toContain('The whole of open')
    expect(wrapper.text()).toContain('The whole of done')
    expect(wrapper.find('.ni-row').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('No newsletters today.')

    // A post's title opens it in the reader, and Done leaves the post listed.
    const open = vi.spyOn(store, 'openReader').mockImplementation(() => {})
    await wrapper.get('.feed-post-open').trigger('click')
    expect(open).toHaveBeenCalledWith(store.labelEmails[0])
    const archive = vi.spyOn(store, 'archiveEmail').mockImplementation(() => {})
    await wrapper.get('.feed-post [title="Done"]').trigger('click')
    expect(archive).toHaveBeenCalledWith(store.labelEmails[0])
    // The oldest loaded row is from yesterday, so no later page holds today's.
    expect(wrapper.find('.ni-load-more').exists()).toBe(false)

    store.labelEmails = store.labelEmails.slice(0, 2)
    await nextTick()
    expect(wrapper.get('.ni-load-more').text()).toBe('Load more')

    // The plain label folder keeps its own name and every row.
    await router.replace({ path: '/inbox', query: { filter: 'label', label: 'Newsletters' } })
    await flushPromises()
    expect(load).toHaveBeenLastCalledWith('Newsletters', { keepsDone: false })
    expect(wrapper.get('h1').text()).toBe('Newsletters')
    expect(wrapper.find('.feed-post').exists()).toBe(false)
    expect(wrapper.findAll('.ni-row')).toHaveLength(2)
  })

  it('leaves the arrow keys, Space and Enter alone in The Feed, which has no rows', async () => {
    vi.spyOn(store, 'loadLabelEmails').mockResolvedValue()
    store.labelEmails = [makeEmail('issue', Date.now()), makeEmail('later', Date.now() - 1000)]
    const feed = { filter: 'label', label: 'Newsletters', received: 'today' }
    await router.replace({ path: '/inbox', query: feed })
    wrapper = mountView()
    await vi.waitFor(() => expect(wrapper.findAll('.feed-post')).toHaveLength(2))
    // Reading a post in the reader leaves the list's highlight on its email.
    store.openEmailId = 'issue'
    await nextTick()
    store.openEmailId = null
    await nextTick()

    // In a list these would move the highlight, tick its row and open it.
    await key('ArrowDown')
    await key(' ')
    await key('Enter')
    expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
    expect(store.openEmailId).toBe(null)

    // The label's own list shows the highlight where the reader left it.
    await router.replace({ path: '/inbox', query: { filter: 'label', label: 'Newsletters' } })
    await flushPromises()
    expect(wrapper.findAll('.ni-row.highlighted').map((row) => row.text())).toEqual([
      expect.stringContaining('Subject issue'),
    ])
  })

  it('marks a day read from the keyboard without collapsing it', async () => {
    const unread = vi.spyOn(store, 'setUnread')
    wrapper = mountView()
    await wrapper.get('.ni-group-mark-read').trigger('keydown', { key: 'Enter' })
    expect(unread).toHaveBeenCalledTimes(2)
    expect(wrapper.findAll('.ni-row')).toHaveLength(2)
  })

  it('moves between neighbouring tabs with trackpad swipes and stops at their edges', async () => {
    store.traditionalEmails[0].isPriority = true
    store.inboxTab = 'other'
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    try {
      wrapper = mountView()
      const list = wrapper.get('.ni-list')
      list.element.dispatchEvent(new WheelEvent('wheel', { deltaX: -130, cancelable: true }))
      await nextTick()
      expect(wrapper.get('.ni-tab.active').text()).toContain('Important')
      await vi.advanceTimersByTimeAsync(230)
      list.element.dispatchEvent(new WheelEvent('wheel', { deltaX: 130, cancelable: true }))
      await nextTick()
      expect(wrapper.get('.ni-tab.active').text()).toContain('Other')
      await vi.advanceTimersByTimeAsync(230)
      list.element.dispatchEvent(new WheelEvent('wheel', { deltaX: 130, cancelable: true }))
      await nextTick()
      expect(wrapper.get('.ni-tab.active').text()).toContain('Other')
    } finally {
      vi.useRealTimers()
    }
  })

  it('toggles an applied reader label and clears its category', async () => {
    store.labels = [label]
    store.traditionalEmails[0].labels = [label]
    store.traditionalEmails[0].category = category
    store.categories = [category]
    vi.spyOn(store, 'toggleMessageLabel').mockResolvedValue()
    vi.spyOn(store, 'setMessageCategory').mockResolvedValue()
    await reader()
    await openMoreMenu(wrapper)
    await wrapper.get('[title="Tag"]').trigger('click')
    const applied = wrapper.get('[role="menuitemcheckbox"]')
    expect(applied.attributes('aria-checked')).toBe('true')
    await applied.trigger('click')
    expect(store.toggleMessageLabel).toHaveBeenCalledWith(store.openEmail, label)
    await openMoreMenu(wrapper)
    await wrapper.get('[aria-label="Set category"]').trigger('click')
    await button(wrapper.get('.ni-tag-menu'), 'No category').trigger('click')
    expect(store.setMessageCategory).toHaveBeenCalledWith(store.openEmail, null)
  })

  it.each(['set', 'clear'])(
    'reports a failed %s reminder without losing the reader',
    async (action) => {
      store.traditionalEmails[0].isSent = true
      store.traditionalEmails[0].followUpAt = new Date(Date.now() + DAY).toISOString()
      vi.spyOn(store, 'setMessageFollowUp').mockRejectedValue(new Error('Unavailable'))
      await reader()
      await openMoreMenu(wrapper)
      await button(wrapper.get('.ni-more-menu'), 'Remind me').trigger('click')
      if (action === 'set')
        await button(wrapper.get('.ni-more-wrap .ni-schedule-menu'), 'Tomorrow').trigger('click')
      else
        await button(wrapper.get('.ni-more-wrap .ni-schedule-menu'), 'Clear reminder').trigger(
          'click',
        )
      await flushPromises()
      expect(toastStore.notify).toHaveBeenCalledWith(
        action === 'set'
          ? 'Failed to set reminder. The thread may already have a reply.'
          : 'Failed to clear reminder.',
        'error',
      )
      expect(store.openEmailId).toBe('one')
    },
  )

  it('downloads only available message attachments', async () => {
    const available = {
      id: 'a1',
      filename: 'invoice.pdf',
      content_type: 'application/pdf',
      size_bytes: 2048,
      downloadable: true,
    }
    const unavailable = { id: 'a2', filename: '', downloadable: false }
    store.messageBodies.set('one', {
      text: 'Body',
      attachments: [available, unavailable],
      thread: [],
    })
    vi.spyOn(store, 'downloadAttachment').mockResolvedValue()
    await reader()
    const attachments = wrapper.findAll('.ni-attachment')
    expect(attachments[0].text()).toContain('invoice.pdf')
    expect(attachments[1].text()).toContain('Attachment')
    // The box sits above the conversation, not at the foot of the email's card.
    expect(wrapper.find('.ni-email-card .ni-attachments').exists()).toBe(false)
    const box = wrapper.get('.ni-attachments').element
    const thread = wrapper.get('.ni-conversation').element
    const position = box.compareDocumentPosition(thread)
    expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await attachments[0].trigger('click')
    await attachments[1].trigger('click')
    expect(store.downloadAttachment).toHaveBeenCalledExactlyOnceWith(available)
  })

  it('keeps the reader open for a click inside the Save to Documents picker, which sits outside it', async () => {
    await reader()
    const dialog = document.createElement('dialog')
    dialog.className = 'save-documents-dialog'
    dialog.innerHTML = '<button type="button">Projects</button>'
    document.body.append(dialog)

    dialog.querySelector('button').click()
    await nextTick()

    expect(store.openEmailId).not.toBeNull()
    dialog.remove()
  })

  it('offers Save to Documents beside a stored attachment of the open email only', async () => {
    store.messageBodies.set('one', {
      text: 'Body',
      attachments: [
        { id: 'a1', filename: 'invoice.pdf', size_bytes: 2048, downloadable: true },
        { id: 'a2', filename: 'lost.pdf', downloadable: false },
      ],
      thread: [],
    })
    vi.spyOn(store, 'downloadAttachment').mockResolvedValue()
    await reader()

    const groups = wrapper.findAll('.ni-attachments-top .ni-attachment-group')
    expect(groups).toHaveLength(2)
    const save = groups[0].get('.save-documents-button')
    expect(save.attributes('aria-label')).toBe('Save invoice.pdf to Documents')
    expect(groups[1].find('.save-documents-button').exists()).toBe(false)
    // Saving is its own button: pressing it does not download the file.
    await save.trigger('click')
    expect(store.downloadAttachment).not.toHaveBeenCalled()
  })

  it('removes reply uploads and clears a selected reminder', async () => {
    const uploaded = { id: 'upload-1', filename: 'notes.txt', size_bytes: 12 }
    vi.spyOn(store, 'uploadAttachmentFiles').mockResolvedValue([uploaded])
    vi.spyOn(store, 'discardUploadedAttachment').mockRejectedValue(new Error('Unavailable'))
    await reply()
    const input = wrapper.get('.composer-attach-input')
    const click = vi.spyOn(input.element, 'click').mockImplementation(() => {})
    await wrapper.get('.ni-reply-attach-btn').trigger('click')
    await button(wrapper.get('.ni-reply-footer [role="menu"]'), 'From this device').trigger('click')
    expect(click).toHaveBeenCalledTimes(1)
    await input.trigger('change')
    await flushPromises()
    expect(wrapper.get('.composer-attachment-chip').text()).toContain('12 B')
    await wrapper.get('.composer-attachment-remove').trigger('click')
    await flushPromises()
    expect(wrapper.find('.composer-attachment-chip').exists()).toBe(false)
    expect(store.discardUploadedAttachment).toHaveBeenCalledWith('upload-1')
    await wrapper.get('.ni-follow-up-btn').trigger('click')
    await button(wrapper.get('.ni-reply-footer .ni-schedule-menu'), 'Tomorrow').trigger('click')
    await wrapper.get('.ni-follow-up-btn').trigger('click')
    await button(wrapper.get('.ni-reply-footer .ni-schedule-menu'), 'Clear reminder').trigger(
      'click',
    )
    expect(wrapper.get('.ni-follow-up-btn').text()).toContain('Remind me')
  })

  it.each(['empty', 'failed', 'navigate'])(
    'keeps a reply unchanged after an %s upload',
    async (outcome) => {
      let finish
      vi.spyOn(store, 'uploadAttachmentFiles').mockImplementation(
        () =>
          new Promise((resolve, reject) => {
            finish = outcome === 'failed' ? reject : resolve
          }),
      )
      vi.spyOn(store, 'discardUploads').mockResolvedValue()
      await reply()
      await wrapper.get('.composer-attach-input').trigger('change')
      if (outcome === 'navigate') {
        store.closeReader()
        await nextTick()
      }
      finish(
        outcome === 'failed'
          ? new Error('Unavailable')
          : outcome === 'empty'
            ? []
            : [{ id: 'late' }],
      )
      await flushPromises()
      expect(wrapper.find('.composer-attachment-chip').exists()).toBe(false)
      expect(store.discardUploads.mock.calls).toEqual(
        outcome === 'navigate' ? [[[{ id: 'late' }]]] : [],
      )
    },
  )

  describe('attaching from Cookie to a reply', () => {
    // An email attachment is attached where it is; the file from Documents
    // is copied in by the store's upload, which stands in here.
    const linked = {
      id: 'attachment-9',
      filename: 'Quote.pdf',
      content_type: 'application/pdf',
      size_bytes: 2048,
      source: 'inbound',
    }
    const copied = { id: 'upload-9', filename: 'Lease.pdf', size_bytes: 4096, source: 'upload' }
    const picked = [
      {
        kind: 'email',
        item: {
          id: 'attachment-9',
          filename: 'Quote.pdf',
          contentType: 'application/pdf',
          sizeBytes: 2048,
        },
      },
      { kind: 'file', item: { id: 'file-9', name: 'Lease.pdf', size_bytes: 4096 } },
    ]
    const copyIn = () => vi.spyOn(store, 'uploadAttachmentSources').mockResolvedValue([copied])
    const chipNames = () => wrapper.findAll('.composer-attachment-name').map((chip) => chip.text())
    // The picker's rules arrive in their own chunk, so the chips follow a
    // moment after the choice.
    const chooseFromCookie = async (expected) => {
      wrapper.findComponent({ name: 'AttachMenu' }).vm.$emit('cookie', picked)
      await vi.waitFor(() => expect(chipNames()).toEqual(expected))
    }

    it('adds what was chosen, knowing what the reply already carries', async () => {
      const first = { id: 'upload-1', filename: 'notes.txt', size_bytes: 12 }
      vi.spyOn(store, 'uploadAttachmentFiles').mockResolvedValue([first])
      const copy = copyIn()
      await reply()
      await wrapper.get('.composer-attach-input').trigger('change')
      await flushPromises()

      await chooseFromCookie(['notes.txt', 'Quote.pdf', 'Lease.pdf'])

      // One file to copy, onto a reply that by then carries two.
      expect(copy).toHaveBeenCalledExactlyOnceWith(
        [expect.objectContaining({ name: 'Lease.pdf' })],
        2,
      )
      expect(wrapper.findComponent({ name: 'AttachMenu' }).props('attached')).toEqual([
        first,
        linked,
        copied,
      ])
    })

    it('removing a linked email attachment only drops it from the reply', async () => {
      copyIn()
      const discard = vi.spyOn(store, 'discardUploadedAttachment').mockResolvedValue()
      await reply()
      await chooseFromCookie(['Quote.pdf', 'Lease.pdf'])

      await wrapper.get('[aria-label="Remove Quote.pdf"]').trigger('click')

      expect(chipNames()).toEqual(['Lease.pdf'])
      expect(discard).not.toHaveBeenCalled()

      await wrapper.get('[aria-label="Remove Lease.pdf"]').trigger('click')

      expect(discard).toHaveBeenCalledExactlyOnceWith('upload-9')
    })

    it('discarding the reply reclaims its copies and leaves email attachments alone', async () => {
      copyIn()
      const discard = vi.spyOn(store, 'discardUploadedAttachment').mockResolvedValue()
      await reply()
      await chooseFromCookie(['Quote.pdf', 'Lease.pdf'])

      await button(wrapper.get('.ni-reply-footer'), 'Discard').trigger('click')
      await flushPromises()

      expect(discard.mock.calls).toEqual([['upload-9']])
    })

    it('attaches nothing to a reply that was left meanwhile, reclaiming only the copies', async () => {
      let finish
      const copy = vi
        .spyOn(store, 'uploadAttachmentSources')
        .mockImplementation(() => new Promise((resolve) => (finish = resolve)))
      const discard = vi.spyOn(store, 'discardUploads').mockImplementation(() => {})
      await reply()
      wrapper.findComponent({ name: 'AttachMenu' }).vm.$emit('cookie', picked)
      await vi.waitFor(() => expect(copy).toHaveBeenCalled())
      store.closeReader()
      await nextTick()

      finish([copied])
      await flushPromises()

      expect(wrapper.find('.composer-attachment-chip').exists()).toBe(false)
      expect(discard.mock.calls).toEqual([[[copied]]])
    })

    it('keeps the reader open for a click inside the picker, which sits outside it', async () => {
      await reply()
      const dialog = document.createElement('dialog')
      dialog.className = 'attach-cookie-dialog'
      dialog.innerHTML = '<button type="button">Files</button>'
      document.body.append(dialog)

      dialog.querySelector('button').click()
      await nextTick()

      expect(wrapper.find('.ni-reply-box').exists()).toBe(true)
      expect(store.openEmailId).not.toBeNull()
      dialog.remove()
    })
  })

  it('reclaims abandoned reply files even when cleanup fails', async () => {
    vi.spyOn(store, 'uploadAttachmentFiles').mockResolvedValue([
      { id: 'orphan', filename: 'notes.txt' },
    ])
    vi.spyOn(store, 'discardUploadedAttachment').mockRejectedValue(new Error('Unavailable'))
    await reply()
    await wrapper.get('.composer-attach-input').trigger('change')
    await flushPromises()
    await button(wrapper.get('.ni-reply-footer'), 'Discard').trigger('click')
    await flushPromises()
    expect(store.discardUploadedAttachment).toHaveBeenCalledWith('orphan')
    expect(wrapper.find('.ni-reply-box').exists()).toBe(false)
  })

  it.each([
    [2048, '2.0 KB'],
    [2097152, '2.0 MB'],
    [-1, ''],
    ['bad', ''],
  ])('formats reply attachment size %s as %s', async (bytes, size) => {
    vi.spyOn(store, 'uploadAttachmentFiles').mockResolvedValue([
      { id: 'file', filename: 'data.bin', size_bytes: bytes },
    ])
    await reply()
    await wrapper.get('.composer-attach-input').trigger('change')
    await flushPromises()
    expect(wrapper.get('.composer-attachment-size').text()).toBe(size)
  })

  it('inserts availability into the reply and blocks Send during its preview', async () => {
    vi.spyOn(store, 'sendMail').mockResolvedValue({ followUpScheduled: false })
    await reply()
    await vi.waitFor(() =>
      expect(wrapper.findComponent({ name: 'ShareAvailability' }).exists()).toBe(true),
    )
    const availability = wrapper.findComponent({ name: 'ShareAvailability' })
    availability.vm.$emit('insert', '<p>Tuesday 10am</p>')
    await nextTick()
    expect(wrapper.get('.composer-editor').text()).toContain('Tuesday 10am')
    availability.vm.$emit('previewState', true)
    await nextTick()
    expect(wrapper.get('.ni-reply-footer .btn-primary').element.disabled).toBe(true)
    availability.vm.$emit('previewState', false)
    await nextTick()
    await wrapper.get('.ni-reply-footer .btn-primary').trigger('click')
    await flushPromises()
    expect(toastStore.notify).toHaveBeenCalledWith(
      'Reply sent, but the reminder could not be saved.',
      'error',
    )
  })

  it('adopts a reply draft that finishes saving after handing it to the AI composer', async () => {
    let finish
    vi.spyOn(store, 'settleReplyHandoff').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    vi.spyOn(store, 'adoptLateComposerDraft').mockImplementation(() => {})
    await reply()
    wrapper.findComponent({ name: 'ComposerEditor' }).vm.$emit('generate')
    await nextTick()
    expect(store.isComposerActive).toBe(true)
    finish('late-draft')
    await flushPromises()
    expect(store.adoptLateComposerDraft).toHaveBeenCalledWith(store.composerSessionId, 'late-draft')
  })

  it('gives the composer the row of a reply save still in flight at /generate', async () => {
    let finishSave
    const persist = vi.spyOn(store, 'persistDraft').mockImplementation(
      () =>
        new Promise((resolve) => {
          finishSave = resolve
        }),
    )
    vi.spyOn(store, 'openAiDraft').mockImplementation(() => {})
    await reply()
    store.saveReplyDraft({ to: 'sender-one@example.com', subject: 'Re: one', text: 'Hi' })
    await vi.waitFor(() => expect(persist).toHaveBeenCalledTimes(1))

    wrapper.findComponent({ name: 'ComposerEditor' }).vm.$emit('generate')
    await nextTick()
    finishSave('reply-row')
    await flushPromises()

    expect(store.composerDraftId).toBe('reply-row')
  })

  it('reports when saving a failed reply after navigation also fails', async () => {
    let fail
    vi.spyOn(store, 'sendMail').mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject
        }),
    )
    vi.spyOn(store, 'persistDraft').mockRejectedValue(new Error('Save failed'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await reply()
    const editor = wrapper.get('.composer-editor')
    editor.element.textContent = 'Keep my reply'
    await editor.trigger('input')
    await wrapper.get('.ni-reply-footer .btn-primary').trigger('click')
    await flushPromises()
    store.closeReader()
    await nextTick()
    fail(new Error('Send failed'))
    await flushPromises()
    expect(error).toHaveBeenCalledWith('Reply draft autosave failed:', expect.any(Error))
  })
})
