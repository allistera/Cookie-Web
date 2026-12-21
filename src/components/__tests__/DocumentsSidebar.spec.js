import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'

import DocumentsSidebar from '../DocumentsSidebar.vue'
import { useDocumentsStore } from '../../stores/documents'
import { useDocumentFilesStore } from '../../stores/documentFiles'
import { useDocumentTemplatesStore } from '../../stores/documentTemplates'
import { useToastStore } from '../../stores/toasts'

let router
let push

const FOLDERS = [
  { id: 'f-projects', parent_id: null, title: 'Projects', emoji: '📁' },
  { id: 'f-kitchen', parent_id: 'f-projects', title: 'Kitchen', emoji: '📁' },
]
const DOCS = [
  {
    id: 'd-plan',
    folder_id: 'f-kitchen',
    title: 'Plan',
    emoji: '💡',
    starred: true,
    tags: ['home', 'project'],
    updated_at: 't0',
  },
  {
    id: 'd-scratch',
    folder_id: null,
    title: 'Scratch',
    emoji: '🔹',
    starred: false,
    tags: ['home'],
    updated_at: 't0',
  },
]

function mountSidebar() {
  return mount(DocumentsSidebar, { global: { plugins: [router] } })
}

beforeEach(async () => {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/documents/:id?', name: 'documents', component: { template: '<div />' } }],
  })
  await router.push({ name: 'documents' })
  await router.isReady()
  push = vi.spyOn(router, 'push').mockResolvedValue()
  setActivePinia(createPinia())
  const store = useDocumentsStore()
  vi.spyOn(store, 'authHeaders').mockResolvedValue({})
  vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})
  vi.stubGlobal('confirm', vi.fn())
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, options = {}) => {
      const method = options.method || 'GET'
      if (method === 'GET') {
        if (String(url).includes('templates')) {
          return { ok: true, json: async () => ({ templates: [] }) }
        }
        if (String(url).includes('daily-note-seed')) {
          return { ok: true, json: async () => ({ blocks: [] }) }
        }
        return {
          ok: true,
          json: async () => ({
            folders: structuredClone(FOLDERS),
            documents: structuredClone(DOCS),
          }),
        }
      }
      if (method === 'POST') {
        const body = JSON.parse(options.body)
        if (body.kind === 'folder') {
          return {
            ok: true,
            json: async () => ({
              folder: { id: 'f-new', parent_id: body.parentId, title: body.title, emoji: '📁' },
            }),
          }
        }
        return {
          ok: true,
          json: async () => ({
            document: {
              id: 'd-new',
              folder_id: body.folderId,
              title: '',
              emoji: '🔹',
              starred: false,
              updated_at: 't1',
            },
          }),
        }
      }
      return { ok: true, json: async () => ({ ok: true }) }
    }),
  )
})

describe('DocumentsSidebar', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('renders root folders closed by default, with starred docs and tags visible', async () => {
    const wrapper = mountSidebar()
    await flushPromises()

    const text = wrapper.text()
    expect(text).toContain('Starred')
    expect(text).toContain('Projects')
    expect(text).toContain('Scratch')
    expect(text).toContain('Tags')
    expect(wrapper.findAll('.document-tag-item').map((node) => node.text())).toEqual([
      '#home2',
      '#project1',
    ])

    // Kitchen and Plan are nested under the (closed) Projects root folder.
    // Plan still appears once, in the separate Starred section above.
    const treeText = wrapper.find('.documents-tree').text()
    expect(treeText).not.toContain('Kitchen')
    expect(treeText).not.toContain('Plan')
  })

  it("shows a styled tag's icon in its colour, and # for a tag without a style", async () => {
    const wrapper = mountSidebar()
    await flushPromises()
    useDocumentsStore().tagStyles = {
      project: { icon: 'ms:star', color: '#1a73e8' },
    }
    await flushPromises()

    const [home, project] = wrapper.findAll('.document-tag-item')
    expect(home.get('.document-tag-symbol').text()).toBe('#')
    expect(home.get('.document-tag-symbol').attributes('style') ?? '').not.toContain('color')

    const symbol = project.get('.document-tag-symbol')
    expect(symbol.find('.document-icon').text()).toBe('star')
    expect(symbol.attributes('style')).toContain('color: rgb(26, 115, 232)')
    // The row is still named by the tag, not by its icon.
    expect(project.attributes('aria-label')).toBe('#project, 1 document')
  })

  it('colours the # of a tag that has a colour but no icon', async () => {
    const wrapper = mountSidebar()
    await flushPromises()
    useDocumentsStore().tagStyles = { home: { icon: null, color: '#2f9e44' } }
    await flushPromises()

    const symbol = wrapper.findAll('.document-tag-item')[0].get('.document-tag-symbol')
    expect(symbol.text()).toBe('#')
    expect(symbol.attributes('style')).toContain('color: rgb(47, 158, 68)')
  })

  it('links to the Email attachments folder and marks it while it is open', async () => {
    push.mockRestore()
    const wrapper = mountSidebar()
    await flushPromises()
    const link = wrapper.get('.email-attachments-item')
    expect(link.text()).toContain('Email attachments')
    expect(link.attributes('href')).toBe('/documents?folder=email-attachments')
    expect(link.classes()).not.toContain('active')

    await router.push({ path: '/documents', query: { folder: 'email-attachments' } })
    await flushPromises()
    expect(link.classes()).toContain('active')
  })

  it('expanding a folder reveals nested docs, collapsing hides them again', async () => {
    const wrapper = mountSidebar()
    await flushPromises()

    const projects = wrapper
      .findAll('.folder-item')
      .find((node) => node.text().includes('Projects'))
    await projects.trigger('click')

    expect(wrapper.find('.documents-tree').text()).toContain('Kitchen')

    // Kitchen is nested one level under Projects.
    const kitchen = wrapper.findAll('.folder-item').find((node) => node.text().includes('Kitchen'))
    expect(kitchen.attributes('style')).toContain('padding-left: 24px')

    await kitchen.trigger('click')
    expect(wrapper.find('.documents-tree').text()).toContain('Plan')

    await projects.trigger('click')
    expect(wrapper.find('.documents-tree').text()).not.toContain('Kitchen')
  })

  it('persists expanded folders to localStorage and restores them on remount', async () => {
    const wrapper = mountSidebar()
    await flushPromises()

    const projects = wrapper
      .findAll('.folder-item')
      .find((node) => node.text().includes('Projects'))
    await projects.trigger('click')

    expect(JSON.parse(localStorage.getItem('cookie-documents-expanded-folders'))).toEqual([
      'f-projects',
    ])

    const remounted = mountSidebar()
    await flushPromises()

    expect(remounted.find('.documents-tree').text()).toContain('Kitchen')
  })

  it('opens the folder shown in the browser and its ancestors on mount', async () => {
    await router.replace({ path: '/documents', query: { folder: 'f-kitchen' } })
    const wrapper = mountSidebar()
    await flushPromises()

    const treeText = wrapper.find('.documents-tree').text()
    expect(treeText).toContain('Kitchen')
    expect(treeText).toContain('Plan')
    expect(JSON.parse(localStorage.getItem('cookie-documents-expanded-folders'))).toEqual([
      'f-projects',
      'f-kitchen',
    ])
  })

  it('follows the browser into a folder, then into a document, without collapsing anything', async () => {
    const wrapper = mountSidebar()
    await flushPromises()
    expect(wrapper.find('.documents-tree').text()).not.toContain('Kitchen')

    await router.replace({ path: '/documents', query: { folder: 'f-projects' } })
    await flushPromises()
    expect(wrapper.find('.documents-tree').text()).toContain('Kitchen')
    expect(wrapper.find('.documents-tree').text()).not.toContain('Plan')

    // Opening a document reveals the folder chain that contains it.
    await router.replace('/documents/d-plan')
    await flushPromises()
    expect(wrapper.find('.documents-tree').text()).toContain('Plan')

    // Going back up to the root leaves the tree as it was.
    await router.replace({ path: '/documents' })
    await flushPromises()
    expect(wrapper.find('.documents-tree').text()).toContain('Plan')
  })

  it('drops a document onto the tree, the label or a root row to move it to the root', async () => {
    const wrapper = mountSidebar()
    await flushPromises()
    const store = useDocumentsStore()
    const move = vi.spyOn(store, 'moveDocument').mockResolvedValue()
    const dataTransfer = { effectAllowed: null, dropEffect: null, setData: vi.fn() }
    // Starred lists Plan too, but only tree rows are draggable.
    const rowFor = (title) =>
      wrapper
        .find('.documents-tree')
        .findAll('.doc-item')
        .find((node) => node.text().includes(title))

    // Reveal Plan, which lives in Projects/Kitchen.
    await wrapper
      .findAll('.folder-item')
      .find((node) => node.text().includes('Projects'))
      .trigger('click')
    await wrapper
      .findAll('.folder-item')
      .find((node) => node.text().includes('Kitchen'))
      .trigger('click')

    await rowFor('Plan').trigger('dragstart', { dataTransfer })
    const tree = wrapper.find('.documents-tree')
    await tree.trigger('dragover', { dataTransfer })
    expect(tree.classes()).toContain('drop-target')
    expect(wrapper.find('.documents-root-label').classes()).toContain('drop-target')
    await tree.trigger('drop')
    expect(move).toHaveBeenCalledWith('d-plan', null)

    // A root-level document row is part of the root zone too.
    await rowFor('Plan').trigger('dragstart', { dataTransfer })
    await rowFor('Scratch').trigger('dragover', { dataTransfer })
    expect(tree.classes()).toContain('drop-target')
    await rowFor('Scratch').trigger('drop')
    expect(move).toHaveBeenLastCalledWith('d-plan', null)

    // A document row inside a folder targets that folder instead.
    await rowFor('Scratch').trigger('dragstart', { dataTransfer })
    await rowFor('Plan').trigger('dragover', { dataTransfer })
    expect(tree.classes()).not.toContain('drop-target')
    const kitchen = wrapper.findAll('.folder-item').find((node) => node.text().includes('Kitchen'))
    expect(kitchen.classes()).toContain('drop-target')
    await rowFor('Plan').trigger('drop')
    expect(move).toHaveBeenLastCalledWith('d-scratch', 'f-kitchen')

    // Dropping where the document already lives is a no-op.
    move.mockClear()
    await rowFor('Scratch').trigger('dragstart', { dataTransfer })
    await tree.trigger('dragover', { dataTransfer })
    await tree.trigger('drop')
    expect(move).not.toHaveBeenCalled()
    expect(tree.classes()).not.toContain('drop-target')
  })

  it('uploads files dropped onto a folder or the root of the tree', async () => {
    const wrapper = mountSidebar()
    await flushPromises()
    const store = useDocumentsStore()
    const fileStore = useDocumentFilesStore()
    const upload = vi.spyOn(fileStore, 'uploadDropped').mockResolvedValue()
    const move = vi.spyOn(store, 'moveDocument').mockResolvedValue()
    const dataTransfer = { types: ['Files'], files: [new File(['x'], 'a.txt')], getData: () => '' }
    const projects = wrapper
      .findAll('.folder-item')
      .find((node) => node.text().includes('Projects'))

    await projects.trigger('dragover', { dataTransfer })
    expect(projects.classes()).toContain('drop-target')
    expect(dataTransfer.dropEffect).toBe('copy')
    // Unless the drop is cancelled the browser opens the file itself.
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    drop.dataTransfer = dataTransfer
    projects.element.dispatchEvent(drop)
    await flushPromises()
    expect(drop.defaultPrevented).toBe(true)
    expect(upload).toHaveBeenLastCalledWith(dataTransfer, 'f-projects')
    expect(projects.classes()).not.toContain('drop-target')

    const tree = wrapper.find('.documents-tree')
    await tree.trigger('dragover', { dataTransfer })
    expect(tree.classes()).toContain('drop-target')
    await tree.trigger('drop', { dataTransfer })
    expect(upload).toHaveBeenLastCalledWith(dataTransfer, null)
    expect(move).not.toHaveBeenCalled()
  })

  it('opens the new document picker', async () => {
    const wrapper = mountSidebar()
    await flushPromises()

    await wrapper.find('.compose-btn').trigger('click')
    await flushPromises()

    expect(useDocumentTemplatesStore().newDocumentDialogOpen).toBe(true)
    expect(push).not.toHaveBeenCalled()
  })

  it('shows Time Management above Documents and opens today’s note on click', async () => {
    const wrapper = mountSidebar()
    await flushPromises()

    expect(wrapper.text().indexOf('Time Management')).toBeLessThan(
      wrapper.text().indexOf('Documents'),
    )

    await wrapper.find('.time-management-nav .nav-item').trigger('click')
    await flushPromises()

    expect(push).toHaveBeenCalledWith('/documents/d-new')
  })

  it('creates a root folder through the inline input', async () => {
    const wrapper = mountSidebar()
    await flushPromises()

    expect(wrapper.find('.documents-root-label .new-folder-btn').exists()).toBe(true)
    expect(wrapper.find('.documents-tree > .new-folder-btn').exists()).toBe(false)

    await wrapper.find('.new-folder-btn').trigger('click')
    const input = wrapper.find('.new-folder-row input')
    await input.setValue('Reading list')
    // jsdom does not synthesize a submit from Enter; fire it directly.
    await wrapper.find('.new-folder-row').trigger('submit')
    await flushPromises()

    expect(wrapper.text()).toContain('Reading list')
  })

  it('requires confirmation before deleting a document', async () => {
    const wrapper = mountSidebar()
    await flushPromises()
    const store = useDocumentsStore()
    const deleteDocument = vi.spyOn(store, 'deleteDocument').mockResolvedValue(true)
    const deleteButton = wrapper.get('[aria-label="Delete Scratch"]')

    confirm.mockReturnValueOnce(false)
    await deleteButton.trigger('click')
    expect(confirm).toHaveBeenCalledWith(
      'Delete document "Scratch"?\n\nThis action cannot be undone.',
    )
    expect(deleteDocument).not.toHaveBeenCalled()

    confirm.mockReturnValueOnce(true)
    await deleteButton.trigger('click')
    expect(deleteDocument).toHaveBeenCalledWith('d-scratch')
  })

  it('explains the consequences and requires confirmation before deleting a folder', async () => {
    const wrapper = mountSidebar()
    await flushPromises()
    const store = useDocumentsStore()
    const deleteFolder = vi.spyOn(store, 'deleteFolder').mockResolvedValue()
    const deleteButton = wrapper.get('[aria-label="Delete Projects"]')

    confirm.mockReturnValueOnce(false)
    await deleteButton.trigger('click')
    expect(confirm).toHaveBeenCalledWith(
      'Delete folder "Projects" and its subfolders?\n\nDocuments inside will be moved to Documents. This action cannot be undone.',
    )
    expect(deleteFolder).not.toHaveBeenCalled()

    confirm.mockReturnValueOnce(true)
    await deleteButton.trigger('click')
    expect(deleteFolder).toHaveBeenCalledWith('f-projects')
  })

  it('navigates the browser to a folder when its row is clicked', async () => {
    const wrapper = mountSidebar()
    await flushPromises()
    await wrapper.find('.folder-item').trigger('click')
    expect(push).toHaveBeenCalledWith({ path: '/documents', query: { folder: 'f-projects' } })
  })

  it('accepts a file dragged from the browser onto a folder row', async () => {
    const wrapper = mountSidebar()
    await flushPromises()
    const fileStore = useDocumentFilesStore()
    const moveFile = vi.spyOn(fileStore, 'moveFile').mockResolvedValue()
    await wrapper.find('.folder-item').trigger('drop', {
      dataTransfer: { types: ['text/plain'], getData: () => 'file:x-1' },
    })
    expect(moveFile).toHaveBeenCalledWith('x-1', 'f-projects')
  })
})

describe('DocumentsSidebar folder editing', () => {
  beforeEach(() => localStorage.clear())

  it('renames a folder once even when Enter is followed by blur', async () => {
    const wrapper = mountSidebar()
    await flushPromises()
    const rename = vi.spyOn(useDocumentsStore(), 'renameFolder').mockResolvedValue()
    await wrapper.get('.folder-item').trigger('dblclick')
    const input = wrapper.get('.folder-rename-input')
    await input.setValue('  Renamed  ')
    await input.trigger('keydown', { key: 'Enter' })
    await input.trigger('blur')
    expect(rename).toHaveBeenCalledExactlyOnceWith('f-projects', 'Renamed')
    expect(wrapper.find('.folder-rename-input').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each(['Projects', '   '])('does not submit a redundant rename: %s', async (title) => {
    const wrapper = mountSidebar()
    await flushPromises()
    const rename = vi.spyOn(useDocumentsStore(), 'renameFolder').mockResolvedValue()
    await wrapper.get('.folder-item').trigger('dblclick')
    await wrapper.get('.folder-rename-input').setValue(title)
    await wrapper.get('.folder-rename-input').trigger('blur')
    expect(rename).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('cancels folder renaming with Escape', async () => {
    const wrapper = mountSidebar()
    await flushPromises()
    const rename = vi.spyOn(useDocumentsStore(), 'renameFolder').mockResolvedValue()
    await wrapper.get('.folder-item').trigger('dblclick')
    await wrapper.get('.folder-rename-input').trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('.folder-rename-input').exists()).toBe(false)
    expect(rename).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('ignores an empty folder title', async () => {
    const wrapper = mountSidebar()
    await flushPromises()
    const create = vi.spyOn(useDocumentsStore(), 'createFolder').mockResolvedValue(null)
    await wrapper.get('.new-folder-btn').trigger('click')
    await wrapper.get('.new-folder-row input').setValue('   ')
    await wrapper.get('.new-folder-row').trigger('submit')
    expect(create).not.toHaveBeenCalled()
    expect(wrapper.find('.new-folder-row').exists()).toBe(false)
    wrapper.unmount()
  })

  it('creates a nested folder and expands its parent', async () => {
    const wrapper = mountSidebar()
    await flushPromises()
    const create = vi.spyOn(useDocumentsStore(), 'createFolder').mockResolvedValue({ id: 'child' })
    await wrapper.get('[aria-label="New folder in Projects"]').trigger('click')
    await wrapper.get('.new-folder-row input').setValue('Child')
    await wrapper.get('.new-folder-row').trigger('submit')
    await flushPromises()
    expect(create).toHaveBeenCalledExactlyOnceWith({ title: 'Child', parentId: 'f-projects' })
    expect(JSON.parse(localStorage.getItem('cookie-documents-expanded-folders'))).toEqual(
      expect.arrayContaining(['child', 'f-projects']),
    )
    wrapper.unmount()
  })

  it.each([true, false])(
    'navigates away from an open document only after successful deletion: %s',
    async (deleted) => {
      await router.replace('/documents/d-scratch')
      const wrapper = mountSidebar()
      await flushPromises()
      vi.spyOn(useDocumentsStore(), 'deleteDocument').mockResolvedValue(deleted)
      confirm.mockReturnValue(true)
      push.mockClear()
      await wrapper.get('[aria-label="Delete Scratch"]').trigger('click')
      await flushPromises()
      expect(push.mock.calls).toEqual(deleted ? [['/documents']] : [])
      wrapper.unmount()
    },
  )
})

describe('DocumentsSidebar drag and loading states', () => {
  beforeEach(() => localStorage.clear())

  it('ignores drags without a supported text payload', async () => {
    const wrapper = mountSidebar()
    await flushPromises()
    const move = vi.spyOn(useDocumentsStore(), 'moveDocument').mockResolvedValue()
    const tree = wrapper.get('.documents-tree')
    await tree.trigger('dragover', { dataTransfer: { types: ['text/uri-list'] } })
    expect(tree.classes()).not.toContain('drop-target')
    await tree.trigger('drop', { dataTransfer: { getData: () => 'folder:unknown' } })
    await tree.trigger('drop')
    expect(move).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('highlights external text drags and clears only when leaving the drop zone', async () => {
    const wrapper = mountSidebar()
    await flushPromises()
    const tree = wrapper.get('.documents-tree')
    const dataTransfer = { types: ['text/plain'], dropEffect: '' }
    await tree.trigger('dragover', { dataTransfer })
    expect(tree.classes()).toContain('drop-target')
    expect(dataTransfer.dropEffect).toBe('move')
    await tree.trigger('dragleave', { relatedTarget: tree.get('.folder-item').element })
    expect(tree.classes()).toContain('drop-target')
    await tree.trigger('dragleave', { relatedTarget: document.body })
    expect(tree.classes()).not.toContain('drop-target')
    wrapper.unmount()
  })

  it('moves externally dragged documents into a folder', async () => {
    const wrapper = mountSidebar()
    await flushPromises()
    const move = vi.spyOn(useDocumentsStore(), 'moveDocument').mockResolvedValue()
    await wrapper.get('.folder-item').trigger('drop', {
      dataTransfer: { getData: () => 'document:d-scratch' },
    })
    expect(move).toHaveBeenCalledExactlyOnceWith('d-scratch', 'f-projects')
    wrapper.unmount()
  })

  it('clears the drag highlight when a document drag ends', async () => {
    const wrapper = mountSidebar()
    await flushPromises()
    const row = wrapper.get('.documents-tree .doc-item')
    const transfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' }
    await row.trigger('dragstart', { dataTransfer: transfer })
    await wrapper.get('.folder-item').trigger('dragover', { dataTransfer: transfer })
    expect(wrapper.get('.folder-item').classes()).toContain('drop-target')
    await row.trigger('dragend')
    expect(wrapper.get('.folder-item').classes()).not.toContain('drop-target')
    expect(transfer.setData).toHaveBeenCalledExactlyOnceWith('text/plain', 'd-scratch')
    wrapper.unmount()
  })

  it('disables Today while opening and stays put when no note is returned', async () => {
    const wrapper = mountSidebar()
    await flushPromises()
    let finish
    const open = vi.spyOn(useDocumentTemplatesStore(), 'openTodayNote').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const button = wrapper.get('.time-management-nav .nav-item')
    await button.trigger('click')
    expect(button.attributes('disabled')).toBeDefined()
    expect(open).toHaveBeenCalledTimes(1)
    finish(null)
    await flushPromises()
    expect(button.attributes('disabled')).toBeUndefined()
    expect(push).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
