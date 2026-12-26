import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'

import DocumentsBrowser from '../DocumentsBrowser.vue'
import { documentPageKey, useDocumentsStore } from '../../stores/documents'
import { useDocumentFilesStore } from '../../stores/documentFiles'
import { useInboxStore } from '../../stores/inbox'
import { useToastStore } from '../../stores/toasts'
import { thumbnailCache } from '../../features/documents/fileThumbnails'

let router
let push
let store
let fileStore

const FOLDERS = [
  { id: 'f-work', parent_id: null, title: 'Work', emoji: '📁' },
  { id: 'f-2026', parent_id: 'f-work', title: '2026', emoji: '📁' },
]
const DOCS = [
  {
    id: 'd-root',
    folder_id: null,
    title: 'Scratch',
    emoji: '🔹',
    starred: false,
    tags: [],
    updated_at: '2026-09-01T10:00:00Z',
  },
  {
    id: 'd-work',
    folder_id: 'f-work',
    title: 'Plan',
    emoji: '💡',
    starred: true,
    tags: [],
    updated_at: '2026-09-01T10:00:00Z',
  },
]
const FILE = {
  id: 'x-1',
  folder_id: null,
  name: 'brief.pdf',
  mime_type: 'application/pdf',
  size_bytes: 2048,
  created_at: 't0',
  updated_at: 't0',
}

function mountBrowser(folderId = null) {
  return mount(DocumentsBrowser, { props: { folderId }, global: { plugins: [router] } })
}

beforeEach(async () => {
  localStorage.clear()
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/documents/file/:fileId',
        name: 'document-file',
        component: { template: '<div />' },
      },
      { path: '/documents/:id?', name: 'documents', component: { template: '<div />' } },
    ],
  })
  await router.push('/documents')
  await router.isReady()
  push = vi.spyOn(router, 'push').mockResolvedValue()
  setActivePinia(createPinia())
  store = useDocumentsStore()
  fileStore = useDocumentFilesStore()
  vi.spyOn(store, 'authHeaders').mockResolvedValue({})
  vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})
  store.folders = FOLDERS
  store.documents = DOCS
  store.isLoaded = true
  vi.spyOn(store, 'loadDocumentPage').mockResolvedValue()
  vi.spyOn(fileStore, 'loadFiles').mockImplementation(async (folderId) => {
    const key = folderId ?? 'root'
    if (key === 'root') fileStore.files[FILE.id] = FILE
    fileStore.filePages[key] = {
      ids: key === 'root' ? [FILE.id] : [],
      loaded: true,
      loading: false,
      error: null,
    }
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('DocumentsBrowser', () => {
  it('shows the root as folder cards first, then documents and files, in a grid by default', async () => {
    const wrapper = mountBrowser(null)
    await flushPromises()
    const items = wrapper.findAll('.browser-item')
    expect(items.map((item) => item.attributes('data-kind'))).toEqual([
      'email-attachments',
      'folder',
      'file',
      'document',
    ])
    expect(items[1].text()).toContain('Work')
    expect(items[2].text()).toContain('brief.pdf')
    expect(items[2].text()).toContain('PDF')
    expect(wrapper.find('.documents-browser').classes()).toContain('layout-grid')
    expect(fileStore.loadFiles).toHaveBeenCalledWith(null, { force: false })
  })

  it('pins the Email attachments folder first in the root and opens it', async () => {
    const wrapper = mountBrowser(null)
    await flushPromises()
    const folder = wrapper.get('.browser-item[data-kind="email-attachments"]')
    expect(folder.text()).toContain('Email attachments')
    expect(folder.text()).toContain('Folder')
    // It lists the mailbox's files, so there is nothing to rename, move or delete.
    expect(folder.find('.item-menu-btn').exists()).toBe(false)
    expect(folder.attributes('draggable')).toBeUndefined()

    await folder.trigger('dblclick')
    expect(push).toHaveBeenLastCalledWith({
      path: '/documents',
      query: { folder: 'email-attachments' },
    })
    push.mockClear()
    await folder.trigger('keydown', { key: 'Enter' })
    expect(push).toHaveBeenCalledTimes(1)
  })

  it('keeps the Email attachments folder out of every other folder', async () => {
    const wrapper = mountBrowser('f-work')
    await flushPromises()
    expect(wrapper.find('.browser-item[data-kind="email-attachments"]').exists()).toBe(false)
  })

  it('shows the Email attachments folder in a workspace that has nothing else', async () => {
    store.folders = []
    store.documents = []
    fileStore.loadFiles.mockImplementation(async () => {
      fileStore.filePages.root = { ids: [], loaded: true, loading: false, error: null }
    })
    const wrapper = mountBrowser(null)
    await flushPromises()
    expect(wrapper.findAll('.browser-item')).toHaveLength(1)
    expect(wrapper.get('.browser-empty').text()).toBe(
      'No documents or files yet. Create a document or drop files here.',
    )
  })

  it('tints a document that has a background colour, in the grid and in the list', async () => {
    store.documents = [
      { ...DOCS[0], color: '#1a73e8' },
      { ...DOCS[1], folder_id: null },
    ]
    const wrapper = mountBrowser(null)
    await flushPromises()
    const tinted = () => wrapper.get('.browser-item[data-id="d-root"]')
    const plain = () => wrapper.get('.browser-item[data-id="d-work"]')

    expect(tinted().classes()).toContain('tinted')
    expect(tinted().attributes('style')).toContain('--doc-tint: #1a73e8')
    expect(plain().classes()).not.toContain('tinted')
    expect(plain().attributes('style') ?? '').not.toContain('--doc-tint')
    // A folder or file has no colour of its own.
    expect(wrapper.get('.browser-item[data-kind="folder"]').classes()).not.toContain('tinted')

    await wrapper.find('[aria-label="List view"]').trigger('click')
    expect(tinted().classes()).toContain('tinted')
    expect(tinted().attributes('style')).toContain('--doc-tint: #1a73e8')
    expect(plain().classes()).not.toContain('tinted')
  })

  it('switches to the list layout and remembers it', async () => {
    const wrapper = mountBrowser(null)
    await flushPromises()
    await wrapper.find('[aria-label="List view"]').trigger('click')
    expect(wrapper.find('.documents-browser').classes()).toContain('layout-list')
    expect(localStorage.getItem('cookie-documents-layout')).toBe('list')
    expect(wrapper.find('.browser-item[data-kind="file"]').text()).toContain('2.0 KB')
  })

  it('renders the breadcrumb and navigates on folder open', async () => {
    const wrapper = mountBrowser('f-2026')
    await flushPromises()
    const crumb = wrapper.find('.browser-breadcrumb')
    expect(crumb.text()).toContain('Documents')
    expect(crumb.text()).toContain('Work')
    expect(crumb.text()).toContain('2026')
    await wrapper.findAll('.browser-breadcrumb a')[1].trigger('click')
    expect(push).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/documents', query: { folder: 'f-work' } }),
    )

    const root = mountBrowser(null)
    await flushPromises()
    await root.find('.browser-item[data-kind="folder"]').trigger('dblclick')
    expect(push).toHaveBeenCalledWith({ path: '/documents', query: { folder: 'f-work' } })
  })

  it('opens a document and previews a PDF', async () => {
    const wrapper = mountBrowser(null)
    await flushPromises()
    await wrapper.find('.browser-item[data-kind="document"]').trigger('dblclick')
    expect(push).toHaveBeenCalledWith('/documents/d-root')
    await wrapper.find('.browser-item[data-kind="file"]').trigger('dblclick')
    expect(push).toHaveBeenCalledWith('/documents/file/x-1')
  })

  it('downloads a non-previewable file instead of opening it', async () => {
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:x'),
      revokeObjectURL: vi.fn(),
    })
    const fetchBlob = vi.spyOn(fileStore, 'fetchFileBlob').mockResolvedValue(new Blob(['x']))
    const wrapper = mountBrowser(null)
    await flushPromises()
    fileStore.files[FILE.id] = { ...FILE, mime_type: 'application/zip', name: 'a.zip' }
    await flushPromises()
    await wrapper.find('.browser-item[data-kind="file"]').trigger('dblclick')
    await flushPromises()
    expect(fetchBlob).toHaveBeenCalledWith('x-1')
    expect(push).not.toHaveBeenCalledWith('/documents/file/x-1')
  })

  it('shows image files as thumbnails and keeps the icon for everything else', async () => {
    thumbnailCache.clear()
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:thumb'),
      revokeObjectURL: vi.fn(),
    })
    const fetchBlob = vi.spyOn(fileStore, 'fetchFileBlob').mockResolvedValue(new Blob(['png']))
    const wrapper = mountBrowser(null)
    await flushPromises()
    const image = { ...FILE, id: 'x-img', name: 'photo.png', mime_type: 'image/png' }
    fileStore.files[image.id] = image
    fileStore.filePages.root.ids = [FILE.id, image.id]
    await flushPromises()

    const [pdf, photo] = wrapper.findAll('.browser-item[data-kind="file"]')
    expect(pdf.text()).toContain('brief.pdf')
    expect(pdf.find('img').exists()).toBe(false)
    expect(pdf.find('.item-icon').text()).toBe('picture_as_pdf')

    expect(photo.text()).toContain('photo.png')
    expect(photo.find('img.file-thumbnail-img').attributes('src')).toBe('blob:thumb')
    expect(photo.find('.item-icon').classes()).toContain('has-image')
    expect(fetchBlob).toHaveBeenCalledTimes(1)
    expect(fetchBlob).toHaveBeenCalledWith('x-img', { thumbnail: true })

    // Leaving and re-entering the folder reuses the cached url.
    wrapper.unmount()
    const again = mountBrowser(null)
    await flushPromises()
    fileStore.files[image.id] = image
    fileStore.filePages.root.ids = [FILE.id, image.id]
    await flushPromises()
    expect(again.findAll('img.file-thumbnail-img')).toHaveLength(1)
    expect(fetchBlob).toHaveBeenCalledTimes(1)
  })

  it('uploads files dropped onto a folder card into that folder', async () => {
    const upload = vi.spyOn(fileStore, 'uploadDropped').mockResolvedValue()
    const wrapper = mountBrowser(null)
    await flushPromises()
    const dataTransfer = { files: [new File(['x'], 'a.txt')], types: ['Files'], getData: () => '' }
    const folderCard = wrapper.find('.browser-item[data-kind="folder"]')

    await folderCard.trigger('dragover', { dataTransfer })
    expect(folderCard.classes()).toContain('drop-target')
    expect(dataTransfer.dropEffect).toBe('copy')

    // The drop is marked as taken, and bubbles so the view can clear its
    // own highlight without uploading the files a second time.
    const bubbled = []
    wrapper.element.addEventListener('drop', (event) => bubbled.push(event.defaultPrevented))
    await folderCard.trigger('drop', { dataTransfer })
    expect(upload).toHaveBeenCalledWith(dataTransfer, 'f-work')
    expect(bubbled).toEqual([true])
    expect(folderCard.classes()).not.toContain('drop-target')
  })

  it('leaves files dropped elsewhere in the pane to the view', async () => {
    const upload = vi.spyOn(fileStore, 'uploadDropped').mockResolvedValue()
    const wrapper = mountBrowser(null)
    await flushPromises()
    const bubbled = []
    wrapper.element.addEventListener('drop', (event) => bubbled.push(event.defaultPrevented))
    await wrapper.find('.browser-item[data-kind="document"]').trigger('drop', {
      dataTransfer: { files: [new File(['x'], 'a.txt')], types: ['Files'], getData: () => '' },
    })
    expect(upload).not.toHaveBeenCalled()
    expect(bubbled).toEqual([false])
  })

  it('shows upload placeholders with their error', async () => {
    fileStore.uploads = [
      {
        id: 'u-1',
        name: 'big.bin',
        folder_id: null,
        size_bytes: 1,
        status: 'error',
        error: 'File is larger than 25 MB.',
      },
    ]
    const wrapper = mountBrowser(null)
    await flushPromises()
    const placeholder = wrapper.find('.browser-item[data-kind="upload"]')
    expect(placeholder.text()).toContain('File is larger than 25 MB.')
    await placeholder.find('button').trigger('click')
    expect(fileStore.uploads).toEqual([])
  })

  it('renames a file from the kebab menu', async () => {
    const rename = vi.spyOn(fileStore, 'renameFile').mockResolvedValue()
    const wrapper = mountBrowser(null)
    await flushPromises()
    await wrapper.find('[aria-label="Actions for brief.pdf"]').trigger('click')
    await wrapper.find('.browser-menu button[data-action="rename"]').trigger('click')
    const input = wrapper.find('.browser-item[data-kind="file"] input')
    await input.setValue('brief-v2.pdf')
    await input.trigger('keydown.enter')
    expect(rename).toHaveBeenCalledWith('x-1', 'brief-v2.pdf')
  })

  describe('a file saved from an email', () => {
    const SOURCE = {
      message_id: 'message-1',
      subject: 'Signed lease',
      from_name: 'Ada',
      from_address: 'ada@example.com',
      sent_to: [],
      sent_at: '2026-12-01T09:00:00.000Z',
      is_sent: false,
    }
    async function menuOf(source_email) {
      const wrapper = mountBrowser(null)
      await flushPromises()
      fileStore.files[FILE.id] = { ...FILE, source_email }
      await wrapper.find('[aria-label="Actions for brief.pdf"]').trigger('click')
      return wrapper.find('.browser-menu button[data-action="open-email"]')
    }

    it('opens its email from the kebab menu', async () => {
      const openEmail = vi
        .spyOn(useInboxStore(), 'openEmailFromSearch')
        .mockImplementation(() => {})

      const item = await menuOf(SOURCE)
      vi.spyOn(fileStore, 'filesRequest').mockResolvedValue({
        file: { ...FILE, source_email: SOURCE },
      })
      expect(item.text()).toBe('Open email')
      await item.trigger('click')
      await flushPromises()

      expect(openEmail).toHaveBeenCalledWith(expect.objectContaining({ id: 'message-1' }))
      expect(push).toHaveBeenCalledWith('/inbox')
    })

    it('finds out the email was deleted when Open email is chosen', async () => {
      const inbox = useInboxStore()
      const openEmail = vi.spyOn(inbox, 'openEmailFromSearch').mockImplementation(() => {})
      const notify = vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})

      const item = await menuOf(SOURCE)
      vi.spyOn(fileStore, 'filesRequest').mockResolvedValue({
        file: { ...FILE, source_email: { deleted: true } },
      })
      await item.trigger('click')
      await flushPromises()

      expect(openEmail).not.toHaveBeenCalled()
      expect(push).not.toHaveBeenCalledWith('/inbox')
      expect(notify).toHaveBeenCalledWith('The email this came from has been deleted.', 'info')
      // The folder knows now too, so the menu will say so next time.
      expect(fileStore.files[FILE.id].source_email).toEqual({ deleted: true })
    })

    it('says the email is gone instead of offering to open it', async () => {
      const item = await menuOf({ deleted: true })

      expect(item.text()).toBe('Email deleted')
      expect(item.attributes('disabled')).toBeDefined()
    })

    it('has no email to open when it came from none', async () => {
      expect((await menuOf(null)).exists()).toBe(false)
    })
  })

  it('a document row menu has Version history that opens the document with history=1', async () => {
    const wrapper = mountBrowser(null)
    await flushPromises()
    await wrapper.find('[aria-label="Actions for Scratch"]').trigger('click')
    const item = wrapper.get('.browser-menu button[data-action="history"]')
    expect(item.text()).toBe('Version history')
    expect(item.attributes('role')).toBe('menuitem')
    await item.trigger('click')
    expect(push).toHaveBeenCalledWith('/documents/d-root?history=1')
    expect(wrapper.find('.browser-menu').exists()).toBe(false)

    // Folders and files have no versions.
    await wrapper.find('.browser-item[data-kind="folder"] .item-menu-btn').trigger('click')
    expect(wrapper.find('.browser-menu button[data-action="history"]').exists()).toBe(false)
  })

  it('deletes a document only after confirmation', async () => {
    vi.stubGlobal(
      'confirm',
      vi.fn(() => false),
    )
    const del = vi.spyOn(store, 'deleteDocument').mockResolvedValue()
    const wrapper = mountBrowser(null)
    await flushPromises()
    await wrapper.find('[aria-label="Actions for Scratch"]').trigger('click')
    await wrapper.find('.browser-menu button[data-action="delete"]').trigger('click')
    expect(del).not.toHaveBeenCalled()
  })

  it('moves a dragged document onto a folder card', async () => {
    const move = vi.spyOn(store, 'moveDocument').mockResolvedValue()
    const wrapper = mountBrowser(null)
    await flushPromises()
    const folderCard = wrapper.find('.browser-item[data-kind="folder"]')
    await folderCard.trigger('drop', {
      dataTransfer: { files: [], types: ['text/plain'], getData: () => 'document:d-root' },
    })
    expect(move).toHaveBeenCalledWith('d-root', 'f-work')
  })

  // A folder with hundreds of documents keeps the DOM bounded the way the
  // table did: 100 at a time, with Older/Newer moving through the page.
  it('pages a paged folder 100 documents at a time', async () => {
    const docs = Array.from({ length: 150 }, (_, i) => ({
      id: `p-${i}`,
      folder_id: null,
      title: `Paged ${String(i).padStart(3, '0')}`,
      emoji: '🔹',
      starred: false,
      tags: [],
      updated_at: 't0',
    }))
    store.workspacePaged = true
    store.documents = docs
    store.pages[documentPageKey({ folder: 'root' })] = {
      ids: docs.map((doc) => doc.id),
      nextCursor: null,
      loaded: true,
      loading: false,
    }
    const wrapper = mountBrowser(null)
    await flushPromises()
    expect(wrapper.findAll('.browser-item[data-kind="document"]')).toHaveLength(100)
    expect(wrapper.find('button.browser-page-older').exists()).toBe(true)
    expect(wrapper.find('button.browser-page-newer').exists()).toBe(false)

    await wrapper.find('button.browser-page-older').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.browser-item[data-kind="document"]')).toHaveLength(50)
    expect(wrapper.find('.browser-item[data-kind="document"]').text()).toContain('Paged 100')
    expect(wrapper.find('button.browser-page-older').exists()).toBe(false)

    await wrapper.find('button.browser-page-newer').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.browser-item[data-kind="document"]')).toHaveLength(100)
  })

  it('asks the store for more when the page has a cursor and the slice is exhausted', async () => {
    store.workspacePaged = true
    store.documents = [
      { id: 'p-0', folder_id: null, title: 'Only', emoji: '🔹', tags: [], updated_at: 't0' },
    ]
    store.pages[documentPageKey({ folder: 'root' })] = {
      ids: ['p-0'],
      nextCursor: 'cursor',
      loaded: true,
      loading: false,
    }
    const wrapper = mountBrowser(null)
    await flushPromises()
    await wrapper.find('button.browser-page-older').trigger('click')
    expect(store.loadDocumentPage).toHaveBeenCalledWith({ folder: 'root' }, { more: true })
  })

  // A folder switch while the older page is in flight leaves the new folder
  // on its first page rather than advancing it with the old folder's result.
  it('does not advance the page when the folder changes mid-load', async () => {
    const docs = (folderId, prefix) =>
      Array.from({ length: 150 }, (_, i) => ({
        id: `${prefix}-${i}`,
        folder_id: folderId,
        title: `${prefix} ${i}`,
        emoji: '🔹',
        tags: [],
        updated_at: 't0',
      }))
    const rootDocs = docs(null, 'r')
    const workDocs = docs('f-work', 'w')
    store.workspacePaged = true
    store.documents = [...rootDocs, ...workDocs]
    store.pages[documentPageKey({ folder: 'root' })] = {
      ids: rootDocs.slice(0, 100).map((doc) => doc.id),
      nextCursor: 'cursor',
      loaded: true,
      loading: false,
    }
    store.pages[documentPageKey({ folder: 'f-work' })] = {
      ids: workDocs.map((doc) => doc.id),
      nextCursor: null,
      loaded: true,
      loading: false,
    }
    const wrapper = mountBrowser(null)
    await flushPromises()
    store.loadDocumentPage.mockImplementation(async (scope, options) => {
      if (!options?.more) return
      await wrapper.setProps({ folderId: 'f-work' })
      store.pages[documentPageKey({ folder: 'root' })].ids = rootDocs.map((doc) => doc.id)
    })

    await wrapper.find('button.browser-page-older').trigger('click')
    await flushPromises()

    expect(wrapper.find('button.browser-page-newer').exists()).toBe(false)
    expect(wrapper.findAll('.browser-item[data-kind="document"]')).toHaveLength(100)
  })
})
