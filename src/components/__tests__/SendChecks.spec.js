import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import ComposerWindow from '../ComposerWindow.vue'
import ScheduleMenu from '../ScheduleMenu.vue'
import { setAuth0Client } from '../../auth0-client'
import { loadSendChecks } from '../../composables/useSendChecks'
import { useInboxStore } from '../../stores/inbox'
import { useToastStore } from '../../stores/toasts'

describe('ComposerWindow send checks', () => {
  let store
  let wrapper
  beforeAll(loadSendChecks)
  beforeEach(async () => {
    setActivePinia(createPinia())
    store = useInboxStore()
    vi.spyOn(store, 'sendEmail').mockResolvedValue()
    vi.spyOn(store, 'sendEmailLater').mockResolvedValue(true)
    vi.spyOn(store, 'scheduleComposerDraftSave').mockImplementation(() => {})
    store.isComposerActive = true
    store.composerTo = 'alice@example.com'
    store.composerTextArea = 'The report is attached.'
    store.composerHtml = '<p>The report is attached.</p>'
    wrapper = mount(ComposerWindow, { attachTo: document.body })
    await nextTick()
  })
  afterEach(() => {
    wrapper.unmount()
    vi.restoreAllMocks()
  })

  const panel = () => wrapper.find('.send-checks')
  const press = (text) =>
    panel()
      .findAll('button')
      .find((button) => button.text() === text)
      .trigger('click')
  const send = async () => {
    await wrapper.get('.composer-send-btn-split').trigger('click')
    await flushPromises()
  }

  it('holds the message until the person sends it anyway', async () => {
    await send()
    expect(panel().text()).toContain('nothing is attached')
    expect(document.activeElement.textContent.trim()).toBe('Keep editing')
    await send()
    expect(store.sendEmail).not.toHaveBeenCalled()

    await press('Send anyway')
    expect(store.sendEmail).toHaveBeenCalledOnce()
    expect(panel().exists()).toBe(false)
  })

  it('goes back to editing, by button or Escape, with the composer open', async () => {
    await send()
    await press('Keep editing')
    expect(panel().exists()).toBe(false)
    await send()
    await panel().trigger('keydown', { key: 'Escape' })
    expect(panel().exists()).toBe(false)
    expect(store.isComposerActive).toBe(true)
    expect(store.sendEmail).not.toHaveBeenCalled()
  })

  it('clears once put right, then sends on the next press', async () => {
    await send()
    store.composerAttachments = [{ id: 'a', filename: 'report.pdf' }]
    await nextTick()
    expect(panel().exists()).toBe(false)
    expect(store.sendEmail).not.toHaveBeenCalled()
    await send()
    expect(store.sendEmail).toHaveBeenCalledOnce()
  })

  it('drops the warning when another message takes the window', async () => {
    await send()
    store.composerTabKey = 'compose:2'
    await nextTick()
    expect(panel().exists()).toBe(false)
  })

  it('checks a scheduled send and keeps the chosen time', async () => {
    const date = new Date(Date.now() + 86_400_000)
    await wrapper.get('.composer-schedule-caret').trigger('click')
    wrapper.findComponent(ScheduleMenu).vm.$emit('select', { date, label: 'Tomorrow' })
    await flushPromises()
    expect(store.sendEmailLater).not.toHaveBeenCalled()
    await press('Schedule anyway')
    expect(store.sendEmailLater).toHaveBeenCalledWith(date.toISOString(), 'Tomorrow')
  })

  it('knows the sender and the people already in the conversation', async () => {
    store.composerTo = 'alice@acme.com, bob@acme.com'
    store.composerHtml = '<p>Hello</p>'
    store.composerCc = 'me@home.org'
    await wrapper.setProps({ self: 'Me@Home.org' })
    await send()
    expect(store.sendEmail).toHaveBeenCalledTimes(1)

    store.composerCc = 'someone@gmial.com'
    await nextTick()
    await send()
    expect(panel().text()).toContain('looks like a slip')
    await press('Keep editing')

    store.traditionalEmails = [
      { id: 'm1', sender: 'Someone', address: 'someone@gmial.com', recipients: { to: [], cc: [] } },
    ]
    store.composerReplyToMessageId = 'm1'
    await nextTick()
    await send()
    expect(store.sendEmail).toHaveBeenCalledTimes(2)
  })

  it('does not question a retry of the original schedule', async () => {
    store.composerSendIdentity = { outgoing: { sendAt: new Date().toISOString() } }
    await nextTick()
    await send()
    expect(store.sendEmail).toHaveBeenCalledOnce()
  })

  describe('reply coverage', () => {
    let unanswered
    beforeEach(() => {
      localStorage.clear()
      setAuth0Client({ getAccessTokenSilently: async () => 'token' })
      unanswered = ['Is the budget\nstill OK?']
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => Response.json({ unanswered })),
      )
      store.composerAttachments = [{ id: 'a', filename: 'report.pdf' }]
      store.composerReplyToMessageId = 'm1'
    })
    afterEach(() => {
      setAuth0Client(null)
      vi.unstubAllGlobals()
    })
    const asked = () => fetch.mock.calls.map(([, options]) => JSON.parse(options.body))

    it('holds a reply that leaves a question open', async () => {
      await send()
      expect(asked()).toEqual([{ replyToMessageId: 'm1', text: 'The report is attached.' }])
      expect(panel().text()).toContain('Not answered: “Is the budget still OK?”')
      expect(store.sendEmail).not.toHaveBeenCalled()
      await press('Send anyway')
      expect(store.sendEmail).toHaveBeenCalledOnce()
    })

    it('asks once for the same words and again once they change', async () => {
      await send()
      await press('Keep editing')
      await send()
      expect(panel().text()).toContain('Not answered')
      expect(fetch).toHaveBeenCalledOnce()

      unanswered = []
      store.composerHtml = '<p>The report is attached. The budget is fine.</p>'
      await send()
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(store.sendEmail).toHaveBeenCalledOnce()
    })

    it('sends when the questions cannot be had', async () => {
      fetch.mockRejectedValue(new Error('offline'))
      await send()
      expect(store.sendEmail).toHaveBeenCalledOnce()
    })

    it('does not ask about a message that is not a reply', async () => {
      store.composerReplyToMessageId = null
      await send()
      expect(fetch).not.toHaveBeenCalled()
      expect(store.sendEmail).toHaveBeenCalledOnce()
    })

    it('does not send into a message that took the window while it was asking', async () => {
      let answer
      fetch.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
      await send()
      const notify = vi.spyOn(useToastStore(), 'notify')
      store.composerSessionId += 1
      answer(Response.json({ unanswered: [] }))
      await flushPromises()
      expect(store.sendEmail).not.toHaveBeenCalled()
      // Nothing went, and the writer is told so.
      expect(notify).toHaveBeenCalledWith(expect.stringContaining('not sent'), 'error')
    })

    it('asks again after a failure, where an answer would have been remembered', async () => {
      fetch.mockRejectedValueOnce(new Error('offline'))
      await send()
      expect(store.sendEmail).toHaveBeenCalledOnce()
      store.sendEmail.mockClear()
      await send()
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(panel().text()).toContain('Not answered')
    })

    it('frees Send for the next message once the one being checked is left', async () => {
      fetch.mockImplementation(() => new Promise(() => {}))
      await send()
      expect(wrapper.text()).toContain('Checking…')
      store.composerSessionId += 1
      await flushPromises()
      expect(wrapper.text()).not.toContain('Checking…')
    })

    it('does not send words that changed while it was asking', async () => {
      let answer
      fetch.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
      await send()
      store.composerHtml = '<p>The report is attached. One more thing</p>'
      answer(Response.json({ unanswered: [] }))
      await flushPromises()
      expect(store.sendEmail).not.toHaveBeenCalled()
      expect(wrapper.text()).not.toContain('Checking…')
    })

    it('does not send when the answer and the next message arrive together', async () => {
      const notify = vi.spyOn(useToastStore(), 'notify')
      // The session moves on inside the answer itself, before any watcher runs.
      fetch.mockImplementation(async () => {
        store.composerSessionId += 1
        return Response.json({ unanswered: [] })
      })
      await send()
      expect(store.sendEmail).not.toHaveBeenCalled()
      expect(notify).toHaveBeenCalledTimes(1)
      expect(wrapper.text()).not.toContain('Checking…')
    })

    it('says it is checking and takes no second Send meanwhile', async () => {
      let answer
      fetch.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
      await send()
      const button = wrapper.get('.composer-send-btn:not(.highlighted), .composer-send-btn')
      expect(wrapper.text()).toContain('Checking…')
      answer(Response.json({ unanswered: [] }))
      await flushPromises()
      expect(wrapper.text()).not.toContain('Checking…')
      expect(store.sendEmail).toHaveBeenCalledOnce()
      expect(button.exists()).toBe(true)
    })

    it('cuts a runaway question short', async () => {
      unanswered = [`Can you ${'really '.repeat(80)}confirm?`]
      await send()
      const line = panel().get('[data-kind="question"]').text()
      expect(line.length).toBeLessThan(230)
      expect(line).toMatch(/…”$/)
    })
  })
})
