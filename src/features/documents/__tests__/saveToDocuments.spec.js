import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setAuth0Client } from '../../../auth0-client'
import { MESSAGES_API_URL, TASKS_API_URL } from '../../../lib/apiWorkers'
import { MAX_UPLOAD_BYTES } from '../documentFiles'
import {
  folderChoices,
  rememberSavedFile,
  saveAttachmentToFolder,
  savedWhere,
} from '../saveToDocuments'

const attachment = (overrides = {}) => ({
  id: 'attachment-1',
  filename: 'lease.pdf',
  contentType: 'application/pdf',
  sizeBytes: 2048,
  ...overrides,
})
const folder = (id, parent_id = null, title = id) => ({ id, parent_id, title })
const savedFile = (overrides = {}) => ({
  id: 'file-1',
  folder_id: 'legal',
  name: 'lease.pdf',
  mime_type: 'application/pdf',
  size_bytes: 2048,
  source_email: source(),
  ...overrides,
})
function source(overrides = {}) {
  return {
    message_id: 'message-1',
    subject: 'Signed lease',
    from_name: 'Ada',
    from_address: 'ada@example.com',
    sent_to: [],
    sent_at: '2026-12-01T09:00:00.000Z',
    is_sent: false,
    is_unread: false,
    is_starred: true,
    is_archived: false,
    ...overrides,
  }
}

// Answers the attachment's bytes, then the upload.
function stubSave({ upload = { file: savedFile() }, status = 201, contentOk = true } = {}) {
  const fetchMock = vi.fn(async (url) => {
    if (String(url).startsWith(`${MESSAGES_API_URL}/messages/attachment-content`)) {
      return { ok: contentOk, status: contentOk ? 200 : 404, blob: async () => new Blob(['%PDF']) }
    }
    return { ok: status < 400, status, json: async () => upload }
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

beforeEach(() => {
  setAuth0Client(null)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('saveAttachmentToFolder', () => {
  it('copies the attachment into the folder and says which attachment it was', async () => {
    const fetchMock = stubSave()

    expect(await saveAttachmentToFolder(attachment(), 'legal')).toEqual({
      saved: true,
      file: savedFile(),
    })

    expect(fetchMock.mock.calls[0][0]).toBe(
      `${MESSAGES_API_URL}/messages/attachment-content?id=attachment-1`,
    )
    const [url, options] = fetchMock.mock.calls[1]
    expect(url).toBe(`${TASKS_API_URL}/files`)
    expect(options.method).toBe('POST')
    expect(options.body.get('folder')).toBe('legal')
    expect(options.body.get('source_attachment')).toBe('attachment-1')
    const file = options.body.get('file')
    expect(file.name).toBe('lease.pdf')
    expect(file.type).toBe('application/pdf')
    expect(await file.text()).toBe('%PDF')
  })

  it('saves to the top of Documents when no folder is picked', async () => {
    const fetchMock = stubSave()

    await saveAttachmentToFolder(attachment(), null)

    expect(fetchMock.mock.calls[1][1].body.has('folder')).toBe(false)
  })

  it('reads an attachment as the open email describes it', async () => {
    const fetchMock = stubSave()

    await saveAttachmentToFolder(
      { id: 'attachment-1', filename: '', content_type: 'image/png', size_bytes: 10 },
      null,
    )

    const file = fetchMock.mock.calls[1][1].body.get('file')
    expect(file.name).toBe('Attachment')
    expect(file.type).toBe('image/png')
  })

  it('reports the file already there instead of a second copy', async () => {
    stubSave({ status: 409, upload: { error: 'Already saved there', file: savedFile() } })

    expect(await saveAttachmentToFolder(attachment(), 'legal')).toEqual({
      saved: false,
      file: savedFile(),
    })
  })

  it('refuses a file larger than Documents takes without reading it', async () => {
    const fetchMock = stubSave()

    await expect(
      saveAttachmentToFolder(attachment({ sizeBytes: MAX_UPLOAD_BYTES + 1 }), null),
    ).rejects.toThrow('Files in Documents can be up to 25 MB.')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('fails when the attachment cannot be read', async () => {
    const fetchMock = stubSave({ contentOk: false })

    await expect(saveAttachmentToFolder(attachment(), null)).rejects.toThrow(
      'The attachment could not be read.',
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("fails with the Worker's reason when the copy is refused", async () => {
    stubSave({ status: 413, upload: { error: 'File is larger than 25 MB' } })

    await expect(saveAttachmentToFolder(attachment(), null)).rejects.toThrow(
      'File is larger than 25 MB',
    )
  })
})

describe('rememberSavedFile', () => {
  it('puts the file at the top of its folder when that folder is loaded', () => {
    const documents = {
      files: {},
      filePages: { legal: { loaded: true, ids: ['older'] }, root: { loaded: true, ids: [] } },
    }

    rememberSavedFile(documents, savedFile())

    expect(documents.files['file-1']).toEqual(savedFile())
    expect(documents.filePages.legal.ids).toEqual(['file-1', 'older'])
    expect(documents.filePages.root.ids).toEqual([])
  })

  it('lists a file once, and leaves a folder that was never opened to load itself', () => {
    const documents = { files: {}, filePages: { legal: { loaded: true, ids: ['file-1'] } } }

    rememberSavedFile(documents, savedFile())
    rememberSavedFile(documents, savedFile({ id: 'file-2', folder_id: null }))

    expect(documents.filePages.legal.ids).toEqual(['file-1'])
    expect(documents.filePages.root).toBeUndefined()
  })
})

describe('folderChoices', () => {
  const folders = [
    folder('house', null, 'House'),
    folder('legal', 'house', 'Legal'),
    folder('work'),
  ]

  it('offers the top of Documents first, then the folders, closed', () => {
    expect(folderChoices(folders, new Set())).toEqual([
      { id: null, title: 'Documents', depth: 0, hasChildren: false, expanded: false },
      { id: 'house', title: 'House', depth: 1, hasChildren: true, expanded: false },
      { id: 'work', title: 'work', depth: 1, hasChildren: false, expanded: false },
    ])
  })

  it('shows the folders inside an open folder under it', () => {
    expect(folderChoices(folders, new Set(['house'])).map((row) => [row.id, row.depth])).toEqual([
      [null, 0],
      ['house', 1],
      ['legal', 2],
      ['work', 1],
    ])
  })
})

describe('savedWhere', () => {
  it('names the folder by its path', () => {
    const folders = [folder('house', null, 'House'), folder('legal', 'house', 'Legal')]

    expect(savedWhere(folders, 'legal')).toBe('Documents › House › Legal')
    expect(savedWhere(folders, null)).toBe('Documents')
  })
})
