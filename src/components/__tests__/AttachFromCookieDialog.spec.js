import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'

import { setAuth0Client } from '../../auth0-client'
import { MESSAGES_API_URL, TASKS_API_URL } from '../../lib/apiWorkers'
import { MAX_ATTACHMENTS } from '../../features/mail/attachmentLimits'
import { useDocumentsStore } from '../../stores/documents'
import { useToastStore } from '../../stores/toasts'
import AttachFromCookieDialog from '../AttachFromCookieDialog.vue'

const MB = 1024 * 1024
const folder = (id, parent_id, title) => ({ id, parent_id, title, emoji: '📁' })
const uploadedFile = (id, folder_id, name, size_bytes = 4096) => ({
  id,
  folder_id,
  name,
  mime_type: 'application/pdf',
  size_bytes,
  created_at: '2026-12-01T10:00:00.000Z',
})
const cookieDocument = (id, folder_id, title) => ({ id, folder_id, title, emoji: '📝' })
const emailAttachment = (overrides = {}) => ({
  id: 'attachment-1',
  filename: 'Revised-Floor-Plan.pdf',
  contentType: 'application/pdf',
  sizeBytes: 245_760,
  downloadable: true,
  embedded: false,
  direction: 'received',
  messageId: 'message-1',
  subject: 'Revised Floor Plan',
  correspondent: { name: 'City Construction', address: 'updates@city.example', others: 0 },
  date: '2026-12-10T08:00:00.000Z',
  ...overrides,
})

const FOLDERS = [folder('house', null, 'House'), folder('legal', 'house', 'Legal')]
// What the stand-in Workers hold.
let filesByFolder
let fileMatches
let attachmentPages
let documentMatches
let failAttachments
let fetchMock
let wrapper
let documents

// The path and query of every request made, in order.
const requests = () => fetchMock.mock.calls.map(([url]) => String(url))
const requested = (url) => requests().includes(url)

beforeEach(() => {
  setActivePinia(createPinia())
  setAuth0Client({ getAccessTokenSilently: vi.fn().mockResolvedValue('test-access-token') })
  vi.spyOn(console, 'error').mockImplementation(() => {})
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
  filesByFolder = {
    root: [uploadedFile('loose', null, 'Passport-scan.pdf')],
    house: [uploadedFile('lease', 'house', 'Lease-2026.pdf', 2 * MB)],
    legal: [],
  }
  fileMatches = { files: [uploadedFile('lease', 'house', 'Lease-2026.pdf', 2 * MB)] }
  attachmentPages = { '': { attachments: [emailAttachment()], nextCursor: null } }
  documentMatches = [cookieDocument('notes', 'legal', 'Lease notes')]
  failAttachments = false
  fetchMock = vi.fn(async (url) => {
    const target = new URL(String(url))
    const json = (payload, status = 200) => ({
      ok: status < 400,
      status,
      json: async () => payload,
    })
    if (String(url).startsWith(`${TASKS_API_URL}/files`)) {
      if (target.searchParams.has('q')) return json(fileMatches)
      return json({ files: filesByFolder[target.searchParams.get('folder')] ?? [] })
    }
    if (String(url).startsWith(`${MESSAGES_API_URL}/messages/attachments`)) {
      if (failAttachments) return json({ error: 'Unavailable' }, 503)
      return json(attachmentPages[target.search.slice(1)] ?? { attachments: [], nextCursor: null })
    }
    if (String(url).startsWith(`${TASKS_API_URL}/documents`)) {
      return json({ documents: documentMatches })
    }
    return json({}, 404)
  })
  vi.stubGlobal('fetch', fetchMock)

  documents = useDocumentsStore()
  documents.folders = FOLDERS
  documents.documents = [
    cookieDocument('plan', null, 'Kitchen plan'),
    cookieDocument('notes', 'legal', 'Lease notes'),
  ]
  documents.isLoaded = true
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

async function openDialog(props = {}) {
  wrapper = mount(AttachFromCookieDialog, {
    props: { attached: [], ...props },
    attachTo: document.body,
  })
  await flushPromises()
  return new DOMWrapper(document.querySelector('dialog.attach-cookie-dialog'))
}

const tab = (dialog, name) =>
  dialog.findAll('[role="tab"]').find((button) => button.text() === name)
const rowTexts = (dialog) => dialog.findAll('.attach-cookie-row').map((row) => row.text())
const rowNamed = (dialog, name) =>
  dialog.findAll('.attach-cookie-row').find((row) => row.text().includes(name))
const folderRow = (dialog, name) =>
  dialog.findAll('.attach-cookie-folder').find((row) => row.text().includes(name))
const depths = (dialog) =>
  dialog.findAll('.attach-cookie-row').map((row) => Number(row.attributes('data-depth')))
async function search(dialog, words) {
  await dialog.get('input[type="search"]').setValue(words)
}

describe('Attach from Cookie: uploaded files', () => {
  it('opens as a dialog on Files, with the folders and the files outside any folder', async () => {
    const dialog = await openDialog()

    expect(dialog.element.open).toBe(true)
    expect(tab(dialog, 'Files').attributes('aria-selected')).toBe('true')
    expect(requested(`${TASKS_API_URL}/files?folder=root`)).toBe(true)
    expect(rowTexts(dialog)).toEqual([
      expect.stringContaining('House'),
      expect.stringContaining('Passport-scan.pdf'),
    ])
    expect(folderRow(dialog, 'House').attributes('aria-expanded')).toBe('false')
    expect(rowNamed(dialog, 'Passport-scan.pdf').text()).toContain('4.0 KB')
  })

  it('opens a folder to show the folders and files in it, and closes it again', async () => {
    const dialog = await openDialog()

    await folderRow(dialog, 'House').trigger('click')
    await flushPromises()

    expect(requested(`${TASKS_API_URL}/files?folder=house`)).toBe(true)
    expect(folderRow(dialog, 'House').attributes('aria-expanded')).toBe('true')
    expect(rowTexts(dialog)).toEqual([
      expect.stringContaining('House'),
      expect.stringContaining('Legal'),
      expect.stringContaining('Lease-2026.pdf'),
      expect.stringContaining('Passport-scan.pdf'),
    ])
    expect(depths(dialog)).toEqual([0, 1, 1, 0])

    await folderRow(dialog, 'House').trigger('click')

    expect(rowTexts(dialog)).toHaveLength(2)
  })

  it('says so when an open folder holds nothing', async () => {
    const dialog = await openDialog()
    await folderRow(dialog, 'House').trigger('click')
    await flushPromises()

    await folderRow(dialog, 'Legal').trigger('click')
    await flushPromises()

    expect(dialog.get('.attach-cookie-empty').text()).toBe('Nothing in this folder')
  })

  it('searches every uploaded file by name and says where each match is kept', async () => {
    fileMatches.truncated = true
    const dialog = await openDialog()

    await search(dialog, 'lease')
    await vi.waitFor(() => expect(requested(`${TASKS_API_URL}/files?q=lease`)).toBe(true))
    await flushPromises()

    expect(dialog.findAll('.attach-cookie-folder')).toHaveLength(0)
    const match = rowNamed(dialog, 'Lease-2026.pdf')
    expect(match.text()).toContain('Documents › House')
    expect(dialog.get('.attach-cookie-note').text()).toContain('first 100')

    await search(dialog, '')
    await vi.waitFor(() => expect(dialog.findAll('.attach-cookie-folder')).toHaveLength(1))
  })

  it('says when nothing matches a search', async () => {
    fileMatches = { files: [] }
    const dialog = await openDialog()

    await search(dialog, 'zzz')

    await vi.waitFor(() =>
      expect(dialog.find('.attach-cookie-none').text()).toBe('No files match “zzz”.'),
    )
  })

  it('greys out a file that one email cannot carry, and says why', async () => {
    filesByFolder.root = [
      uploadedFile('big', null, 'Site-video.mov', 21 * MB),
      uploadedFile('empty', null, 'Empty.txt', 0),
    ]
    const dialog = await openDialog()

    const big = rowNamed(dialog, 'Site-video.mov')
    expect(big.get('input[type="checkbox"]').attributes()).toHaveProperty('disabled')
    expect(big.text()).toContain('Larger than 20 MB')
    expect(rowNamed(dialog, 'Empty.txt').text()).toContain('Empty file')
  })
})

describe('Attach from Cookie: email attachments', () => {
  it('lists the files of earlier emails with who and what they came with', async () => {
    const dialog = await openDialog()

    await tab(dialog, 'Email attachments').trigger('click')
    await flushPromises()

    expect(requested(`${MESSAGES_API_URL}/messages/attachments`)).toBe(true)
    const row = rowNamed(dialog, 'Revised-Floor-Plan.pdf')
    expect(row.text()).toContain('From City Construction · Revised Floor Plan')
    expect(row.text()).toContain('240.0 KB')
    expect(row.text()).toContain('10 Dec')
  })

  it('narrows to received or sent, and searches by file name, subject or person', async () => {
    attachmentPages['direction=sent'] = {
      attachments: [
        emailAttachment({ id: 'sent-1', filename: 'Signed-Contract.pdf', direction: 'sent' }),
      ],
      nextCursor: null,
    }
    attachmentPages['direction=sent&q=contract'] = attachmentPages['direction=sent']
    const dialog = await openDialog()
    await tab(dialog, 'Email attachments').trigger('click')
    await flushPromises()

    await dialog
      .findAll('.attach-cookie-directions button')
      .find((button) => button.text() === 'Sent')
      .trigger('click')
    await flushPromises()

    expect(rowTexts(dialog)).toEqual([expect.stringContaining('Signed-Contract.pdf')])

    await search(dialog, 'contract')
    await vi.waitFor(() =>
      expect(requested(`${MESSAGES_API_URL}/messages/attachments?direction=sent&q=contract`)).toBe(
        true,
      ),
    )
  })

  it('loads older attachments on request', async () => {
    attachmentPages[''] = { attachments: [emailAttachment()], nextCursor: 'cursor-1' }
    attachmentPages['before=cursor-1'] = {
      attachments: [emailAttachment({ id: 'older', filename: 'Old-quote.pdf' })],
      nextCursor: null,
    }
    const dialog = await openDialog()
    await tab(dialog, 'Email attachments').trigger('click')
    await flushPromises()

    await dialog.get('.attach-cookie-more').trigger('click')
    await flushPromises()

    expect(rowTexts(dialog).filter((text) => text.includes('.pdf'))).toHaveLength(2)
    expect(dialog.find('.attach-cookie-more').exists()).toBe(false)
  })

  it('greys out a file already on the message, and one whose bytes were never stored', async () => {
    attachmentPages[''] = {
      attachments: [
        emailAttachment(),
        emailAttachment({ id: 'lost', filename: 'Site-Survey.pdf', downloadable: false }),
      ],
      nextCursor: null,
    }
    const dialog = await openDialog({ attached: [{ id: 'attachment-1', size_bytes: 245_760 }] })
    await tab(dialog, 'Email attachments').trigger('click')
    await flushPromises()

    const attached = rowNamed(dialog, 'Revised-Floor-Plan.pdf')
    expect(attached.get('input').attributes()).toHaveProperty('disabled')
    expect(attached.text()).toContain('Already attached')
    expect(rowNamed(dialog, 'Site-Survey.pdf').text()).toContain('Not stored')
  })

  it('offers to try again when the list cannot be loaded', async () => {
    failAttachments = true
    const dialog = await openDialog()
    await tab(dialog, 'Email attachments').trigger('click')
    await flushPromises()

    expect(dialog.get('[role="alert"]').text()).toContain('Could not load your email attachments.')
    failAttachments = false
    await dialog.get('[role="alert"] button').trigger('click')
    await flushPromises()

    expect(rowNamed(dialog, 'Revised-Floor-Plan.pdf')).toBeTruthy()
  })
})

describe('Attach from Cookie: documents', () => {
  it('lists documents in the same folder tree and says they attach as a PDF', async () => {
    const dialog = await openDialog()

    await tab(dialog, 'Documents').trigger('click')
    await flushPromises()

    expect(rowTexts(dialog)).toEqual([
      expect.stringContaining('House'),
      expect.stringContaining('Kitchen plan'),
    ])
    expect(dialog.get('.attach-cookie-hint').text()).toContain('PDF')

    await folderRow(dialog, 'House').trigger('click')
    await folderRow(dialog, 'Legal').trigger('click')

    expect(rowTexts(dialog)).toEqual([
      expect.stringContaining('House'),
      expect.stringContaining('Legal'),
      expect.stringContaining('Lease notes'),
      expect.stringContaining('Kitchen plan'),
    ])
    expect(depths(dialog)).toEqual([0, 1, 2, 0])
  })

  it('keeps a folder open when moving between Files and Documents', async () => {
    const dialog = await openDialog()
    await folderRow(dialog, 'House').trigger('click')
    await flushPromises()

    await tab(dialog, 'Documents').trigger('click')
    await flushPromises()

    expect(folderRow(dialog, 'House').attributes('aria-expanded')).toBe('true')
  })

  it('loads the documents of a folder when it is opened, and offers the rest', async () => {
    documents.workspacePaged = true
    documents.documents = [cookieDocument('plan', null, 'Kitchen plan')]
    documents.pages = { '["root",false,null]': { ids: ['plan'], nextCursor: null, loaded: true } }
    const load = vi
      .spyOn(documents, 'loadDocumentPage')
      .mockImplementation(async (scope, options) => {
        documents.documents = [
          ...documents.documents,
          cookieDocument(
            options?.more ? 'more' : 'first',
            'house',
            options?.more ? 'Second page' : 'First page',
          ),
        ]
        documents.pages['["house",false,null]'] = {
          ids: options?.more ? ['first', 'more'] : ['first'],
          nextCursor: options?.more ? null : 'next',
          loaded: true,
          loading: false,
        }
        return true
      })
    const dialog = await openDialog()
    await tab(dialog, 'Documents').trigger('click')
    await flushPromises()

    await folderRow(dialog, 'House').trigger('click')
    await flushPromises()

    expect(load).toHaveBeenCalledWith({ folder: 'house' })
    expect(rowNamed(dialog, 'First page')).toBeTruthy()

    await dialog.get('.attach-cookie-more').trigger('click')
    await flushPromises()

    expect(load).toHaveBeenLastCalledWith({ folder: 'house' }, { more: true })
    expect(rowNamed(dialog, 'Second page')).toBeTruthy()
    expect(dialog.find('.attach-cookie-more').exists()).toBe(false)
  })

  it('searches documents and says where each match is kept', async () => {
    const dialog = await openDialog()
    await tab(dialog, 'Documents').trigger('click')

    await search(dialog, 'lease')
    await vi.waitFor(() =>
      expect(requested(`${TASKS_API_URL}/documents?q=lease&mode=keyword`)).toBe(true),
    )
    await flushPromises()

    expect(rowNamed(dialog, 'Lease notes').text()).toContain('Documents › House › Legal')
  })
})

describe('Attach from Cookie: choosing', () => {
  async function pick(dialog, name) {
    await rowNamed(dialog, name).get('input[type="checkbox"]').setValue(true)
  }

  it('has nothing to attach until something is ticked', async () => {
    const dialog = await openDialog()

    expect(dialog.get('.attach-cookie-submit').attributes()).toHaveProperty('disabled')
    expect(dialog.get('.attach-cookie-summary').text()).toBe('Choose what to attach.')
  })

  it('keeps what is ticked across tabs and searches, and attaches it all', async () => {
    const dialog = await openDialog()
    await pick(dialog, 'Passport-scan.pdf')
    await tab(dialog, 'Email attachments').trigger('click')
    await flushPromises()
    await pick(dialog, 'Revised-Floor-Plan.pdf')
    await tab(dialog, 'Documents').trigger('click')
    await flushPromises()
    await pick(dialog, 'Kitchen plan')

    expect(dialog.get('.attach-cookie-summary').text()).toBe(
      '3 selected · 244.0 KB of 20 MB, plus 1 PDF',
    )
    await tab(dialog, 'Files').trigger('click')
    expect(rowNamed(dialog, 'Passport-scan.pdf').get('input').element.checked).toBe(true)

    const submit = dialog.get('.attach-cookie-submit')
    expect(submit.text()).toBe('Attach 3 files')
    await submit.trigger('click')

    expect(wrapper.emitted('attach')).toEqual([
      [
        [
          { kind: 'file', item: filesByFolder.root[0] },
          { kind: 'email', item: emailAttachment() },
          { kind: 'document', item: documents.documents[0] },
        ],
      ],
    ])
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('unticks', async () => {
    const dialog = await openDialog()
    await pick(dialog, 'Passport-scan.pdf')

    await rowNamed(dialog, 'Passport-scan.pdf').get('input').setValue(false)

    expect(dialog.get('.attach-cookie-submit').text()).toBe('Attach')
    expect(dialog.get('.attach-cookie-submit').attributes()).toHaveProperty('disabled')
  })

  it('counts what the message already carries, and refuses more than one email can', async () => {
    filesByFolder.root = [
      uploadedFile('a', null, 'Plans.pdf', 12 * MB),
      uploadedFile('b', null, 'Photos.zip', 6 * MB),
    ]
    const dialog = await openDialog({ attached: [{ id: 'old', size_bytes: 4 * MB }] })
    await pick(dialog, 'Plans.pdf')

    expect(dialog.get('.attach-cookie-summary').text()).toBe('1 selected · 16.0 MB of 20 MB')

    await pick(dialog, 'Photos.zip')

    expect(dialog.get('.attach-cookie-summary').text()).toBe('One email can carry 20 MB in all.')
    expect(dialog.get('.attach-cookie-submit').attributes()).toHaveProperty('disabled')
  })

  it('refuses more files than one email can carry', async () => {
    const attached = Array.from({ length: MAX_ATTACHMENTS }, (_, index) => ({
      id: `old-${index}`,
      size_bytes: 1,
    }))
    const dialog = await openDialog({ attached })
    await pick(dialog, 'Passport-scan.pdf')

    expect(dialog.get('.attach-cookie-summary').text()).toBe('One email can carry 20 files.')
    expect(dialog.get('.attach-cookie-submit').attributes()).toHaveProperty('disabled')
  })

  it('closes without attaching on Cancel, on the close button and on Escape', async () => {
    const dialog = await openDialog()
    await pick(dialog, 'Passport-scan.pdf')

    await dialog
      .findAll('button')
      .find((button) => button.text() === 'Cancel')
      .trigger('click')
    await dialog.get('[aria-label="Close"]').trigger('click')
    await dialog.trigger('cancel')

    expect(wrapper.emitted('close')).toHaveLength(3)
    expect(wrapper.emitted('attach')).toBeUndefined()
  })

  it('keeps its keys to itself, so the page behind does not act on them', async () => {
    const dialog = await openDialog()
    const onKeydown = vi.fn()
    document.addEventListener('keydown', onKeydown)

    await dialog.get('input[type="search"]').trigger('keydown', { key: 'e' })

    document.removeEventListener('keydown', onKeydown)
    expect(onKeydown).not.toHaveBeenCalled()
  })
})
