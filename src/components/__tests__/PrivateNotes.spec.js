import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import PrivateNotes from '../PrivateNotes.vue'
import { setAuth0Client } from '../../auth0-client'
import { useInboxStore } from '../../stores/inbox'
import { useToastStore } from '../../stores/toasts'

const AT = '2026-12-16T10:00:00.000Z'
const note = (id, values = {}) => ({
  id,
  messageId: null,
  body: `Note ${id}`,
  createdAt: AT,
  updatedAt: AT,
  ...values,
})
const MESSAGES = [
  { id: 'm2', from_name: 'Sarah', sent_at: '2026-12-02T10:00:00Z' },
  { id: 'm1', from_name: 'Me', is_sent: true, sent_at: '2026-12-01T10:00:00Z' },
]

describe('PrivateNotes', () => {
  let wrapper
  let respond
  let requests

  beforeEach(() => {
    setActivePinia(createPinia())
    setAuth0Client({ getAccessTokenSilently: async () => 'token' })
    requests = []
    respond = () => ({ notes: [] })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, { method, body }) => {
        const call = { method, url: new URL(url), body: body && JSON.parse(body) }
        requests.push(call)
        const result = await respond(call)
        if (result instanceof Response) return result
        return result ? Response.json(result) : new Response(null, { status: 204 })
      }),
    )
    vi.stubGlobal('confirm', () => true)
  })
  afterEach(() => {
    wrapper?.unmount()
    setAuth0Client(null)
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function open(props = {}) {
    wrapper = mount(PrivateNotes, {
      props: { messageId: 'm2', ...props },
      attachTo: document.body,
    })
    await flushPromises()
  }
  const button = (text) => wrapper.findAll('button').find((item) => item.text().endsWith(text))
  async function write(text) {
    await button('Add private note').trigger('click')
    await wrapper.get('textarea').setValue(text)
  }
  const submit = async () => {
    await wrapper.get('form').trigger('submit')
    await flushPromises()
  }

  it('adds a note to the conversation as plain text', async () => {
    await open()
    expect(requests[0].url.searchParams.get('messageId')).toBe('m2')
    await write('  <b>Ask</b> about price ')
    expect(document.activeElement).toBe(wrapper.get('textarea').element)
    respond = ({ body }) => ({ note: note('n1', { body: body.body }) })
    await submit()
    expect(requests[1]).toMatchObject({
      method: 'POST',
      body: { messageId: 'm2', scope: 'conversation', body: '<b>Ask</b> about price' },
    })
    expect(wrapper.get('.private-notes-body').text()).toBe('<b>Ask</b> about price')
    expect(wrapper.find('textarea').exists()).toBe(false)
  })

  it('attaches a note to one email and says which each is about', async () => {
    respond = () => ({
      notes: [note('n1'), note('n2', { messageId: 'm1' }), note('n3', { messageId: 'gone' })],
    })
    await open({ messages: MESSAGES })
    const labels = () => wrapper.findAll('.private-notes-meta span').map((item) => item.text())
    expect(labels()).toEqual(['Whole conversation', 'About You, 1 Dec', 'About another email'])

    await write('Only this one')
    await wrapper.get('select').setValue('m1')
    respond = () => ({ note: note('n4', { messageId: 'm1' }) })
    await submit()
    expect(requests[1].body).toEqual({ messageId: 'm1', scope: 'message', body: 'Only this one' })
    expect(labels()).toHaveLength(4)
  })

  it('can attach a note to the open email even if it has no replies yet', async () => {
    await open()
    await write('Check the receipt')
    await wrapper.get('select').setValue('m2')
    respond = ({ body }) => ({ note: note('n1', body) })
    await submit()
    expect(requests[1].body).toEqual({
      messageId: 'm2',
      scope: 'message',
      body: 'Check the receipt',
    })
    expect(wrapper.get('.private-notes-meta span').text()).toBe('This email')
  })

  it('drops unsaved notes when the signed-in account changes', async () => {
    const store = useInboxStore()
    store.setComposeOwner('first')
    await open()
    await write('Never restore this after logout')
    wrapper.unmount()
    store.setComposeOwner(null)
    store.setComposeOwner('second')
    await open()
    expect(wrapper.find('textarea').exists()).toBe(false)
  })

  it('does not send a note if the account changes while waiting for credentials', async () => {
    const store = useInboxStore()
    store.setComposeOwner('first')
    const notify = vi.spyOn(useToastStore(), 'notify')
    await open()
    await write('Only for the first account')
    const token = Promise.withResolvers()
    setAuth0Client({ getAccessTokenSilently: () => token.promise })
    await submit()
    store.setComposeOwner('second')
    token.resolve('new token')
    await flushPromises()
    expect(requests.map(({ method }) => method ?? 'GET')).toEqual(['GET'])
    expect(notify).not.toHaveBeenCalled()
  })

  it('edits and deletes', async () => {
    respond = () => ({ notes: [note('n1')] })
    await open()
    await button('Edit').trigger('click')
    expect(wrapper.get('textarea').element.value).toBe('Note n1')
    await wrapper.get('textarea').setValue('Changed')
    respond = () => ({ note: note('n1', { body: 'Changed', updatedAt: '2026-12-16T11:00:00Z' }) })
    await submit()
    expect(requests[1]).toMatchObject({ method: 'PATCH', body: { id: 'n1', body: 'Changed' } })
    expect(wrapper.text()).toContain('(edited)')

    respond = () => null
    await button('Delete').trigger('click')
    await flushPromises()
    expect(requests[2].url.searchParams.get('id')).toBe('n1')
    expect(wrapper.find('li').exists()).toBe(false)
  })

  it('keeps the text when a save fails', async () => {
    const notify = vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})
    await open()
    await write('Keep me')
    respond = () => Response.json({}, { status: 500 })
    await submit()
    expect(wrapper.get('textarea').element.value).toBe('Keep me')
    expect(notify).toHaveBeenCalledWith('Could not save your note. Try again.', 'error')
    await button('Cancel').trigger('click')
  })

  it('keeps unsaved text with its email until it is cancelled', async () => {
    await open({ messageId: 'draft-1' })
    await write('Half a thought')
    await wrapper.get('textarea').trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('textarea').exists()).toBe(true)
    wrapper.unmount()

    await open({ messageId: 'draft-2' })
    expect(wrapper.find('textarea').exists()).toBe(false)
    wrapper.unmount()

    await open({ messageId: 'draft-1' })
    expect(wrapper.get('textarea').element.value).toBe('Half a thought')
    await button('Cancel').trigger('click')
    wrapper.unmount()

    await open({ messageId: 'draft-1' })
    expect(wrapper.find('textarea').exists()).toBe(false)
  })

  it('waits for a save still on its way when its email is opened again', async () => {
    await open({ messageId: 'slow' })
    await write('Slow to save')
    let finish
    respond = () => new Promise((resolve) => (finish = resolve))
    await submit()
    wrapper.unmount()

    await open({ messageId: 'slow' })
    expect(wrapper.find('section').exists()).toBe(false)
    expect(requests).toHaveLength(2)

    respond = () => ({ notes: [note('n1', { body: 'Slow to save' })] })
    finish({ note: note('n1', { body: 'Slow to save' }) })
    await flushPromises()
    expect(wrapper.findAll('li')).toHaveLength(1)
    expect(wrapper.find('textarea').exists()).toBe(false)
  })

  it('stays out of sight until the Worker has the route', async () => {
    respond = () => Response.json({ error: 'Not Found' }, { status: 404 })
    await open()
    expect(wrapper.find('section').exists()).toBe(false)
  })

  it('offers another try when the notes cannot be loaded', async () => {
    respond = () => Response.json({}, { status: 500 })
    await open()
    expect(wrapper.text()).toContain('Could not load your private notes.')
    respond = () => ({ notes: [note('n1')] })
    await button('Try again').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Note n1')
  })
})
