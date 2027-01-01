import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import MeetingFollowThrough from '../MeetingFollowThrough.vue'
import { useDocumentsStore } from '../../stores/documents'
import { useInboxStore } from '../../stores/inbox'
import { useTaskItemsStore } from '../../stores/taskItems'

const DOCUMENT = { id: 'doc-1', title: 'Kick-off', blocks: [] }
const SUGGESTIONS = {
  tasks: [
    { title: 'Send the schedule', owner: null, mine: true, dueDate: '2026-12-25' },
    { title: 'Confirm the pitch', owner: 'Coach Mike', mine: false, dueDate: null },
  ],
  decisions: ['Practice moves to Thursdays.'],
  emails: [{ to: ['Coach Mike', 'Dana'], subject: 'Thursdays', body: 'Hi Mike,\n\nSee you then.' }],
}

let answers

beforeEach(() => {
  setActivePinia(createPinia())
  answers = [{ ok: true, status: 200, body: SUGGESTIONS }]
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      const next = answers.length > 1 ? answers.shift() : answers[0]
      return { ok: next.ok, status: next.status, json: async () => next.body }
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

async function mountPanel(props = {}) {
  const documents = useDocumentsStore()
  vi.spyOn(documents, 'authHeaders').mockImplementation(async (extra = {}) => extra)
  const mail = useInboxStore()
  vi.spyOn(mail, 'loadContacts').mockImplementation(async () => {})
  mail.contacts = [{ name: 'Coach Mike', address: 'mike@league.test' }]
  const tasks = useTaskItemsStore()
  const createItem = vi
    .spyOn(tasks, 'createItem')
    .mockImplementation(async ({ content }) => ({ id: content, content }))
  const addDecisions = vi.fn(async () => {})
  const wrapper = mount(MeetingFollowThrough, {
    props: { readDocument: async () => DOCUMENT, addDecisions, ...props },
    attachTo: document.body,
  })
  await flushPromises()
  return { wrapper, mail, createItem, addDecisions }
}

const button = (wrapper, name) =>
  wrapper.findAll('button').find((candidate) => candidate.text().trim() === name)

describe('MeetingFollowThrough', () => {
  it('reads the notes when it opens and lists the three kinds of suggestion', async () => {
    const { wrapper } = await mountPanel()
    expect(JSON.parse(fetch.mock.calls[0][1].body).document).toEqual(DOCUMENT)
    const titles = wrapper.findAll('input[type="text"]').map((input) => input.element.value)
    expect(titles).toEqual(['Send the schedule', 'Confirm the pitch'])
    expect(wrapper.text()).toContain('Practice moves to Thursdays.')
    expect(wrapper.text()).toContain('To Coach Mike, Dana')
    expect(wrapper.text()).toContain('No address found for Dana.')
    expect(document.activeElement.getAttribute('aria-label')).toBe('Close follow through')
    wrapper.unmount()
  })

  it('ticks the note-taker’s own tasks and leaves other people’s unticked', async () => {
    const { wrapper } = await mountPanel()
    const ticks = wrapper.findAll('input[type="checkbox"]').map((box) => box.element.checked)
    expect(ticks).toEqual([true, false])
    expect(wrapper.text()).toContain('For Coach Mike')
    expect(button(wrapper, 'Add 1 task')).toBeTruthy()
    wrapper.unmount()
  })

  it('adds the ticked tasks as edited, linked to the notes, and keeps the rest listed', async () => {
    const { wrapper, createItem } = await mountPanel()
    await wrapper.find('input[type="text"]').setValue('Send the new schedule')
    await button(wrapper, 'Add 1 task').trigger('click')
    await flushPromises()
    expect(createItem).toHaveBeenCalledTimes(1)
    expect(createItem).toHaveBeenCalledWith({
      content: 'Send the new schedule',
      sourceDocumentId: 'doc-1',
      dueDate: '2026-12-25',
    })
    expect(wrapper.text()).toContain('Added 1 task to your Inbox.')
    expect(wrapper.findAll('input[type="text"]')).toHaveLength(1)
    expect(button(wrapper, 'Add tasks').element.disabled).toBe(true)
    wrapper.unmount()
  })

  it('says how many tasks could not be added and leaves them to try again', async () => {
    const { wrapper, createItem } = await mountPanel()
    createItem.mockResolvedValue(null)
    await button(wrapper, 'Add 1 task').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').text()).toBe('One task could not be added.')
    expect(wrapper.findAll('input[type="text"]')).toHaveLength(2)
    wrapper.unmount()
  })

  it('finishes adding the ticked tasks, and will not read again meanwhile', async () => {
    const { wrapper, createItem } = await mountPanel()
    const release = []
    createItem.mockImplementation(
      ({ content }) => new Promise((resolve) => release.push(() => resolve({ id: content }))),
    )
    await wrapper.findAll('input[type="checkbox"]')[1].setValue(true)
    await button(wrapper, 'Add 2 tasks').trigger('click')
    expect(button(wrapper, 'Read the notes again').element.disabled).toBe(true)
    // Closing the panel does not leave the second task unmade.
    wrapper.unmount()
    release.shift()()
    await flushPromises()
    release.shift()()
    await flushPromises()
    expect(createItem).toHaveBeenCalledTimes(2)
  })

  it('writes the decisions into the notes once', async () => {
    const { wrapper, addDecisions } = await mountPanel()
    await button(wrapper, 'Add to notes').trigger('click')
    await flushPromises()
    expect(addDecisions).toHaveBeenCalledWith(['Practice moves to Thursdays.'], {
      documentId: 'doc-1',
      tabId: '',
    })
    expect(wrapper.text()).toContain('Added to your notes.')
    expect(button(wrapper, 'Add to notes')).toBeUndefined()
    wrapper.unmount()
  })

  it('adds decisions to the tab the notes were read from, even if the open tab later changes', async () => {
    const { wrapper, addDecisions } = await mountPanel({ activeTabId: 'tab-1' })
    await wrapper.setProps({ activeTabId: 'tab-2' })
    await button(wrapper, 'Add to notes').trigger('click')
    await flushPromises()
    expect(addDecisions).toHaveBeenCalledWith(['Practice moves to Thursdays.'], {
      documentId: 'doc-1',
      tabId: 'tab-1',
    })
    wrapper.unmount()
  })

  it('keeps the decisions listed, with the reason, when the notes cannot be saved', async () => {
    const addDecisions = vi.fn(async () => {
      throw new Error('Save your current changes before adding decisions.')
    })
    const { wrapper } = await mountPanel({ addDecisions })
    await button(wrapper, 'Add to notes').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').text()).toBe(
      'Save your current changes before adding decisions.',
    )
    expect(button(wrapper, 'Add to notes').element.disabled).toBe(false)
    wrapper.unmount()
  })

  it('opens an email as a draft to the addresses it could find, and sends nothing', async () => {
    const { wrapper, mail } = await mountPanel()
    mail.composePreferencesLoaded = true
    const send = vi.spyOn(mail, 'sendEmail')
    await button(wrapper, 'Open draft').trigger('click')
    await flushPromises()
    expect(mail.isComposerActive).toBe(true)
    expect(mail.composerTo).toBe('mike@league.test')
    expect(mail.composerSubject).toBe('Thursdays')
    expect(mail.composerTextArea).toContain('See you then.')
    expect(button(wrapper, 'Open draft again')).toBeTruthy()
    expect(send).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('says so when the notes hold nothing to follow up', async () => {
    answers = [{ ok: true, status: 200, body: { tasks: [], decisions: [], emails: [] } }]
    const { wrapper } = await mountPanel()
    expect(wrapper.find('[role="status"]').text()).toBe('Nothing to follow up in these notes.')
    wrapper.unmount()
  })

  it('shows the Worker’s words when the notes cannot be read, and reads again on request', async () => {
    answers = [
      { ok: false, status: 400, body: { error: 'These notes are too long to read at once' } },
      { ok: true, status: 200, body: SUGGESTIONS },
    ]
    const { wrapper } = await mountPanel()
    expect(wrapper.find('[role="alert"]').text()).toBe('These notes are too long to read at once')
    await button(wrapper, 'Try again').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('input[type="text"]')).toHaveLength(2)
    wrapper.unmount()
  })

  it('explains a used-up allowance in plain words', async () => {
    answers = [
      { ok: false, status: 429, body: { error: 'Too many follow-through requests, slow down' } },
    ]
    const { wrapper } = await mountPanel()
    expect(wrapper.find('[role="alert"]').text()).toBe(
      'Too many requests just now. Wait a minute and try again.',
    )
    wrapper.unmount()
  })

  it('closes on Escape, but not while the composer is open', async () => {
    const { wrapper, mail } = await mountPanel()
    mail.isComposerActive = true
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(wrapper.emitted('close')).toBeUndefined()
    mail.isComposerActive = false
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })
})
