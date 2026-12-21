import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'

import { setAuth0Client } from '../../auth0-client'
import { MESSAGES_API_URL, TASKS_API_URL } from '../../lib/apiWorkers'
import { useDocumentsStore } from '../../stores/documents'
import { useDocumentFilesStore } from '../../stores/documentFiles'
import { useInboxStore } from '../../stores/inbox'
import { useToastStore } from '../../stores/toasts'
import SaveToDocumentsDialog from '../SaveToDocumentsDialog.vue'

const folder = (id, parent_id, title) => ({ id, parent_id, title })
const FOLDERS = [
  folder('house', null, 'House'),
  folder('legal', 'house', 'Legal'),
  folder('work', null, 'Work'),
]
const ATTACHMENT = {
  id: 'attachment-1',
  filename: 'lease.pdf',
  content_type: 'application/pdf',
  size_bytes: 2048,
  downloadable: true,
}
const savedFile = (folder_id) => ({
  id: 'file-1',
  folder_id,
  name: 'lease.pdf',
  mime_type: 'application/pdf',
  size_bytes: 2048,
  source_email: { message_id: 'message-1', subject: 'Signed lease' },
})

// What the stand-in tasks Worker answers an upload with; a function of the
// folder asked for, so a test can hold it back or refuse it.
let answerUpload
let fetchMock
let wrapper
let documents
let fileStore
let inbox
let router
let push

const uploads = () =>
  fetchMock.mock.calls.filter(([url, options]) => {
    return String(url) === `${TASKS_API_URL}/files` && options?.method === 'POST'
  })

beforeEach(() => {
  setActivePinia(createPinia())
  setAuth0Client({ getAccessTokenSilently: vi.fn().mockResolvedValue('test-access-token') })
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:rest(.*)*', component: { template: '<div />' } }],
  })
  push = vi.spyOn(router, 'push').mockResolvedValue()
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
  answerUpload = async (folderId) => ({ status: 201, body: { file: savedFile(folderId) } })
  fetchMock = vi.fn(async (url, options) => {
    if (String(url).startsWith(`${MESSAGES_API_URL}/messages/attachment-content`)) {
      return { ok: true, status: 200, blob: async () => new Blob(['%PDF']) }
    }
    if (String(url) === `${TASKS_API_URL}/files` && options?.method === 'POST') {
      const { status, body } = await answerUpload(options.body.get('folder') ?? null)
      return { ok: status < 400, status, json: async () => body }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  })
  vi.stubGlobal('fetch', fetchMock)

  documents = useDocumentsStore()

  fileStore = useDocumentFilesStore()
  documents.folders = FOLDERS
  documents.isLoaded = true
  inbox = useInboxStore()
  vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})
})

afterEach(() => {
  wrapper?.unmount()
  delete HTMLDialogElement.prototype.showModal
  delete HTMLDialogElement.prototype.close
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function openDialog(attachment = ATTACHMENT) {
  wrapper = mount(SaveToDocumentsDialog, {
    props: { attachment },
    attachTo: document.body,
    global: { plugins: [router] },
  })
  await flushPromises()
  return new DOMWrapper(document.querySelector('dialog.save-documents-dialog'))
}

// A choice is named by its folder; the icon beside the name is not part of it.
const nameOf = (row) => row.find('.save-documents-name').text()
const choices = (dialog) => dialog.findAll('.save-documents-choice').map(nameOf)
const choice = (dialog, name) =>
  dialog.findAll('.save-documents-choice').find((row) => nameOf(row) === name)
const opener = (dialog, name) => dialog.find(`button[aria-label="Open ${name}"]`)
const saveButton = (dialog) => dialog.find('.save-documents-save')

describe('SaveToDocumentsDialog', () => {
  it('opens as a modal that names the file and offers the top of Documents and its folders', async () => {
    const dialog = await openDialog()

    expect(dialog.element.open).toBe(true)
    expect(dialog.attributes('aria-label')).toBe('Save to Documents')
    expect(dialog.find('.save-documents-file').text()).toBe('lease.pdf')
    expect(choices(dialog)).toEqual(['Documents', 'House', 'Work'])
    expect(choice(dialog, 'Documents').attributes('aria-checked')).toBe('true')
  })

  it('shows the folders inside a folder when it is opened', async () => {
    const dialog = await openDialog()

    expect(opener(dialog, 'Work').exists()).toBe(false)
    await opener(dialog, 'House').trigger('click')

    expect(choices(dialog)).toEqual(['Documents', 'House', 'Legal', 'Work'])
    expect(dialog.find('button[aria-label="Close House"]').exists()).toBe(true)
  })

  it('loads the folders when Documents has not been opened yet', async () => {
    documents.isLoaded = false
    const load = vi.spyOn(documents, 'loadWorkspace').mockResolvedValue(true)

    await openDialog()

    expect(load).toHaveBeenCalled()
  })

  it('saves a copy to the top of Documents and says where it went', async () => {
    fileStore.filePages = { root: { loaded: true, ids: [] } }
    const dialog = await openDialog()

    await saveButton(dialog).trigger('click')
    await flushPromises()

    expect(uploads()).toHaveLength(1)
    expect(uploads()[0][1].body.has('folder')).toBe(false)
    expect(uploads()[0][1].body.get('source_attachment')).toBe('attachment-1')
    expect(useToastStore().notify).toHaveBeenCalledWith('Saved to Documents', 'info', {
      label: 'Open',
      run: expect.any(Function),
      // Not an undo: the U shortcut must leave it alone.
      undo: false,
    })
    expect(fileStore.filePages.root.ids).toEqual(['file-1'])
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('saves into the folder that was picked, and Open goes to that folder', async () => {
    const dialog = await openDialog()
    await opener(dialog, 'House').trigger('click')
    await choice(dialog, 'Legal').trigger('click')
    expect(choice(dialog, 'Legal').attributes('aria-checked')).toBe('true')
    expect(choice(dialog, 'Documents').attributes('aria-checked')).toBe('false')

    await saveButton(dialog).trigger('click')
    await flushPromises()

    expect(uploads()[0][1].body.get('folder')).toBe('legal')
    const [message, , action] = useToastStore().notify.mock.calls[0]
    expect(message).toBe('Saved to Documents › House › Legal')
    action.run()
    expect(push).toHaveBeenCalledWith({ path: '/documents', query: { folder: 'legal' } })
  })

  it('says the file is already there instead of saving it twice', async () => {
    answerUpload = async (folderId) => ({
      status: 409,
      body: { error: 'Already saved there', file: savedFile(folderId) },
    })
    const dialog = await openDialog()
    await choice(dialog, 'Work').trigger('click')

    await saveButton(dialog).trigger('click')
    await flushPromises()

    expect(useToastStore().notify).toHaveBeenCalledWith(
      'Already saved in Documents › Work',
      'info',
      {
        label: 'Open',
        run: expect.any(Function),
        // Not an undo: the U shortcut must leave it alone.
        undo: false,
      },
    )
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('cannot be saved twice while the copy is being made', async () => {
    let finish
    answerUpload = (folderId) =>
      new Promise((resolve) => {
        finish = () => resolve({ status: 201, body: { file: savedFile(folderId) } })
      })
    const dialog = await openDialog()

    await saveButton(dialog).trigger('click')
    await flushPromises()

    expect(saveButton(dialog).attributes('disabled')).toBeDefined()
    expect(saveButton(dialog).text()).toBe('Saving…')
    await saveButton(dialog).trigger('click')
    finish()
    await flushPromises()
    expect(uploads()).toHaveLength(1)
  })

  it('stays open and says why when the copy fails', async () => {
    answerUpload = async () => ({ status: 413, body: { error: 'File is larger than 25 MB' } })
    const dialog = await openDialog()

    await saveButton(dialog).trigger('click')
    await flushPromises()

    expect(dialog.find('[role="alert"]').text()).toBe('File is larger than 25 MB')
    expect(saveButton(dialog).attributes('disabled')).toBeUndefined()
    expect(wrapper.emitted('close')).toBeUndefined()
    expect(useToastStore().notify).not.toHaveBeenCalled()
  })

  it('closes without saving', async () => {
    const dialog = await openDialog()

    await dialog.find('.save-documents-cancel').trigger('click')

    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(uploads()).toHaveLength(0)
  })

  it('stops copying when the dialog is closed during the save', async () => {
    let downloadSignal
    fetchMock.mockImplementationOnce((url, options) => {
      downloadSignal = options?.signal
      return new Promise(() => {})
    })
    const dialog = await openDialog()
    await saveButton(dialog).trigger('click')
    await flushPromises()

    await dialog.find('.save-documents-cancel').trigger('click')
    await flushPromises()

    expect(downloadSignal?.aborted).toBe(true)
    expect(uploads()).toHaveLength(0)
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('still says where a copy went that was stored as the dialog closed', async () => {
    let finish
    answerUpload = (folderId) =>
      new Promise((resolve) => {
        finish = () => resolve({ status: 201, body: { file: savedFile(folderId) } })
      })
    const dialog = await openDialog()
    await saveButton(dialog).trigger('click')
    await flushPromises()

    // The Worker had the file before the close could stop it.
    await dialog.find('.save-documents-cancel').trigger('click')
    finish()
    await flushPromises()

    expect(fileStore.files['file-1']).toBeDefined()
    expect(useToastStore().notify).toHaveBeenCalledWith(
      'Saved to Documents',
      'info',
      expect.objectContaining({ label: 'Open' }),
    )
  })

  it('says the connection failed in plain words when Cookie cannot be reached', async () => {
    fetchMock.mockImplementationOnce(async () => {
      throw new TypeError('Failed to fetch')
    })
    const dialog = await openDialog()

    await saveButton(dialog).trigger('click')
    await flushPromises()

    expect(dialog.find('[role="alert"]').text()).toBe(
      'Cookie could not be reached. Check your connection and try again.',
    )
  })

  it('drops a copy that lands after someone else signed in', async () => {
    let finish
    answerUpload = (folderId) =>
      new Promise((resolve) => {
        finish = () => resolve({ status: 201, body: { file: savedFile(folderId) } })
      })
    const dialog = await openDialog()
    await saveButton(dialog).trigger('click')
    await flushPromises()

    inbox.composeOwnerSub = 'someone-else'
    await flushPromises()
    finish()
    await flushPromises()

    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(fileStore.files['file-1']).toBeUndefined()
    expect(useToastStore().notify).not.toHaveBeenCalled()
  })
})
