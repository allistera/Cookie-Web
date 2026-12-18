import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import TaskDependencies from '../TaskDependencies.vue'
import { useTaskItemsStore } from '../../stores/taskItems'

const KEYS = { id: 'keys', content: 'Collect the keys', completedAt: null, blockedBy: [] }
const LEASE = { id: 'lease', content: 'Sign the lease', completedAt: null, blockedBy: [] }

let links
let calls
let refusal

beforeEach(() => {
  setActivePinia(createPinia())
  links = { blockedBy: [], blocking: [] }
  calls = []
  refusal = null
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, options = {}) => {
      const { searchParams } = new URL(url, 'http://localhost')
      const method = options.method ?? 'GET'
      calls.push({ method, search: searchParams.get('search'), body: options.body })
      if (method !== 'GET' && refusal) {
        return { ok: false, status: 409, json: async () => ({ error: refusal }) }
      }
      if (method === 'POST') {
        links = {
          ...links,
          blockedBy: [{ id: 'lease', content: 'Sign the lease', completedAt: null }],
        }
      }
      if (method === 'DELETE') links = { ...links, blockedBy: [] }
      if (method !== 'GET') return { ok: true, status: 200, json: async () => ({ ok: true }) }
      if (searchParams.get('search') !== null) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ tasks: [{ id: 'lease', content: 'Sign the lease' }] }),
        }
      }
      return { ok: true, status: 200, json: async () => links }
    }),
  )
})

async function mountSection() {
  const items = useTaskItemsStore()
  vi.spyOn(items, 'authHeaders').mockImplementation(async (extra = {}) => extra)
  items.items = [{ ...KEYS }, { ...LEASE }]
  const wrapper = mount(TaskDependencies, { props: { taskId: 'keys' }, attachTo: document.body })
  await flushPromises()
  return { wrapper, items }
}

describe('TaskDependencies', () => {
  it('lists what the task is blocked by and what it blocks', async () => {
    links = {
      blockedBy: [
        { id: 'lease', content: 'Sign the lease', completedAt: null },
        { id: 'old', content: 'Find a flat', completedAt: '2026-12-01T10:00:00Z' },
      ],
      blocking: [{ id: 'move', content: 'Move in', completedAt: null }],
    }
    const { wrapper } = await mountSection()

    const blockedBy = wrapper.find('[aria-label="Blocked by"]')
    expect(blockedBy.findAll('li')).toHaveLength(2)
    expect(blockedBy.find('.task-dep-open.done').text()).toContain('Find a flat')
    expect(wrapper.find('[aria-label="Blocking"]').text()).toContain('Move in')

    await blockedBy.find('.task-dep-open').trigger('click')
    expect(wrapper.emitted('open')).toEqual([['lease']])
  })

  it('shows only the way to add one when nothing is linked', async () => {
    const { wrapper } = await mountSection()
    expect(wrapper.find('[aria-label="Blocked by"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="Blocking"]').exists()).toBe(false)
    expect(wrapper.find('.add-dep-btn').text()).toContain('Add a task this is blocked by')
  })

  it('searches open tasks and blocks the task on the one picked', async () => {
    const { wrapper, items } = await mountSection()

    await wrapper.find('.add-dep-btn').trigger('click')
    await flushPromises()
    await wrapper.find('.task-dep-result').trigger('click')
    await flushPromises()

    expect(calls.find((call) => call.method === 'POST')).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ taskId: 'keys', blockerId: 'lease' }),
    })
    expect(wrapper.find('[aria-label="Blocked by"]').text()).toContain('Sign the lease')
    // The list row follows without another read.
    expect(items.itemById('keys').blockedBy).toEqual([{ id: 'lease', content: 'Sign the lease' }])
    expect(items.itemById('lease').isBlocking).toBe(true)
    expect(wrapper.find('.task-dep-search').exists()).toBe(false)
  })

  it('says why a link was refused and adds nothing', async () => {
    refusal = 'That task is already waiting on this one, so neither could start'
    const { wrapper, items } = await mountSection()

    await wrapper.find('.add-dep-btn').trigger('click')
    await flushPromises()
    await wrapper.find('.task-dep-result').trigger('click')
    await flushPromises()

    expect(wrapper.find('[role="alert"]').text()).toBe(refusal)
    expect(items.itemById('keys').blockedBy).toEqual([])
    expect(wrapper.find('[aria-label="Blocked by"]').exists()).toBe(false)
  })

  it('stops waiting on a task', async () => {
    links = {
      blockedBy: [{ id: 'lease', content: 'Sign the lease', completedAt: null }],
      blocking: [],
    }
    const { wrapper, items } = await mountSection()
    items.itemById('keys').blockedBy = [{ id: 'lease', content: 'Sign the lease' }]

    await wrapper.find('[aria-label="Stop waiting on Sign the lease"]').trigger('click')
    await flushPromises()

    expect(calls.some((call) => call.method === 'DELETE')).toBe(true)
    expect(items.itemById('keys').blockedBy).toEqual([])
    expect(wrapper.find('[aria-label="Blocked by"]').exists()).toBe(false)
  })

  it('shows nothing against a Worker from before the feature', async () => {
    fetch.mockImplementation(async () => ({ ok: false, status: 404, json: async () => ({}) }))
    const { wrapper } = await mountSection()
    expect(wrapper.find('[data-testid="task-dependencies"]').exists()).toBe(false)
    expect(wrapper.find('.add-dep-btn').exists()).toBe(false)
  })

  it('says nothing when offline, and reports a refusal only until a load works', async () => {
    fetch.mockImplementation(async () => {
      throw new TypeError('Failed to fetch')
    })
    const { wrapper, items } = await mountSection()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.find('.add-dep-btn').exists()).toBe(true)

    fetch.mockImplementation(async () => ({ ok: false, status: 500, json: async () => ({}) }))
    items.dependencyRevision += 1
    await flushPromises()
    expect(wrapper.find('[role="alert"]').text()).toContain('Could not load')

    fetch.mockImplementation(async () => ({ ok: true, status: 200, json: async () => links }))
    items.dependencyRevision += 1
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('returns focus to the add button after a task is picked', async () => {
    const { wrapper } = await mountSection()
    await wrapper.find('.add-dep-btn').trigger('click')
    await flushPromises()
    await wrapper.find('.task-dep-result').trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.find('.add-dep-btn').element)
  })

  it('does not let a read begun before an add put the old lists back', async () => {
    const { wrapper, items } = await mountSection()
    // A slow read is in flight when the link is saved.
    let release
    fetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          // It answers with the lists as they were when it was asked.
          const stale = links
          release = () => resolve({ ok: true, status: 200, json: async () => stale })
        }),
    )
    items.dependencyRevision += 1
    await flushPromises()

    await wrapper.find('.add-dep-btn').trigger('click')
    await flushPromises()
    await wrapper.find('.task-dep-result').trigger('click')
    await flushPromises()
    release()
    await flushPromises()

    expect(wrapper.find('[aria-label="Blocked by"]').text()).toContain('Sign the lease')
  })

  it('keeps a saved link on screen, without an error, when the read after it fails', async () => {
    const { wrapper } = await mountSection()
    await wrapper.find('.add-dep-btn').trigger('click')
    await flushPromises()
    const answer = fetch.getMockImplementation()
    fetch.mockImplementation(async (url, options = {}) =>
      (options.method ?? 'GET') === 'GET'
        ? { ok: false, status: 500, json: async () => ({}) }
        : answer(url, options),
    )
    await wrapper.find('.task-dep-result').trigger('click')
    await flushPromises()

    expect(wrapper.find('[aria-label="Blocked by"]').text()).toContain('Sign the lease')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('reads its lists again when a blocker is completed elsewhere', async () => {
    const { items } = await mountSection()
    const before = calls.length
    items.releaseBlocker('lease')
    await flushPromises()
    expect(calls.length).toBe(before + 1)
  })
})
