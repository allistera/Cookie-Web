import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setAuth0Client } from '../../auth0-client'
import { TASKS_API_URL } from '../../lib/apiWorkers'
import { MAX_ATTACHMENTS } from '../../features/mail/attachmentLimits'
import { attachPicked, attachPickedToComposer } from '../../features/mail/cookieAttachments'
import { useDocumentsStore } from '../documents'
import { useInboxStore } from '../inbox'
import { useToastStore } from '../toasts'

const emailAttachment = (overrides = {}) => ({
  id: 'attachment-1',
  filename: 'invoice.pdf',
  contentType: 'application/pdf',
  sizeBytes: 2048,
  downloadable: true,
  ...overrides,
})
const uploadedFile = (overrides = {}) => ({
  id: 'file-1',
  folder_id: null,
  name: 'Lease-2026.pdf',
  mime_type: 'application/pdf',
  size_bytes: 8,
  ...overrides,
})
const cookieDocument = (overrides = {}) => ({ id: 'doc-1', title: 'Kitchen plan', ...overrides })
const pick = (kind, item) => ({ kind, item })

let store
let upload
// Draws a document as a PDF. The real one needs a canvas, which jsdom lacks;
// reading the document and saving it first run for real.
let renderPdf
let notify
let fetchMock
// What the stand-in Workers hold: file bytes by id and documents by id.
let fileBytes
let documents

beforeEach(() => {
  setActivePinia(createPinia())
  setAuth0Client({ getAccessTokenSilently: vi.fn().mockResolvedValue('test-access-token') })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  renderPdf = vi.fn(async () => new Blob(['%PDF-made'], { type: 'application/pdf' }))
  fileBytes = { 'file-1': '%PDF-1.4' }
  documents = {
    'doc-1': {
      id: 'doc-1',
      title: 'Kitchen plan',
      blocks: [{ type: 'paragraph', data: { text: 'Measure the worktop' } }],
    },
  }
  fetchMock = vi.fn(async (url) => {
    const target = String(url)
    const file = /\/files\/([^/]+)\/content$/.exec(target)
    if (file) {
      const bytes = fileBytes[decodeURIComponent(file[1])]
      return {
        ok: bytes !== undefined,
        status: bytes === undefined ? 404 : 200,
        blob: async () => new Blob([bytes]),
      }
    }
    const id = new URL(target).searchParams.get('id')
    if (target.startsWith(`${TASKS_API_URL}/documents`) && id) {
      const document = documents[id]
      return {
        ok: Boolean(document),
        status: document ? 200 : 404,
        json: async () => (document ? { document } : { error: 'Document not found' }),
      }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  })
  vi.stubGlobal('fetch', fetchMock)

  store = useInboxStore()
  notify = vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})
  upload = vi.spyOn(store, 'uploadAttachmentFile').mockImplementation(async (file) => ({
    id: `att-${file.name}`,
    filename: file.name,
    content_type: file.type,
    size_bytes: file.size,
  }))
})

afterEach(async () => {
  await vi.dynamicImportSettled()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('uploadAttachmentSources', () => {
  it('reads it, uploads what it read, and counts the reading as an upload in progress', async () => {
    const file = new File(['%PDF'], 'Lease.pdf', { type: 'application/pdf' })
    let finishReading
    const source = {
      name: 'Lease.pdf',
      load: () => new Promise((resolve) => (finishReading = resolve)),
    }

    const uploading = store.uploadAttachmentSources([source])
    await vi.waitFor(() => expect(finishReading).toBeTypeOf('function'))
    expect(store.pendingAttachmentUploads).toBe(1)
    expect(upload).not.toHaveBeenCalled()
    finishReading(file)

    expect(await uploading).toEqual([
      {
        id: 'att-Lease.pdf',
        filename: 'Lease.pdf',
        content_type: 'application/pdf',
        size_bytes: 4,
        source: 'upload',
      },
    ])
    expect(upload).toHaveBeenCalledWith(file)
    expect(store.pendingAttachmentUploads).toBe(0)
  })

  it('names what could not be read and carries on with the rest', async () => {
    const good = new File(['%PDF'], 'good.pdf')
    const uploaded = await store.uploadAttachmentSources([
      { name: 'Broken.pdf', load: async () => Promise.reject(new Error('gone')) },
      { name: 'good.pdf', load: async () => good },
    ])

    expect(uploaded.map((attachment) => attachment.filename)).toEqual(['good.pdf'])
    expect(notify).toHaveBeenCalledWith('Could not attach Broken.pdf.', 'error')
    expect(store.pendingAttachmentUploads).toBe(0)
  })
})

describe('attachPicked', () => {
  it('attaches an email attachment where it is, without reading or uploading anything', async () => {
    const rows = await attachPicked(store, [pick('email', emailAttachment())], [])

    expect(rows).toEqual([
      {
        id: 'attachment-1',
        filename: 'invoice.pdf',
        content_type: 'application/pdf',
        size_bytes: 2048,
        source: 'inbound',
      },
    ])
    expect(upload).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('copies an uploaded file in under its own name and type', async () => {
    const rows = await attachPicked(store, [pick('file', uploadedFile())], [])

    const sent = upload.mock.calls[0][0]
    expect(sent.name).toBe('Lease-2026.pdf')
    expect(sent.type).toBe('application/pdf')
    expect(await sent.text()).toBe('%PDF-1.4')
    expect(rows).toEqual([
      {
        id: 'att-Lease-2026.pdf',
        filename: 'Lease-2026.pdf',
        content_type: 'application/pdf',
        size_bytes: 8,
        source: 'upload',
      },
    ])
  })

  it('attaches a document as a PDF of what is saved', async () => {
    const rows = await attachPicked(store, [pick('document', cookieDocument())], [], {
      renderPdf,
    })

    const sent = upload.mock.calls[0][0]
    expect(sent.name).toBe('Kitchen plan.pdf')
    expect(sent.type).toBe('application/pdf')
    expect(await sent.text()).toBe('%PDF-made')
    expect(renderPdf).toHaveBeenCalledExactlyOnceWith(
      [{ type: 'paragraph', data: { text: 'Measure the worktop' } }],
      'Kitchen plan',
    )
    expect(rows.map((row) => [row.filename, row.source])).toEqual([['Kitchen plan.pdf', 'upload']])
  })

  it('saves the edits to a document that is open before making its PDF', async () => {
    const documentsStore = useDocumentsStore()
    documentsStore.openDocId = 'doc-1'
    const order = []
    vi.spyOn(documentsStore, 'flushPendingSave').mockImplementation(async () => {
      order.push('saved')
      documents['doc-1'].blocks = [{ type: 'paragraph', data: { text: 'Edited a moment ago' } }]
      return true
    })
    fetchMock.mockImplementationOnce(async () => {
      order.push('read')
      return { ok: true, status: 200, json: async () => ({ document: documents['doc-1'] }) }
    })

    await attachPicked(store, [pick('document', cookieDocument())], [], { renderPdf })

    expect(order).toEqual(['saved', 'read'])
    expect(renderPdf.mock.calls[0][0]).toEqual([
      { type: 'paragraph', data: { text: 'Edited a moment ago' } },
    ])
  })

  it('does not attach a PDF that would miss edits that could not be saved', async () => {
    const documentsStore = useDocumentsStore()
    documentsStore.openDocId = 'doc-1'
    vi.spyOn(documentsStore, 'flushPendingSave').mockResolvedValue(false)

    const rows = await attachPicked(store, [pick('document', cookieDocument())], [], {
      renderPdf,
    })

    expect(rows).toEqual([])
    expect(upload).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith('Could not attach Kitchen plan.pdf.', 'error')
  })

  it('leaves the document store alone for a document that is not open', async () => {
    const documentsStore = useDocumentsStore()
    documentsStore.openDocId = 'another-doc'
    const flush = vi.spyOn(documentsStore, 'flushPendingSave')

    await attachPicked(store, [pick('document', cookieDocument())], [], { renderPdf })

    expect(flush).not.toHaveBeenCalled()
  })

  it('puts email attachments first, then the copies in the order they were picked', async () => {
    const rows = await attachPicked(
      store,
      [
        pick('document', cookieDocument()),
        pick('email', emailAttachment()),
        pick('file', uploadedFile()),
      ],
      [],
      { renderPdf },
    )

    expect(rows.map((row) => row.filename)).toEqual([
      'invoice.pdf',
      'Kitchen plan.pdf',
      'Lease-2026.pdf',
    ])
  })

  it('does not attach an email attachment the message already has', async () => {
    const rows = await attachPicked(
      store,
      [pick('email', emailAttachment())],
      [{ id: 'attachment-1', filename: 'invoice.pdf' }],
    )

    expect(rows).toEqual([])
  })

  it('keeps to the number of files one email can carry, and says so', async () => {
    const existing = Array.from({ length: MAX_ATTACHMENTS - 1 }, (_, index) => ({
      id: `old-${index}`,
    }))

    const rows = await attachPicked(
      store,
      [pick('file', uploadedFile()), pick('email', emailAttachment())],
      existing,
    )

    expect(rows.map((row) => row.filename)).toEqual(['invoice.pdf'])
    expect(upload).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith('Only the first 1 of those files were attached.', 'info')
  })

  it('says a full message can take no more', async () => {
    const existing = Array.from({ length: MAX_ATTACHMENTS }, (_, index) => ({ id: `old-${index}` }))

    expect(await attachPicked(store, [pick('email', emailAttachment())], existing)).toEqual([])
    expect(notify).toHaveBeenCalledWith(`You can attach up to ${MAX_ATTACHMENTS} files.`, 'error')
  })

  it('names a file that could not be read and attaches the rest', async () => {
    const rows = await attachPicked(
      store,
      [
        pick('file', uploadedFile({ id: 'missing', name: 'Gone.pdf' })),
        pick('file', uploadedFile()),
      ],
      [],
    )

    expect(rows.map((row) => row.filename)).toEqual(['Lease-2026.pdf'])
    expect(notify).toHaveBeenCalledWith('Could not attach Gone.pdf.', 'error')
  })
})

describe('attachPickedToComposer', () => {
  it('adds what was picked to the message being written', async () => {
    store.isComposerActive = true
    store.composerAttachments = [{ id: 'old', filename: 'old.txt', source: 'upload' }]

    await attachPickedToComposer(store, [
      pick('email', emailAttachment()),
      pick('file', uploadedFile()),
    ])

    expect(store.composerAttachments.map((attachment) => attachment.id)).toEqual([
      'old',
      'attachment-1',
      'att-Lease-2026.pdf',
    ])
  })

  it('attaches nothing to another message started meanwhile, and reclaims only its own copies', async () => {
    store.isComposerActive = true
    const discard = vi.spyOn(store, 'discardUploadedAttachment').mockResolvedValue()
    upload.mockImplementation(async (file) => {
      // The composer is closed and another message started while the copy is made.
      store.composerSessionId += 1
      store.composerAttachments = []
      return { id: `att-${file.name}`, filename: file.name }
    })

    await attachPickedToComposer(store, [
      pick('email', emailAttachment()),
      pick('file', uploadedFile()),
    ])

    expect(store.composerAttachments).toEqual([])
    expect(discard.mock.calls).toEqual([['att-Lease-2026.pdf']])
  })
})
