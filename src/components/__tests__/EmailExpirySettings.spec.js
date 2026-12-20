import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import EmailExpirySettings from '../EmailExpirySettings.vue'
import { setAuth0Client } from '../../auth0-client'
import { EMAILS_API_URL } from '../../lib/apiWorkers'
import { useToastStore } from '../../stores/toasts'

const OFF = {
  code: { enabled: false, days: 1 },
  promotion: { enabled: false, days: 14 },
  other: { enabled: false, days: 7 },
}

describe('EmailExpirySettings', () => {
  let wrapper
  let respond

  beforeEach(() => {
    setActivePinia(createPinia())
    setAuth0Client({ getAccessTokenSilently: async () => 'token' })
    // Like the Worker, a save changes the types it names and answers with all three.
    respond = ({ body }) =>
      Response.json({ expiry: { ...OFF, ...body?.expiry }, minDays: 1, maxDays: 365 })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, { method, body }) => respond({ method, body: body && JSON.parse(body) })),
    )
  })
  afterEach(() => {
    wrapper?.unmount()
    setAuth0Client(null)
    vi.unstubAllGlobals()
  })

  async function open() {
    wrapper = mount(EmailExpirySettings)
    await flushPromises()
  }
  const toggle = (name) => wrapper.get(`input[type="checkbox"][aria-label="Delete ${name}"]`)
  const days = (name) => wrapper.get(`input[aria-label="Days to keep ${name}"]`)
  const save = () => wrapper.get('button[type="submit"]')
  const submit = async () => {
    await wrapper.get('form').trigger('submit')
    await flushPromises()
  }

  it('starts with everything off and nothing to save', async () => {
    await open()
    expect(toggle('verification codes').element.checked).toBe(false)
    expect(days('promotions').element.value).toBe('14')
    expect(days('promotions').attributes('disabled')).toBeDefined()
    expect(save().attributes('disabled')).toBeDefined()
  })

  it('saves what was changed', async () => {
    await open()
    await toggle('promotions').setValue(true)
    await days('promotions').setValue('30')
    await submit()
    expect(fetch).toHaveBeenLastCalledWith(
      `${EMAILS_API_URL}/emails/expiry`,
      expect.objectContaining({
        method: 'PUT',
        // Only the type that changed, so a change made in another tab stays.
        body: JSON.stringify({ expiry: { promotion: { enabled: true, days: 30 } } }),
      }),
    )
    expect(useToastStore().toasts.at(-1).message).toBe('Email expiry settings saved.')
    expect(save().attributes('disabled')).toBeDefined()
  })

  it.each(['0', '366', '1.5', ''])('refuses %j days without calling the server', async (value) => {
    await open()
    await toggle('verification codes').setValue(true)
    await days('verification codes').setValue(value)
    fetch.mockClear()
    await submit()
    expect(wrapper.get('[role="alert"]').text()).toBe('Enter a whole number of days from 1 to 365.')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('ignores an unusable number on a type that was switched off again', async () => {
    await open()
    await toggle('promotions').setValue(true)
    await days('promotions').setValue('')
    await toggle('promotions').setValue(false)
    await toggle('verification codes').setValue(true)
    await submit()
    expect(JSON.parse(fetch.mock.lastCall[1].body)).toEqual({
      expiry: { code: { enabled: true, days: 1 } },
    })
  })

  it('keeps the changes when saving fails', async () => {
    await open()
    await toggle('verification codes').setValue(true)
    respond = () => new Response(null, { status: 500 })
    await submit()
    expect(wrapper.get('[role="alert"]').text()).toBe('Could not save. Please try again.')
    expect(toggle('verification codes').element.checked).toBe(true)
    expect(save().attributes('disabled')).toBeUndefined()
  })

  it('offers no form until the settings have loaded', async () => {
    const loaded = respond
    respond = () => new Response(null, { status: 404 })
    await open()
    expect(wrapper.find('form').exists()).toBe(false)
    respond = loaded
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(wrapper.find('form').exists()).toBe(true)
  })
})
