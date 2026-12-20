// The bulk bar's chunk is fetched once the inbox is idle, so the first tick
// shows it straight away rather than waiting on (or failing) a fetch.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises } from '@vue/test-utils'

import { useInboxStore } from '../../stores/inbox'
import { HOUR, mountView, makeEmail, setupInboxViewTests } from './inboxViewHarness'

setupInboxViewTests()

describe('TraditionalInboxView bulk bar prefetch', () => {
  let idleTasks

  beforeEach(() => {
    setActivePinia(createPinia())
    const store = useInboxStore()
    store.traditionalEmails = [makeEmail('today-1', Date.now() - HOUR)]
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
    idleTasks = []
    vi.stubGlobal('requestIdleCallback', (task) => idleTasks.push(task))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function tickFirstRow(wrapper) {
    await wrapper.find('.ni-row .ni-checkbox').trigger('click')
    return wrapper.find('.ni-bulk-bar').exists()
  }

  it('asks for the bulk bar once the inbox is idle after mounting', async () => {
    const wrapper = mountView()
    expect(idleTasks).toHaveLength(1)
    wrapper.unmount()
  })

  it('shows the bar on the first tick once the idle prefetch has landed', async () => {
    const wrapper = mountView()
    idleTasks[0]()
    await flushPromises()

    expect(await tickFirstRow(wrapper)).toBe(true)
    expect(wrapper.find('.ni-bulk-bar').text()).toContain('1 selected')
    wrapper.unmount()
  })

  it('still loads the bar on first tick when the inbox never went idle', async () => {
    const wrapper = mountView()

    expect(await tickFirstRow(wrapper)).toBe(false)
    await vi.waitFor(() => expect(wrapper.find('.ni-bulk-bar').exists()).toBe(true))
    wrapper.unmount()
  })

  it('does not prefetch it for a reader-only mount, which has no list to select from', () => {
    const wrapper = mountView({ props: { readerOnly: true } })
    expect(idleTasks).toHaveLength(0)
    wrapper.unmount()
  })
})
