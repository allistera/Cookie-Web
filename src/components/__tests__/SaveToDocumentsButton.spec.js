import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'

import { useDocumentsStore } from '../../stores/documents'
import SaveToDocumentsButton from '../SaveToDocumentsButton.vue'

const ATTACHMENT = { id: 'attachment-1', filename: 'lease.pdf', size_bytes: 2048 }
let wrapper
let router

const dialog = () => document.querySelector('dialog.save-documents-dialog')

beforeEach(() => {
  setActivePinia(createPinia())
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
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:rest(.*)*', component: { template: '<div />' } }],
  })
  const documents = useDocumentsStore()
  documents.isLoaded = true
})

afterEach(() => {
  wrapper?.unmount()
  delete HTMLDialogElement.prototype.showModal
  delete HTMLDialogElement.prototype.close
  document.body.innerHTML = ''
})

async function settle() {
  await vi.dynamicImportSettled()
  await flushPromises()
}

describe('SaveToDocumentsButton', () => {
  it('is a button that names the file, with no dialog until it is pressed', async () => {
    wrapper = mount(SaveToDocumentsButton, {
      props: { attachment: ATTACHMENT },
      attachTo: document.body,
      global: { plugins: [router] },
    })
    await settle()

    const button = wrapper.get('button.save-documents-button')
    expect(button.attributes('aria-label')).toBe('Save lease.pdf to Documents')
    expect(button.attributes('title')).toBe('Save to Documents')
    expect(dialog()).toBeNull()
  })

  it('opens the folder picker for its attachment, and closes it again', async () => {
    wrapper = mount(SaveToDocumentsButton, {
      props: { attachment: ATTACHMENT },
      attachTo: document.body,
      global: { plugins: [router] },
    })

    await wrapper.get('button.save-documents-button').trigger('click')
    await settle()

    expect(dialog().querySelector('.save-documents-file').textContent.trim()).toBe('lease.pdf')

    dialog().querySelector('.save-documents-cancel').click()
    await settle()
    expect(dialog()).toBeNull()
  })

  it('names a file that has no name', () => {
    wrapper = mount(SaveToDocumentsButton, { props: { attachment: { id: 'a', filename: '' } } })

    expect(wrapper.get('button').attributes('aria-label')).toBe('Save Attachment to Documents')
  })
})
