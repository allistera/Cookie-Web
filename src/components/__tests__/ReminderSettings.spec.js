import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'
import { useInboxStore } from '../../stores/inbox'
import { NOTIFICATIONS_API_URL } from '../../lib/apiWorkers'
import ReminderSettings from '../ReminderSettings.vue'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('saves each reminder choice with the saved zone and restores the switch if saving fails', async () => {
  setActivePinia(createPinia())
  const store = useInboxStore()
  store.userId = 'user-1'
  vi.spyOn(store, 'authHeaders').mockResolvedValue({})
  const settings = { eventMinutes: null, taskDue: false, timeZone: 'Asia/Tokyo' }
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(Response.json(settings))
      .mockResolvedValueOnce(Response.json({ ...settings, eventMinutes: 15 }))
      .mockResolvedValueOnce(Response.json({}, { status: 500 })),
  )
  const wrapper = mount(ReminderSettings)
  const lead = wrapper.get('select')
  await vi.waitFor(() => expect(lead.element.disabled).toBe(false))
  expect(lead.element.value).toBe('')
  await lead.setValue('15')
  await flushPromises()
  expect(fetch).toHaveBeenLastCalledWith(
    `${NOTIFICATIONS_API_URL}/reminders`,
    expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ ...settings, eventMinutes: 15 }),
    }),
  )
  const task = wrapper.get('input')
  await task.setValue(true)
  await flushPromises()
  expect(JSON.parse(fetch.mock.calls.at(-1)[1].body)).toEqual({
    ...settings,
    eventMinutes: 15,
    taskDue: true,
  })
  expect(task.element.checked).toBe(false)
  expect(wrapper.get('[role="alert"]').text()).toContain('Could not save')
  wrapper.unmount()
})
