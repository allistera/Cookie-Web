import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setCalendarsOwner } from '../../composables/calendarOwner'
import { dailyEventsKey } from '../../composables/useDailyNote'
import { useInboxStore } from '../../stores/inbox'
import { useTaskItemsStore } from '../../stores/taskItems'
import DailyJournal from '../DailyJournal.vue'

const date = new Date(2026, 9, 13)
const mail = (subject) =>
  Response.json({
    emails: [{ id: 'one', subject, from_name: 'Ada', sent_at: date.toISOString() }],
    truncated: false,
  })

function render() {
  return mount(DailyJournal, {
    props: { date, ready: true },
    global: {
      provide: { [dailyEventsKey]: { rows: [], refresh: vi.fn() } },
      stubs: { RouterLink: RouterLinkStub },
    },
  })
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.spyOn(useInboxStore(), 'authHeaders').mockResolvedValue({})
  vi.spyOn(useTaskItemsStore(), 'request').mockResolvedValue({ items: [] })
})
afterEach(() => {
  setCalendarsOwner(null)
  vi.unstubAllGlobals()
})

it('isolates a mail failure, retries just that section and expands long lists', async () => {
  const request = useTaskItemsStore().request
  request.mockResolvedValue({ items: [1, 2, 3].map((id) => ({ id, content: 'Task ' + id })) })
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(mail('<b>Subject</b>')),
  )
  const wrapper = render()
  await flushPromises()
  expect(wrapper.text()).toContain('Task 1')
  expect(wrapper.text()).not.toContain('Task 3')
  expect(wrapper.text()).toContain('Nothing scheduled')
  await wrapper.get('[aria-label="Tasks due"] .more').trigger('click')
  expect(wrapper.text()).toContain('Task 3')
  await wrapper.get('footer button').trigger('click')
  expect(wrapper.emitted('reflect')).toHaveLength(1)
  await wrapper.get('[aria-label="Significant emails"] button').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('<b>Subject</b>')
  expect(request).toHaveBeenCalledTimes(1)
  wrapper.unmount()
})

it('discards late mail when moving between dates and switching accounts', async () => {
  const old = Promise.withResolvers()
  const other = Promise.withResolvers()
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(mail('Second day'))
      .mockReturnValueOnce(other.promise)
      .mockResolvedValueOnce(mail('New account')),
  )
  const wrapper = render()
  await flushPromises()
  await wrapper.setProps({ date: new Date(2026, 9, 14) })
  await flushPromises()
  old.resolve(mail('First day'))
  await flushPromises()
  expect(wrapper.text()).toContain('Second day')
  expect(wrapper.text()).not.toContain('First day')
  await wrapper.get('[aria-label="Refresh journal"]').trigger('click')
  await flushPromises()
  setCalendarsOwner('next')
  await flushPromises()
  other.resolve(mail('Old account'))
  await flushPromises()
  expect(wrapper.text()).toContain('New account')
  expect(wrapper.text()).not.toContain('Old account')
  wrapper.unmount()
})
