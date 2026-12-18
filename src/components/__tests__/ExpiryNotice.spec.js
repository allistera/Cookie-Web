import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import ExpiryNotice from '../ExpiryNotice.vue'
import { setAuth0Client } from '../../auth0-client'
import { useInboxStore } from '../../stores/inbox'

const NOW = Date.parse('2026-12-17T12:00:00Z')
const HOUR = 3_600_000
const at = (hours) => new Date(NOW + hours * HOUR).toISOString()

describe('ExpiryNotice', () => {
  let store
  let wrapper
  let payload
  let patch
  // GET /messages/expiry, which the notice asks each time it is shown.
  let lookup

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW })
    setActivePinia(createPinia())
    setAuth0Client({ getAccessTokenSilently: async () => 'token' })
    store = useInboxStore()
    payload = { body_text: 'Sale', expiry_type: 'promotion', expires_at: at(60) }
    patch = () => Response.json({ message: {} })
    lookup = () =>
      Response.json({ expiry_type: payload.expiry_type, expires_at: payload.expires_at })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, { method } = {}) => {
        if (method === 'PATCH') return patch()
        return String(url).includes('/messages/expiry') ? lookup() : Response.json(payload)
      }),
    )
  })
  afterEach(() => {
    wrapper?.unmount()
    setAuth0Client(null)
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function open(props = {}) {
    await store.fetchMessageBody('m1')
    wrapper = mount(ExpiryNotice, { props: { messageId: 'm1', ...props } })
    await flushPromises()
  }
  const keep = async () => {
    await wrapper.get('button').trigger('click')
    await flushPromises()
  }

  it.each([
    [60, 'Will be deleted in 3 days'],
    [48, 'Will be deleted in 2 days'],
    [25, 'Will be deleted in 2 days'],
    [24, 'Will be deleted today'],
    [-5, 'Will be deleted today'],
  ])('with %s hours left says "%s"', async (hours, text) => {
    payload.expires_at = at(hours)
    await open()
    expect(wrapper.text()).toContain(text)
    expect(wrapper.text()).toContain('Promotion')
  })

  it('counts down while the email stays open', async () => {
    payload.expires_at = at(24.5)
    await open()
    expect(wrapper.text()).toContain('in 2 days')
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(wrapper.text()).toContain('today')
  })

  it.each([
    ['an email that never expires', { expires_at: null }],
    ['a Worker from before Email Expiry', { expires_at: undefined, expiry_type: undefined }],
    ['an unreadable date', { expires_at: 'soon' }],
  ])('shows nothing for %s', async (_name, values) => {
    Object.assign(payload, values)
    await open()
    expect(wrapper.text()).toBe('')
  })

  it('goes as soon as the email is starred', async () => {
    await open({ starred: true })
    expect(wrapper.text()).toBe('')
  })

  it('keeps the email and goes', async () => {
    await open()
    await keep()
    const call = fetch.mock.calls.find(([, options]) => options?.method === 'PATCH')
    expect(JSON.parse(call[1].body)).toEqual({ id: 'm1', is_kept: true })
    expect(wrapper.text()).toBe('')
    expect(store.toasts.at(-1).message).toBe('This email will be kept.')
  })

  it('stays, with an error, when the email could not be kept', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    patch = () => new Response(null, { status: 500 })
    await open()
    await keep()
    expect(wrapper.text()).toContain('Will be deleted in 3 days')
    expect(store.toasts.at(-1)).toMatchObject({ kind: 'error' })
    expect(wrapper.get('button').attributes('disabled')).toBeUndefined()

    patch = () => Response.json({ message: {} })
    await keep()
    expect(wrapper.text()).toBe('')
  })

  it('asks for the date again each time it is shown, not trusting the cached email', async () => {
    await store.fetchMessageBody('m1')
    lookup = () => Response.json({ expiry_type: 'promotion', expires_at: null })
    await open()
    expect(wrapper.text()).toBe('')
  })

  // Opened as it arrived, an email has not been classified yet.
  it('appears on an email that was first read before it was classified', async () => {
    Object.assign(payload, { expiry_type: null, expires_at: null })
    await store.fetchMessageBody('m1')
    lookup = () => Response.json({ expiry_type: 'code', expires_at: at(30) })
    await open()
    expect(wrapper.text()).toContain('Will be deleted in 2 days')
    expect(wrapper.text()).toContain('Verification code')
  })

  it.each([
    ['a Worker without the lookup', () => new Response(null, { status: 404 })],
    ['a failed lookup', () => Promise.reject(new Error('offline'))],
  ])('keeps what came with the email after %s', async (_name, answer) => {
    lookup = answer
    await open()
    expect(wrapper.text()).toContain('Will be deleted in 3 days')
  })

  it('asks nothing while the email itself is still loading', async () => {
    wrapper = mount(ExpiryNotice, { props: { messageId: 'm1' } })
    await flushPromises()
    expect(fetch).not.toHaveBeenCalled()
    await store.fetchMessageBody('m1')
    await flushPromises()
    expect(wrapper.text()).toContain('Will be deleted in 3 days')
  })

  it('lets only the latest answer for an email count', async () => {
    await open()
    const answers = []
    lookup = () => new Promise((resolve) => answers.push(resolve))
    for (const id of ['m2', 'm1', 'm2', 'm1']) await wrapper.setProps({ messageId: id })
    await flushPromises()
    answers[1](Response.json({ expiry_type: 'promotion', expires_at: null }))
    await flushPromises()
    answers[0](Response.json({ expiry_type: 'promotion', expires_at: at(200) }))
    await flushPromises()
    expect(wrapper.text()).toBe('')
  })

  it('leaves the rest of the cached email alone', async () => {
    await store.fetchMessageBody('m1')
    store.replaceMessageBody('m1', { unsubscribeFailed: true })
    await open()
    expect(store.messageBodyById('m1')).toMatchObject({ unsubscribeFailed: true, text: 'Sale' })
    expect(fetch.mock.calls.filter(([url]) => !String(url).includes('/expiry'))).toHaveLength(1)
  })

  it('is not brought back by a read that was already under way', async () => {
    await open()
    let answer
    lookup = () =>
      new Promise((resolve) => {
        answer = () => resolve(Response.json({ expiry_type: 'promotion', expires_at: at(60) }))
      })
    wrapper.unmount()
    wrapper = mount(ExpiryNotice, { props: { messageId: 'm1' } })
    await flushPromises()
    await wrapper.get('button').trigger('click')
    await flushPromises()
    answer()
    await flushPromises()
    expect(wrapper.text()).toBe('')
  })
})
