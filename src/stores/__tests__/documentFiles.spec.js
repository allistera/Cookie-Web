import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useDocumentsStore } from '../documents'
import { useDocumentFilesStore } from '../documentFiles'
import { useToastStore } from '../toasts'
import { TASKS_API_URL } from '../../lib/apiWorkers'
import { setOfflineOwner } from '../../lib/offlineCache'
import { fail, ok, stubFetch } from './documentsFixtures'

let store
let fileStore

beforeEach(() => {
  setActivePinia(createPinia())
  store = useDocumentsStore()
  vi.spyOn(store, 'authHeaders').mockResolvedValue({})
  vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})
  fileStore = useDocumentFilesStore()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('documents store — files', () => {
  const FILE = {
    id: 'x-1',
    folder_id: null,
    name: 'notes.pdf',
    mime_type: 'application/pdf',
    size_bytes: 10,
    created_at: 't0',
    updated_at: 't0',
  }

  it('loads a folder page of files once and exposes it', async () => {
    const fetchMock = stubFetch({ GET: () => ok({ files: [FILE] }) })
    await fileStore.loadFiles(null)
    await fileStore.loadFiles(null)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${TASKS_API_URL}/files?folder=root`)
    expect(fileStore.filesForFolder(null)).toEqual([FILE])
    expect(fileStore.filePages.root.loaded).toBe(true)
  })

  it('records a failed load and notifies', async () => {
    stubFetch({ GET: fail })
    await fileStore.loadFiles('f-1')
    expect(fileStore.filePages['f-1'].error).toBeTruthy()
    expect(useToastStore().notify).toHaveBeenCalled()
  })

  it('uploads with multipart form data into the folder page', async () => {
    const fetchMock = stubFetch({
      POST: () => ({
        ok: true,
        status: 201,
        json: async () => ({ file: { ...FILE, folder_id: 'f-1' } }),
      }),
    })
    fileStore.filePages['f-1'] = { ids: [], loaded: true, loading: false, error: null }
    const file = new File(['hi'], 'notes.pdf', { type: 'application/pdf' })
    await fileStore.uploadFiles([file], 'f-1')
    const [url, options] = fetchMock.mock.calls[0]
    expect(String(url)).toBe(`${TASKS_API_URL}/files`)
    expect(options.body).toBeInstanceOf(FormData)
    expect(options.body.get('folder')).toBe('f-1')
    expect(fileStore.filePages['f-1'].ids).toEqual(['x-1'])
    expect(fileStore.uploads).toEqual([])
  })

  it('announces where an upload went and how much of it failed', async () => {
    const notify = useToastStore().notify
    store.folders = [{ id: 'f-1', parent_id: null, title: 'Projects' }]
    stubFetch({
      POST: (url, body) =>
        body.get('file').name === 'bad.bin'
          ? { ok: false, status: 500, json: async () => ({}) }
          : { ok: true, status: 201, json: async () => ({ file: { ...FILE, folder_id: 'f-1' } }) },
    })
    await fileStore.uploadFiles([new File(['a'], 'a.pdf')], 'f-1')
    expect(notify).toHaveBeenLastCalledWith('Uploaded 1 file to Projects.', 'info')

    await fileStore.uploadFiles([new File(['a'], 'a.pdf'), new File(['b'], 'bad.bin')], null)
    expect(notify).toHaveBeenLastCalledWith(
      '1 of 2 files could not be uploaded to Documents.',
      'error',
    )
  })

  it('uploads the files of a drop and says that folders were skipped', async () => {
    const notify = useToastStore().notify
    const upload = vi.spyOn(fileStore, 'uploadFiles').mockResolvedValue()
    const file = new File(['x'], 'a.txt')
    await fileStore.uploadDropped(
      {
        items: [
          { kind: 'file', getAsFile: () => file, webkitGetAsEntry: () => ({}) },
          { kind: 'file', getAsFile: () => null, webkitGetAsEntry: () => ({ isDirectory: true }) },
        ],
      },
      'f-1',
    )
    expect(upload).toHaveBeenCalledWith([file], 'f-1')
    expect(notify).toHaveBeenCalledWith(
      expect.stringContaining('Folders cannot be uploaded'),
      'error',
    )
  })

  it('keeps a failed upload as a dismissable placeholder', async () => {
    stubFetch({
      POST: () => ({
        ok: false,
        status: 413,
        json: async () => ({ error: 'File is larger than 25 MB' }),
      }),
    })
    await fileStore.uploadFiles([new File(['x'], 'a.bin')], null)
    expect(fileStore.uploads).toHaveLength(1)
    expect(fileStore.uploads[0]).toMatchObject({
      status: 'error',
      error: 'File is larger than 25 MB',
    })
    fileStore.dismissUpload(fileStore.uploads[0].id)
    expect(fileStore.uploads).toEqual([])
  })

  it('rejects oversized files before any request', async () => {
    const fetchMock = stubFetch({})
    const big = new File([new Uint8Array(1)], 'big.bin')
    Object.defineProperty(big, 'size', { value: 25 * 1024 * 1024 + 1 })
    await fileStore.uploadFiles([big], null)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(fileStore.uploads[0].error).toContain('25 MB')
  })

  it('renames optimistically and rolls back on failure', async () => {
    fileStore.files['x-1'] = { ...FILE }
    stubFetch({ PATCH: fail })
    await fileStore.renameFile('x-1', 'renamed.pdf')
    expect(fileStore.files['x-1'].name).toBe('notes.pdf')
    expect(useToastStore().notify).toHaveBeenCalled()
  })

  it('moves between loaded folder pages', async () => {
    fileStore.files['x-1'] = { ...FILE }
    fileStore.filePages.root = { ids: ['x-1'], loaded: true, loading: false, error: null }
    fileStore.filePages['f-1'] = { ids: [], loaded: true, loading: false, error: null }
    stubFetch({ PATCH: (_url, body) => ok({ file: { ...FILE, folder_id: body.folder } }) })
    await fileStore.moveFile('x-1', 'f-1')
    expect(fileStore.filePages.root.ids).toEqual([])
    expect(fileStore.filePages['f-1'].ids).toEqual(['x-1'])
    expect(fileStore.files['x-1'].folder_id).toBe('f-1')
  })

  it('deletes optimistically and restores on failure', async () => {
    fileStore.files['x-1'] = { ...FILE }
    fileStore.filePages.root = { ids: ['x-1'], loaded: true, loading: false, error: null }
    stubFetch({ DELETE: fail })
    await fileStore.deleteFile('x-1')
    expect(fileStore.filePages.root.ids).toEqual(['x-1'])
    expect(fileStore.files['x-1']).toBeDefined()
  })

  it('fetches content as a blob with auth headers', async () => {
    const blob = new Blob(['pdf'])
    const fetchMock = stubFetch({ GET: () => ({ ok: true, blob: async () => blob }) })
    await expect(fileStore.fetchFileBlob('x-1')).resolves.toBe(blob)
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${TASKS_API_URL}/files/x-1/content`)
  })

  it('forgets file pages when a folder is deleted', async () => {
    store.folders = [{ id: 'f-1', parent_id: null, title: 'A' }]
    fileStore.filePages['f-1'] = { ids: [], loaded: true, loading: false, error: null }
    stubFetch({ DELETE: () => ({ ok: true, status: 204 }) })
    await store.deleteFolder('f-1')
    expect(fileStore.filePages).toEqual({})
  })
})

describe('files across an account switch', () => {
  afterEach(() => setOfflineOwner(null))

  it('drops account A’s files, pages and uploads when B signs in', () => {
    setOfflineOwner('user-a')
    fileStore.files = { 'x-1': { id: 'x-1', name: 'a.pdf' } }
    fileStore.filePages = { root: { ids: ['x-1'], loaded: true, loading: false, error: null } }
    fileStore.uploads = [{ id: 'upload-1', name: 'b.pdf', status: 'error' }]

    setOfflineOwner('user-b')

    expect(fileStore.files).toEqual({})
    expect(fileStore.filePages).toEqual({})
    expect(fileStore.uploads).toEqual([])
  })

  it('keeps no file or folder page that answers after B signed in', async () => {
    const answers = []
    stubFetch({ GET: () => new Promise((resolve) => answers.push(resolve)) })
    setOfflineOwner('user-a')
    const page = fileStore.loadFiles(null)
    const file = fileStore.loadFile('x-1')
    await vi.waitFor(() => expect(answers).toHaveLength(2))

    setOfflineOwner('user-b')
    answers[0](ok({ files: [{ id: 'x-1', folder_id: null, name: 'a.pdf' }] }))
    answers[1](ok({ file: { id: 'x-1', folder_id: null, name: 'a.pdf' } }))
    await page
    await expect(file).rejects.toThrow('The signed-in account changed')

    expect(fileStore.files).toEqual({})
    expect(fileStore.filePages).toEqual({})
  })

  it('does not put back a file whose delete fails after B signed in', async () => {
    let answer
    stubFetch({ DELETE: () => new Promise((resolve) => (answer = resolve)) })
    setOfflineOwner('user-a')
    fileStore.files = { 'x-1': { id: 'x-1', folder_id: null, name: 'a.pdf' } }
    fileStore.filePages = { root: { ids: ['x-1'], loaded: true, loading: false, error: null } }
    const deleting = fileStore.deleteFile('x-1')
    await vi.waitFor(() => expect(answer).toBeTypeOf('function'))

    setOfflineOwner('user-b')
    fileStore.filePages = { root: { ids: [], loaded: true, loading: false, error: null } }
    answer({ ok: false, status: 500, json: async () => ({}) })
    await deleting

    expect(fileStore.files).toEqual({})
    expect(fileStore.filePages.root.ids).toEqual([])
  })
})
