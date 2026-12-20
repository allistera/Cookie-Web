import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import DocumentEditor from '../DocumentEditor.vue'
import { LOAD_EDITOR_JS, loadEditorJs } from '../../lib/editorJs'
import { useInboxStore } from '../../stores/inbox'

// The real Editor.js, but each load is held until the test lets it through,
// so the window while it is still loading can be exercised. `created` holds
// the config of every instance built.
let pending = []
let created = []
function heldLoader() {
  return new Promise((resolve, reject) => pending.push({ resolve, reject }))
}
async function release(index = pending.length - 1) {
  const modules = await loadEditorJs()
  class CountedEditor extends modules.EditorJS {
    constructor(config) {
      super(config)
      created.push(config)
    }
  }
  pending[index].resolve({ ...modules, EditorJS: CountedEditor })
  await flushPromises()
}

const stubs = { EmojiPicker: true, DocumentProperties: true, DocumentLinks: true }
const editorAt = (props) =>
  mount(DocumentEditor, {
    attachTo: document.body,
    props,
    global: { stubs, provide: { [LOAD_EDITOR_JS]: heldLoader } },
  })

const doc = {
  id: 'doc-1',
  title: 'Plan',
  blocks: [{ type: 'paragraph', data: { text: 'Saved text' } }],
}

beforeEach(() => {
  setActivePinia(createPinia())
  pending = []
  created = []
  // Editor.js probes matchMedia during its async init — jsdom doesn't
  // implement it.
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('DocumentEditor while Editor.js loads', () => {
  it('shows the title at once and keeps the body busy until Editor.js is ready', async () => {
    const wrapper = editorAt({ doc })
    expect(wrapper.get('h1.document-title').text()).toBe('Plan')
    expect(wrapper.get('.document-blocks').attributes('aria-busy')).toBe('true')

    await release()

    await vi.waitFor(() => expect(wrapper.vm.editorReady).toBe(true))
    expect(created).toHaveLength(1)
    expect(wrapper.get('.document-blocks').attributes('aria-busy')).toBe('false')
    expect(wrapper.get('.ce-paragraph').text()).toBe('Saved text')
    wrapper.unmount()
  })

  it('creates no editor when it is unmounted before Editor.js arrives', async () => {
    const wrapper = editorAt({ doc })
    wrapper.unmount()
    await release()
    expect(created).toHaveLength(0)
  })

  it('refuses a snapshot still waiting when the editor is unmounted, and saves nothing', async () => {
    const onSave = vi.fn()
    const wrapper = editorAt({ doc, onSave })
    // Caught at once, so the rejection is never reported as unhandled.
    const refusal = wrapper.vm.snapshot().then(
      () => null,
      (error) => error,
    )
    wrapper.unmount()
    await release()

    expect((await refusal)?.message).toBe('The editor did not load.')
    expect(created).toHaveLength(0)
    expect(onSave).not.toHaveBeenCalled()
  })

  it('tries the load again when the connection comes back', async () => {
    const inbox = useInboxStore()
    vi.spyOn(inbox, 'notify').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const wrapper = editorAt({ doc })
    pending[0].reject(new Error('offline'))
    await flushPromises()
    expect(wrapper.vm.editorReady).toBe(false)

    window.dispatchEvent(new Event('online'))
    expect(pending).toHaveLength(2)
    await release(1)
    await vi.waitFor(() => expect(wrapper.vm.editorReady).toBe(true))
    expect(wrapper.get('.ce-paragraph').text()).toBe('Saved text')

    // Online again with a working editor loads nothing more.
    window.dispatchEvent(new Event('online'))
    expect(pending).toHaveLength(2)
    wrapper.unmount()
    error.mockRestore()
  })

  it('builds only the latest document when the document changes mid-load', async () => {
    const wrapper = editorAt({ doc })
    await wrapper.setProps({
      doc: { id: 'doc-2', title: 'Other', blocks: [{ type: 'paragraph', data: { text: 'Two' } }] },
    })
    await release(0)
    expect(created).toHaveLength(0)
    await release(1)
    expect(created).toHaveLength(1)
    await vi.waitFor(() => expect(wrapper.vm.editorReady).toBe(true))
    expect(wrapper.get('.ce-paragraph').text()).toBe('Two')
    wrapper.unmount()
  })

  it('waits for Editor.js before answering a snapshot, rather than reading it as empty', async () => {
    const wrapper = editorAt({ doc })
    let snapshot = null
    const asked = wrapper.vm.snapshot().then((value) => (snapshot = value))
    await flushPromises()
    expect(snapshot).toBeNull()

    await release()
    await asked
    expect(snapshot).toEqual({
      title: 'Plan',
      blocks: [expect.objectContaining({ type: 'paragraph', data: { text: 'Saved text' } })],
    })
    wrapper.unmount()
  })

  it('flushes without saving anything when nothing was edited before the load finished', async () => {
    const onSave = vi.fn()
    const wrapper = editorAt({ doc, onSave })
    await wrapper.vm.flushPendingBlocks()
    expect(onSave).not.toHaveBeenCalled()
    await release()
    wrapper.unmount()
  })

  it('refuses a snapshot and says so when Editor.js fails to load', async () => {
    const inbox = useInboxStore()
    const notify = vi.spyOn(inbox, 'notify').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const wrapper = editorAt({ doc })
    // Caught at once, so the rejection is never reported as unhandled.
    const refusal = wrapper.vm.snapshot().then(
      () => null,
      (error) => error,
    )
    pending[0].reject(new Error('offline'))

    expect((await refusal)?.message).toBe('The editor did not load.')
    expect(notify).toHaveBeenCalledWith(
      'The editor could not load. Check your connection and reload.',
      'error',
    )
    expect(wrapper.vm.editorReady).toBe(false)
    wrapper.unmount()
    error.mockRestore()
  })
})

describe('loadEditorJs', () => {
  it('loads Editor.js and its tools once for every editor', async () => {
    const first = loadEditorJs()
    expect(loadEditorJs()).toBe(first)
    const modules = await first
    expect(Object.keys(modules).sort()).toEqual([
      'Delimiter',
      'DragDrop',
      'EditorJS',
      'Header',
      'ImageTool',
      'List',
    ])
    expect(modules.EditorJS.version).toMatch(/^\d+\.\d+/)
  })
})
