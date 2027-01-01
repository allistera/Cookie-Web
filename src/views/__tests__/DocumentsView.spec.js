import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RouterView, createMemoryHistory, createRouter } from 'vue-router'

import DocumentsView from '../DocumentsView.vue'
import { useDocumentsStore } from '../../stores/documents'
import { useDocumentFilesStore } from '../../stores/documentFiles'

let router
let store
let fileStore

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

beforeEach(() => {
  setActivePinia(createPinia())
  store = useDocumentsStore()
  fileStore = useDocumentFilesStore()
  vi.spyOn(store, 'openDocument').mockResolvedValue()
  vi.spyOn(store, 'loadDocumentPage').mockResolvedValue()
  vi.spyOn(store, 'flushPendingSave').mockResolvedValue(true)
  // Both records render the same component, so RouterView reuses one
  // DocumentsView instance across them. onBeforeRouteUpdate binds to the
  // record matched at setup; RouterView carries the guards over to the next
  // record when it reuses the instance, which these tests pin down.
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/documents/file/:fileId', name: 'document-file', component: DocumentsView },
      { path: '/documents/:id?', name: 'documents', component: DocumentsView },
      { path: '/elsewhere', name: 'elsewhere', component: { template: '<div />' } },
    ],
  })
})

async function mountAt(path, editor = true, { attach = false } = {}) {
  await router.push(path)
  await router.isReady()
  const wrapper = mount(RouterView, {
    attachTo: attach ? document.body : undefined,
    global: {
      plugins: [router],
      stubs: {
        DocumentsBrowser: true,
        EmailAttachmentsFolder: true,
        FilePreview: true,
        DocumentCalendarSidebar: true,
        NewDocumentDialog: true,
        DocumentEditor: editor,
      },
    },
  })
  await flushPromises()
  return wrapper
}

describe('DocumentsView', () => {
  it.each(['saved', 'changed', 'flush-failed', 'save-failed'])(
    'handles an existing-document AI proposal when %s',
    async (outcome) => {
      const original = { id: 'doc-a', title: 'Original', blocks: [] }
      let snapshot = { ...original }
      const editor = {
        props: ['doc'],
        emits: ['save', 'dirty'],
        methods: {
          snapshot: () => Promise.resolve(snapshot),
          flushPendingBlocks: () => Promise.resolve(),
        },
        template: '<div class="test-document-editor" />',
      }
      store.openDoc = original
      vi.spyOn(store, 'authHeaders').mockResolvedValue({})
      const schedule = vi.spyOn(store, 'scheduleContentSave').mockImplementation(() => {})
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          Response.json({
            reply: 'Try this revision',
            model: 'test-model',
            proposal: { title: 'Revised', blocks: [], preview: 'Revision' },
          }),
        ),
      )
      const wrapper = await mountAt('/documents/doc-a', editor)
      await wrapper.get('[aria-label="Open document AI"]').trigger('click')
      wrapper.get('[role=log]').element.scrollTo = vi.fn()
      await wrapper.get('textarea').setValue('Revise this')
      await wrapper.get('[aria-label="Send message"]').trigger('click')
      await flushPromises()
      if (outcome === 'changed') snapshot = { ...original, title: 'Locally edited' }
      if (outcome === 'flush-failed') store.flushPendingSave.mockResolvedValueOnce(false)
      if (outcome === 'save-failed')
        store.flushPendingSave.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
      await wrapper.get('.message-assistant button').trigger('click')
      await flushPromises()
      expect(schedule).toHaveBeenCalledTimes(['saved', 'save-failed'].includes(outcome) ? 1 : 0)
      // Applying an AI proposal saves with source ai.
      expect(schedule.mock.calls).toEqual(
        ['saved', 'save-failed'].includes(outcome)
          ? [['doc-a', { title: 'Revised', blocks: [], source: 'ai' }]]
          : [],
      )
      const expectedErrors = {
        saved: '',
        changed: 'The document changed since this suggestion. Ask AI again using the latest draft.',
        'flush-failed': 'Save your current changes before applying this suggestion.',
        'save-failed':
          'The changes are in your draft, but saving failed. Use Retry save in the document header.',
      }
      expect(wrapper.find('.document-ai-error').exists()).toBe(outcome !== 'saved')
      expect(
        wrapper
          .findAll('.document-ai-error')
          .map((node) => node.text())
          .join(''),
      ).toBe(expectedErrors[outcome])
      expect(wrapper.get('.message-assistant button').text()).toBe(
        ['saved', 'save-failed'].includes(outcome) ? 'Applied' : 'Apply changes',
      )
      wrapper.unmount()
    },
  )

  it('adding follow-through decisions to the notes saves with source ai', async () => {
    const editor = {
      props: ['doc'],
      emits: ['save', 'dirty'],
      data: () => ({ editorReady: true }),
      methods: {
        snapshot: () => Promise.resolve({ title: 'Notes', blocks: [] }),
        flushPendingBlocks: () => Promise.resolve(),
      },
      template: '<div class="test-document-editor" />',
    }
    store.openDoc = { id: 'doc-a', title: 'Notes', blocks: [] }
    const schedule = vi.spyOn(store, 'scheduleContentSave').mockImplementation(() => {})
    await router.push('/documents/doc-a')
    await router.isReady()
    const wrapper = mount(RouterView, {
      global: {
        plugins: [router],
        stubs: {
          DocumentsBrowser: true,
          DocumentCalendarSidebar: true,
          NewDocumentDialog: true,
          DocumentEditor: editor,
          MeetingFollowThrough: {
            props: ['addDecisions', 'readDocument', 'activeTabId'],
            template: `<button class="add-decisions" @click="addDecisions(['Ship it'], { documentId: 'doc-a', tabId: activeTabId })" />`,
          },
        },
      },
    })
    await flushPromises()
    await wrapper.get('[aria-label="Follow through on these notes"]').trigger('click')
    await wrapper.get('.add-decisions').trigger('click')
    await flushPromises()
    expect(schedule).toHaveBeenCalledWith(
      'doc-a',
      expect.objectContaining({ title: 'Notes', source: 'ai' }),
    )
    wrapper.unmount()
  })

  it('refuses to add follow-through decisions after the open tab changes', async () => {
    const tab1Blocks = [{ id: 't1-b', type: 'paragraph', data: { text: 'Tab 1 body' } }]
    const tab2Blocks = [{ id: 't2-b', type: 'paragraph', data: { text: 'Tab 2 body' } }]
    store.openDoc = {
      id: 'doc-a',
      title: 'Notes',
      blocks: tab1Blocks,
      tabs: [
        { id: 'tab-1', parentId: null, title: 'Overview', blocks: tab1Blocks },
        { id: 'tab-2', parentId: null, title: 'Details', blocks: tab2Blocks },
      ],
    }
    let snapshot = { title: 'Notes', blocks: tab1Blocks }
    const editor = {
      props: ['doc', 'blocks', 'tabKey'],
      emits: ['save', 'dirty'],
      data: () => ({ editorReady: true }),
      methods: {
        snapshot: () => Promise.resolve(snapshot),
        flushPendingBlocks: () => Promise.resolve(),
      },
      template: '<div class="test-document-editor" />',
    }
    const schedule = vi.spyOn(store, 'scheduleContentSave').mockImplementation(() => {})
    await router.push('/documents/doc-a?tab=tab-1')
    await router.isReady()
    const wrapper = mount(RouterView, {
      global: {
        plugins: [router],
        stubs: {
          DocumentsBrowser: true,
          DocumentCalendarSidebar: true,
          NewDocumentDialog: true,
          DocumentEditor: editor,
          MeetingFollowThrough: {
            props: ['addDecisions', 'readDocument', 'activeTabId'],
            data: () => ({ source: null, error: '' }),
            async mounted() {
              const document = await this.readDocument()
              this.source = { documentId: document.id, tabId: this.activeTabId }
            },
            methods: {
              async add() {
                try {
                  await this.addDecisions(['Ship it'], this.source)
                } catch (failure) {
                  this.error = failure.message
                }
              },
            },
            template: `<div><button class="add-decisions" @click="add" /><p v-if="error" class="follow-through-error">{{ error }}</p></div>`,
          },
        },
      },
    })
    await flushPromises()
    await wrapper.get('[aria-label="Follow through on these notes"]').trigger('click')
    await flushPromises()
    if (!wrapper.find('.doc-tabs-map').exists()) {
      await wrapper.get('[aria-label="Show document tabs"]').trigger('click')
      await flushPromises()
    }
    snapshot = { title: 'Notes', blocks: tab2Blocks }
    const details = wrapper
      .findAll('.doc-tab-button')
      .find((button) => button.attributes('title') === 'Details')
    await details.trigger('click')
    await flushPromises()
    await wrapper.get('.add-decisions').trigger('click')
    await flushPromises()
    expect(schedule).not.toHaveBeenCalled()
    expect(wrapper.get('.follow-through-error').text()).toBe(
      'The document changed since these notes were read. Read the notes again using the latest draft.',
    )
    wrapper.unmount()
  })

  it('sends later-tab notes to follow-through and document AI', async () => {
    const tab1Blocks = [{ id: 't1-b', type: 'paragraph', data: { text: 'Open tab notes' } }]
    const tab2Blocks = [{ id: 't2-b', type: 'paragraph', data: { text: 'Later tab notes' } }]
    store.openDoc = {
      id: 'doc-a',
      title: 'Tabbed',
      blocks: tab1Blocks,
      tabs: [
        { id: 'tab-1', parentId: null, title: 'Overview', blocks: tab1Blocks },
        { id: 'tab-2', parentId: null, title: 'Details', blocks: tab2Blocks },
      ],
    }
    const editor = {
      props: ['doc'],
      emits: ['save', 'dirty'],
      data: () => ({ editorReady: true }),
      methods: {
        snapshot: () => Promise.resolve({ title: 'Tabbed', blocks: tab1Blocks }),
        flushPendingBlocks: () => Promise.resolve(),
      },
      template: '<div class="test-document-editor" />',
    }
    vi.spyOn(store, 'authHeaders').mockResolvedValue({})
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (String(url).includes('meeting-follow-through')) {
        return Response.json({ tasks: [], decisions: [], emails: [] })
      }
      return Response.json({ reply: 'Seen', model: 'test-model', proposal: null })
    })
    vi.stubGlobal('fetch', fetchMock)

    await router.push('/documents/doc-a?tab=tab-1')
    await router.isReady()
    const follow = mount(RouterView, {
      global: {
        plugins: [router],
        stubs: {
          DocumentsBrowser: true,
          EmailAttachmentsFolder: true,
          FilePreview: true,
          DocumentCalendarSidebar: true,
          NewDocumentDialog: true,
          DocumentEditor: editor,
          MeetingFollowThrough: {
            props: ['addDecisions', 'readDocument'],
            data: () => ({ snapshot: null }),
            async mounted() {
              this.snapshot = await this.readDocument()
            },
            template: `<pre class="ai-snapshot">{{ JSON.stringify(snapshot) }}</pre>`,
          },
        },
      },
    })
    await flushPromises()
    await follow.get('[aria-label="Follow through on these notes"]').trigger('click')
    await flushPromises()
    await vi.waitFor(() => expect(follow.get('.ai-snapshot').text()).not.toBe('null'))
    const followSnapshot = JSON.parse(follow.get('.ai-snapshot').text())
    expect(followSnapshot.blocks).toEqual(tab1Blocks)
    expect(followSnapshot.tabs.map((tab) => [tab.title, tab.blocks[0].data.text])).toEqual([
      ['Overview', 'Open tab notes'],
      ['Details', 'Later tab notes'],
    ])
    follow.unmount()

    fetchMock.mockClear()
    const ai = await mountAt('/documents/doc-a?tab=tab-1', editor)
    await ai.get('[aria-label="Open document AI"]').trigger('click')
    ai.get('[role=log]').element.scrollTo = vi.fn()
    await ai.get('textarea').setValue('What is on the other tab?')
    await ai.get('[aria-label="Send message"]').trigger('click')
    await flushPromises()
    const chatBody = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(chatBody.document.blocks).toEqual(tab1Blocks)
    expect(chatBody.document.tabs.map((tab) => [tab.title, tab.blocks[0].data.text])).toEqual([
      ['Overview', 'Open tab notes'],
      ['Details', 'Later tab notes'],
    ])
    ai.unmount()
  })

  it('retains conversation history for a follow-up question', async () => {
    vi.spyOn(store, 'authHeaders').mockResolvedValue({})
    const fetchMock = vi
      .fn()
      .mockImplementation(async () =>
        Response.json({ reply: 'An answer', model: 'test-model', proposal: null }),
      )
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = await mountAt('/documents')
    await wrapper.get('[aria-label="Open document AI"]').trigger('click')
    wrapper.get('[role=log]').element.scrollTo = vi.fn()
    await wrapper.get('textarea').setValue('First question')
    await wrapper.get('[aria-label="Send message"]').trigger('click')
    await flushPromises()
    await wrapper.get('textarea').setValue('Follow up')
    await wrapper.get('[aria-label="Send message"]').trigger('click')
    await flushPromises()
    const first = JSON.parse(fetchMock.mock.calls[0][1].body)
    const second = JSON.parse(fetchMock.mock.calls[1][1].body)
    expect(second.conversationId).toBe(first.conversationId)
    expect(second.history).toEqual([
      { role: 'user', content: 'First question' },
      { role: 'assistant', content: 'An answer' },
    ])
    expect(wrapper.findAll('.message-assistant')).toHaveLength(2)
    wrapper.unmount()
  })

  it.each([
    ['saving', 'Saving…'],
    ['saved', 'All changes saved'],
    ['offline', 'Saved on this device'],
    ['error', 'Save failed'],
  ])('shows %s save status', async (state, text) => {
    store.saveState = state
    const wrapper = await mountAt('/documents/doc-a')
    expect(wrapper.get('.save-status').text()).toContain(text)
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(['saving', 'error'].includes(state))
    wrapper.unmount()
  })

  it('saves a conflicted document as a copy and navigates to it', async () => {
    store.saveState = 'error'
    store.saveConflict = true
    const copy = vi.spyOn(store, 'saveConflictAsCopy').mockResolvedValue({ id: 'copy' })
    const wrapper = await mountAt('/documents/doc-a')
    expect(wrapper.get('.save-status').text()).toContain('Changed elsewhere')
    expect(wrapper.findAll('.save-actions button')).toHaveLength(1)
    await wrapper.get('.save-actions button').trigger('click')
    await flushPromises()
    expect(copy).toHaveBeenCalledOnce()
    expect(router.currentRoute.value.path).toBe('/documents/copy')
    wrapper.unmount()
  })

  it('reports a loading document when AI is requested before its editor is ready', async () => {
    store.isOpenDocLoading = true
    const wrapper = await mountAt('/documents/doc-a')
    await wrapper.get('[aria-label="Open document AI"]').trigger('click')
    await wrapper.get('textarea').setValue('Summarize this')
    await wrapper.get('[aria-label="Send message"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role=alert]').text()).toBe('Wait for the document to finish loading.')
    expect(wrapper.get('textarea').element.value).toBe('Summarize this')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(wrapper.find('#document-ai-panel').exists()).toBe(false)
    wrapper.unmount()
  })

  it('creates a document from a dashboard AI proposal', async () => {
    vi.spyOn(store, 'authHeaders').mockResolvedValue({})
    const create = vi.spyOn(store, 'createDocument').mockResolvedValue({ id: 'created' })
    const save = vi.spyOn(store, 'scheduleContentSave').mockImplementation(() => {})
    const proposal = { title: 'Plan', blocks: [], preview: 'An empty plan' }
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ reply: 'Here is a plan.', model: 'test-model', proposal }))
    vi.stubGlobal('fetch', fetchMock)
    const wrapper = await mountAt('/documents')
    await wrapper.get('[aria-label="Open document AI"]').trigger('click')
    wrapper.get('[role=log]').element.scrollTo = vi.fn()
    await wrapper.get('textarea').setValue('Make a plan')
    await wrapper.get('textarea').trigger('keydown', { key: 'Enter', shiftKey: true })
    expect(fetchMock).not.toHaveBeenCalled()
    await wrapper.get('textarea').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(wrapper.get('.message-assistant').text()).toContain('Here is a plan.')
    expect(wrapper.get('textarea').element.value).toBe('')
    const request = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(request).toMatchObject({ instruction: 'Make a plan', document: null, history: [] })
    await wrapper.get('.message-assistant button').trigger('click')
    await flushPromises()
    expect(create).toHaveBeenCalledWith({ title: 'Plan' })
    expect(save).toHaveBeenCalledWith('created', { title: 'Plan', blocks: [], source: 'ai' })
    expect(router.currentRoute.value.path).toBe('/documents/created')
    wrapper.unmount()
  })

  it('keeps the prompt after a failed AI request and removes the failed conversation entry', async () => {
    vi.spyOn(store, 'authHeaders').mockResolvedValue({})
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Connection lost')))
    const wrapper = await mountAt('/documents')
    await wrapper.get('[aria-label="Open document AI"]').trigger('click')
    wrapper.get('[role=log]').element.scrollTo = vi.fn()
    await wrapper.get('textarea').setValue('Try this')
    await wrapper.get('[aria-label="Send message"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role=alert]').text()).toContain('Connection lost')
    expect(wrapper.find('.message-user').exists()).toBe(false)
    expect(wrapper.get('textarea').element.value).toBe('Try this')
    wrapper.unmount()
  })

  it('flushes pending edits on document switches after mounting on a file preview', async () => {
    const wrapper = await mountAt('/documents/file/file-1')
    await router.push('/documents/doc-a')
    await flushPromises()
    store.flushPendingSave.mockClear()

    await router.push('/documents/doc-b')
    expect(store.flushPendingSave).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('uploads files dropped anywhere on the dashboard into the open folder', async () => {
    const upload = vi.spyOn(fileStore, 'uploadDropped').mockResolvedValue()
    store.folders = [{ id: 'f-1', parent_id: null, title: 'Projects' }]
    store.isLoaded = true
    const wrapper = await mountAt('/documents?folder=f-1')
    const view = wrapper.get('.documents-view')
    const dataTransfer = { types: ['Files'], files: [new File(['x'], 'a.txt')] }

    await wrapper.get('.documents-header').trigger('dragover', { dataTransfer })
    expect(view.classes()).toContain('file-drop-active')
    expect(dataTransfer.dropEffect).toBe('copy')
    await wrapper.get('.documents-header').trigger('drop', { dataTransfer })
    expect(upload).toHaveBeenCalledWith(dataTransfer, 'f-1')
    expect(view.classes()).not.toContain('file-drop-active')

    // A drag of something else (a document card, selected text) is not a file drop.
    await view.trigger('dragover', { dataTransfer: { types: ['text/plain'] } })
    expect(view.classes()).not.toContain('file-drop-active')

    // A drop a folder card already took only clears the highlight.
    upload.mockClear()
    await view.trigger('dragover', { dataTransfer })
    const taken = new Event('drop', { bubbles: true, cancelable: true })
    taken.dataTransfer = dataTransfer
    taken.preventDefault()
    view.element.dispatchEvent(taken)
    await flushPromises()
    expect(upload).not.toHaveBeenCalled()
    expect(view.classes()).not.toContain('file-drop-active')
    wrapper.unmount()
  })

  it('shows the Email attachments folder in place of the folder browser', async () => {
    const upload = vi.spyOn(fileStore, 'uploadDropped').mockResolvedValue()
    const wrapper = await mountAt('/documents?folder=email-attachments')
    expect(wrapper.find('email-attachments-folder-stub').exists()).toBe(true)
    expect(wrapper.find('documents-browser-stub').exists()).toBe(false)

    // It is a list of the mailbox's files, not somewhere a file can be put.
    const view = wrapper.get('.documents-view')
    const dataTransfer = { types: ['Files'], files: [new File(['x'], 'a.txt')] }
    await view.trigger('dragover', { dataTransfer })
    await view.trigger('drop', { dataTransfer })
    expect(view.classes()).not.toContain('file-drop-active')
    expect(upload).not.toHaveBeenCalled()

    await router.push('/documents')
    await flushPromises()
    expect(wrapper.find('email-attachments-folder-stub').exists()).toBe(false)
    expect(wrapper.get('documents-browser-stub').attributes('folder-id')).toBeUndefined()
    wrapper.unmount()
  })

  it('leaves files dropped on an open document to the editor', async () => {
    const upload = vi.spyOn(fileStore, 'uploadDropped').mockResolvedValue()
    const wrapper = await mountAt('/documents/doc-a')
    const view = wrapper.get('.documents-view')
    const dataTransfer = { types: ['Files'], files: [new File(['x'], 'a.txt')] }
    await view.trigger('dragover', { dataTransfer })
    await view.trigger('drop', { dataTransfer })
    expect(view.classes()).not.toContain('file-drop-active')
    expect(upload).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('stops flushing once the view has unmounted', async () => {
    const wrapper = await mountAt('/documents/doc-a')
    wrapper.unmount()
    await flushPromises()
    store.flushPendingSave.mockClear()

    await router.push('/elsewhere')
    expect(store.flushPendingSave).not.toHaveBeenCalled()
  })

  describe('Version history', () => {
    const DOC = 'doc-a'
    const V1 = '22222222-2222-4222-8222-222222222222'
    const VERSION = {
      id: V1,
      document_id: DOC,
      title: 'Plan',
      emoji: '',
      color: null,
      source: 'you',
      name: 'Before rewrite',
      edited_at: '2026-12-19T09:00:00.000Z',
    }
    const RESTORED = {
      id: DOC,
      title: 'Plan',
      emoji: '',
      color: null,
      blocks: [{ id: 'b1', type: 'paragraph', data: { text: 'the quick fox' } }],
      updated_at: '2026-12-20T12:00:00.000Z',
    }
    let order
    let fetchMock

    const editor = {
      props: ['doc'],
      emits: ['save', 'dirty'],
      data: () => ({ editorReady: true }),
      methods: {
        snapshot: () => Promise.resolve({ title: 'Plan', blocks: store.openDoc.blocks }),
        flushPendingBlocks: () => Promise.resolve(),
      },
      template: '<div class="test-document-editor" />',
    }

    beforeEach(() => {
      order = []
      store.openDoc = {
        id: DOC,
        title: 'Plan',
        emoji: '',
        color: null,
        blocks: [{ id: 'b1', type: 'paragraph', data: { text: 'the slow fox' } }],
        updated_at: '2026-12-20T11:00:00.000Z',
      }
      vi.spyOn(store, 'authHeaders').mockResolvedValue({})
      store.flushPendingSave.mockImplementation(async () => {
        order.push('flush')
        return true
      })
      fetchMock = vi.fn(async (url, options = {}) => {
        const { pathname, searchParams } = new URL(url)
        if (pathname.endsWith('/documents/versions/restore')) {
          order.push('restore')
          return Response.json({ document: RESTORED })
        }
        if (searchParams.get('document')) {
          order.push('list')
          return Response.json({ versions: [VERSION] })
        }
        if (searchParams.get('id'))
          return Response.json({ version: { ...VERSION, blocks: RESTORED.blocks } })
        if (options.method === 'POST') {
          order.push('name')
          return Response.json({ version: { ...VERSION, name: 'Named' } }, { status: 201 })
        }
        throw new Error(`Unexpected ${options.method} ${url}`)
      })
      vi.stubGlobal('fetch', fetchMock)
    })

    const panel = (wrapper) => wrapper.find('.document-versions-panel')
    const button = (wrapper, name) =>
      wrapper.findAll('button').find((candidate) => candidate.text().trim() === name)

    async function openPanel(wrapper) {
      await wrapper.get('[aria-label="Version history"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find(`[data-version-id="${V1}"]`).exists()).toBe(true))
    }

    async function viewVersion(wrapper) {
      await wrapper.get(`[data-version-id="${V1}"]`).trigger('click')
      await vi.waitFor(() => expect(wrapper.find('.document-version-view').exists()).toBe(true))
    }

    it('Version history flushes a pending save before the panel opens', async () => {
      const wrapper = await mountAt(`/documents/${DOC}`, editor, { attach: true })
      order.length = 0
      const toggle = wrapper.get('[aria-label="Version history"]')
      expect(toggle.attributes('aria-controls')).toBe('document-versions-panel')
      expect(toggle.attributes('aria-expanded')).toBe('false')
      await openPanel(wrapper)
      expect(order.slice(0, 2)).toEqual(['flush', 'list'])
      expect(toggle.attributes('aria-expanded')).toBe('true')
      expect(document.activeElement?.textContent).toBe('Version history')
      wrapper.unmount()
    })

    it('an edit the editor has not reported yet is saved before the panel opens', async () => {
      const typed = [{ id: 'b1', type: 'paragraph', data: { text: 'the slow fox typed' } }]
      const unreported = {
        ...editor,
        methods: { ...editor.methods, snapshot: async () => ({ title: 'Plan', blocks: typed }) },
      }
      const schedule = vi.spyOn(store, 'scheduleContentSave').mockImplementation(() => {
        order.push('schedule')
      })
      const wrapper = await mountAt(`/documents/${DOC}`, unreported)
      order.length = 0
      await openPanel(wrapper)
      expect(schedule).toHaveBeenCalledWith(DOC, { blocks: typed })
      expect(order.slice(0, 3)).toEqual(['schedule', 'flush', 'list'])
      wrapper.unmount()
    })

    it('viewing a version hides the editor without unmounting it', async () => {
      const wrapper = await mountAt(`/documents/${DOC}`, editor, { attach: true })
      await openPanel(wrapper)
      await viewVersion(wrapper)
      const shown = wrapper.get('.test-document-editor')
      expect(shown.exists()).toBe(true)
      expect(shown.isVisible()).toBe(false)
      expect(wrapper.get('.version-block-changed del').text()).toBe('quick')
      expect(wrapper.get('.version-block-changed ins').text()).toBe('slow')
      // Current version takes the editor back.
      await wrapper.get('.version-row-current').trigger('click')
      await flushPromises()
      expect(wrapper.find('.document-version-view').exists()).toBe(false)
      expect(wrapper.get('.test-document-editor').isVisible()).toBe(true)
      wrapper.unmount()
    })

    it('a shown version hides the toolbar actions that act on the editor', async () => {
      const wrapper = await mountAt(`/documents/${DOC}`, editor)
      const hidden = [
        'Follow through on these notes',
        'Paste Markdown',
        'Collapse all sections',
        'Expand all sections',
      ]
      for (const label of hidden)
        expect(wrapper.find(`[aria-label="${label}"]`).exists()).toBe(true)
      await openPanel(wrapper)
      await viewVersion(wrapper)
      expect(wrapper.find('[aria-label="Version history"]').exists()).toBe(true)
      for (const label of hidden)
        expect(wrapper.find(`[aria-label="${label}"]`).exists()).toBe(false)
      expect(wrapper.find('.section-actions .export-dropdown').exists()).toBe(false)
      await wrapper.get('.version-row-current').trigger('click')
      await flushPromises()
      expect(wrapper.find('[aria-label="Paste Markdown"]').exists()).toBe(true)
      wrapper.unmount()
    })

    it('restore refuses while edits are only saved on this device', async () => {
      vi.stubGlobal(
        'confirm',
        vi.fn(() => true),
      )
      const wrapper = await mountAt(`/documents/${DOC}`, editor)
      await openPanel(wrapper)
      await viewVersion(wrapper)
      store.saveState = 'offline'
      await button(wrapper, 'Restore this version').trigger('click')
      await flushPromises()
      expect(wrapper.get('.document-versions-panel [role="alert"]').text()).toBe(
        'Your latest edits are saved on this device only. Restore once you are back online and they have synced.',
      )
      expect(order).not.toContain('restore')
      wrapper.unmount()
    })

    it('restore asks for confirmation, then reloads the editor with the restored content', async () => {
      vi.stubGlobal(
        'confirm',
        vi.fn(() => true),
      )
      const wrapper = await mountAt(`/documents/${DOC}`, editor)
      await openPanel(wrapper)
      await viewVersion(wrapper)
      const before = store.editorRevision
      order.length = 0
      await button(wrapper, 'Restore this version').trigger('click')
      await flushPromises()
      expect(window.confirm).toHaveBeenCalledWith(
        'Restore this version?\n\nThe current document is kept in Version history, so you can go back to it.',
      )
      expect(order).toEqual(['flush', 'restore', 'list'])
      expect(store.editorRevision).toBe(before + 1)
      expect(store.openDoc.blocks).toEqual(RESTORED.blocks)
      expect(wrapper.find('.document-version-view').exists()).toBe(false)
      expect(wrapper.get('.test-document-editor').isVisible()).toBe(true)
      expect(panel(wrapper).exists()).toBe(true)
      wrapper.unmount()
    })

    it('a cancelled confirm changes nothing', async () => {
      vi.stubGlobal(
        'confirm',
        vi.fn(() => false),
      )
      const wrapper = await mountAt(`/documents/${DOC}`, editor)
      await openPanel(wrapper)
      await viewVersion(wrapper)
      const before = store.editorRevision
      order.length = 0
      await button(wrapper, 'Restore this version').trigger('click')
      await flushPromises()
      expect(order).toEqual([])
      expect(store.editorRevision).toBe(before)
      expect(wrapper.find('.document-version-view').exists()).toBe(true)
      wrapper.unmount()
    })

    it('restore refuses when the pending save fails, and calls no restore endpoint', async () => {
      vi.stubGlobal(
        'confirm',
        vi.fn(() => true),
      )
      const wrapper = await mountAt(`/documents/${DOC}`, editor)
      await openPanel(wrapper)
      await viewVersion(wrapper)
      store.flushPendingSave = vi.fn().mockResolvedValue(false)
      await button(wrapper, 'Restore this version').trigger('click')
      await flushPromises()
      expect(wrapper.text()).toContain('Save your current changes before restoring.')
      expect(order).not.toContain('restore')
      wrapper.unmount()
    })

    it('a failed restore says so and keeps the version on screen', async () => {
      vi.stubGlobal(
        'confirm',
        vi.fn(() => true),
      )
      const wrapper = await mountAt(`/documents/${DOC}`, editor)
      await openPanel(wrapper)
      await viewVersion(wrapper)
      fetchMock.mockImplementationOnce(async () => Response.json({}, { status: 500 }))
      vi.spyOn(console, 'error').mockImplementation(() => {})
      await button(wrapper, 'Restore this version').trigger('click')
      await flushPromises()
      expect(wrapper.get('.document-versions-panel [role="alert"]').text()).toBe(
        'Could not restore this version.',
      )
      expect(wrapper.find('.document-version-view').exists()).toBe(true)
      wrapper.unmount()
    })

    it('names the current version after flushing the editor', async () => {
      const wrapper = await mountAt(`/documents/${DOC}`, editor)
      await openPanel(wrapper)
      order.length = 0
      await button(wrapper, 'Name current version').trigger('click')
      await wrapper.get('input[aria-label="Version name"]').setValue('Named')
      await wrapper.get('input[aria-label="Version name"]').trigger('keydown', { key: 'Enter' })
      await flushPromises()
      expect(order).toEqual(['flush', 'name', 'list'])
      const post = fetchMock.mock.calls.find(([, options]) => options.method === 'POST')
      expect(JSON.parse(post[1].body)).toEqual({ document: DOC, name: 'Named' })
      wrapper.unmount()
    })

    it('?history=1 opens the panel and drops the query', async () => {
      const wrapper = await mountAt(`/documents/${DOC}?history=1`, editor)
      await vi.waitFor(() => expect(panel(wrapper).exists()).toBe(true))
      expect(router.currentRoute.value.fullPath).toBe(`/documents/${DOC}`)
      wrapper.unmount()
    })

    it('opening Version history closes Document AI, and the other way round', async () => {
      const wrapper = await mountAt(`/documents/${DOC}`, editor)
      await wrapper.get('[aria-label="Open document AI"]').trigger('click')
      expect(wrapper.find('#document-ai-panel').exists()).toBe(true)
      await openPanel(wrapper)
      expect(wrapper.find('#document-ai-panel').exists()).toBe(false)
      await viewVersion(wrapper)
      await wrapper.get('[aria-label="Open document AI"]').trigger('click')
      await flushPromises()
      expect(panel(wrapper).exists()).toBe(false)
      expect(wrapper.find('.document-version-view').exists()).toBe(false)
      wrapper.unmount()
    })

    it('Escape and Close return to the editor and focus the button', async () => {
      const wrapper = await mountAt(`/documents/${DOC}`, editor, { attach: true })
      await openPanel(wrapper)
      await viewVersion(wrapper)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
      await flushPromises()
      expect(panel(wrapper).exists()).toBe(false)
      expect(wrapper.find('.document-version-view').exists()).toBe(false)
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Version history')
      await openPanel(wrapper)
      await wrapper.get('[aria-label="Close version history"]').trigger('click')
      await flushPromises()
      expect(panel(wrapper).exists()).toBe(false)
      wrapper.unmount()
    })

    it('changing document closes the panel', async () => {
      const wrapper = await mountAt(`/documents/${DOC}`, editor)
      await openPanel(wrapper)
      await router.push('/documents/doc-b')
      await flushPromises()
      expect(panel(wrapper).exists()).toBe(false)
      wrapper.unmount()
    })

    it('preserves multi-tab structure when opening Version history or applying AI proposals on Tab 2', async () => {
      const tab1Blocks = [{ id: 't1-b', type: 'paragraph', data: { text: 'Tab 1 body' } }]
      const tab2Blocks = [{ id: 't2-b', type: 'paragraph', data: { text: 'Tab 2 body' } }]
      const tab2Edited = [{ id: 't2-b', type: 'paragraph', data: { text: 'Tab 2 edited' } }]
      const tab2Proposed = [{ id: 't2-b', type: 'paragraph', data: { text: 'Tab 2 AI draft' } }]
      store.openDoc = {
        id: DOC,
        title: 'Tabbed',
        emoji: '🔹',
        blocks: tab1Blocks,
        tabs: [
          { id: 'tab-1', parentId: null, title: 'Overview', blocks: tab1Blocks },
          { id: 'tab-2', parentId: null, title: 'Details', blocks: tab2Blocks },
        ],
      }
      let currentSnapshot = { title: 'Tabbed', blocks: tab2Blocks }
      const tabbedEditor = {
        ...editor,
        methods: { ...editor.methods, snapshot: async () => currentSnapshot },
      }
      const schedule = vi.spyOn(store, 'scheduleContentSave').mockImplementation(() => {})
      const wrapper = await mountAt(`/documents/${DOC}?tab=tab-2`, tabbedEditor)

      // Opening Version history with no edits on Tab 2 must NOT overwrite Tab 1's blocks.
      await openPanel(wrapper)
      expect(schedule).not.toHaveBeenCalled()
      await wrapper.get('[aria-label="Close version history"]').trigger('click')
      await flushPromises()

      // Unreported edit on Tab 2 updates Tab 2 inside tabs while keeping Tab 1 mirrored in blocks.
      currentSnapshot = { title: 'Tabbed', blocks: tab2Edited }
      await openPanel(wrapper)
      expect(schedule).toHaveBeenCalledWith(DOC, {
        blocks: tab1Blocks,
        tabs: [
          { id: 'tab-1', parentId: null, title: 'Overview', blocks: tab1Blocks },
          { id: 'tab-2', parentId: null, title: 'Details', blocks: tab2Edited },
        ],
      })
      await wrapper.get('[aria-label="Close version history"]').trigger('click')
      await flushPromises()

      // Applying an AI proposal while on Tab 2 saves into Tab 2 inside tabs.
      schedule.mockClear()
      fetchMock.mockImplementationOnce(async () =>
        Response.json({
          reply: 'Updated details tab',
          model: 'test-model',
          proposal: { title: 'Tabbed', blocks: tab2Proposed, preview: 'Tab 2 AI draft' },
        }),
      )
      await wrapper.get('[aria-label="Open document AI"]').trigger('click')
      wrapper.get('[role=log]').element.scrollTo = vi.fn()
      await wrapper.get('textarea').setValue('Tighten details')
      await wrapper.get('[aria-label="Send message"]').trigger('click')
      await flushPromises()
      await wrapper.get('.message-assistant button').trigger('click')
      await flushPromises()
      expect(schedule).toHaveBeenCalledWith(DOC, {
        title: 'Tabbed',
        blocks: tab1Blocks,
        tabs: [
          { id: 'tab-1', parentId: null, title: 'Overview', blocks: tab1Blocks },
          { id: 'tab-2', parentId: null, title: 'Details', blocks: tab2Proposed },
        ],
        source: 'ai',
      })
      wrapper.unmount()
    })
  })
})
