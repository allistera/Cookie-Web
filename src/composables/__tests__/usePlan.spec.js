import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useCalendarStore } from '../../stores/calendar'
import { useInboxStore } from '../../stores/inbox'
import { useProjectsStore } from '../../stores/projects'
import { useTaskItemsStore } from '../../stores/taskItems'
import { usePlan } from '../usePlan'

const TASK = { id: 't1', kind: 'task', content: 'Water plants', completedAt: null }
const Consumer = { setup: () => usePlan(), template: '<div />' }

describe('usePlan', () => {
  let wrapper
  let treeReads
  let eventReads
  let answerEvents
  beforeEach(async () => {
    setActivePinia(createPinia())
    treeReads = 0
    eventReads = 0
    answerEvents = async () => Response.json({ events: [] })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(useInboxStore(), 'authHeaders').mockResolvedValue({})
    vi.spyOn(useTaskItemsStore(), 'authHeaders').mockResolvedValue({})
    vi.spyOn(useProjectsStore(), 'loadProjects').mockResolvedValue(true)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input)
        if (url.includes('view=tree')) {
          treeReads += 1
          return Response.json({ items: [TASK] })
        }
        if (url.includes('/calendar-events?')) {
          eventReads += 1
          return answerEvents()
        }
        if (url.includes('/calendars')) return Response.json({ calendars: [] })
        return Response.json({ item: TASK })
      }),
    )
  })
  afterEach(() => {
    wrapper?.unmount()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const open = async () => {
    wrapper = mount(Consumer)
    await settle()
    expect([treeReads, eventReads]).toEqual([1, 1])
  }
  // A reload after an edit waits for a timer, which flushing promises alone may
  // not reach; a longer timer set afterwards always fires after it.
  const settle = async () => {
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 10))
    await flushPromises()
  }
  const edit = () =>
    useTaskItemsStore().request('PATCH', { body: { id: TASK.id, content: 'Water ferns' } })

  it('reads the tasks once, and no events, after an edit in the projects tree', async () => {
    await open()
    // The tree asks for a reload after the write that Plan also sees itself.
    await edit()
    wrapper.vm.reloadTasks()
    await settle()
    expect([treeReads, eventReads]).toEqual([2, 1])
    expect(wrapper.vm.loading).toBe(false)
  })

  it('reads the events again after an edit when they could not be read before', async () => {
    answerEvents = async () => new Response('{}', { status: 500 })
    await open()
    expect(wrapper.vm.incomplete).toBe(true)
    answerEvents = async () => Response.json({ events: [] })
    await edit()
    await settle()
    expect(eventReads).toBe(2)
    expect(wrapper.vm.incomplete).toBe(false)
  })

  it('keeps the events of a load that an edit overtakes', async () => {
    let finish
    const event = { id: 'e1', title: 'Workshop', date: '2026-12-31', start: '10:00', duration: 30 }
    answerEvents = () => new Promise((resolve) => (finish = resolve))
    wrapper = mount(Consumer)
    await settle()
    const first = finish
    answerEvents = async () => Response.json({ events: [event] })
    await edit()
    await settle()
    first(Response.json({ events: [event] }))
    await settle()
    expect(useCalendarStore().events.map((row) => row.id)).toEqual(['e1'])
    expect(wrapper.vm.incomplete).toBe(false)
    expect(wrapper.vm.loading).toBe(false)
  })

  it('reads both again when the whole plan is reloaded', async () => {
    await open()
    wrapper.vm.reload()
    await settle()
    expect([treeReads, eventReads]).toEqual([2, 2])
  })
})
