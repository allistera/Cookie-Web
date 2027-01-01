import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setAuth0Client } from '../../../auth0-client'
import { TASKS_API_URL } from '../../../lib/apiWorkers'
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS } from '../attachmentLimits'
import {
  cookieUploads,
  fetchDocumentForPdf,
  fetchUploadedFileBlob,
  folderPath,
  linkedAttachment,
  pdfFilename,
  pickKey,
  pickProblem,
  pickerTreeRows,
  renderDocumentPdf,
  searchDocumentsByKeyword,
  searchUploadedFiles,
  selectionSummary,
  warmDocumentPdf,
} from '../cookieAttachments'
import { APP_UPDATED, installStaleChunkReload } from '../../../lib/staleChunkReload'

const MB = 1024 * 1024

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
  size_bytes: 4096,
  ...overrides,
})
const cookieDocument = (overrides = {}) => ({
  id: 'doc-1',
  folder_id: null,
  title: 'Kitchen plan',
  ...overrides,
})
const folder = (id, parent_id = null, title = id) => ({ id, parent_id, title })

beforeEach(() => {
  setAuth0Client(null)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function stubFetch(payload, { ok = true, status = 200, blob } = {}) {
  const fetchMock = vi.fn(async () => ({
    ok,
    status,
    json: async () => payload,
    blob: async () => blob,
  }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('searchUploadedFiles', () => {
  it('asks the tasks Worker for files whose name contains the words', async () => {
    const fetchMock = stubFetch({ files: [uploadedFile()], truncated: true })

    expect(await searchUploadedFiles('  lease 2026 ')).toEqual({
      files: [uploadedFile()],
      truncated: true,
    })
    expect(fetchMock.mock.calls[0][0]).toBe(`${TASKS_API_URL}/files?q=lease+2026`)
  })

  it('reads an answer without a list as no matches', async () => {
    stubFetch({})

    expect(await searchUploadedFiles('lease')).toEqual({ files: [], truncated: false })
  })
})

describe('searchDocumentsByKeyword', () => {
  it('searches documents by keyword, not by meaning', async () => {
    const fetchMock = stubFetch({ documents: [cookieDocument()] })

    expect(await searchDocumentsByKeyword(' kitchen ')).toEqual([cookieDocument()])
    expect(fetchMock.mock.calls[0][0]).toBe(`${TASKS_API_URL}/documents?q=kitchen&mode=keyword`)
  })
})

describe('fetchDocumentForPdf', () => {
  it('reads the document with its blocks', async () => {
    const document = { ...cookieDocument(), blocks: [{ type: 'paragraph', data: { text: 'Hi' } }] }
    const fetchMock = stubFetch({ document })

    expect(await fetchDocumentForPdf('doc/1')).toEqual(document)
    expect(fetchMock.mock.calls[0][0]).toBe(`${TASKS_API_URL}/documents?id=doc%2F1`)
  })
})

describe('fetchUploadedFileBlob', () => {
  it('reads the bytes through the signed-in route', async () => {
    const blob = new Blob(['%PDF'])
    const fetchMock = stubFetch(null, { blob })

    expect(await fetchUploadedFileBlob('file/1')).toBe(blob)
    expect(fetchMock.mock.calls[0][0]).toBe(`${TASKS_API_URL}/files/file%2F1/content`)
  })

  it('fails when the file cannot be read', async () => {
    stubFetch(null, { ok: false, status: 404 })

    await expect(fetchUploadedFileBlob('file-1')).rejects.toThrow('404')
  })
})

describe('linkedAttachment', () => {
  it('is the row a draft keeps for a file that stays with its email', () => {
    expect(linkedAttachment(emailAttachment())).toEqual({
      id: 'attachment-1',
      filename: 'invoice.pdf',
      content_type: 'application/pdf',
      size_bytes: 2048,
      source: 'inbound',
    })
  })

  it('names a file that has no name', () => {
    expect(linkedAttachment(emailAttachment({ filename: null })).filename).toBe('Attachment')
  })
})

describe('pdfFilename', () => {
  it('keeps the title readable and adds the extension', () => {
    expect(pdfFilename('  Kitchen   plan: "final" / v2 ')).toBe('Kitchen plan final v2.pdf')
  })

  it('names an untitled document', () => {
    expect(pdfFilename('')).toBe('Untitled.pdf')
    expect(pdfFilename(null)).toBe('Untitled.pdf')
  })

  it('keeps a long title within what a file name allows', () => {
    expect(pdfFilename('a'.repeat(300))).toBe(`${'a'.repeat(100)}.pdf`)
  })
})

describe('pickProblem', () => {
  it('finds nothing wrong with a stored file that fits', () => {
    expect(pickProblem('email', emailAttachment(), new Set())).toBe('')
    expect(pickProblem('file', uploadedFile(), new Set())).toBe('')
    expect(pickProblem('document', cookieDocument(), new Set())).toBe('')
  })

  it('says when an email attachment is already on the message', () => {
    expect(pickProblem('email', emailAttachment(), new Set(['attachment-1']))).toBe(
      'Already attached',
    )
  })

  it('says when the bytes of an email attachment were never stored', () => {
    expect(pickProblem('email', emailAttachment({ downloadable: false }), new Set())).toBe(
      'Not stored',
    )
  })

  it('says when a file is larger than one email can carry', () => {
    const size = MAX_ATTACHMENT_BYTES + 1
    expect(pickProblem('file', uploadedFile({ size_bytes: size }), new Set())).toBe(
      'Larger than 17 MB',
    )
    expect(pickProblem('email', emailAttachment({ sizeBytes: size }), new Set())).toBe(
      'Larger than 17 MB',
    )
  })

  it('says when an uploaded file is empty, which mail cannot carry', () => {
    expect(pickProblem('file', uploadedFile({ size_bytes: 0 }), new Set())).toBe('Empty file')
  })
})

describe('selectionSummary', () => {
  const pick = (kind, item) => ({ kind, item })

  it('counts what is picked and adds its size to what the message carries', () => {
    const summary = selectionSummary(
      [pick('file', uploadedFile({ size_bytes: 2 * MB })), pick('email', emailAttachment())],
      [{ id: 'old', size_bytes: MB }],
    )

    expect(summary).toEqual({ count: 2, bytes: 3 * MB + 2048, unsized: 0, problem: '' })
  })

  it('counts a document without a size: its PDF does not exist yet', () => {
    const summary = selectionSummary([pick('document', cookieDocument())], [])

    expect(summary).toEqual({ count: 1, bytes: 0, unsized: 1, problem: '' })
  })

  it('refuses more than one email can carry', () => {
    const summary = selectionSummary(
      [pick('file', uploadedFile({ size_bytes: 15 * MB }))],
      [{ id: 'old', size_bytes: 6 * MB }],
    )

    expect(summary.problem).toBe('One email can carry 17 MB in all.')
  })

  it('refuses more files than one email can carry', () => {
    const attached = Array.from({ length: MAX_ATTACHMENTS - 1 }, (_, index) => ({
      id: `old-${index}`,
      size_bytes: 1,
    }))
    const summary = selectionSummary(
      [pick('file', uploadedFile()), pick('document', cookieDocument())],
      attached,
    )

    expect(summary.problem).toBe('One email can carry 20 files.')
  })
})

describe('pickKey', () => {
  it('keeps a file and a document with the same id apart', () => {
    expect(pickKey('file', 'x')).not.toBe(pickKey('document', 'x'))
  })
})

describe('folderPath', () => {
  it('names the folders down to the one an item is in', () => {
    const folders = [folder('house', null, 'House'), folder('legal', 'house', 'Legal')]

    expect(folderPath(folders, 'legal')).toBe('Documents › House › Legal')
    expect(folderPath(folders, null)).toBe('Documents')
  })
})

describe('pickerTreeRows', () => {
  const folders = [folder('house', null, 'House'), folder('legal', 'house', 'Legal')]

  it('lists the folders of the tree and what the open ones hold', () => {
    const rows = pickerTreeRows(
      folders,
      [uploadedFile({ id: 'lease', folder_id: 'house' }), uploadedFile({ id: 'loose' })],
      new Set(['house']),
    )

    expect(rows.map((row) => [row.kind, row.item.id, row.depth])).toEqual([
      ['folder', 'house', 0],
      ['folder', 'legal', 1],
      ['item', 'lease', 1],
      ['item', 'loose', 0],
    ])
    expect(rows[0].expanded).toBe(true)
    expect(rows[1].expanded).toBe(false)
  })

  it('says so under an open folder that holds nothing', () => {
    const rows = pickerTreeRows(folders, [], new Set(['house', 'legal']))

    expect(rows.map((row) => [row.kind, row.item.id, row.depth])).toEqual([
      ['folder', 'house', 0],
      ['folder', 'legal', 1],
      ['empty', 'legal', 2],
    ])
  })

  it('shows a folder as loading, not as empty, until its contents arrive', () => {
    const rows = pickerTreeRows(folders, [], new Set(['house', 'legal']), (id) =>
      id === 'legal' ? { loaded: false, loading: true } : { loaded: true },
    )

    expect(rows.map((row) => [row.kind, row.item.id, row.loading ?? null])).toEqual([
      ['folder', 'house', null],
      ['folder', 'legal', null],
      ['more', 'legal', true],
    ])
  })

  it('offers the rest of a folder that has more pages', () => {
    const rows = pickerTreeRows(
      folders,
      [cookieDocument({ id: 'plan', folder_id: 'legal' })],
      new Set(['house', 'legal']),
      (id) =>
        id === 'legal' ? { loaded: true, nextCursor: 'c', loading: false } : { loaded: true },
    )

    expect(rows.map((row) => [row.kind, row.item.id])).toEqual([
      ['folder', 'house'],
      ['folder', 'legal'],
      ['item', 'plan'],
      ['more', 'legal'],
    ])
  })
})

describe('cookieUploads', () => {
  const pick = (kind, item) => ({ kind, item })

  it('leaves out email attachments, which are not copied', () => {
    expect(cookieUploads([pick('email', emailAttachment())], {})).toEqual([])
  })

  it('reads an uploaded file into a file to upload, under its own name and type', async () => {
    const fetchBlob = vi.fn(async () => new Blob(['%PDF-1.4'], { type: 'text/plain' }))
    const [upload] = cookieUploads([pick('file', uploadedFile())], { fetchBlob })

    expect(upload.name).toBe('Lease-2026.pdf')
    expect(fetchBlob).not.toHaveBeenCalled()
    const file = await upload.load()

    expect(fetchBlob).toHaveBeenCalledWith('file-1')
    expect(file).toBeInstanceOf(File)
    expect(file.name).toBe('Lease-2026.pdf')
    expect(file.type).toBe('application/pdf')
    expect(await file.text()).toBe('%PDF-1.4')
  })

  it('turns a document into a PDF named after it, from its saved blocks', async () => {
    const blocks = [{ type: 'paragraph', data: { text: 'Hi' } }]
    const fetchDocument = vi.fn(async () => ({ id: 'doc-1', title: 'Kitchen plan v2', blocks }))
    const renderPdf = vi.fn(async () => new Blob(['%PDF-doc']))
    const [upload] = cookieUploads([pick('document', cookieDocument())], {
      fetchDocument,
      renderPdf,
    })

    expect(upload.name).toBe('Kitchen plan.pdf')
    const file = await upload.load()

    expect(fetchDocument).toHaveBeenCalledWith('doc-1')
    expect(renderPdf).toHaveBeenCalledWith(blocks, 'Kitchen plan v2')
    expect(file.name).toBe('Kitchen plan v2.pdf')
    expect(file.type).toBe('application/pdf')
    expect(await file.text()).toBe('%PDF-doc')
  })

  describe('a document with tabs', () => {
    const text = (value) => ({ type: 'paragraph', data: { text: value } })
    const tab = (id, title, parentId = null) => ({ id, parentId, title, blocks: [text(id)] })
    const rendered = async (document) => {
      const renderPdf = vi.fn(async () => new Blob(['%PDF-doc']))
      const [upload] = cookieUploads([pick('document', cookieDocument())], {
        fetchDocument: async () => ({ id: 'doc-1', title: 'Plan', ...document }),
        renderPdf,
      })
      await upload.load()
      return renderPdf.mock.calls[0][0]
    }

    it('puts every tab in the PDF, under its title, in the order the sidebar shows', async () => {
      const tabs = [tab('one', 'Costs & <b>fees</b>'), tab('two', 'Dates'), tab('sub', 'Q1', 'one')]

      expect(await rendered({ blocks: [text('one')], tabs })).toEqual([
        { type: 'header', data: { text: 'Costs &amp; &lt;b&gt;fees&lt;/b&gt;', level: 2 } },
        text('one'),
        { type: 'header', data: { text: 'Q1', level: 2 } },
        text('sub'),
        { type: 'header', data: { text: 'Dates', level: 2 } },
        text('two'),
      ])
    })

    it('leaves out the title of an only tab', async () => {
      expect(await rendered({ blocks: [text('stale')], tabs: [tab('one', 'Tab 1')] })).toEqual([
        text('one'),
      ])
    })
  })

  it('makes one PDF at a time, since each takes over the page to render', async () => {
    let rendering = 0
    let most = 0
    const renderPdf = vi.fn(async () => {
      rendering += 1
      most = Math.max(most, rendering)
      await new Promise((resolve) => setTimeout(resolve, 5))
      rendering -= 1
      return new Blob(['%PDF'])
    })
    const fetchDocument = vi.fn(async (id) => ({ id, title: id, blocks: [] }))
    const uploads = cookieUploads(
      [
        pick('document', cookieDocument({ id: 'a' })),
        pick('document', cookieDocument({ id: 'b' })),
        pick('document', cookieDocument({ id: 'c' })),
      ],
      { fetchDocument, renderPdf },
    )

    await Promise.all(uploads.map((upload) => upload.load()))

    expect(renderPdf).toHaveBeenCalledTimes(3)
    expect(most).toBe(1)
  })

  it('still makes the next PDF after one fails', async () => {
    const renderPdf = vi
      .fn()
      .mockRejectedValueOnce(new Error('render failed'))
      .mockResolvedValueOnce(new Blob(['%PDF']))
    const fetchDocument = vi.fn(async (id) => ({ id, title: id, blocks: [] }))
    const [first, second] = cookieUploads(
      [
        pick('document', cookieDocument({ id: 'a' })),
        pick('document', cookieDocument({ id: 'b' })),
      ],
      { fetchDocument, renderPdf },
    )

    await expect(first.load()).rejects.toThrow('render failed')
    expect((await second.load()).name).toBe('b.pdf')
  })
})

// The PDF code is in chunks of its own. In a tab opened before a deploy they
// are gone: that has to reach the upload as "Cookie was updated", and must
// not reload the page under the message being written.
describe('renderDocumentPdf', () => {
  const blocks = [{ type: 'paragraph', data: { text: 'Hi' } }]
  const staleChunk = () =>
    new TypeError('Failed to fetch dynamically imported module: /assets/x.js')
  const pdfCode = (overrides = {}) => ({
    convertBlocksToHTML: vi.fn(() => '<p>Hi</p>'),
    prepareExportBlocks: vi.fn(async (given) => given),
    renderPDF: vi.fn(async (html, loadEngine) => new Blob([html, String(await loadEngine())])),
    html2pdf: 'engine',
    ...overrides,
  })

  it('renders with the code it was handed, engine included', async () => {
    const code = pdfCode()
    const blob = await renderDocumentPdf(blocks, 'Kitchen plan', async () => code)

    expect(code.prepareExportBlocks).toHaveBeenCalledWith(blocks)
    expect(code.convertBlocksToHTML).toHaveBeenCalledWith(blocks, 'Kitchen plan')
    expect(await blob.text()).toBe('<p>Hi</p>engine')
  })

  it('says Cookie was updated when the PDF code is gone, and does not reload', async () => {
    const target = new EventTarget()
    const reload = vi.fn()
    const uninstall = installStaleChunkReload({
      target,
      storage: { getItem: () => null, setItem: () => {} },
      reload,
    })
    const rendering = renderDocumentPdf(blocks, 'Kitchen plan', async () => {
      // What Vite raises as the import fails.
      target.dispatchEvent(new Event('vite:preloadError', { cancelable: true }))
      throw staleChunk()
    })

    await expect(rendering).rejects.toMatchObject({ code: APP_UPDATED })
    expect(reload).not.toHaveBeenCalled()
    uninstall()
  })

  it('says the same when a drawing’s code is gone part-way through', async () => {
    const code = pdfCode({
      prepareExportBlocks: vi.fn(async () => {
        throw staleChunk()
      }),
    })

    await expect(renderDocumentPdf(blocks, 'Plan', async () => code)).rejects.toMatchObject({
      code: APP_UPDATED,
    })
  })

  it('leaves any other failure as it is', async () => {
    const code = pdfCode({
      renderPDF: vi.fn(async () => {
        throw new Error('Failed to generate PDF')
      }),
    })

    const failure = await renderDocumentPdf(blocks, 'Plan', async () => code).catch((e) => e)

    expect(failure.message).toBe('Failed to generate PDF')
    expect(failure.code).toBeUndefined()
  })
})

describe('warmDocumentPdf', () => {
  it('resolves to null once the code is here, and to the error when it is not', async () => {
    expect(await warmDocumentPdf(async () => ({}))).toBeNull()
    const error = await warmDocumentPdf(async () => {
      throw new TypeError('Failed to fetch dynamically imported module: /assets/x.js')
    })
    expect(error.code).toBe(APP_UPDATED)
  })
})
