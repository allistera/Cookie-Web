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

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW })
    setActivePinia(createPinia())
    setAuth0Client({ getAccessTokenSilently: async () => 'token' })
    store = useInboxStore()
    payload = { body_text: 'Sale', expiry_type: 'promotion', expires_at: at(60) }
    patch = () => Response.json({ message: {} })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, { method } = {}) =>
        method === 'PATCH' ? patch() : Response.json(payload),
      ),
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

  it('checks the date again each time a short-lived email is opened', async () => {
    await open()
    payload.expires_at = null
    await store.fetchMessageBody('m1')
    await flushPromises()
    expect(wrapper.text()).toBe('')
  })

  it('is not brought back by a read that was already under way', async () => {
    await open()
    let answer
    const stale = { ...payload }
    fetch.mockImplementationOnce(
      () => new Promise((resolve) => (answer = () => resolve(Response.json(stale)))),
    )
    await store.fetchMessageBody('m1')
    await flushPromises()
    await wrapper.get('button').trigger('click')
    await flushPromises()
    answer()
    await flushPromises()
    expect(wrapper.text()).toBe('')
  })
})
