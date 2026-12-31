import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import RecycleBinView from '../RecycleBinView.vue'
import { useInboxStore } from '../../stores/inbox'
import { useProjectsStore } from '../../stores/projects'
import { useRecycleBinStore } from '../../stores/recycleBin'
import { useToastStore } from '../../stores/toasts'

describe('RecycleBinView', () => {
  let store
  let inbox
  let router
  let wrapper

  const items = [
    {
      id: 'd1',
      type: 'document',
      title: 'Q4 Plan',
      subtitle: 'Work',
      deletedAt: '2026-12-28T10:00:00.000Z',
      expiresAt: '2027-01-27T10:00:00.000Z',
    },
    {
      id: 'm1',
      type: 'email',
      title: 'Receipt',
      subtitle: 'Shop · Inbox',
      deletedAt: '2026-12-27T10:00:00.000Z',
      expiresAt: '2027-01-26T10:00:00.000Z',
    },
  ]

  beforeEach(async () => {
    setActivePinia(createPinia())
    store = useRecycleBinStore()
    inbox = useInboxStore()
    inbox.setComposeOwner('account-1')
    vi.spyOn(store, 'load').mockImplementation(async (type = 'all') => {
      store.filter = type
      store.items = type === 'all' ? [...items] : items.filter((entry) => entry.type === type)
      store.counts = { all: 2, email: 1, document: 1, file: 0, task: 0, event: 0, project: 0 }
      return true
    })
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/recycle-bin', name: 'recycle-bin', component: { template: '<div />' } },
        { path: '/:pathMatch(.*)*', component: { template: '<div />' } },
      ],
    })
    await router.push('/recycle-bin')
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
  })

  afterEach(() => {
    wrapper?.unmount()
    delete HTMLDialogElement.prototype.showModal
    delete HTMLDialogElement.prototype.close
    vi.restoreAllMocks()
  })

  async function render() {
    wrapper = mount(RecycleBinView, { global: { plugins: [router] } })
    await flushPromises()
  }

  it('lists deleted items, filters by type and text, and restores with an Open toast', async () => {
    const restore = vi.spyOn(store, 'restore').mockResolvedValue({
      id: 'd1',
      type: 'document',
      title: 'Q4 Plan',
      destination: '/documents/d1',
      fallback: 'Restored to Documents root because its original folder was deleted.',
    })
    const notify = vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})

    await render()
    expect(wrapper.findAll('.recycle-bin-row')).toHaveLength(2)

    await wrapper.get('.recycle-bin-search').setValue('plan')
    expect(wrapper.findAll('.recycle-bin-row')).toHaveLength(1)
    await wrapper.get('.recycle-bin-search').setValue('')

    await wrapper.get('.recycle-bin-restore').trigger('click')
    await flushPromises()
    expect(restore).toHaveBeenCalledWith(items[0])
    expect(notify).toHaveBeenCalledWith(
      'Restored "Q4 Plan". Restored to Documents root because its original folder was deleted.',
      'info',
      expect.objectContaining({ label: 'Open', undo: false }),
    )
    await notify.mock.calls[0][2].run()
    expect(router.currentRoute.value.path).toBe('/documents/d1')
  })

  it('restores a project and reloads the sidebar list', async () => {
    const project = { ...items[0], id: 'b1', type: 'project', title: 'Work', subtitle: '3 tasks' }
    items.unshift(project)
    vi.spyOn(store, 'restore').mockResolvedValue({
      id: 'p1',
      type: 'project',
      title: 'Work',
      destination: '/tasks?project=p1',
      fallback: null,
    })
    const reload = vi.spyOn(useProjectsStore(), 'loadProjects').mockResolvedValue(true)
    try {
      await render()
      expect(wrapper.get('.recycle-bin-icon').text()).toBe('folder')
      await wrapper.get('.recycle-bin-restore').trigger('click')
      await flushPromises()
      expect(reload).toHaveBeenCalledWith({ force: true })
    } finally {
      items.shift()
    }
  })

  it('switches tabs, confirms permanent delete, and confirms emptying the bin', async () => {
    const remove = vi.spyOn(store, 'deletePermanently').mockResolvedValue(true)
    const empty = vi.spyOn(store, 'empty').mockResolvedValue(2)
    vi.spyOn(window, 'confirm').mockReturnValue(true)

    await render()
    await wrapper.get('.recycle-bin-delete').trigger('click')
    await flushPromises()
    expect(remove).toHaveBeenCalledWith(items[0])

    await wrapper.get('.recycle-bin-empty-btn').trigger('click')
    expect(wrapper.get('dialog').element.open).toBe(true)
    await wrapper.get('.recycle-bin-dialog .btn-danger').trigger('click')
    await flushPromises()
    expect(empty).toHaveBeenCalledWith('all')
    expect(wrapper.get('dialog').element.open).toBe(false)

    const mailTab = wrapper.findAll('[role=tab]').find((tab) => tab.text().includes('Mail'))
    await mailTab.trigger('click')
    await flushPromises()
    expect(store.load).toHaveBeenCalledWith('email')
  })
})
