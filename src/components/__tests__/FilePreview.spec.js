import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'

import FilePreview from '../FilePreview.vue'
import { useDocumentFilesStore } from '../../stores/documentFiles'
import { useInboxStore } from '../../stores/inbox'

let router
let store
const revoke = vi.fn()

beforeEach(async () => {
  revoke.mockClear()
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/documents/:id?', name: 'documents', component: { template: '<div />' } }],
  })
  await router.push('/documents')
  await router.isReady()
  setActivePinia(createPinia())
  store = useDocumentFilesStore()
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn(() => 'blob:preview'),
    revokeObjectURL: revoke,
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('FilePreview', () => {
  it('renders a PDF in an iframe and revokes the object URL on unmount', async () => {
    vi.spyOn(store, 'loadFile').mockResolvedValue({
      id: 'x-1',
      name: 'brief.pdf',
      mime_type: 'application/pdf',
    })
    vi.spyOn(store, 'fetchFileBlob').mockResolvedValue(new Blob(['x'], { type: 'application/pdf' }))
    const wrapper = mount(FilePreview, { props: { fileId: 'x-1' }, global: { plugins: [router] } })
    await flushPromises()
    expect(wrapper.find('h1').text()).toBe('brief.pdf')
    expect(wrapper.find('iframe').attributes('src')).toBe('blob:preview')
    await router.push('/documents?page=7')
    expect(wrapper.find('iframe').attributes('src')).toBe('blob:preview#page=7')
    await router.push('/documents?page=0')
    expect(wrapper.find('iframe').attributes('src')).toBe('blob:preview')
    wrapper.unmount()
    expect(revoke).toHaveBeenCalledWith('blob:preview')
  })

  it('renders an image in an img', async () => {
    vi.spyOn(store, 'loadFile').mockResolvedValue({
      id: 'x-2',
      name: 'a.png',
      mime_type: 'image/png',
    })
    vi.spyOn(store, 'fetchFileBlob').mockResolvedValue(new Blob(['x'], { type: 'image/png' }))
    const wrapper = mount(FilePreview, { props: { fileId: 'x-2' }, global: { plugins: [router] } })
    await flushPromises()
    expect(wrapper.find('img').attributes('src')).toBe('blob:preview')
  })

  const SOURCE = {
    message_id: 'message-1',
    subject: 'Signed lease',
    from_name: 'Ada',
    from_address: 'ada@example.com',
    sent_to: [],
    sent_at: '2026-12-01T09:00:00.000Z',
    is_sent: false,
    is_unread: false,
    is_starred: false,
    is_archived: true,
  }
  async function previewOf(source_email) {
    vi.spyOn(store, 'loadFile').mockResolvedValue({
      id: 'x-1',
      name: 'lease.pdf',
      mime_type: 'application/pdf',
      source_email,
    })
    vi.spyOn(store, 'fetchFileBlob').mockResolvedValue(new Blob(['x'], { type: 'application/pdf' }))
    const wrapper = mount(FilePreview, { props: { fileId: 'x-1' }, global: { plugins: [router] } })
    await flushPromises()
    return wrapper
  }

  it('links a file saved from an email back to that email', async () => {
    const inbox = useInboxStore()
    const openEmail = vi.spyOn(inbox, 'openEmailFromSearch').mockImplementation(() => {})
    const push = vi.spyOn(router, 'push').mockResolvedValue()
    const wrapper = await previewOf(SOURCE)
    vi.spyOn(store, 'filesRequest').mockResolvedValue({
      file: { id: 'x-1', name: 'lease.pdf', mime_type: 'application/pdf', source_email: SOURCE },
    })

    const link = wrapper.get('button.file-preview-source')
    // The label, without the icon beside it.
    expect(link.get('span:last-child').text()).toBe('From email: Signed lease · Ada · 1 Dec 2026')
    await link.trigger('click')
    await flushPromises()

    expect(openEmail).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'message-1', subject: 'Signed lease', is_archived: true }),
    )
    expect(push).toHaveBeenCalledWith('/inbox')
  })

  it('finds out the email was deleted when its link is pressed', async () => {
    const openEmail = vi.spyOn(useInboxStore(), 'openEmailFromSearch').mockImplementation(() => {})
    const wrapper = await previewOf(SOURCE)
    vi.spyOn(store, 'filesRequest').mockResolvedValue({
      file: {
        id: 'x-1',
        name: 'lease.pdf',
        mime_type: 'application/pdf',
        source_email: { deleted: true },
      },
    })

    await wrapper.get('button.file-preview-source').trigger('click')
    await flushPromises()

    expect(openEmail).not.toHaveBeenCalled()
    expect(wrapper.find('button.file-preview-source').exists()).toBe(false)
    expect(wrapper.get('.file-preview-source').text()).toBe(
      'The email this came from has been deleted.',
    )
  })

  it('checks the email of a file it already knew when the page opens', async () => {
    const known = {
      id: 'x-1',
      name: 'lease.pdf',
      mime_type: 'application/pdf',
      source_email: SOURCE,
    }
    // Loaded with its folder earlier; the email went to Trash since.
    store.files['x-1'] = known
    const filesRequest = vi
      .spyOn(store, 'filesRequest')
      .mockResolvedValue({ file: { ...known, source_email: { deleted: true } } })
    vi.spyOn(store, 'fetchFileBlob').mockResolvedValue(new Blob(['x'], { type: 'application/pdf' }))

    const wrapper = mount(FilePreview, { props: { fileId: 'x-1' }, global: { plugins: [router] } })
    await flushPromises()

    expect(filesRequest).toHaveBeenCalledWith('GET', '/x-1')
    expect(wrapper.get('.file-preview-source').text()).toBe(
      'The email this came from has been deleted.',
    )
  })

  it('does not read a file twice when it has only just been loaded', async () => {
    const filesRequest = vi.spyOn(store, 'filesRequest').mockResolvedValue({
      file: { id: 'x-1', name: 'lease.pdf', mime_type: 'application/pdf', source_email: SOURCE },
    })
    vi.spyOn(store, 'fetchFileBlob').mockResolvedValue(new Blob(['x'], { type: 'application/pdf' }))

    mount(FilePreview, { props: { fileId: 'x-1' }, global: { plugins: [router] } })
    await flushPromises()

    expect(filesRequest).toHaveBeenCalledTimes(1)
  })

  it('says so when the email a file came from has been deleted', async () => {
    const wrapper = await previewOf({ deleted: true })

    expect(wrapper.find('button.file-preview-source').exists()).toBe(false)
    expect(wrapper.get('.file-preview-source').text()).toBe(
      'The email this came from has been deleted.',
    )
  })

  it('says nothing about an email for a file that came from none', async () => {
    const wrapper = await previewOf(null)

    expect(wrapper.find('.file-preview-source').exists()).toBe(false)
  })

  it('shows an error when the file cannot be loaded', async () => {
    vi.spyOn(store, 'loadFile').mockRejectedValue(new Error('gone'))
    const wrapper = mount(FilePreview, { props: { fileId: 'x-3' }, global: { plugins: [router] } })
    await flushPromises()
    expect(wrapper.find('[role="alert"]').text()).toContain('could not be loaded')
  })

  it('ignores a stale load that finishes after the file changed', async () => {
    const pending = {}
    vi.spyOn(store, 'loadFile').mockImplementation(async (id) => ({
      id,
      name: `${id}.png`,
      mime_type: 'image/png',
    }))
    vi.spyOn(store, 'fetchFileBlob').mockImplementation(
      (id) => new Promise((resolve) => (pending[id] = resolve)),
    )
    URL.createObjectURL.mockImplementation((blob) => `blob:${blob.size}`)
    const wrapper = mount(FilePreview, { props: { fileId: 'old' }, global: { plugins: [router] } })
    await flushPromises()
    await wrapper.setProps({ fileId: 'new' })
    await flushPromises()

    pending.new(new Blob(['new!']))
    await flushPromises()
    pending.old(new Blob(['o']))
    await flushPromises()

    expect(wrapper.find('h1').text()).toBe('new.png')
    expect(wrapper.find('img').attributes('src')).toBe('blob:4')
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.spinner').exists()).toBe(false)
  })

  it('does not download a file whose load finishes after unmount', async () => {
    let finish
    vi.spyOn(store, 'loadFile').mockResolvedValue({
      id: 'x-4',
      name: 'a.zip',
      mime_type: 'application/zip',
    })
    vi.spyOn(store, 'fetchFileBlob').mockImplementation(
      () => new Promise((resolve) => (finish = resolve)),
    )
    const wrapper = mount(FilePreview, { props: { fileId: 'x-4' }, global: { plugins: [router] } })
    await flushPromises()
    wrapper.unmount()
    finish(new Blob(['x']))
    await flushPromises()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })
})

describe('file downloads and navigation', () => {
  let wrapper
  afterEach(() => wrapper?.unmount())

  it.each(['archive.zip', ''])(
    'downloads unsupported files with filename %s and releases their URL',
    async (name) => {
      vi.useFakeTimers()
      vi.spyOn(store, 'loadFile').mockResolvedValue({ name, mime_type: 'application/zip' })
      vi.spyOn(store, 'fetchFileBlob').mockResolvedValue(new Blob(['zip']))
      const downloads = []
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
        downloads.push({ href: this.href, name: this.download, attached: this.isConnected })
      })
      wrapper = mount(FilePreview, { props: { fileId: 'zip' }, global: { plugins: [router] } })
      await flushPromises()
      expect(downloads).toEqual([
        { href: 'blob:preview', name: name || 'download', attached: true },
      ])
      expect(document.querySelector('a[download]')).toBeNull()
      expect(wrapper.text()).toContain('Its download has started.')
      await vi.advanceTimersByTimeAsync(1000)
      expect(revoke).toHaveBeenCalledWith('blob:preview')
    },
  )

  it('reuses the loaded blob on download and reports failures when re-fetching', async () => {
    vi.useFakeTimers()
    vi.spyOn(store, 'loadFile').mockResolvedValue({ name: 'image.png', mime_type: 'image/png' })
    const fetchBlob = vi.spyOn(store, 'fetchFileBlob').mockResolvedValue(new Blob(['image']))
    const notify = vi.spyOn(store, 'notify').mockImplementation(() => {})
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    wrapper = mount(FilePreview, { props: { fileId: 'image' }, global: { plugins: [router] } })
    await flushPromises()
    await wrapper.get('.file-preview-download').trigger('click')
    await flushPromises()
    expect(fetchBlob).toHaveBeenCalledTimes(1)
    expect(click).toHaveBeenCalledOnce()
    // When the initial blob load failed (so no cached blob exists), clicking
    // Download retries the fetch and notifies on failure.
    fetchBlob
      .mockRejectedValueOnce(new Error('Offline'))
      .mockRejectedValueOnce(new Error('Offline'))
    await wrapper.setProps({ fileId: 'image-2' })
    await flushPromises()
    await wrapper.get('.file-preview-download').trigger('click')
    await flushPromises()
    expect(notify).toHaveBeenCalledWith('Download failed.', 'error')
    await vi.advanceTimersByTimeAsync(1000)
  })

  it('pins the blob MIME type to the allowlisted metadata type for iframe previews', async () => {
    const createdBlobs = []
    URL.createObjectURL.mockImplementation((blob) => {
      createdBlobs.push(blob)
      return 'blob:safe-pdf'
    })
    vi.spyOn(store, 'loadFile').mockResolvedValue({
      id: 'pdf-1',
      name: 'brief.pdf',
      mime_type: 'application/pdf',
    })
    vi.spyOn(store, 'fetchFileBlob').mockResolvedValue(
      new Blob(['<script>alert(1)</script>'], { type: 'text/html' }),
    )
    wrapper = mount(FilePreview, { props: { fileId: 'pdf-1' }, global: { plugins: [router] } })
    await flushPromises()
    expect(createdBlobs[0]?.type).toBe('application/pdf')
  })

  it.each([null, 'work'])('returns to the containing folder (%s)', async (folder) => {
    vi.spyOn(store, 'loadFile').mockResolvedValue({
      name: 'image.png',
      mime_type: 'image/png',
      folder_id: folder,
    })
    vi.spyOn(store, 'fetchFileBlob').mockResolvedValue(new Blob(['image']))
    await router.push('/documents/file')
    wrapper = mount(FilePreview, { props: { fileId: 'image' }, global: { plugins: [router] } })
    await flushPromises()
    await wrapper.get('[aria-label="Back to folder"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/documents')
    expect(router.currentRoute.value.query).toEqual(folder ? { folder } : {})
  })

  it('does not fetch bytes for stale metadata or show stale failures', async () => {
    let resolveOld
    let rejectCurrent
    vi.spyOn(store, 'loadFile')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            rejectCurrent = reject
          }),
      )
      .mockResolvedValue({ name: 'new.png', mime_type: 'image/png' })
    const fetchBlob = vi.spyOn(store, 'fetchFileBlob').mockResolvedValue(new Blob(['new']))
    wrapper = mount(FilePreview, { props: { fileId: 'old' }, global: { plugins: [router] } })
    await wrapper.setProps({ fileId: 'current' })
    await wrapper.setProps({ fileId: 'new' })
    await flushPromises()
    resolveOld({ name: 'old.png', mime_type: 'image/png' })
    rejectCurrent(new Error('Stale failure'))
    await flushPromises()
    expect(fetchBlob).toHaveBeenCalledExactlyOnceWith('new')
    expect(wrapper.get('h1').text()).toBe('new.png')
    expect(wrapper.find('[role=alert]').exists()).toBe(false)
  })
})
