import { mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import EmailExpiryNotice from '../EmailExpiryNotice.vue'

afterEach(() => vi.useRealTimers())

it('updates the countdown while open and hides it when starred', async () => {
  vi.useFakeTimers()
  const expiresAt = new Date(Date.now() + 86400000 + 1000).toISOString()
  const wrapper = mount(EmailExpiryNotice, { props: { expiresAt } })
  expect(wrapper.get('time').text()).toBe('Will be deleted in 2 days')
  await vi.advanceTimersByTimeAsync(1000)
  expect(wrapper.get('time').text()).toBe('Will be deleted in 1 day')
  await wrapper.setProps({ email: { starred: true } })
  expect(wrapper.find('time').exists()).toBe(false)
  await wrapper.setProps({ email: { starred: false } })
  await vi.advanceTimersByTimeAsync(86400000)
  expect(wrapper.get('time').text()).toBe('Will be deleted shortly')
  await wrapper.setProps({ expiresAt: 'invalid' })
  expect(wrapper.find('time').exists()).toBe(false)
  wrapper.unmount()
})
