import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'

import { setAuth0Client } from '../../auth0-client'
import { useDocumentsStore } from '../../stores/documents'
import AttachMenu from '../AttachMenu.vue'

// The picker is the real one (it has its own tests); the Workers it reads
// answer with one email attachment and no uploaded files.
const emailAttachment = {
  id: 'attachment-1',
  filename: 'Revised-Floor-Plan.pdf',
  contentType: 'application/pdf',
  sizeBytes: 245_760,
  downloadable: true,
  direction: 'received',
  subject: 'Revised Floor Plan',
  correspondent: { name: 'City Construction', address: 'updates@city.example', others: 0 },
  date: '2026-12-10T08:00:00.000Z',
}

let wrapper

beforeEach(() => {
  setActivePinia(createPinia())
  setAuth0Client({ getAccessTokenSilently: vi.fn().mockResolvedValue('test-access-token') })
  useDocumentsStore().isLoaded = true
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
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url) => ({
      ok: true,
      status: 200,
      json: async () =>
        String(url).includes('/messages/attachments')
          ? { attachments: [emailAttachment], nextCursor: null }
          : { files: [] },
    })),
  )
})

afterEach(() => {
  wrapper?.unmount()
  delete HTMLDialogElement.prototype.showModal
  delete HTMLDialogElement.prototype.close
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function mountMenu(props = {}) {
  wrapper = mount(AttachMenu, {
    props: { buttonClass: 'composer-attach-btn', ...props },
    attachTo: document.body,
  })
  return wrapper
}

const trigger = () => wrapper.get('.composer-attach-btn')
const items = () => wrapper.findAll('[role="menuitem"]')
const item = (name) => items().find((entry) => entry.text().includes(name))
const picker = () => document.querySelector('dialog.attach-cookie-dialog')
async function openPicker() {
  await trigger().trigger('click')
  await item('From Cookie').trigger('click')
  await vi.waitFor(() => expect(picker()).not.toBeNull())
  await flushPromises()
  return new DOMWrapper(picker())
}

describe('AttachMenu', () => {
  it('is one Attach button until it is pressed', () => {
    mountMenu()

    expect(trigger().text()).toContain('Attach')
    expect(trigger().attributes('aria-haspopup')).toBe('menu')
    expect(trigger().attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('[role="menu"]').exists()).toBe(false)
  })

  it('offers this device and Cookie, with the first choice focused', async () => {
    mountMenu()

    await trigger().trigger('click')

    expect(trigger().attributes('aria-expanded')).toBe('true')
    expect(items().map((entry) => entry.text())).toEqual([
      expect.stringContaining('From this device'),
      expect.stringContaining('From Cookie'),
    ])
    expect(document.activeElement).toBe(items()[0].element)
  })

  it('opens the file picker of this device and hands on the files picked', async () => {
    mountMenu()
    const input = wrapper.get('input[type="file"].composer-attach-input')
    const click = vi.spyOn(input.element, 'click').mockImplementation(() => {})
    const file = new File(['x'], 'notes.txt')
    Object.defineProperty(input.element, 'files', { configurable: true, value: [file] })
    await trigger().trigger('click')

    await item('From this device').trigger('click')

    expect(click).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[role="menu"]').exists()).toBe(false)

    await input.trigger('change')

    expect(wrapper.emitted('files')).toEqual([[[file]]])
  })

  it('opens the Cookie picker, which knows what the message already carries', async () => {
    mountMenu({ attached: [{ id: 'attachment-1', size_bytes: 245_760 }] })

    const dialog = await openPicker()

    expect(wrapper.find('[role="menu"]').exists()).toBe(false)
    expect(dialog.element.open).toBe(true)
    await dialog
      .findAll('[role="tab"]')
      .find((tab) => tab.text() === 'Email attachments')
      .trigger('click')
    await flushPromises()
    expect(dialog.get('.attach-cookie-item').text()).toContain('Already attached')
  })

  it('hands on what is chosen in the picker, and takes the focus back when it closes', async () => {
    mountMenu()
    const dialog = await openPicker()
    await dialog
      .findAll('[role="tab"]')
      .find((tab) => tab.text() === 'Email attachments')
      .trigger('click')
    await flushPromises()

    await dialog.get('.attach-cookie-item input').setValue(true)
    await dialog.get('.attach-cookie-submit').trigger('click')
    await flushPromises()

    expect(wrapper.emitted('cookie')).toEqual([[[{ kind: 'email', item: emailAttachment }]]])
    expect(picker()).toBeNull()
    expect(document.activeElement).toBe(trigger().element)
  })

  it('moves between the choices with the arrow keys', async () => {
    mountMenu()
    await trigger().trigger('click')

    await items()[0].trigger('keydown', { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items()[1].element)

    await items()[1].trigger('keydown', { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items()[0].element)

    await items()[0].trigger('keydown', { key: 'ArrowUp' })
    expect(document.activeElement).toBe(items()[1].element)
  })

  it('closes on Escape without the key reaching the window it sits in', async () => {
    const onKeydown = vi.fn()
    const host = mount(
      defineComponent({
        setup: () => () =>
          h('div', { onKeydown }, [h(AttachMenu, { buttonClass: 'composer-attach-btn' })]),
      }),
      { attachTo: document.body },
    )
    wrapper = host
    await trigger().trigger('click')

    await items()[0].trigger('keydown', { key: 'Escape' })

    expect(wrapper.find('[role="menu"]').exists()).toBe(false)
    expect(document.activeElement).toBe(trigger().element)
    expect(onKeydown).not.toHaveBeenCalled()
  })

  it('closes when something else is clicked', async () => {
    mountMenu()
    await trigger().trigger('click')

    document.body.click()
    await flushPromises()

    expect(wrapper.find('[role="menu"]').exists()).toBe(false)
  })

  it('closes when the button is pressed again', async () => {
    mountMenu()
    await trigger().trigger('click')

    await trigger().trigger('click')

    expect(wrapper.find('[role="menu"]').exists()).toBe(false)
  })

  it('cannot be opened, and says so, while files upload', async () => {
    mountMenu({ disabled: true, busy: true })

    expect(trigger().attributes()).toHaveProperty('disabled')
    expect(trigger().attributes('aria-busy')).toBe('true')
    expect(trigger().text()).toContain('Uploading…')
  })

  it('closes its menu when it is disabled while open', async () => {
    mountMenu()
    await trigger().trigger('click')

    await wrapper.setProps({ disabled: true })

    expect(wrapper.find('[role="menu"]').exists()).toBe(false)
  })
})
