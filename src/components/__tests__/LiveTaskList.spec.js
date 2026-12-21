import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import LiveTaskList from '../LiveTaskList.vue'
import { useProjectsStore } from '../../stores/projects'
import { useTaskItemsStore } from '../../stores/taskItems'
import { useTaskFiltersStore } from '../../stores/taskFilters'
import { localToday } from '../../lib/localDate'

const work = { id: 'work', name: 'Work', parentId: null }
const first = { id: '1', content: 'Review drawings' }
const next = { id: '2', content: 'Send notes' }
let tasks
let wrapper
let request

async function render(source) {
  wrapper = mount(LiveTaskList, {
    props: { initial: { source, label: 'Previous name' } },
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
  await flushPromises()
}

beforeEach(() => {
  setActivePinia(createPinia())
  useProjectsStore().$patch({ isLoaded: true, projects: [work] })
  useTaskFiltersStore().applyDocument({
    revision: 2,
    filters: [{ id: 'urgent', name: 'Urgent', query: 'p1' }],
  })
  tasks = useTaskItemsStore()
  tasks.loadedProject = 'other'
  tasks.items = [{ id: 'elsewhere' }]
  request = vi.spyOn(tasks, 'request')
})

afterEach(() => {
  wrapper?.unmount()
  vi.restoreAllMocks()
})

it('ignores a late response from a previous project and keeps Tasks on its own list', async () => {
  const pending = Promise.withResolvers()
  request
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ items: [{ ...next, parentId: 'parent' }] })
  await render('work')
  await wrapper.get('select').setValue('filter:urgent')
  await flushPromises()
  expect(request).toHaveBeenLastCalledWith('GET', {
    params: '?project=filter%3Aurgent&view=page&date=' + localToday(),
  })
  expect(wrapper.emitted('select')).toEqual([['filter:urgent', 'Urgent']])
  pending.resolve({ items: [first] })
  await flushPromises()
  expect(wrapper.text()).toContain(next.content)
  expect(wrapper.text()).not.toContain(first.content)
  expect(tasks.loadedProject).toBe('other')
  expect(tasks.items).toEqual([{ id: 'elsewhere' }])
})

it('only reads known sources, and clears the old rows if a project disappears', async () => {
  request.mockResolvedValue({ items: [first] })
  await render('missing')
  expect(wrapper.get('[role=status]').text()).toContain('unavailable')
  expect(request).not.toHaveBeenCalled()
  await wrapper.get('select').setValue(work.id)
  await flushPromises()
  expect(wrapper.text()).toContain(first.content)
  useProjectsStore().projects = []
  await flushPromises()
  expect(wrapper.text()).not.toContain(first.content)
  expect(wrapper.get('option:disabled[value=work]').text()).toBe('Work')
})

it('paginates without duplicate, completed or divider rows and refreshes the pages already in view', async () => {
  request.mockImplementation(async (_, { params }) =>
    params.includes('after=page%2B2')
      ? { items: [first, next] }
      : {
          items: [first, { id: 'd', kind: 'divider' }, { id: 'done', completedAt: '2026-11-26' }],
          nextCursor: 'page+2',
        },
  )
  await render('inbox')
  expect(wrapper.findAll('li')).toHaveLength(1)
  await wrapper.get('p button').trigger('click')
  await flushPromises()
  expect(wrapper.findAll('li')).toHaveLength(2)
  tasks.invalidateHistory()
  await flushPromises()
  expect(request).toHaveBeenCalledTimes(4)
  expect(wrapper.findAll('li')).toHaveLength(2)
  expect(wrapper.emitted('select')).toBeUndefined()
})

it('retries failed reads, passes the occurrence to the shared completion action and keeps failed ticks visible', async () => {
  const task = { ...first, recurrence: 'every day', dueDate: localToday() }
  request.mockRejectedValueOnce(new Error()).mockResolvedValue({ items: [task] })
  const complete = vi.spyOn(tasks, 'setCompleted').mockResolvedValue(null)
  await render('inbox')
  await wrapper.get('[role=alert] button').trigger('click')
  await flushPromises()
  await wrapper.get('[role=checkbox]').trigger('click')
  await flushPromises()
  expect(complete).toHaveBeenCalledWith(first.id, true, { row: task })
  expect(wrapper.get('[role=checkbox]').attributes('disabled')).toBeUndefined()
  expect(wrapper.text()).toContain(task.content)
})
