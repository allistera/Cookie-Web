import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'

import TasksView from '../TasksView.vue'
import { useProjectsStore } from '../../stores/projects'
import { localToday } from '../../lib/localDate'
import { addDays } from '../../features/tasks/taskFilters'
import { SOMEDAY } from '../../features/tasks/taskSomeday'
import { useTaskFiltersStore } from '../../stores/taskFilters'
import { useTaskItemsStore } from '../../stores/taskItems'
import { useTaskLabelsStore } from '../../stores/taskLabels'

let router

function mountView() {
  return mount(TasksView, { global: { plugins: [router] } })
}

beforeEach(async () => {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/tasks', name: 'tasks', component: { template: '<div />' } }],
  })
  await router.push('/tasks?project=p2')
  await router.isReady()
  setActivePinia(createPinia())
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => ({ items: [], projects: [], labels: [] }) })),
  )
  const projects = useProjectsStore()
  projects.projects = [
    { id: 'p1', parentId: null, name: 'Technical Projects', description: null },
    { id: 'p2', parentId: 'p1', name: 'Githup', description: null },
  ]
  projects.isLoaded = true
})

describe('TasksView', () => {
  it('only shows dated open promises without a task and keeps the row after a failed conversion', async () => {
    const items = useTaskItemsStore()
    vi.spyOn(items, 'authHeaders').mockResolvedValue({})
    const create = vi.spyOn(items, 'createItem').mockResolvedValue(null)
    const dueOn = addDays(localToday(), 1)
    const message = { id: 'mail', subject: 'Travel plans', from_name: 'Sam' }
    const promise = { id: 'open', status: 'open', quote: 'I will book the tickets', dueOn, message }
    const commitments = [
      promise,
      { ...promise, id: 'done', status: 'completed' },
      { ...promise, id: 'ignored', status: 'dismissed' },
      { ...promise, id: 'converted', taskId: 'task' },
      { ...promise, id: 'undated', dueOn: null },
      { ...promise, id: 'later', dueOn: addDays(localToday(), 7) },
    ]
    vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => ({ items: [], commitments }) })
    await router.push('/tasks?project=upcoming&layout=board')
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.findAll('.commitment-row')).toHaveLength(1)
    const tomorrow = wrapper.findAll('.task-day')[1]
    expect(tomorrow.text()).toContain('Waiting on Sam')
    await tomorrow.get('.commitment-row button').trigger('click')
    await flushPromises()
    expect(create).toHaveBeenCalledWith({
      content: promise.quote,
      dueDate: dueOn,
      sourceCommitmentId: 'open',
    })
    expect(tomorrow.get('.commitment-row button').element.disabled).toBe(false)
    await router.push('/tasks?project=inbox')
    await flushPromises()
    expect(wrapper.find('.commitment-row').exists()).toBe(false)
    wrapper.unmount()
  })

  it('switches between priority and label boards while keeping task actions available', async () => {
    const wrapper = mountView()
    await flushPromises()
    const items = useTaskItemsStore()
    items.items = [
      { id: 'a', content: 'Urgent task', priority: 1, labels: ['Work', 'Calls'] },
      { id: 'b', content: 'Unlabelled task', priority: 4, labels: [] },
      { id: 'd', kind: 'divider', content: '' },
      { id: 'child', parentId: 'a', content: 'Child task', priority: 2 },
    ]
    await wrapper.get('.display-layouts button:last-child').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.task-column')).toHaveLength(4)
    expect(wrapper.findAll('.task-column')[0].text()).toContain('Urgent task')
    expect(wrapper.findAll('.task-column')[3].text()).toContain('Unlabelled task')
    expect(wrapper.find('.task-divider').exists()).toBe(false)
    expect(wrapper.find('.task-board').text()).not.toContain('Child task')
    await wrapper.get('[aria-label="Group tasks by"]').setValue('labels')
    await flushPromises()
    expect(wrapper.findAll('.task-column-title').map((node) => node.text())).toEqual([
      'Calls 1',
      'Work 1',
      'No label 1',
    ])
    const complete = vi.spyOn(items, 'setCompleted').mockResolvedValue(null)
    await wrapper.get('[aria-label="Complete Urgent task"]').trigger('click')
    expect(complete).toHaveBeenCalledWith('a', true)
    await wrapper.get('.task-open').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toMatchObject({
      layout: 'board',
      group: 'labels',
      task: 'a',
    })
    await wrapper.get('.display-layouts button:first-child').trigger('click')
    await flushPromises()
    expect(wrapper.find('.task-board').exists()).toBe(false)
    expect(wrapper.find('.task-divider').exists()).toBe(true)
  })

  it('shows the ancestor chain and the project name', async () => {
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.get('.tasks-breadcrumb').text()).toContain('My Projects')
    expect(wrapper.get('.tasks-breadcrumb').text()).toContain('Technical Projects')
    expect(wrapper.get('.tasks-title').text()).toBe('Githup')
  })

  it('offers the description placeholder until one is written', async () => {
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.get('.tasks-description').text()).toBe('Add a description')
  })

  // Inbox is a rule, not a project row, so it has no ancestors to show.
  it('titles the Inbox without a breadcrumb chain', async () => {
    await router.push('/tasks?project=inbox')
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.get('.tasks-title').text()).toBe('Inbox')
    expect(wrapper.get('.tasks-breadcrumb').text()).not.toContain('Technical Projects')
  })

  it('defaults a bare /tasks route to Today and loads Today items', async () => {
    await router.push('/tasks')
    const items = useTaskItemsStore()
    const loadItems = vi.spyOn(items, 'loadItems').mockResolvedValue(null)
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.get('.tasks-title').text()).toBe('Today')
    expect(loadItems).toHaveBeenCalledWith('today')
  })

  it('renames the project from the title, submitting once on Enter then blur', async () => {
    const projects = useProjectsStore()
    const rename = vi.spyOn(projects, 'renameProject').mockResolvedValue(null)

    const wrapper = mountView()
    await flushPromises()
    await wrapper.get('.tasks-title').trigger('click')
    const input = wrapper.get('.tasks-title-input')
    await input.setValue('Renamed')
    await input.trigger('keydown.enter')
    await input.trigger('blur')

    expect(rename).toHaveBeenCalledTimes(1)
    expect(rename).toHaveBeenCalledWith('p2', 'Renamed')
  })

  it('writes a description from the placeholder on blur; Enter only makes a newline', async () => {
    const projects = useProjectsStore()
    const describeSpy = vi.spyOn(projects, 'describeProject').mockResolvedValue(null)

    const wrapper = mountView()
    await flushPromises()
    await wrapper.get('.tasks-description').trigger('click')
    const input = wrapper.get('.tasks-description-input')
    await input.setValue('What this project is for')
    await input.trigger('keydown.enter')
    expect(describeSpy).not.toHaveBeenCalled()
    await input.trigger('blur')

    expect(describeSpy).toHaveBeenCalledTimes(1)
    expect(describeSpy).toHaveBeenCalledWith('p2', 'What this project is for')
  })

  it('reaches the title and description edits from the keyboard', async () => {
    const wrapper = mountView()
    await flushPromises()

    const trigger = wrapper.get('.tasks-title button')
    expect(trigger.attributes('type')).toBe('button')
    expect(trigger.text()).toBe('Githup')

    const description = wrapper.get('.tasks-description')
    expect(description.attributes('tabindex')).toBe('0')
    expect(description.attributes('role')).toBe('button')
    await description.trigger('keydown', { key: 'Enter' })
    expect(wrapper.find('.tasks-description-input').exists()).toBe(true)
  })

  // Switching project while the next page is in flight must leave the new
  // project on its first page, not advance it with the old project's result.
  it('does not advance the page when the project changes mid-load', async () => {
    const wrapper = mountView()
    await flushPromises()
    const items = useTaskItemsStore()
    const rows = (count, prefix) =>
      Array.from({ length: count }, (_, index) => ({ id: `${prefix}${index}`, content: 'Task' }))
    items.items = rows(100, 'a')
    items.nextCursor = 'next'
    await flushPromises()
    vi.spyOn(items, 'loadMoreItems').mockImplementation(async () => {
      await router.push('/tasks?project=p1')
      items.items = rows(150, 'b')
    })

    await wrapper.get('.task-pagination button').trigger('click')
    await flushPromises()

    expect(wrapper.text()).not.toContain('Previous tasks')
  })

  it('lists tasks with their descriptions', async () => {
    const items = useTaskItemsStore()
    items.items = [
      {
        id: 't1',
        content: 'Add auto-merge',
        description: 'Rather than waiting',
        completedAt: null,
      },
    ]
    items.loadedProject = 'p2'

    const wrapper = mountView()
    await flushPromises()

    const row = wrapper.get('.task-row')
    expect(row.get('.task-content').text()).toBe('Add auto-merge')
    expect(row.get('.task-description').text()).toBe('Rather than waiting')
  })

  // Sub-tasks live inside their parent's panel; the list shows only the
  // top level even though the store loads both.
  it('keeps sub-tasks out of the task list', async () => {
    const items = useTaskItemsStore()
    items.items = [
      { id: 't1', content: 'Parent', description: null, parentId: null, completedAt: null },
      { id: 't2', content: 'Child', description: null, parentId: 't1', completedAt: null },
    ]
    items.loadedProject = 'p2'

    const wrapper = mountView()
    await flushPromises()

    const rows = wrapper.findAll('.task-row')
    expect(rows).toHaveLength(1)
    expect(rows[0].get('.task-content').text()).toBe('Parent')
  })

  it('completes a task from its circle', async () => {
    const items = useTaskItemsStore()
    items.items = [{ id: 't1', content: 'Add auto-merge', description: null, completedAt: null }]
    items.loadedProject = 'p2'
    const setCompleted = vi.spyOn(items, 'setCompleted').mockResolvedValue(null)

    const wrapper = mountView()
    await flushPromises()
    await wrapper.get('.task-check').trigger('click')

    expect(setCompleted).toHaveBeenCalledWith('t1', true)
  })

  // Enter commits and unmounts the composer, which fires blur: without the
  // guard the same task would be created twice.
  it('creates a task once when Enter is followed by blur', async () => {
    const items = useTaskItemsStore()
    items.loadedProject = 'p2'
    const create = vi.spyOn(items, 'createItem').mockResolvedValue({ id: 't9' })

    const wrapper = mountView()
    await flushPromises()
    await wrapper.get('.add-task-btn').trigger('click')
    const input = wrapper.get('.add-task-row input')
    await input.setValue('Ship it')
    await input.trigger('keydown.enter')
    await input.trigger('blur')

    expect(create).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledWith({ content: 'Ship it', projectId: 'p2', dueDate: SOMEDAY })
  })

  // Regression: switching projects must never show the previous project's
  // tasks under the new heading, even while the new load is still pending.
  it('shows a loading state instead of the previous project tasks while switching', async () => {
    const items = useTaskItemsStore()
    items.items = [{ id: 't1', content: 'Old project task', description: null, completedAt: null }]
    items.loadedProject = 'p2'
    vi.spyOn(items, 'authHeaders').mockResolvedValue({})

    let resolveFetch
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise((resolve) => {
            resolveFetch = resolve
          }),
      ),
    )

    const wrapper = mountView()
    await router.push('/tasks?project=p1')
    await flushPromises()

    expect(wrapper.text()).not.toContain('Old project task')
    expect(wrapper.get('.tasks-loading').text()).toBe('Loading tasks…')

    resolveFetch({ ok: true, json: async () => ({ items: [] }) })
    await flushPromises()
    expect(wrapper.find('.tasks-loading').exists()).toBe(false)
  })

  it('creates an Inbox task with no project', async () => {
    await router.push('/tasks?project=inbox')
    const items = useTaskItemsStore()
    items.loadedProject = 'inbox'
    const create = vi.spyOn(items, 'createItem').mockResolvedValue({ id: 't9' })

    const wrapper = mountView()
    await flushPromises()
    await wrapper.get('.add-task-btn').trigger('click')
    await wrapper.get('.add-task-row input').setValue('Ship it')
    await wrapper.get('.add-task-row input').trigger('keydown.enter')

    expect(create).toHaveBeenCalledWith({ content: 'Ship it', projectId: null, dueDate: SOMEDAY })
  })

  it('opens a task in the panel by putting its id in the query', async () => {
    const items = useTaskItemsStore()
    items.items = [{ id: 'a', content: 'First', description: null, dueDate: null, projectId: 'p2' }]
    items.loadedProject = 'p2'
    const wrapper = mountView()
    await flushPromises()

    await wrapper.get('.task-open').trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.query.task).toBe('a')
  })

  it('shows a due date on the row when the task has one', async () => {
    const items = useTaskItemsStore()
    items.items = [
      { id: 'a', content: 'First', description: null, dueDate: '2026-09-01', projectId: 'p2' },
    ]
    items.loadedProject = 'p2'
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.get('.task-due').text()).toBe('1 Sep')
  })

  it('reads a someday task as Someday on the row', async () => {
    const items = useTaskItemsStore()
    items.items = [
      { id: 'a', content: 'First', description: null, dueDate: SOMEDAY, projectId: 'p2' },
    ]
    items.loadedProject = 'p2'
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.get('.task-due').text()).toBe('Someday')
    expect(wrapper.get('.task-due').classes()).not.toContain('overdue')
  })

  it('shows a due time and labels on the task row', async () => {
    const items = useTaskItemsStore()
    items.items = [
      {
        id: 'a',
        content: 'Call plumber',
        description: null,
        dueDate: '2026-09-01',
        dueTime: '15:00',
        labels: ['home', 'calls'],
        projectId: 'p2',
      },
    ]
    items.loadedProject = 'p2'
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.get('.task-due').text()).toBe('1 Sep · 3:00 PM')
    expect(wrapper.findAll('.task-label').map((label) => label.text())).toEqual(['@home', '@calls'])
  })

  // The completion circle carries the priority's colour, the way Todoist's
  // list does. P4 (and a row from before the column existed) stays plain.
  it('colours the completion circle by priority', async () => {
    const items = useTaskItemsStore()
    items.items = [
      {
        id: 'a',
        content: 'Urgent',
        description: null,
        dueDate: null,
        projectId: 'p2',
        priority: 1,
      },
      { id: 'b', content: 'Plain', description: null, dueDate: null, projectId: 'p2', priority: 4 },
      { id: 'c', content: 'Legacy', description: null, dueDate: null, projectId: 'p2' },
    ]
    items.loadedProject = 'p2'
    const wrapper = mountView()
    await flushPromises()

    const checks = wrapper.findAll('.task-check')
    expect(checks[0].classes()).toContain('priority-1')
    expect(checks[1].classes()).toContain('priority-4')
    expect(checks[2].classes()).toContain('priority-4')
  })

  // A date is a plain calendar date with no zone. Formatting it through a
  // Date in the local zone slides the chip a day west of Greenwich.
  it('shows the due date without a timezone shift', async () => {
    const items = useTaskItemsStore()
    items.items = [
      { id: 'a', content: 'First', description: null, dueDate: '2026-01-01', projectId: 'p2' },
    ]
    items.loadedProject = 'p2'
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.get('.task-due').text()).toBe('1 Jan')
  })

  // Completing must stay on the circle: one click that both completes and
  // opens the panel would be unusable.
  it('does not open the panel when the completion circle is clicked', async () => {
    const items = useTaskItemsStore()
    items.items = [{ id: 'a', content: 'First', description: null, dueDate: null, projectId: 'p2' }]
    items.loadedProject = 'p2'
    vi.spyOn(items, 'setCompleted').mockResolvedValue({})
    const wrapper = mountView()
    await flushPromises()

    await wrapper.get('.task-check').trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.query.task).toBeUndefined()
  })
})

describe('dragging rows', () => {
  const dataTransfer = () => ({ effectAllowed: '', dropEffect: '', setData: vi.fn() })

  function threeTasks() {
    const items = useTaskItemsStore()
    items.items = [
      { id: 't1', content: 'One', position: 1, completedAt: null },
      { id: 't2', content: 'Two', position: 2, completedAt: null },
      { id: 't3', content: 'Three', position: 3, completedAt: null },
    ]
    items.loadedProject = 'p2'
    return items
  }

  it('drags by a grip at the row edge and names the task for the sidebar', async () => {
    threeTasks()
    const wrapper = mountView()
    await flushPromises()
    const transfer = dataTransfer()

    const row = wrapper.get('.task-row')
    expect(row.attributes('draggable')).toBeUndefined()
    const grip = row.get('.task-grip')
    expect(grip.attributes('draggable')).toBe('true')
    expect(grip.text()).toBe('drag_indicator')
    expect(grip.attributes('aria-label')).toBe('Drag One')
    await grip.trigger('dragstart', { dataTransfer: transfer })

    expect(transfer.setData).toHaveBeenCalledWith('application/x-cookie-task', 't1')
    expect(row.classes()).toContain('dragging')

    await grip.trigger('dragend')
    expect(row.classes()).not.toContain('dragging')
  })

  // jsdom reports every row at 0×0, so any positive pointer is "below the
  // middle": dropping there means after the row.
  it('drops a row after another and sends the whole new order', async () => {
    const items = threeTasks()
    const reorder = vi.spyOn(items, 'reorderItems').mockResolvedValue(true)
    const wrapper = mountView()
    await flushPromises()
    const rows = wrapper.findAll('.task-row')
    const transfer = dataTransfer()

    await rows[0].get('.task-grip').trigger('dragstart', { dataTransfer: transfer })
    await rows[2].trigger('dragover', { dataTransfer: transfer, clientY: 10 })
    expect(rows[2].classes()).toContain('drop-after')
    await rows[2].trigger('drop')

    expect(reorder).toHaveBeenCalledWith(['t2', 't3', 't1'])
    expect(rows[2].classes()).not.toContain('drop-after')
  })

  it('drops a row before another', async () => {
    const items = threeTasks()
    const reorder = vi.spyOn(items, 'reorderItems').mockResolvedValue(true)
    const wrapper = mountView()
    await flushPromises()
    const rows = wrapper.findAll('.task-row')
    const transfer = dataTransfer()

    await rows[2].get('.task-grip').trigger('dragstart', { dataTransfer: transfer })
    await rows[1].trigger('dragover', { dataTransfer: transfer, clientY: -10 })
    expect(rows[1].classes()).toContain('drop-before')
    await rows[1].trigger('drop')

    expect(reorder).toHaveBeenCalledWith(['t1', 't3', 't2'])
  })

  it('ignores a drop onto the row being dragged', async () => {
    const items = threeTasks()
    const reorder = vi.spyOn(items, 'reorderItems').mockResolvedValue(true)
    const wrapper = mountView()
    await flushPromises()
    const row = wrapper.get('.task-row')
    const transfer = dataTransfer()

    await row.get('.task-grip').trigger('dragstart', { dataTransfer: transfer })
    await row.trigger('dragover', { dataTransfer: transfer, clientY: 10 })
    await row.trigger('drop')

    expect(row.classes()).not.toContain('drop-after')
    expect(reorder).not.toHaveBeenCalled()
  })

  it('moves a row with Alt+ArrowUp/Down on its grip and keeps focus there', async () => {
    const items = threeTasks()
    const reorder = vi.spyOn(items, 'reorderItems').mockResolvedValue(true)
    const wrapper = mount(TasksView, { global: { plugins: [router] }, attachTo: document.body })
    await flushPromises()
    const grip = wrapper.findAll('.task-grip')[0]
    expect(grip.attributes('aria-keyshortcuts')).toBe('Alt+ArrowUp Alt+ArrowDown')
    expect(grip.attributes('aria-description')).toContain('Alt+Up or Alt+Down')

    await grip.trigger('keydown', { key: 'ArrowDown', altKey: true })
    await flushPromises()
    expect(reorder).toHaveBeenCalledWith(['t2', 't1', 't3'])
    expect(document.activeElement?.dataset.itemId).toBe('t1')

    // Without Alt, or past the top, nothing moves.
    reorder.mockClear()
    await grip.trigger('keydown', { key: 'ArrowDown' })
    await wrapper.findAll('.task-grip')[0].trigger('keydown', { key: 'ArrowUp', altKey: true })
    await flushPromises()
    expect(reorder).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('does not move a divider next to another by keyboard', async () => {
    const items = useTaskItemsStore()
    items.items = [
      { id: 'd1', kind: 'divider', content: '', position: 1, completedAt: null },
      { id: 't1', content: 'One', position: 2, completedAt: null },
      { id: 'd2', kind: 'divider', content: '', position: 3, completedAt: null },
    ]
    items.loadedProject = 'p2'
    const reorder = vi.spyOn(items, 'reorderItems').mockResolvedValue(true)
    const wrapper = mountView()
    await flushPromises()

    await wrapper.findAll('.task-grip')[0].trigger('keydown', { key: 'ArrowDown', altKey: true })
    expect(reorder).not.toHaveBeenCalled()
  })

  // Today is ordered by due date, so a row there can be re-arranged among
  // the rows due the same day — and only those are sent — but not across
  // days, where the drop would visibly do nothing.
  describe('in Today', () => {
    function todayTasks() {
      const items = useTaskItemsStore()
      items.items = [
        { id: 'y1', content: 'Late one', dueDate: '2026-09-01', position: 1, completedAt: null },
        { id: 'y2', content: 'Late two', dueDate: '2026-09-01', position: 2, completedAt: null },
        { id: 'd1', content: 'Due today', dueDate: '2026-09-03', position: 3, completedAt: null },
      ]
      items.loadedProject = 'today'
      items.loadedDate = localToday()
      return items
    }

    it('re-arranges within a day and sends only that day', async () => {
      await router.push('/tasks?project=today')
      const items = todayTasks()
      const reorder = vi.spyOn(items, 'reorderItems').mockResolvedValue(true)
      const wrapper = mountView()
      await flushPromises()
      const rows = wrapper.findAll('.task-row')
      const transfer = dataTransfer()

      await rows[1].get('.task-grip').trigger('dragstart', { dataTransfer: transfer })
      await rows[0].trigger('dragover', { dataTransfer: transfer, clientY: -10 })
      expect(rows[0].classes()).toContain('drop-before')
      await rows[0].trigger('drop')

      expect(reorder).toHaveBeenCalledWith(['y2', 'y1'])
    })

    it('refuses a drop on a row due another day', async () => {
      await router.push('/tasks?project=today')
      const items = todayTasks()
      const reorder = vi.spyOn(items, 'reorderItems').mockResolvedValue(true)
      const wrapper = mountView()
      await flushPromises()
      const rows = wrapper.findAll('.task-row')
      const transfer = dataTransfer()

      await rows[0].get('.task-grip').trigger('dragstart', { dataTransfer: transfer })
      expect(transfer.setData).toHaveBeenCalledWith('application/x-cookie-task', 'y1')
      await rows[2].trigger('dragover', { dataTransfer: transfer, clientY: 10 })
      expect(rows[2].classes()).not.toContain('drop-after')
      await rows[2].trigger('drop')

      expect(reorder).not.toHaveBeenCalled()
    })
  })
})

describe('the Today view', () => {
  beforeEach(async () => {
    await router.push('/tasks?project=today')
  })

  it('titles the view Today and shows no breadcrumb trail', async () => {
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.get('.tasks-title').text()).toBe('Today')
    expect(wrapper.findAll('.tasks-breadcrumb a')).toHaveLength(0)
  })

  // Today spans every project, so there is no one project a new task would
  // belong to and nothing to describe.
  it('offers no description and no add-task composer', async () => {
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.find('.tasks-description').exists()).toBe(false)
    expect(wrapper.find('.add-task-btn').exists()).toBe(false)
  })

  it('does not let the title be edited', async () => {
    const wrapper = mountView()
    await flushPromises()

    await wrapper.get('.tasks-title').trigger('click')
    await flushPromises()

    expect(wrapper.find('.tasks-title-input').exists()).toBe(false)
    expect(wrapper.find('.tasks-title button').exists()).toBe(false)
  })

  // The rows come from different projects, so each says where it lives.
  it('names each task’s project on its row', async () => {
    const items = useTaskItemsStore()
    items.items = [
      { id: 'a', content: 'First', description: null, dueDate: '2026-08-29', projectId: 'p2' },
      { id: 'b', content: 'Second', description: null, dueDate: '2026-08-29', projectId: null },
    ]
    items.loadedProject = 'today'
    items.loadedDate = localToday()
    const wrapper = mountView()
    await flushPromises()

    const homes = wrapper.findAll('.task-home')
    expect(homes.map((home) => home.text())).toEqual(['Githup', 'Inbox'])
  })

  it('shows no project name on rows outside Today', async () => {
    await router.push('/tasks?project=p2')
    const items = useTaskItemsStore()
    items.items = [{ id: 'a', content: 'First', description: null, dueDate: null, projectId: 'p2' }]
    items.loadedProject = 'p2'
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.find('.task-home').exists()).toBe(false)
  })

  // Today now carries overdue tasks, so its rows no longer share one date.
  it('dates an overdue row and marks it overdue', async () => {
    const items = useTaskItemsStore()
    items.items = [
      { id: 'a', content: 'Late', description: null, dueDate: '2020-01-02', projectId: 'p2' },
    ]
    items.loadedProject = 'today'
    items.loadedDate = localToday()
    const wrapper = mountView()
    await flushPromises()

    const due = wrapper.get('.task-due')
    expect(due.text()).toBe('2 Jan')
    expect(due.classes()).toContain('overdue')
  })

  it('leaves a row due today undated and unmarked', async () => {
    const items = useTaskItemsStore()
    items.items = [
      { id: 'a', content: 'Today', description: null, dueDate: localToday(), projectId: 'p2' },
    ]
    items.loadedProject = 'today'
    items.loadedDate = localToday()
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.find('.task-due').exists()).toBe(false)
  })

  it('still shows the time for a row due today', async () => {
    const items = useTaskItemsStore()
    items.items = [
      {
        id: 'a',
        content: 'Today at three',
        description: null,
        dueDate: localToday(),
        dueTime: '15:00',
        projectId: 'p2',
      },
    ]
    items.loadedProject = 'today'
    items.loadedDate = localToday()
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.get('.task-due').text()).toBe('3:00 PM')
  })
})

// Deleting was reachable only from the detail panel, so removing a task meant
// opening it first.
describe('deleting a task from the list', () => {
  function seedOne() {
    const items = useTaskItemsStore()
    items.items = [
      { id: 'a', content: 'Drop me', description: null, dueDate: null, projectId: 'p2' },
    ]
    items.loadedProject = 'p2'
    return items
  }

  it('deletes the row after confirming', async () => {
    const items = seedOne()
    const remove = vi.spyOn(items, 'deleteItem').mockResolvedValue(true)
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const wrapper = mountView()
    await flushPromises()

    await wrapper.get('.task-delete').trigger('click')
    await flushPromises()

    expect(remove).toHaveBeenCalledWith('a')
  })

  it.each(['a', 'child'])(
    'closes the open %s panel after deleting its parent from the list',
    async (openId) => {
      const items = seedOne()
      items.items.push({ id: 'child', parentId: 'a', content: 'Child', projectId: 'p2' })
      vi.spyOn(items, 'deleteItem').mockResolvedValue(true)
      vi.spyOn(window, 'confirm').mockReturnValue(true)
      await router.replace({ query: { project: 'p2', task: openId } })
      const wrapper = mountView()
      await flushPromises()
      await wrapper.get('.task-delete').trigger('click')
      await flushPromises()
      expect(router.currentRoute.value.query.task).toBeUndefined()
      wrapper.unmount()
    },
  )

  it('keeps the open panel when a list deletion fails', async () => {
    const items = seedOne()
    vi.spyOn(items, 'deleteItem').mockResolvedValue(false)
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await router.replace({ query: { project: 'p2', task: 'a' } })
    const wrapper = mountView()
    await flushPromises()
    await wrapper.get('.task-delete').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.task).toBe('a')
    wrapper.unmount()
  })

  it('names the task in the confirmation', async () => {
    const items = seedOne()
    vi.spyOn(items, 'deleteItem').mockResolvedValue(true)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const wrapper = mountView()
    await flushPromises()

    await wrapper.get('.task-delete').trigger('click')

    expect(confirm).toHaveBeenCalledWith('Delete "Drop me"?')
  })

  it('does not delete when the confirmation is dismissed', async () => {
    const items = seedOne()
    const remove = vi.spyOn(items, 'deleteItem').mockResolvedValue(true)
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    const wrapper = mountView()
    await flushPromises()

    await wrapper.get('.task-delete').trigger('click')
    await flushPromises()

    expect(remove).not.toHaveBeenCalled()
  })

  // The row itself is a button that opens the task; deleting must not do both.
  it('does not open the task when the delete control is clicked', async () => {
    const items = seedOne()
    vi.spyOn(items, 'deleteItem').mockResolvedValue(true)
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const wrapper = mountView()
    await flushPromises()

    await wrapper.get('.task-delete').trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.query.task).toBeUndefined()
  })

  it('gives every row its own delete control', async () => {
    const items = useTaskItemsStore()
    items.items = [
      { id: 'a', content: 'One', description: null, dueDate: null, projectId: 'p2' },
      { id: 'b', content: 'Two', description: null, dueDate: null, projectId: 'p2' },
    ]
    items.loadedProject = 'p2'
    const wrapper = mountView()
    await flushPromises()

    const labels = wrapper.findAll('.task-delete').map((b) => b.attributes('aria-label'))
    expect(labels).toEqual(['Delete One', 'Delete Two'])
  })
})

// A divider is a rule between rows. The line under each row grows a plus on
// hover that adds one there; the divider's own delete sits on its midpoint.
describe('dividers', () => {
  function seedTwo() {
    const items = useTaskItemsStore()
    items.items = [
      { id: 'a', content: 'One', position: 1, projectId: 'p2', completedAt: null },
      { id: 'b', content: 'Two', position: 2, projectId: 'p2', completedAt: null },
    ]
    items.loadedProject = 'p2'
    return items
  }

  function seedWithDivider() {
    const items = useTaskItemsStore()
    items.items = [
      { id: 'a', content: 'One', position: 1, projectId: 'p2', completedAt: null },
      { id: 'd', kind: 'divider', content: '', position: 2, projectId: 'p2', completedAt: null },
      { id: 'b', content: 'Two', position: 3, projectId: 'p2', completedAt: null },
    ]
    items.loadedProject = 'p2'
    return items
  }

  it('offers a plus on the line under every row that adds a divider there', async () => {
    const items = seedTwo()
    const add = vi.spyOn(items, 'addDivider').mockResolvedValue(null)
    const wrapper = mountView()
    await flushPromises()

    const inserts = wrapper.findAll('.task-insert')
    expect(inserts).toHaveLength(2)
    const plus = inserts[0].get('.task-insert-btn')
    expect(plus.text()).toBe('add')
    expect(plus.attributes('aria-label')).toBe('Add divider after One')
    await plus.trigger('click')

    expect(add).toHaveBeenCalledWith({ projectId: 'p2', afterId: 'a' })
  })

  it('adds an Inbox divider with no project', async () => {
    await router.push('/tasks?project=inbox')
    const items = seedTwo()
    items.loadedProject = 'inbox'
    const add = vi.spyOn(items, 'addDivider').mockResolvedValue(null)
    const wrapper = mountView()
    await flushPromises()

    await wrapper.findAll('.task-insert-btn')[1].trigger('click')

    expect(add).toHaveBeenCalledWith({ projectId: null, afterId: 'b' })
  })

  // Two rules in a row say nothing, so neither side of a divider offers one.
  it('offers no plus beside a divider', async () => {
    seedWithDivider()
    const wrapper = mountView()
    await flushPromises()

    const inserts = wrapper.findAll('.task-insert')
    expect(inserts).toHaveLength(1)
    expect(inserts[0].get('.task-insert-btn').attributes('aria-label')).toBe(
      'Add divider after Two',
    )
  })

  it('shows a divider heading on the rule and edits it in place', async () => {
    const items = seedWithDivider()
    items.items[1].content = 'Later'
    const setText = vi.spyOn(items, 'setDividerText').mockResolvedValue({})
    const wrapper = mountView()
    await flushPromises()

    const row = wrapper.get('.task-divider')
    expect(row.get('.divider-text').text()).toBe('Later')
    expect(row.get('.divider-text').classes()).not.toContain('divider-text-empty')
    expect(row.findAll('.divider-line')).toHaveLength(2)
    expect(row.get('.task-grip').attributes('aria-label')).toBe('Drag Later')

    await row.get('.divider-text').trigger('click')
    const input = row.get('.divider-text-input')
    expect(input.element.value).toBe('Later')
    await input.setValue('  Next week ')
    await input.trigger('keydown', { key: 'Enter' })
    await input.trigger('blur')

    expect(setText).toHaveBeenCalledTimes(1)
    expect(setText).toHaveBeenCalledWith('d', 'Next week')
  })

  it('prompts for text on an empty divider and clears a heading with blank text', async () => {
    const items = seedWithDivider()
    const setText = vi.spyOn(items, 'setDividerText').mockResolvedValue({})
    const wrapper = mountView()
    await flushPromises()

    const prompt = wrapper.get('.task-divider .divider-text')
    expect(prompt.text()).toBe('Add text')
    expect(prompt.classes()).toContain('divider-text-empty')

    await prompt.trigger('click')
    const input = wrapper.get('.divider-text-input')
    await input.setValue('Soon')
    await input.trigger('keydown', { key: 'Escape' })
    expect(setText).not.toHaveBeenCalled()
    expect(wrapper.find('.divider-text-input').exists()).toBe(false)

    items.items[1].content = 'Soon'
    await flushPromises()
    await wrapper.get('.task-divider .divider-text').trigger('click')
    await wrapper.get('.divider-text-input').setValue('   ')
    await wrapper.get('.divider-text-input').trigger('blur')

    expect(setText).toHaveBeenCalledWith('d', '')
  })

  it('ignores a second click while a divider is still being added', async () => {
    const items = seedTwo()
    let finish
    const add = vi
      .spyOn(items, 'addDivider')
      .mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    const wrapper = mountView()
    await flushPromises()

    const plus = wrapper.get('.task-insert-btn')
    await plus.trigger('click')
    expect(plus.attributes('disabled')).toBeDefined()
    await plus.trigger('click')
    expect(add).toHaveBeenCalledTimes(1)

    finish(null)
    await flushPromises()
    expect(plus.attributes('disabled')).toBeUndefined()
  })

  // Two rules in a row say nothing, so a divider will not land beside one.
  it('refuses to drop a divider beside another divider', async () => {
    const items = useTaskItemsStore()
    items.items = [
      { id: 'a', content: 'One', position: 1, projectId: 'p2', completedAt: null },
      { id: 'd1', kind: 'divider', content: '', position: 2, projectId: 'p2', completedAt: null },
      { id: 'b', content: 'Two', position: 3, projectId: 'p2', completedAt: null },
      { id: 'd2', kind: 'divider', content: '', position: 4, projectId: 'p2', completedAt: null },
    ]
    items.loadedProject = 'p2'
    const reorder = vi.spyOn(items, 'reorderItems').mockResolvedValue(true)
    const wrapper = mountView()
    await flushPromises()
    const rows = wrapper.findAll('.task-row')
    const transfer = { effectAllowed: '', dropEffect: '', setData: vi.fn() }

    await rows[3].get('.task-grip').trigger('dragstart', { dataTransfer: transfer })
    // After Two would put d2 straight after... Two, which is fine; before
    // Two is straight after d1, which is not. jsdom rows are 0×0, so a
    // negative pointer is "before".
    await rows[2].trigger('dragover', { dataTransfer: transfer, clientY: -10 })
    expect(rows[2].classes()).not.toContain('drop-before')
    await rows[2].trigger('drop')
    expect(reorder).not.toHaveBeenCalled()

    // A drop ends the drag, so each try starts it afresh.
    // Onto the other divider is refused on either side.
    await rows[3].get('.task-grip').trigger('dragstart', { dataTransfer: transfer })
    await rows[1].trigger('dragover', { dataTransfer: transfer, clientY: 10 })
    expect(rows[1].classes()).not.toContain('drop-after')

    // Before One is beside nothing but One.
    await rows[0].trigger('dragover', { dataTransfer: transfer, clientY: -10 })
    expect(rows[0].classes()).toContain('drop-before')
    await rows[0].trigger('drop')
    expect(reorder).toHaveBeenCalledWith(['d2', 'a', 'd1', 'b'])
  })

  it('draws a divider as a rule with a grip and a delete, and no circle or title', async () => {
    seedWithDivider()
    const wrapper = mountView()
    await flushPromises()

    const row = wrapper.findAll('.task-row')[1]
    expect(row.classes()).toContain('task-divider')
    expect(row.find('.divider-line').exists()).toBe(true)
    expect(row.find('.task-check').exists()).toBe(false)
    expect(row.find('.task-open').exists()).toBe(false)
    expect(row.get('.task-grip').attributes('aria-label')).toBe('Drag divider')
    expect(row.get('.divider-delete').text()).toBe('delete')
  })

  it('deletes a divider without asking', async () => {
    const items = seedWithDivider()
    const remove = vi.spyOn(items, 'deleteItem').mockResolvedValue(true)
    // The spy is shared with earlier tests in this file, so its calls are
    // cleared before counting them.
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    confirm.mockClear()
    const wrapper = mountView()
    await flushPromises()

    await wrapper.get('.divider-delete').trigger('click')

    expect(confirm).not.toHaveBeenCalled()
    expect(remove).toHaveBeenCalledWith('d')
  })

  it('marks a dragged divider so the sidebar can refuse it for Today', async () => {
    seedWithDivider()
    const wrapper = mountView()
    await flushPromises()
    const transfer = { effectAllowed: '', dropEffect: '', setData: vi.fn() }

    await wrapper.findAll('.task-row')[1].get('.task-grip').trigger('dragstart', {
      dataTransfer: transfer,
    })

    expect(transfer.setData).toHaveBeenCalledWith('application/x-cookie-task', 'd')
    expect(transfer.setData).toHaveBeenCalledWith('application/x-cookie-divider', 'd')
  })

  it('offers no plus in Today', async () => {
    await router.push('/tasks?project=today')
    const items = useTaskItemsStore()
    items.items = [
      { id: 'a', content: 'One', dueDate: localToday(), position: 1, completedAt: null },
    ]
    items.loadedProject = 'today'
    items.loadedDate = localToday()
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.find('.task-insert').exists()).toBe(false)

    await router.push('/tasks?project=p2')
    await flushPromises()
    items.items = [{ id: 'a', content: 'One', position: 1, completedAt: null }]
    items.loadedProject = 'p2'
    await flushPromises()
    expect(wrapper.find('.task-insert').exists()).toBe(true)
    expect(wrapper.find('[aria-label="Search tasks"]').exists()).toBe(false)
  })
})

describe('a label view', () => {
  beforeEach(() => {
    const labels = useTaskLabelsStore()
    labels.labels = [{ id: 'l1', name: 'home', color: '#1a73e8', taskCount: 1 }]
    labels.isLoaded = true
  })

  it('loads the label list and titles the view with the label', async () => {
    const items = useTaskItemsStore()
    const load = vi.spyOn(items, 'loadItems').mockResolvedValue()
    await router.push('/tasks?project=label:home')
    const wrapper = mountView()
    await flushPromises()

    expect(load).toHaveBeenCalledWith('label:home')
    const title = wrapper.get('.tasks-title-label')
    expect(title.text()).toBe('@home')
    expect(title.attributes('style')).toContain('rgb(26, 115, 232)')
    expect(wrapper.get('.tasks-breadcrumb').text()).toContain('Labels')
    expect(wrapper.find('.tasks-description').exists()).toBe(false)
  })

  it('offers no divider plus in a label list', async () => {
    await router.push('/tasks?project=label:home')
    const wrapper = mountView()
    await flushPromises()
    const items = useTaskItemsStore()
    items.items = [
      { id: 'a', content: 'One', labels: ['home'] },
      { id: 'b', content: 'Two', labels: ['home'] },
    ]
    await flushPromises()

    expect(wrapper.find('.task-insert').exists()).toBe(false)
  })
})

describe('label colours', () => {
  it('colours chips and group headers from the label store', async () => {
    const labels = useTaskLabelsStore()
    labels.labels = [{ id: 'l1', name: 'home', color: '#1a73e8', taskCount: 1 }]
    labels.isLoaded = true
    const wrapper = mountView()
    await flushPromises()
    const items = useTaskItemsStore()
    items.items = [{ id: 'a', content: 'One', priority: 4, labels: ['home', 'calls'] }]
    await flushPromises()

    const chips = wrapper.findAll('.task-label')
    expect(chips[0].attributes('style')).toContain('rgb(26, 115, 232)')
    // A name with no row keeps the default grey.
    expect(chips[1].attributes('style')).toContain('rgb(100, 116, 139)')

    await wrapper.get('.display-layouts button:last-child').trigger('click')
    await flushPromises()
    await wrapper.get('[aria-label="Group tasks by"]').setValue('labels')
    await flushPromises()
    const homeColumn = wrapper
      .findAll('.task-column-title')
      .find((node) => node.text().startsWith('home'))
    expect(homeColumn.get('.task-column-dot').attributes('style')).toContain('rgb(26, 115, 232)')
  })
})

describe('selecting several tasks', () => {
  const dataTransfer = () => ({ effectAllowed: '', dropEffect: '', setData: vi.fn() })

  async function mountWithTasks() {
    const items = useTaskItemsStore()
    items.items = [
      { id: 't1', content: 'One', position: 1, completedAt: null },
      { id: 't2', content: 'Two', position: 2, completedAt: null },
      { id: 't3', content: 'Three', position: 3, completedAt: null },
    ]
    items.loadedProject = 'p2'
    const wrapper = mountView()
    await flushPromises()
    return { items, wrapper }
  }

  it('selects with a Shift-click instead of opening, then toggles with plain clicks', async () => {
    const { items, wrapper } = await mountWithTasks()
    const buttons = wrapper.findAll('.task-open')

    await buttons[0].trigger('click', { shiftKey: true })
    await buttons[2].trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.query.task).toBeUndefined()
    expect(items.selectedIds).toEqual(['t1', 't3'])
    const rows = wrapper.findAll('.task-row')
    expect(rows[0].classes()).toContain('selected')
    expect(rows[1].classes()).not.toContain('selected')
    expect(buttons[0].attributes('aria-pressed')).toBe('true')
    expect(buttons[1].attributes('aria-pressed')).toBe('false')
    expect(wrapper.get('.ni-bulk-bar').text()).toContain('2 selected')

    await buttons[0].trigger('click')
    expect(items.selectedIds).toEqual(['t3'])
  })

  it('toggles selection from the keyboard with Shift+Enter or Shift+Space', async () => {
    const { items, wrapper } = await mountWithTasks()
    const buttons = wrapper.findAll('.task-open')

    await buttons[0].trigger('keydown', { key: 'Enter', shiftKey: true })
    await buttons[2].trigger('keydown', { key: ' ', shiftKey: true })
    await flushPromises()
    expect(items.selectedIds).toEqual(['t1', 't3'])
    expect(router.currentRoute.value.query.task).toBeUndefined()

    await buttons[0].trigger('keydown', { key: ' ', shiftKey: true })
    expect(items.selectedIds).toEqual(['t3'])
  })

  it('leaves the mode on Escape or Clear, and plain clicks open again', async () => {
    const { items, wrapper } = await mountWithTasks()
    await wrapper.findAll('.task-open')[0].trigger('click', { shiftKey: true })

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(items.selectedIds).toEqual([])
    expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)

    await wrapper.findAll('.task-open')[1].trigger('click', { shiftKey: true })
    await wrapper.get('[aria-label="Clear selection"]').trigger('click')
    expect(items.selectedIds).toEqual([])

    await wrapper.findAll('.task-open')[1].trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.task).toBe('t2')
  })

  it('drags the whole selection for the sidebar and does not re-arrange rows', async () => {
    const { items, wrapper } = await mountWithTasks()
    const reorder = vi.spyOn(items, 'reorderItems').mockResolvedValue(true)
    const buttons = wrapper.findAll('.task-open')
    await buttons[0].trigger('click', { shiftKey: true })
    await buttons[1].trigger('click', { shiftKey: true })
    const rows = wrapper.findAll('.task-row')
    const transfer = dataTransfer()

    await rows[0].get('.task-grip').trigger('dragstart', { dataTransfer: transfer })

    expect(transfer.setData).toHaveBeenCalledWith(
      'application/x-cookie-tasks',
      JSON.stringify(['t1', 't2']),
    )
    expect(rows[0].classes()).toContain('dragging')
    expect(rows[1].classes()).toContain('dragging')
    await rows[2].trigger('dragover', { dataTransfer: transfer, clientY: 10 })
    expect(rows[2].classes()).not.toContain('drop-after')
    await rows[2].trigger('drop')
    expect(reorder).not.toHaveBeenCalled()

    await rows[0].get('.task-grip').trigger('dragend')
    expect(rows[1].classes()).not.toContain('dragging')
  })

  it('selects every task but no divider from Select all, in the header or the bar', async () => {
    const { items, wrapper } = await mountWithTasks()
    items.items.push({ id: 'd1', kind: 'divider', content: '', position: 4 })
    await flushPromises()

    expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
    await wrapper.get('.tasks-select-all').trigger('click')
    await flushPromises()

    expect(items.selectedIds).toEqual(['t1', 't2', 't3'])
    const bar = wrapper.get('.ni-bulk-bar')
    expect(bar.text()).toContain('3 selected')
    expect(bar.text()).not.toContain('Select all')
    expect(wrapper.find('.tasks-select-all').exists()).toBe(false)

    await wrapper.findAll('.task-open')[1].trigger('click')
    await flushPromises()
    expect(wrapper.get('.ni-bulk-bar').text()).toContain('2 selected')
    const pills = wrapper.findAll('.ni-bulk-bar .ni-bulk-pill')
    await pills.find((pill) => pill.text().endsWith('Select all')).trigger('click')
    expect(items.selectedIds).toEqual(['t1', 't3', 't2'])
  })

  it('offers the bulk edits for the selection', async () => {
    const { items, wrapper } = await mountWithTasks()
    const labels = useTaskLabelsStore()
    labels.labels = [{ id: 'l1', name: 'home', color: '#1a73e8', taskCount: 0 }]
    labels.isLoaded = true
    const complete = vi.spyOn(items, 'completeItems').mockResolvedValue(2)
    const move = vi.spyOn(items, 'moveItems').mockResolvedValue(2)
    const reschedule = vi.spyOn(items, 'rescheduleItems').mockResolvedValue(2)
    const prioritise = vi.spyOn(items, 'prioritiseItems').mockResolvedValue(2)
    const label = vi.spyOn(items, 'labelItems').mockResolvedValue(2)
    const buttons = wrapper.findAll('.task-open')
    await buttons[0].trigger('click', { shiftKey: true })
    await buttons[2].trigger('click', { shiftKey: true })
    await flushPromises()
    const bar = wrapper.get('.ni-bulk-bar')
    const pill = (name) => bar.findAll('.ni-bulk-pill').find((node) => node.text().endsWith(name))
    const menuItem = (name) =>
      bar.findAll('[role="menuitem"]').find((node) => node.text().startsWith(name))

    await pill('Done').trigger('click')
    expect(complete).toHaveBeenCalledWith(['t1', 't3'])

    // The list on screen (Githup) is not a place to move its own rows to.
    await pill('Move').trigger('click')
    expect(bar.findAll('[role="menuitem"]').map((node) => node.text())).toEqual([
      'Inbox',
      'Technical Projects',
    ])
    await menuItem('Inbox').trigger('click')
    expect(move).toHaveBeenCalledWith(['t1', 't3'], null)
    expect(bar.find('[role="menu"]').exists()).toBe(false)

    await pill('Reschedule').trigger('click')
    await menuItem('Tomorrow').trigger('click')
    expect(reschedule).toHaveBeenCalledWith(['t1', 't3'], addDays(localToday(), 1))

    await pill('Reschedule').trigger('click')
    await menuItem('Someday').trigger('click')
    expect(reschedule).toHaveBeenLastCalledWith(['t1', 't3'], SOMEDAY)

    await pill('Priority').trigger('click')
    await menuItem('Priority 1').trigger('click')
    expect(prioritise).toHaveBeenCalledWith(['t1', 't3'], 1)

    await pill('Label').trigger('click')
    await menuItem('@home').trigger('click')
    expect(label).toHaveBeenCalledWith(['t1', 't3'], 'home')
  })

  it('closes an open menu on Escape before dropping the selection', async () => {
    const { items, wrapper } = await mountWithTasks()
    await wrapper.findAll('.task-open')[0].trigger('click', { shiftKey: true })
    await flushPromises()
    const bar = wrapper.get('.ni-bulk-bar')
    await bar
      .findAll('.ni-bulk-pill')
      .find((node) => node.text().endsWith('Move'))
      .trigger('click')
    expect(bar.find('[role="menu"]').exists()).toBe(true)

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(bar.find('[role="menu"]').exists()).toBe(false)
    expect(items.selectedIds).toEqual(['t1'])

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(items.selectedIds).toEqual([])
  })

  it('deletes the selection only after naming it in a confirmation', async () => {
    const { items, wrapper } = await mountWithTasks()
    const remove = vi.spyOn(items, 'deleteItems').mockResolvedValue(2)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const buttons = wrapper.findAll('.task-open')
    await buttons[0].trigger('click', { shiftKey: true })
    await flushPromises()

    await wrapper.get('.ni-bulk-bar [title="Delete"]').trigger('click')
    expect(confirm).toHaveBeenCalledWith('Delete "One"?')
    expect(remove).not.toHaveBeenCalled()

    await buttons[1].trigger('click', { shiftKey: true })
    confirm.mockReturnValue(true)
    await wrapper.get('.ni-bulk-bar [title="Delete"]').trigger('click')
    expect(confirm).toHaveBeenLastCalledWith('Delete 2 tasks?')
    expect(remove).toHaveBeenCalledWith(['t1', 't2'])
  })

  it('saves a selection across pages as one template in list order', async () => {
    const items = useTaskItemsStore()
    items.items = Array.from({ length: 101 }, (_, index) => ({
      id: 't' + index,
      content: 'Task ' + index,
      position: index + 1,
      completedAt: null,
    }))
    items.loadedProject = 'p2'
    const wrapper = mount(TasksView, {
      global: {
        plugins: [router],
        stubs: {
          TaskTemplates: {
            props: ['selection'],
            template: '<div class="captured">{{ selection.join(",") }}</div>',
          },
        },
      },
    })
    await flushPromises()
    await wrapper.get('.task-pagination button').trigger('click')
    await flushPromises()
    await wrapper.get('.task-open').trigger('click', { shiftKey: true })
    await wrapper.get('.task-pagination button').trigger('click')
    await flushPromises()
    await wrapper.get('.task-open').trigger('click', { shiftKey: true })
    await wrapper.get('[title="Save as template"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('.captured').text()).toBe('t0,t100')
  })

  it('falls back to the last page with rows when a later page empties', async () => {
    const items = useTaskItemsStore()
    items.items = Array.from({ length: 101 }, (_, index) => ({
      id: `t${index}`,
      content: `Task ${index}`,
      position: index + 1,
      completedAt: null,
    }))
    items.loadedProject = 'p2'
    const wrapper = mountView()
    await flushPromises()
    await wrapper.get('.task-pagination button').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.task-row')).toHaveLength(1)

    items.items = items.items.slice(0, 100)
    await flushPromises()

    expect(wrapper.findAll('.task-row')).toHaveLength(100)
    expect(wrapper.find('.task-pagination button').exists()).toBe(false)
  })

  it('drags only the one task when it is not part of the selection', async () => {
    const { wrapper } = await mountWithTasks()
    const buttons = wrapper.findAll('.task-open')
    await buttons[0].trigger('click', { shiftKey: true })
    await buttons[1].trigger('click', { shiftKey: true })
    const transfer = dataTransfer()

    await wrapper.findAll('.task-row')[2].get('.task-grip').trigger('dragstart', {
      dataTransfer: transfer,
    })

    expect(transfer.setData).toHaveBeenCalledWith('application/x-cookie-task', 't3')
    expect(transfer.setData).not.toHaveBeenCalledWith(
      'application/x-cookie-tasks',
      expect.anything(),
    )
  })
})

describe('a saved filter view', () => {
  const FILTER = {
    id: 'f1',
    name: 'Urgent',
    match: 'any',
    rules: [
      { field: 'priority', value: 1, negate: false },
      { field: 'project', value: 'p2', negate: true },
    ],
  }

  function seedFilters(filters) {
    const store = useTaskFiltersStore()
    store.filters = filters
    store.isLoaded = true
    return store
  }

  it('loads the filter list and titles the view with the filter, its rules in words', async () => {
    seedFilters([FILTER])
    const items = useTaskItemsStore()
    const load = vi.spyOn(items, 'loadItems').mockResolvedValue()
    await router.push('/tasks?project=filter:f1')
    const wrapper = mountView()
    await flushPromises()

    expect(load).toHaveBeenCalledWith('filter:f1')
    expect(wrapper.get('.tasks-title').text()).toBe('Urgent')
    expect(wrapper.get('.tasks-breadcrumb').text()).toContain('Favorites')
    expect(wrapper.find('.tasks-description').exists()).toBe(false)
    expect(wrapper.get('.tasks-filter-match').text()).toBe('Any of')
    const chips = wrapper.findAll('.tasks-filter-chip')
    expect(chips.map((chip) => chip.text().replace(/\s+/g, ' '))).toEqual([
      'Priority is P1',
      'Project is not Githup',
    ])
    expect(chips[1].classes()).toContain('tasks-filter-chip-not')
  })

  it('shows a query filter as its query, and lists the sub-tasks it fits as rows', async () => {
    seedFilters([{ id: 'f1', name: 'Loose ends', query: 'subtask | p1' }])
    const items = useTaskItemsStore()
    vi.spyOn(items, 'loadItems').mockResolvedValue()
    items.loadedProject = 'filter:f1'
    items.items = [
      { id: 'a', content: 'Parent', projectId: 'p2', parentId: null, priority: 1 },
      { id: 'b', content: 'Step', projectId: 'p2', parentId: 'a', priority: 4 },
      { id: 'c', content: 'Panel only', projectId: 'p2', parentId: 'z', detailOnly: true },
    ]
    await router.push('/tasks?project=filter:f1')
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.get('.tasks-title').text()).toBe('Loose ends')
    expect(wrapper.get('.tasks-filter-query').text()).toBe('subtask | p1')
    expect(wrapper.find('.tasks-filter-match').exists()).toBe(false)
    expect(wrapper.find('.tasks-filter-chip').exists()).toBe(false)
    expect(wrapper.findAll('.task-content').map((row) => row.text())).toEqual(['Parent', 'Step'])
  })

  it('opens the editor on the filter from Edit filter', async () => {
    const filters = seedFilters([FILTER])
    await router.push('/tasks?project=filter:f1')
    const wrapper = mountView()
    await flushPromises()

    await wrapper.get('.tasks-filter-edit').trigger('click')

    expect(filters.editor).toMatchObject({ mode: 'edit', id: 'f1', name: 'Urgent' })
  })

  it('names each row home, offers no compose row or divider plus, and says when nothing matches', async () => {
    seedFilters([FILTER])
    await router.push('/tasks?project=filter:f1')
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.get('.tasks-empty').text()).toBe('No tasks match this filter.')
    expect(wrapper.find('.add-task-btn').exists()).toBe(false)

    const items = useTaskItemsStore()
    items.items = [
      { id: 'a', content: 'One', projectId: 'p2', priority: 1, dueDate: '2026-01-01' },
      { id: 'b', content: 'Two', projectId: null, priority: 1 },
    ]
    await flushPromises()

    expect(wrapper.findAll('.task-home').map((home) => home.text())).toEqual(['Githup', 'Inbox'])
    expect(wrapper.find('.task-insert').exists()).toBe(false)
    expect(wrapper.find('.tasks-empty').exists()).toBe(false)
    expect(wrapper.get('.task-due').text()).toBe('1 Jan')
  })

  it('says so when the filter no longer exists', async () => {
    seedFilters([])
    await router.push('/tasks?project=filter:gone')
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.get('.tasks-title').text()).toBe('Filter')
    expect(wrapper.get('.tasks-filter-missing').text()).toBe('This filter no longer exists.')
  })

  it('asks the filters store to load when a filter is opened', async () => {
    const filters = useTaskFiltersStore()
    const load = vi.spyOn(filters, 'loadFilters').mockResolvedValue(true)
    const wrapper = mountView()
    await flushPromises()
    expect(load).not.toHaveBeenCalled()

    await router.push('/tasks?project=filter:f1')
    await flushPromises()

    expect(load).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('tries the new day again once back online, keeping the list meanwhile', async () => {
    vi.useFakeTimers({ now: new Date(2026, 9, 17, 23, 59, 58) })
    try {
      const items = useTaskItemsStore()
      const task = { id: 'a', content: 'Late', dueDate: '2026-10-17', projectId: null, priority: 4 }
      let online = true
      vi.spyOn(items, 'request').mockImplementation(async () => {
        if (!online) throw new TypeError('Failed to fetch')
        return { items: [task] }
      })
      await router.push('/tasks?project=today')
      const wrapper = mountView()
      await vi.advanceTimersByTimeAsync(500)
      online = false
      await vi.advanceTimersByTimeAsync(3000)
      expect(wrapper.text()).toContain('Late')
      expect(items.loadedDate).toBe('2026-10-17')
      online = true
      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(100)
      expect(items.loadedDate).toBe('2026-10-18')
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('loads the new day into Today when midnight passes', async () => {
    vi.useFakeTimers({ now: new Date(2026, 9, 17, 23, 59, 58) })
    try {
      const items = useTaskItemsStore()
      vi.spyOn(items, 'authHeaders').mockResolvedValue({})
      const row = (id, dueDate) => ({ id, content: id, dueDate, projectId: null, priority: 4 })
      vi.mocked(fetch).mockImplementation(async (url) => {
        const date = new URL(url, 'https://x.test').searchParams.get('date')
        const rows = [row('Late', '2026-10-17')]
        if (date === '2026-10-18') rows.push(row('Newly due', '2026-10-18'))
        return { ok: true, json: async () => ({ items: rows, projects: [], labels: [] }) }
      })
      await router.push('/tasks?project=today')
      const wrapper = mountView()
      await vi.advanceTimersByTimeAsync(500)
      expect(wrapper.text()).toContain('Late')
      expect(wrapper.text()).not.toContain('Newly due')
      await vi.advanceTimersByTimeAsync(3000)
      expect(wrapper.text()).toContain('Newly due')
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })
})
