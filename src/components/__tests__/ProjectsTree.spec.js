import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import ProjectsTree from '../ProjectsTree.vue'
import { useTaskItemsStore } from '../../stores/taskItems'
import { useToastStore } from '../../stores/toasts'

const TASK = {
  id: 't1',
  kind: 'task',
  content: 'Water plants',
  projectId: null,
  parentId: null,
  recurrence: 'daily',
  dueDate: '2026-10-05',
  completedAt: null,
  priority: 4,
  labels: [],
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
})

async function completeAndUndo(request) {
  const items = useTaskItemsStore()
  vi.spyOn(items, 'request').mockImplementation(request)
  const wrapper = mount(ProjectsTree, {
    props: { tasks: [TASK], projects: [], today: '2026-10-05' },
  })
  await flushPromises()
  await wrapper.get('[aria-label^="Complete"], [aria-label^="Mark"]').trigger('click')
  await flushPromises()
  const toasts = useToastStore()
  await toasts.runToastAction(toasts.toasts.find((toast) => toast.action).id)
  await flushPromises()
  return { wrapper, items, toasts }
}

describe('ProjectsTree', () => {
  it('undoing a repeating task moves it back to the date it was done on', async () => {
    const { items } = await completeAndUndo(async (_method, { body }) => ({
      item: { ...TASK, dueDate: body.completed ? '2026-10-06' : body.dueDate },
    }))
    expect(items.request).toHaveBeenCalledTimes(2)
    // Only while it still sits on the date the completion gave it.
    expect(items.request).toHaveBeenLastCalledWith('PATCH', {
      body: { id: 't1', dueDate: '2026-10-05', ifDueDate: '2026-10-06' },
    })
  })

  it('says so when the date could not be put back', async () => {
    const { toasts } = await completeAndUndo(async (_method, { body }) => {
      if (body.completed) return { item: { ...TASK, dueDate: '2026-10-06' } }
      throw new Error('409')
    })
    expect(toasts.toasts.at(-1)).toMatchObject({ kind: 'error' })
  })

  it('undoing an ordinary task reopens it', async () => {
    const plain = { ...TASK, recurrence: null }
    const items = useTaskItemsStore()
    vi.spyOn(items, 'request').mockResolvedValue({ item: plain, changedIds: ['t1'] })
    const wrapper = mount(ProjectsTree, {
      props: { tasks: [plain], projects: [], today: '2026-10-05' },
    })
    await wrapper.get('[aria-label^="Complete"], [aria-label^="Mark"]').trigger('click')
    await flushPromises()
    const toasts = useToastStore()
    await toasts.runToastAction(toasts.toasts[0].id)
    expect(items.request).toHaveBeenLastCalledWith('POST', {
      params: '/batch-complete',
      body: { ids: ['t1'], completed: false },
    })
  })
})
