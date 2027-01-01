import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import ShareAvailability from '../ShareAvailability.vue'
import { useInboxStore } from '../../stores/inbox'
import { setCalendarsOwner } from '../../composables/calendarOwner'
import { resetCalendarsStateForTests } from '../../composables/useCalendars'

const calendar = { id: '11111111-1111-1111-1111-111111111111', name: 'Work' }
let wrapper
let store
let fetchMock
const json = (body) => ({ ok: true, json: async () => body })

beforeEach(() => {
  setActivePinia(createPinia())
  store = useInboxStore()
  store.setComposeOwner('owner-a')
  resetCalendarsStateForTests()
  setCalendarsOwner('owner-a')
  vi.spyOn(store, 'authHeaders').mockResolvedValue({})
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value() {
      this.open = true
    },
  })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value() {
      this.open = false
    },
  })
  fetchMock = vi.fn().mockResolvedValueOnce(json({ calendars: [calendar] }))
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  wrapper?.unmount()
  delete HTMLDialogElement.prototype.showModal
  delete HTMLDialogElement.prototype.close
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function openDialog() {
  wrapper = mount(ShareAvailability, {
    attachTo: document.body,
    global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
  })
  await wrapper.get('button').trigger('click')
  await flushPromises()
  return new DOMWrapper(document.querySelector('dialog'))
}

describe('Share availability review', () => {
  it('uses saved working hours from Calendar settings without asking every time', async () => {
    fetchMock.mockReset().mockResolvedValueOnce(
      json({
        calendars: [calendar],
        workingHours: { days: [1, 2, 3, 4], start: '08:30', end: '16:00' },
      }),
    )
    const dialog = await openDialog()
    expect(dialog.text()).toContain('Working hours: Mon–Thu, 08:30–16:00')
    expect(dialog.find('input[type="time"]').exists()).toBe(false)
    await dialog.get('.availability-link-btn').trigger('click')
    const times = dialog.findAll('input[type="time"]')
    expect(times).toHaveLength(2)
    expect(times[0].element.value).toBe('08:30')
    expect(times[1].element.value).toBe('16:00')
  })

  it('requires a selected calendar and explicit interpretation consent', async () => {
    const dialog = await openDialog()
    expect(dialog.get('button[type="submit"]').attributes()).toHaveProperty('disabled')
    const inputs = dialog.findAll('input[type="checkbox"]')
    await inputs.at(-1).setValue(true)
    expect(dialog.get('button[type="submit"]').attributes()).not.toHaveProperty('disabled')
    await inputs[0].setValue(false)
    expect(dialog.get('button[type="submit"]').attributes()).toHaveProperty('disabled')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('insert')).toBeUndefined()
  })

  it('includes Google calendars when checking availability', async () => {
    const googleCalendar = {
      id: 'google:me@example.com',
      name: 'Personal',
      source: 'google',
    }
    fetchMock.mockReset().mockResolvedValueOnce(json({ calendars: [calendar, googleCalendar] }))
    fetchMock.mockResolvedValueOnce(
      json({
        complete: true,
        busy: [],
        sources: [],
        window: { start: Date.now(), end: Date.now() + 86_400_000 },
        checkedAt: new Date().toISOString(),
      }),
    )
    const dialog = await openDialog()
    expect(dialog.text()).toContain('Personal')
    await dialog.findAll('input[type="checkbox"]').at(-1).setValue(true)
    await dialog.get('form').trigger('submit')
    await flushPromises()
    const availabilityCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes('/calendar-availability'),
    )
    expect(JSON.parse(availabilityCall[1].body).calendarIds).toEqual([
      calendar.id,
      googleCalendar.id,
    ])
  })

  it('cannot suggest times after a failed fresh check', async () => {
    fetchMock.mockResolvedValueOnce(
      json({ complete: false, busy: [], sources: [], error: 'Availability is incomplete.' }),
    )
    const dialog = await openDialog()
    await dialog.findAll('input[type="checkbox"]').at(-1).setValue(true)
    await dialog.get('form').trigger('submit')
    await flushPromises()
    expect(dialog.get('[role="alert"]').text()).toBe('Availability is incomplete.')
    expect(dialog.find('.availability-slots').exists()).toBe(false)
    expect(wrapper.emitted('insert')).toBeUndefined()
  })

  it('closes on account change and ignores a late response from the previous account', async () => {
    let resolveOld
    fetchMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve
        }),
    )
    const dialog = await openDialog()
    await dialog.findAll('input[type="checkbox"]').at(-1).setValue(true)
    await dialog.get('form').trigger('submit')
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    setCalendarsOwner('owner-b')
    store.setComposeOwner('owner-b')
    await nextTick()
    resolveOld(
      json({ complete: true, busy: [], window: { start: Date.now(), end: Date.now() + 86400000 } }),
    )
    await flushPromises()
    expect(document.querySelector('dialog')).toBeNull()
    expect(wrapper.emitted('insert')).toBeUndefined()
    expect(wrapper.emitted('previewState')).toEqual([[true], [false]])
  })
})
