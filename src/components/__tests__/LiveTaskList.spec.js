import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import LiveTaskList from '../LiveTaskList.vue'
import { useProjectsStore } from '../../stores/projects'
import { useTaskItemsStore } from '../../stores/taskItems'
import { useTaskFiltersStore } from '../../stores/taskFilters'
import { useToastStore } from '../../stores/toasts'
import { SOMEDAY } from '../../features/tasks/taskSomeday'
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

it('creates a task in the selected project without polluting Tasks state', async () => {
  const created = {
    id: 'new-1',
    content: 'Book review',
    projectId: work.id,
    dueDate: '2026-12-30',
    priority: 2,
  }
  request.mockResolvedValue({ items: [first] })
  const createItem = vi.spyOn(tasks, 'createItem').mockResolvedValue(created)
  await render(work.id)

  await wrapper.get('button[aria-label="Add task"]').trigger('click')
  const form = wrapper.get('form.add-form')
  await form.get('input[type="text"]').setValue('  Book review  ')
  await form.get('input[type="date"]').setValue('2026-12-30')
  await form.get('select[aria-label="Priority"]').setValue('2')
  await form.trigger('submit')
  await flushPromises()

  expect(createItem).toHaveBeenCalledWith({
    content: 'Book review',
    projectId: work.id,
    dueDate: '2026-12-30',
    priority: 2,
  })
  expect(wrapper.text()).toContain('Book review')
  expect(form.get('input[type="text"]').element.value).toBe('')
  expect(tasks.loadedProject).toBe('other')
  expect(tasks.items).toEqual([{ id: 'elsewhere' }])
})

it('defaults new tasks in Inbox and saved filters to null projectId and notifies when filtered out', async () => {
  request.mockResolvedValue({ items: [] })
  const createItem = vi.spyOn(tasks, 'createItem').mockResolvedValue({
    id: 'new-2',
    content: 'Low priority note',
    projectId: null,
    priority: 4,
  })
  const notify = vi.spyOn(useToastStore(), 'notify')
  await render('filter:urgent')

  await wrapper.get('button[aria-label="Add task"]').trigger('click')
  const form = wrapper.get('form.add-form')
  await form.get('input[type="text"]').setValue('Low priority note')
  await form.trigger('submit')
  await flushPromises()

  expect(createItem).toHaveBeenCalledWith({
    content: 'Low priority note',
    projectId: null,
  })
  expect(wrapper.text()).not.toContain('Low priority note')
  expect(notify).toHaveBeenCalledWith('Task added to Inbox.', 'info')
})

it('validates blank titles and keeps the draft when creating fails', async () => {
  request.mockResolvedValue({ items: [] })
  const createItem = vi.spyOn(tasks, 'createItem').mockResolvedValue(null)
  await render('inbox')

  await wrapper.get('button[aria-label="Add task"]').trigger('click')
  const form = wrapper.get('form.add-form')
  await form.trigger('submit')
  expect(createItem).not.toHaveBeenCalled()
  expect(form.get('[role=alert]').text()).toContain('Task name is required')

  await form.get('input[type="text"]').setValue('Draft survives')
  await form.trigger('submit')
  await flushPromises()
  expect(createItem).toHaveBeenCalledWith({ content: 'Draft survives', projectId: null })
  expect(form.get('input[type="text"]').element.value).toBe('Draft survives')
  expect(form.get('[role=alert]').text()).toContain('Couldn’t add task')
})

it('edits only changed fields via detached patchItem and leaves Tasks state untouched', async () => {
  const task = {
    id: 't1',
    content: 'Review drawings',
    description: 'Old notes',
    dueDate: '2026-12-28',
    priority: 4,
    projectId: work.id,
  }
  const updated = {
    ...task,
    content: 'Review final drawings',
    description: 'Updated notes',
    dueDate: '2026-12-31',
    priority: 1,
  }
  request.mockResolvedValue({ items: [task] })
  const patchItem = vi.spyOn(tasks, 'patchItem').mockResolvedValue(updated)
  await render(work.id)

  await wrapper.get(`button[aria-label="Edit ${task.content}"]`).trigger('click')
  const form = wrapper.get('form.edit-form')
  await form.get('input[type="text"]').setValue('Review final drawings')
  await form.get('textarea').setValue('Updated notes')
  await form.get('input[type="date"]').setValue('2026-12-31')
  await form.get('select[aria-label="Priority"]').setValue('1')
  await form.trigger('submit')
  await flushPromises()

  expect(patchItem).toHaveBeenCalledWith(
    task.id,
    {
      content: 'Review final drawings',
      description: 'Updated notes',
      priority: 1,
      dueDate: '2026-12-31',
    },
    {
      content: 'Review final drawings',
      description: 'Updated notes',
      priority: 1,
      dueDate: '2026-12-31',
    },
    'Couldn’t update task.',
    { detached: task, reload: false },
  )
  expect(wrapper.find('form.edit-form').exists()).toBe(false)
  expect(wrapper.text()).toContain('Review final drawings')
  expect(tasks.loadedProject).toBe('other')
  expect(tasks.items).toEqual([{ id: 'elsewhere' }])
})

it('preserves Someday dates unless cleared, removes moved tasks, and handles failed/cancelled edits', async () => {
  const somedayTask = {
    id: 's1',
    content: 'Someday task',
    dueDate: SOMEDAY,
    priority: 4,
    projectId: work.id,
  }
  const childTask = {
    id: 'c1',
    content: 'Child task',
    parentId: 'parent-1',
    projectId: work.id,
  }
  const repeatTask = {
    id: 'r1',
    content: 'Standup',
    dueDate: '2026-12-28',
    recurrence: 'every day',
    projectId: work.id,
  }
  request.mockResolvedValue({ items: [somedayTask, childTask, repeatTask] })
  const patchItem = vi.spyOn(tasks, 'patchItem')
  const notify = vi.spyOn(useToastStore(), 'notify')
  await render(work.id)

  // Editing only title on a Someday task must not clear dueDate.
  patchItem.mockResolvedValueOnce({ ...somedayTask, content: 'Someday renamed' })
  await wrapper.get('button[aria-label="Edit Someday task"]').trigger('click')
  let form = wrapper.get('form.edit-form')
  expect(form.get('input[type="date"]').element.value).toBe('')
  await form.get('input[type="text"]').setValue('Someday renamed')
  await form.trigger('submit')
  await flushPromises()
  expect(patchItem).toHaveBeenLastCalledWith(
    somedayTask.id,
    { content: 'Someday renamed' },
    { content: 'Someday renamed' },
    'Couldn’t update task.',
    { detached: somedayTask, reload: false },
  )

  // Sub-tasks disable the project selector.
  await wrapper.get('button[aria-label="Edit Child task"]').trigger('click')
  form = wrapper.get('form.edit-form')
  expect(form.get('select[aria-label="Project"]').attributes('disabled')).toBeDefined()
  await form.trigger('keydown.escape')
  expect(wrapper.find('form.edit-form').exists()).toBe(false)

  // Clearing dueDate on a repeating task clears recurrence locally.
  patchItem.mockResolvedValueOnce({ ...repeatTask, dueDate: null, recurrence: null })
  await wrapper.get('button[aria-label="Edit Standup"]').trigger('click')
  form = wrapper.get('form.edit-form')
  await form.get('button[aria-label="Clear due date"]').trigger('click')
  expect(form.text()).toContain('Clearing the date stops repeating')
  await form.trigger('submit')
  await flushPromises()
  expect(patchItem).toHaveBeenLastCalledWith(
    repeatTask.id,
    { dueDate: null, recurrence: null },
    { dueDate: null },
    'Couldn’t update task.',
    { detached: repeatTask, reload: false },
  )
  expect(wrapper.find('.repeat').exists()).toBe(false)

  // Moving a task to Inbox removes it from the project list and notifies.
  patchItem.mockResolvedValueOnce({ ...somedayTask, content: 'Someday renamed', projectId: null })
  await wrapper.get('button[aria-label="Edit Someday renamed"]').trigger('click')
  form = wrapper.get('form.edit-form')
  await form.get('select[aria-label="Project"]').setValue('inbox')
  await form.trigger('submit')
  await flushPromises()
  expect(wrapper.text()).not.toContain('Someday renamed')
  expect(notify).toHaveBeenCalledWith('Task moved to Inbox.', 'info')

  // Save failure keeps the editor open.
  patchItem.mockResolvedValueOnce(null)
  await wrapper.get('button[aria-label="Edit Child task"]').trigger('click')
  form = wrapper.get('form.edit-form')
  await form.get('input[type="text"]').setValue('Keep my draft')
  await form.trigger('submit')
  await flushPromises()
  expect(wrapper.find('form.edit-form').exists()).toBe(true)
  expect(form.get('input[type="text"]').element.value).toBe('Keep my draft')
  expect(form.get('[role=alert]').text()).toContain('Couldn’t update task')

  // Switching list source closes the open form.
  await wrapper.get('select[aria-label="Task list source"]').setValue('inbox')
  await flushPromises()
  expect(wrapper.find('form.edit-form').exists()).toBe(false)
})
