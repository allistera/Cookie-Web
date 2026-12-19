import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import DocumentEditor from '../DocumentEditor.vue'
import { useDocumentsStore } from '../../stores/documents'

beforeEach(() => {
  setActivePinia(createPinia())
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
})

describe('DocumentEditor', () => {
  it('still hands the final blocks to its save handler when unmounted mid-debounce', async () => {
    const onSave = vi.fn()
    const onDirty = vi.fn()
    const wrapper = mount(DocumentEditor, {
      attachTo: document.body,
      props: {
        doc: { id: 'doc-1', title: 'Doc', blocks: [{ type: 'paragraph', data: { text: 'Old' } }] },
        onSave,
        onDirty,
      },
    })
    // The holder stops being aria-busy once Editor.js reports onReady.
    await vi.waitFor(() =>
      expect(wrapper.get('.document-blocks').attributes('aria-busy')).toBe('false'),
    )
    const paragraph = wrapper.get('.ce-paragraph').element

    // Editor.js reports the edit (the component announces it as dirty), and
    // the serialize debounce is now pending.
    paragraph.textContent = 'Last edit'
    paragraph.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await vi.waitFor(() => expect(onDirty).toHaveBeenCalled(), { timeout: 2000 })

    // Unmounting flushes that pending edit, but Editor.js only returns the
    // blocks after this component is already gone.
    wrapper.unmount()
    await vi.waitFor(() => expect(onSave).toHaveBeenCalled())
    await flushPromises()

    expect(onSave).toHaveBeenCalledWith({
      id: 'doc-1',
      blocks: [expect.objectContaining({ type: 'paragraph', data: { text: 'Last edit' } })],
    })
  })

  it('hands the blocks over and sends the pending save when the page is hidden', async () => {
    const store = useDocumentsStore()
    const flush = vi.spyOn(store, 'flushPendingSave').mockResolvedValue(true)
    const onSave = vi.fn()
    const wrapper = mount(DocumentEditor, {
      attachTo: document.body,
      props: {
        doc: { id: 'doc-1', title: 'Doc', blocks: [{ type: 'paragraph', data: { text: 'Old' } }] },
        onSave,
        onDirty: () => store.markContentDirty(),
      },
    })
    await vi.waitFor(() =>
      expect(wrapper.get('.document-blocks').attributes('aria-busy')).toBe('false'),
    )
    const paragraph = wrapper.get('.ce-paragraph').element
    paragraph.textContent = 'Last edit'
    paragraph.dispatchEvent(new InputEvent('input', { bubbles: true }))
    await vi.waitFor(() => expect(store.saveState).toBe('saving'), { timeout: 2000 })

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    try {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.waitFor(() => expect(flush).toHaveBeenCalled())
    } finally {
      delete document.visibilityState
    }

    expect(onSave).toHaveBeenCalledWith({
      id: 'doc-1',
      blocks: [expect.objectContaining({ type: 'paragraph', data: { text: 'Last edit' } })],
    })
    expect(onSave.mock.invocationCallOrder[0]).toBeLessThan(flush.mock.invocationCallOrder[0])
    wrapper.unmount()
  })

  it('appends pasted Markdown as editable blocks and saves the result', async () => {
    const onSave = vi.fn()
    const wrapper = mount(DocumentEditor, {
      attachTo: document.body,
      props: {
        doc: {
          id: 'markdown',
          title: 'Notes',
          blocks: [{ type: 'paragraph', data: { text: 'Keep me' } }],
        },
        onSave,
      },
    })
    try {
      await vi.waitFor(() => expect(wrapper.vm.editorReady).toBe(true))
      wrapper.vm.toggleMarkdown()
      await vi.waitFor(() => expect(wrapper.find('textarea[name=markdown]').exists()).toBe(true))
      await wrapper
        .get('textarea[name="markdown"]')
        .setValue('## Plan\n\n**First** and *second*\n\n- item')
      await wrapper.get('form.markdown-import').trigger('submit')
      expect(wrapper.find('form.markdown-import').exists()).toBe(false)
      expect(wrapper.get('.ce-header').text()).toBe('Plan')
      await vi.waitFor(
        () =>
          expect(onSave).toHaveBeenCalledWith({
            id: 'markdown',
            blocks: [
              expect.objectContaining({ type: 'paragraph', data: { text: 'Keep me' } }),
              expect.objectContaining({ type: 'header', data: { text: 'Plan', level: 2 } }),
              expect.objectContaining({
                type: 'paragraph',
                data: { text: '<b>First</b> and <i>second</i>' },
              }),
              expect.objectContaining({
                type: 'list',
                data: expect.objectContaining({ style: 'unordered' }),
              }),
            ],
          }),
        { timeout: 2500 },
      )
    } finally {
      wrapper.unmount()
    }
  })

  it('hands title and tag edits to its save handler', async () => {
    const onSave = vi.fn()
    const wrapper = mount(DocumentEditor, {
      attachTo: document.body,
      props: { doc: { id: 'doc-1', title: 'Doc', tags: ['home'], blocks: [] }, onSave },
    })
    await vi.waitFor(() =>
      expect(wrapper.get('.document-blocks').attributes('aria-busy')).toBe('false'),
    )

    const title = wrapper.get('.document-title')
    title.element.textContent = 'Renamed'
    await title.trigger('input')
    await wrapper.get('button[aria-label="Remove #home"]').trigger('click')

    expect(onSave).toHaveBeenCalledWith({ id: 'doc-1', title: 'Renamed' })
    expect(onSave).toHaveBeenCalledWith({ id: 'doc-1', tags: [] })
    wrapper.unmount()
  })

  describe('properties', () => {
    const OWNER = { id: 'p1', name: 'Owner', type: 'text', value: 'Sam' }

    async function mountEditor(doc, extra = {}) {
      const onSave = vi.fn()
      const wrapper = mount(DocumentEditor, {
        attachTo: document.body,
        props: { doc: { title: 'Doc', blocks: [], ...doc }, onSave, ...extra },
      })
      await vi.waitFor(() =>
        expect(wrapper.get('.document-blocks').attributes('aria-busy')).toBe('false'),
      )
      return { wrapper, onSave }
    }

    it('shows the panel for a document saved before properties existed', async () => {
      const { wrapper } = await mountEditor({ id: 'doc-1' })
      expect(wrapper.find('.doc-props').exists()).toBe(true)
      expect(wrapper.findAll('[data-property-id]')).toHaveLength(0)
      expect(wrapper.get('.document-header').classes()).not.toContain('tinted')
      wrapper.unmount()
    })

    it('shows no panel in the compact editor', async () => {
      const { wrapper } = await mountEditor(
        { id: 'doc-1', properties: [OWNER], tags: ['home'] },
        { compact: true },
      )
      expect(wrapper.find('.doc-props').exists()).toBe(false)
      wrapper.unmount()
    })

    it('hands a property edit to its save handler and keeps it on screen', async () => {
      const { wrapper, onSave } = await mountEditor({ id: 'doc-1', properties: [OWNER] })
      const value = wrapper.get('[data-property-id="p1"] .doc-prop-input')
      expect(value.element.value).toBe('Sam')

      await value.setValue('Alex')

      expect(onSave).toHaveBeenCalledWith({
        id: 'doc-1',
        properties: [{ ...OWNER, value: 'Alex' }],
      })
      expect(wrapper.get('[data-property-id="p1"] .doc-prop-input').element.value).toBe('Alex')
      wrapper.unmount()
    })

    it('never edits the document object it was given', async () => {
      const doc = { id: 'doc-1', title: 'Doc', blocks: [], properties: [{ ...OWNER }] }
      const { wrapper } = await mountEditor(doc)
      await wrapper.get('[data-property-id="p1"] .doc-prop-input').setValue('Alex')
      expect(doc.properties).toEqual([OWNER])
      wrapper.unmount()
    })

    it('tints the header at once when a background is picked, and saves it', async () => {
      const { wrapper, onSave } = await mountEditor({ id: 'doc-1' })
      await wrapper.get('[data-property="background"] button[aria-label="Blue"]').trigger('click')

      expect(onSave).toHaveBeenCalledWith({ id: 'doc-1', color: '#1a73e8' })
      const header = wrapper.get('.document-header')
      expect(header.classes()).toContain('tinted')
      expect(header.attributes('style')).toContain('--doc-tint: #1a73e8')

      await wrapper.get('[data-property="background"] button[aria-label="None"]').trigger('click')
      expect(onSave).toHaveBeenCalledWith({ id: 'doc-1', color: null })
      expect(wrapper.get('.document-header').classes()).not.toContain('tinted')
      wrapper.unmount()
    })

    it('opens a coloured document tinted', async () => {
      const { wrapper } = await mountEditor({ id: 'doc-1', color: '#2f9e44' })
      expect(wrapper.get('.document-header').attributes('style')).toContain('--doc-tint: #2f9e44')
      wrapper.unmount()
    })

    it('shows the next document and saves an edit against it, not the one before', async () => {
      const { wrapper, onSave } = await mountEditor({
        id: 'doc-1',
        properties: [OWNER],
        color: '#1a73e8',
      })
      const next = { id: 'p9', name: 'Stage', type: 'text', value: 'Draft' }

      await wrapper.setProps({
        doc: { id: 'doc-2', title: 'Other', blocks: [], properties: [next] },
      })
      await vi.waitFor(() =>
        expect(wrapper.get('.document-blocks').attributes('aria-busy')).toBe('false'),
      )

      expect(wrapper.find('[data-property-id="p1"]').exists()).toBe(false)
      expect(wrapper.get('[data-property-id="p9"] .doc-prop-input').element.value).toBe('Draft')
      expect(wrapper.get('.document-header').classes()).not.toContain('tinted')

      await wrapper.get('[data-property-id="p9"] .doc-prop-input').setValue('Final')
      expect(onSave).toHaveBeenLastCalledWith({
        id: 'doc-2',
        properties: [{ ...next, value: 'Final' }],
      })
      wrapper.unmount()
    })

    it("saves a tag's style on the tag, through the documents store", async () => {
      const store = useDocumentsStore()
      store.tagStyles = { home: { icon: 'ms:star', color: null } }
      const setTagStyle = vi.spyOn(store, 'setTagStyle').mockResolvedValue()
      const { wrapper, onSave } = await mountEditor({ id: 'doc-1', tags: ['home'] })

      expect(wrapper.get('.doc-tag .document-icon').text()).toBe('star')
      await wrapper
        .get('button[aria-label="Change the icon or colour of #home"]')
        .trigger('click')
      await wrapper.get('.doc-tag-menu button[aria-label="Green"]').trigger('click')

      expect(setTagStyle).toHaveBeenCalledWith('home', { color: '#2f9e44' })
      expect(onSave).not.toHaveBeenCalled()
      wrapper.unmount()
    })
  })
})
