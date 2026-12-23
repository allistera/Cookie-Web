// The inline reply (useReplyDraft, ReplyComposer.vue).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'

import { useInboxStore } from '../../stores/inbox'
import { useToastStore } from '../../stores/toasts'
import { AI_API_URL } from '../../lib/apiWorkers'
import { SELF_EMAIL, HOUR, mountView, makeEmail, setupInboxViewTests } from './inboxViewHarness'

// Bound with each test's inbox store: a late action from an earlier test can
// switch the active Pinia, so these are not looked up again mid-test.
let toastStore

setupInboxViewTests()

describe('inline AI reply prompt', () => {
  let store
  let wrapper
  let finishGeneration
  let requests

  beforeEach(async () => {
    setActivePinia(createPinia())
    store = useInboxStore()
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

  const toggle = '.ni-reply-footer .composer-ai-toggle'
  const prompt = '.ni-reply-footer .composer-ai-inline-input'
  const preview = '.ni-reply-box .gemini-draft-preview'
  const insert = '.ni-reply-box .gemini-draft-actions button'

  async function requestPreview() {
    await wrapper.get(toggle).trigger('click')
    await wrapper.get(prompt).setValue('  Ask politely for the price.  ')
    await wrapper.get(prompt).trigger('keydown', { key: 'Enter' })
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

  it('swaps the send row for a focused prompt and returns on Escape without losing the reply', async () => {
    await typeReply('Draft')
    await wrapper.get(toggle).trigger('click')
    await nextTick()
    expect(document.activeElement).toBe(wrapper.get(prompt).element)
    expect(wrapper.find('.ni-reply-footer .btn-primary').exists()).toBe(false)
    expect(requests).toHaveLength(0)
    await wrapper.get(prompt).setValue('  ')
    await wrapper.get(prompt).trigger('keydown', { key: 'Enter' })
    await wrapper.get(prompt).trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(requests).toHaveLength(0)
    expect(wrapper.get('.ni-reply-box .composer-editor').text()).toBe('Draft')
    expect(wrapper.find(prompt).exists()).toBe(false)
    expect(wrapper.find(toggle).exists()).toBe(true)
  })

  it('inserts an editable response to the current email and schedules autosave without sending', async () => {
    const save = vi.spyOn(store, 'scheduleReplyDraftSave')
    await typeReply('Please ask about the price.')
    await requestPreview()
    expect(requests[0]).toMatchObject({
      instruction: 'Ask politely for the price.',
      replyToMessageId: 'reply-1',
      to: 'sender-reply-1@example.com',
      subject: 'Re: Subject reply-1',
      existingText: 'Please ask about the price.',
    })
    save.mockClear()
    finishGeneration(
      Response.json({
        draft: {
          text: 'Could you confirm the price for <2 items>?',
          subject: 'Ignore this subject',
        },
      }),
    )
    await flushPromises()
    expect(wrapper.get(preview).text()).toBe('Could you confirm the price for <2 items>?')
    expect(wrapper.get('.ni-reply-box .composer-editor').text()).toBe('Please ask about the price.')
    expect(save).not.toHaveBeenCalled()
    await wrapper.get(insert).trigger('click')
    await flushPromises()
    expect(wrapper.find(preview).exists()).toBe(false)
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
    await requestPreview()
    await wrapper.get(prompt).trigger('keydown', { key: 'Enter' })
    expect(requests).toHaveLength(1)
    expect(wrapper.get(preview).text()).toContain('Drafting…')
    expect(wrapper.get(preview).attributes('aria-busy')).toBe('true')
    expect(wrapper.get(insert).attributes()).toHaveProperty('disabled')
    await wrapper.get('.ni-reply-box .composer-ai-close').trigger('click')
    expect(wrapper.get('.ni-reply-footer .btn-primary').attributes()).toHaveProperty('disabled')
    expect(wrapper.get('.ni-reply-box .composer-editor').text()).toBe('Keep this while waiting.')
    finishGeneration(Response.json({ draft: { text: 'Generated reply' } }))
    await flushPromises()
    expect(wrapper.get(toggle).attributes()).not.toHaveProperty('disabled')
    expect(wrapper.get('.ni-reply-footer .btn-primary').attributes()).not.toHaveProperty('disabled')
  })

  it.each(['unavailable', 'empty', 'malformed'])(
    'preserves the current reply when generation is %s',
    async (failure) => {
      await typeReply('My current reply')
      await requestPreview()
      finishGeneration(
        failure === 'unavailable'
          ? new Response('', { status: 503 })
          : Response.json({ draft: { text: failure === 'malformed' ? 123 : ' ' } }),
      )
      await flushPromises()
      expect(wrapper.get('.ni-reply-box .composer-editor').text()).toBe('My current reply')
      expect(toastStore.toasts.some((toast) => toast.kind === 'error')).toBe(true)
      expect(wrapper.find(preview).exists()).toBe(false)
      expect(wrapper.get(prompt).attributes()).not.toHaveProperty('disabled')
    },
  )

  it('keeps edits made while AI is generating', async () => {
    await requestPreview()
    await typeReply('I wrote this while waiting.')
    finishGeneration(Response.json({ draft: { text: 'Late generated reply' } }))
    await flushPromises()
    expect(wrapper.get('.ni-reply-box .composer-editor').text()).toBe('I wrote this while waiting.')
    expect(wrapper.find(preview).exists()).toBe(false)
  })

  it('drops a closed request and allows another prompt without overwriting the draft', async () => {
    await typeReply('Existing text')
    await requestPreview()
    const finishFirst = finishGeneration
    await wrapper.get('.ni-reply-box [aria-label="Close Cookie AI"]').trigger('click')
    await wrapper.get(prompt).setValue('Make it shorter.')
    await wrapper.get(prompt).trigger('keydown', { key: 'Enter' })
    await vi.waitFor(() => expect(requests).toHaveLength(2))
    finishFirst(Response.json({ draft: { text: 'Stale preview' } }))
    await flushPromises()
    expect(wrapper.get(preview).text()).toBe('Drafting…')
    finishGeneration(Response.json({ draft: { text: 'New preview' } }))
    await flushPromises()
    expect(wrapper.get(preview).text()).toBe('New preview')
    await typeReply('New text')
    expect(wrapper.find(preview).exists()).toBe(false)
    expect(wrapper.get('.ni-reply-box .composer-editor').text()).toBe('New text')
  })

  it('shows the generated response when the editor has focus while waiting', async () => {
    await requestPreview()
    const editor = wrapper.get('.ni-reply-box .composer-editor')
    editor.element.focus()
    expect(document.activeElement).toBe(editor.element)
    finishGeneration(Response.json({ draft: { text: 'Visible generated reply' } }))
    await flushPromises()
    expect(wrapper.get(preview).text()).toBe('Visible generated reply')
    expect(editor.text()).toBe('')
    await wrapper.get(insert).trigger('click')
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
      await requestPreview()
      if (action === 'discard') {
        await wrapper.get(prompt).trigger('keydown', { key: 'Escape' })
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
      expect(wrapper.find(preview).exists()).toBe(false)
      expect(wrapper.get(toggle).attributes()).not.toHaveProperty('disabled')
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

describe('TraditionalInboxView reply send button', () => {
  let store
  let wrapper

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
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
    // The emoji list is a chunk of its own, fetched on the first open.
    await vi.dynamicImportSettled()
    await flushPromises()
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

describe('TraditionalInboxView list and reader action coverage', () => {
  let store
  let wrapper

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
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
  async function reader() {
    wrapper = mountView()
    await wrapper.get('.ni-row').trigger('click')
    await flushPromises()
  }
  async function reply() {
    await reader()
    await wrapper.get('.ni-email-card [title="Reply"]').trigger('click')
  }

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
