import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import DocumentProperties from '../DocumentProperties.vue'
import { useToastStore } from '../../stores/toasts'

const COLLAPSED_KEY = 'cookie:documents:properties-collapsed'

let notify
let wrapper

function mountPanel(props = {}) {
  wrapper = mount(DocumentProperties, {
    attachTo: document.body,
    props: { tags: [], color: null, properties: [], tagStyles: {}, ...props },
  })
  return wrapper
}

const emitted = (event) => wrapper.emitted(event)?.at(-1)?.[0]
const row = (id) => wrapper.get(`[data-property-id="${id}"]`)
// What a control says, without the ligature text of its decorative icon.
function label(candidate) {
  const clone = candidate.element.cloneNode(true)
  for (const icon of clone.querySelectorAll('.material-symbols-outlined')) icon.remove()
  return clone.textContent.trim()
}
const byText = (selector, text) =>
  wrapper.findAll(selector).find((candidate) => label(candidate) === text)

async function chooseFromRowMenu(id, item) {
  await row(id).get('button[aria-haspopup="menu"]').trigger('click')
  await byText('[role="menuitem"]', item).trigger('click')
}

const text = (overrides = {}) => ({
  id: 'p1',
  name: 'Owner',
  type: 'text',
  value: 'Sam',
  ...overrides,
})

beforeEach(() => {
  setActivePinia(createPinia())
  notify = vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})
  localStorage.clear()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

describe('DocumentProperties', () => {
  it('shows only Tags, Background and Add property on a document with none', () => {
    mountPanel()
    expect(wrapper.findAll('.doc-prop')).toHaveLength(2)
    expect(wrapper.get('[data-property="tags"]').text()).toContain('Tags')
    expect(wrapper.get('[data-property="background"]').text()).toContain('Background')
    expect(wrapper.get('.doc-props-add').text()).toContain('Add property')
    expect(wrapper.findAll('[data-property-id]')).toHaveLength(0)
  })

  it('renders a document served without the new fields', () => {
    // An older Worker's document: no colour, no properties, no tag styles.
    wrapper = mount(DocumentProperties, { attachTo: document.body, props: { tags: ['home'] } })
    expect(wrapper.findAll('.doc-prop')).toHaveLength(2)
    expect(wrapper.text()).toContain('home')
  })

  it('adds a property of the chosen type and moves to its name', async () => {
    mountPanel({ properties: [text()] })
    await wrapper.get('.doc-props-add').trigger('click')
    expect(wrapper.findAll('[role="menuitem"]').map(label)).toEqual([
      'Text',
      'Number',
      'Date',
      'Checkbox',
      'List',
    ])
    await byText('[role="menuitem"]', 'Number').trigger('click')

    const list = emitted('update:properties')
    expect(list).toHaveLength(2)
    expect(list[0]).toEqual(text())
    expect(list[1]).toMatchObject({ name: '', type: 'number', value: null })
    expect(wrapper.find('[role="menu"]').exists()).toBe(false)

    await wrapper.setProps({ properties: list })
    expect(document.activeElement).toBe(row(list[1].id).get('.doc-prop-name-input').element)
  })

  it('stores nothing for a half-typed number, and keeps what was typed on screen', async () => {
    const number = { id: 'n1', name: 'Budget', type: 'number', value: null }
    mountPanel({ properties: [number] })
    const input = row('n1').get('.doc-prop-input')

    await input.setValue('-')
    expect(emitted('update:properties')).toEqual([{ ...number, value: null }])
    await wrapper.setProps({ properties: emitted('update:properties') })
    expect(input.element.value).toBe('-')

    await input.setValue('-1.5')
    expect(emitted('update:properties')).toEqual([{ ...number, value: -1.5 }])
    await wrapper.setProps({ properties: emitted('update:properties') })
    expect(input.element.value).toBe('-1.5')

    await input.setValue('')
    expect(emitted('update:properties')).toEqual([{ ...number, value: null }])
  })

  it('stores nothing for a cleared date', async () => {
    const date = { id: 'd1', name: 'Due', type: 'date', value: '2026-12-24' }
    mountPanel({ properties: [date] })
    const input = row('d1').get('input[type="date"]')
    expect(input.element.value).toBe('2026-12-24')

    await input.setValue('')
    expect(emitted('update:properties')).toEqual([{ ...date, value: null }])
    await input.setValue('2027-01-02')
    expect(emitted('update:properties')).toEqual([{ ...date, value: '2027-01-02' }])
  })

  it('keeps a year on screen while it is typed, storing nothing until it is whole', async () => {
    const date = { id: 'd1', name: 'Due', type: 'date', value: null }
    mountPanel({ properties: [date] })
    const input = row('d1').get('input[type="date"]')

    // A date field reports 0020 on the way to 2026.
    await input.setValue('0020-12-24')
    expect(emitted('update:properties')).toEqual([{ ...date, value: null }])
    await wrapper.setProps({ properties: emitted('update:properties') })
    expect(input.element.value).toBe('0020-12-24')

    await input.setValue('2026-12-24')
    expect(emitted('update:properties')).toEqual([{ ...date, value: '2026-12-24' }])
    await wrapper.setProps({ properties: emitted('update:properties') })
    expect(input.element.value).toBe('2026-12-24')
  })

  it('empties a date field left on a year it could not store', async () => {
    const date = { id: 'd1', name: 'Due', type: 'date', value: null }
    mountPanel({ properties: [date] })
    const input = row('d1').get('input[type="date"]')

    // 24/12/26 typed with a two-digit year.
    await input.setValue('0026-12-24')
    await wrapper.setProps({ properties: emitted('update:properties') })
    await input.trigger('blur')

    expect(input.element.value).toBe('')
  })

  it('renames a property and edits its text', async () => {
    mountPanel({ properties: [text()] })
    await row('p1').get('.doc-prop-name-input').setValue('Lead')
    expect(emitted('update:properties')).toEqual([text({ name: 'Lead' })])
    await row('p1').get('.doc-prop-input').setValue('Alex')
    expect(emitted('update:properties')).toEqual([text({ value: 'Alex' })])
  })

  it('toggles a checkbox', async () => {
    const checkbox = { id: 'c1', name: 'Reviewed', type: 'checkbox', value: false }
    mountPanel({ properties: [checkbox] })
    await row('c1').get('input[type="checkbox"]').setValue(true)
    expect(emitted('update:properties')).toEqual([{ ...checkbox, value: true }])
  })

  it('adds an item to a list and removes one', async () => {
    const list = { id: 'l1', name: 'People', type: 'list', value: ['Sam'] }
    mountPanel({ properties: [list] })
    const input = row('l1').get('.doc-prop-list-input')

    await input.setValue('  Alex ')
    await input.trigger('keydown', { key: 'Enter' })
    expect(emitted('update:properties')).toEqual([{ ...list, value: ['Sam', 'Alex'] }])
    expect(input.element.value).toBe('')

    await row('l1').get('button[aria-label="Remove Sam"]').trigger('click')
    expect(emitted('update:properties')).toEqual([{ ...list, value: [] }])
  })

  it('ignores an empty list item', async () => {
    const list = { id: 'l1', name: 'People', type: 'list', value: ['Sam'] }
    mountPanel({ properties: [list] })
    const input = row('l1').get('.doc-prop-list-input')
    await input.setValue('   ')
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('update:properties')).toBeUndefined()
  })

  it('moves a property up and down, and deletes it', async () => {
    const properties = [text(), text({ id: 'p2', name: 'Stage' }), text({ id: 'p3', name: 'Area' })]
    mountPanel({ properties })
    const ids = () => emitted('update:properties').map((property) => property.id)

    await chooseFromRowMenu('p2', 'Move up')
    expect(ids()).toEqual(['p2', 'p1', 'p3'])
    await chooseFromRowMenu('p2', 'Move down')
    expect(ids()).toEqual(['p1', 'p3', 'p2'])
    await chooseFromRowMenu('p2', 'Delete')
    expect(ids()).toEqual(['p1', 'p3'])
  })

  it('offers no move past either end', async () => {
    mountPanel({ properties: [text(), text({ id: 'p2', name: 'Stage' })] })
    await row('p1').get('button[aria-haspopup="menu"]').trigger('click')
    expect(byText('[role="menuitem"]', 'Move up').attributes('disabled')).toBeDefined()
    expect(byText('[role="menuitem"]', 'Move down').attributes('disabled')).toBeUndefined()
  })

  it('closes an open menu on Escape and on a click elsewhere', async () => {
    mountPanel({ properties: [text()] })
    await wrapper.get('.doc-props-add').trigger('click')
    expect(wrapper.find('[role="menu"]').exists()).toBe(true)
    await wrapper.get('.doc-props-add').trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('[role="menu"]').exists()).toBe(false)

    await wrapper.get('.doc-props-add').trigger('click')
    document.body.click()
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[role="menu"]').exists()).toBe(false)
  })

  describe('with the keyboard', () => {
    const properties = [text(), text({ id: 'p2', name: 'Stage' }), text({ id: 'p3', name: 'Area' })]
    const optionsButton = (id) => row(id).get('button[aria-haspopup="menu"]')
    const focused = () => document.activeElement

    it('opens a menu on its first usable item and walks it with the arrow keys', async () => {
      mountPanel({ properties })
      await optionsButton('p1').trigger('click')
      // The first row cannot move up.
      expect(label({ element: focused() })).toBe('Move down')

      const menu = row('p1').get('[role="menu"]')
      await menu.trigger('keydown', { key: 'ArrowDown' })
      expect(label({ element: focused() })).toBe('Delete')
      await menu.trigger('keydown', { key: 'ArrowDown' })
      expect(label({ element: focused() })).toBe('Move down')
      await menu.trigger('keydown', { key: 'ArrowUp' })
      expect(label({ element: focused() })).toBe('Delete')

      await wrapper.get('.doc-props-add').trigger('click')
      expect(label({ element: focused() })).toBe('Text')
    })

    it('returns to the button that opened a menu when Escape closes it', async () => {
      mountPanel({ properties })
      await optionsButton('p2').trigger('click')
      await row('p2').get('[role="menu"]').trigger('keydown', { key: 'Escape' })
      expect(wrapper.find('[role="menu"]').exists()).toBe(false)
      expect(focused()).toBe(optionsButton('p2').element)
    })

    it('stays on a row it has moved, so it can be moved again', async () => {
      mountPanel({ properties })
      await chooseFromRowMenu('p3', 'Move up')
      await wrapper.setProps({ properties: emitted('update:properties') })
      expect(focused()).toBe(optionsButton('p3').element)

      await chooseFromRowMenu('p3', 'Move up')
      await wrapper.setProps({ properties: emitted('update:properties') })
      expect(focused()).toBe(optionsButton('p3').element)
      expect(emitted('update:properties').map((property) => property.id)).toEqual([
        'p3',
        'p1',
        'p2',
      ])
    })

    it('moves to Add property when a row is deleted', async () => {
      mountPanel({ properties })
      await chooseFromRowMenu('p2', 'Delete')
      await wrapper.setProps({ properties: emitted('update:properties') })
      expect(focused()).toBe(wrapper.get('.doc-props-add').element)
    })

    it('opens a tag menu on its first control and returns to the tag on Escape', async () => {
      mountPanel({ tags: ['home', 'work'] })
      const chip = wrapper.get('button[aria-label="Change the icon or colour of #work"]')
      await chip.trigger('click')
      const menu = wrapper.get('.doc-tag-menu')
      expect(menu.element.contains(focused())).toBe(true)

      await menu.trigger('keydown', { key: 'Escape' })
      expect(wrapper.find('.doc-tag-menu').exists()).toBe(false)
      expect(focused()).toBe(chip.element)
    })

    it('moves to a neighbouring tag when one is removed, or to the tag field', async () => {
      mountPanel({ tags: ['home', 'work'] })
      await wrapper.get('button[aria-label="Remove #home"]').trigger('click')
      await wrapper.setProps({ tags: emitted('update:tags') })
      expect(focused()).toBe(
        wrapper.get('button[aria-label="Change the icon or colour of #work"]').element,
      )

      await wrapper.get('button[aria-label="Remove #work"]').trigger('click')
      await wrapper.setProps({ tags: emitted('update:tags') })
      expect(focused()).toBe(wrapper.get('input[aria-label="Add document tag"]').element)
    })
  })

  it('stops at 30 properties and says why', () => {
    mountPanel({
      properties: Array.from({ length: 30 }, (_, index) => text({ id: `p${index}` })),
    })
    expect(wrapper.get('.doc-props-add').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('Documents can have up to 30 properties.')
  })

  it('stops at 20 list items and says why', () => {
    mountPanel({
      properties: [
        {
          id: 'l1',
          name: 'People',
          type: 'list',
          value: Array.from({ length: 20 }, (_, index) => `Person ${index}`),
        },
      ],
    })
    expect(row('l1').get('.doc-prop-list-input').attributes('disabled')).toBeDefined()
    expect(row('l1').text()).toContain('A list can have up to 20 items.')
  })

  it('bounds every input to what the Worker accepts', () => {
    mountPanel({
      properties: [text(), { id: 'l1', name: 'People', type: 'list', value: [] }],
    })
    expect(row('p1').get('.doc-prop-name-input').attributes('maxlength')).toBe('60')
    expect(row('p1').get('.doc-prop-input').attributes('maxlength')).toBe('2000')
    expect(row('l1').get('.doc-prop-list-input').attributes('maxlength')).toBe('100')
  })

  it('adds a tag in its normal form', async () => {
    mountPanel({ tags: ['home'] })
    const input = wrapper.get('input[aria-label="Add document tag"]')
    await input.setValue('#Work')
    await input.trigger('submit')
    expect(emitted('update:tags')).toEqual(['home', 'work'])
    expect(input.element.value).toBe('')
  })

  it('refuses an invalid tag with the reason, and a 21st tag', async () => {
    mountPanel({ tags: Array.from({ length: 20 }, (_, index) => `tag-${index}`) })
    const input = wrapper.get('input[aria-label="Add document tag"]')

    await input.setValue('two words')
    await input.trigger('submit')
    expect(notify).toHaveBeenCalledWith(
      'Use letters, numbers, hyphens, or underscores for document tags.',
      'error',
    )

    await input.setValue('one-more')
    await input.trigger('submit')
    expect(notify).toHaveBeenCalledWith('Documents can have up to 20 tags.', 'error')
    expect(wrapper.emitted('update:tags')).toBeUndefined()
  })

  it('does not add a tag the document already has', async () => {
    mountPanel({ tags: ['home'] })
    const input = wrapper.get('input[aria-label="Add document tag"]')
    await input.setValue('#Home')
    await input.trigger('submit')
    expect(wrapper.emitted('update:tags')).toBeUndefined()
    expect(input.element.value).toBe('')
  })

  it('removes a tag from the document', async () => {
    mountPanel({ tags: ['home', 'work'] })
    await wrapper.get('button[aria-label="Remove #home"]').trigger('click')
    expect(emitted('update:tags')).toEqual(['work'])
  })

  it('shows a tag in its own icon and colour', () => {
    mountPanel({
      tags: ['home', 'work'],
      tagStyles: { work: { icon: 'ms:star', color: '#1a73e8' } },
    })
    const [home, work] = wrapper.findAll('.doc-tag')
    expect(work.attributes('style')).toContain('--tag-color: #1a73e8')
    expect(work.find('.document-icon').text()).toBe('star')
    expect(home.attributes('style') ?? '').not.toContain('--tag-color')
    expect(home.text()).toContain('#')
  })

  it("hands a tag's new colour up with the tag's name", async () => {
    mountPanel({ tags: ['work'] })
    await wrapper.get('button[aria-label="Change the icon or colour of #work"]').trigger('click')
    const menu = wrapper.get('[role="dialog"][aria-label="#work"]')
    await menu.get('button[aria-label="Blue"]').trigger('click')
    expect(emitted('tag-style')).toEqual({ name: 'work', color: '#1a73e8' })
  })

  it("clears a tag's icon, and removes the tag from its menu", async () => {
    mountPanel({ tags: ['work'], tagStyles: { work: { icon: 'ms:star', color: null } } })
    await wrapper.get('button[aria-label="Change the icon or colour of #work"]').trigger('click')
    await byText('.doc-tag-menu button', 'Remove icon').trigger('click')
    expect(emitted('tag-style')).toEqual({ name: 'work', icon: null })

    await byText('.doc-tag-menu button', 'Remove from this document').trigger('click')
    expect(emitted('update:tags')).toEqual([])
  })

  it('picks a background colour, and none', async () => {
    mountPanel({ color: '#1a73e8' })
    const background = wrapper.get('[data-property="background"]')
    expect(background.get('button[aria-label="Blue"]').attributes('aria-pressed')).toBe('true')
    expect(background.get('button[aria-label="None"]').attributes('aria-pressed')).toBe('false')

    await background.get('button[aria-label="Green"]').trigger('click')
    expect(emitted('update:color')).toBe('#2f9e44')
    await background.get('button[aria-label="None"]').trigger('click')
    expect(emitted('update:color')).toBeNull()
  })

  it('collapses to its heading and remembers the choice on this device', async () => {
    mountPanel({ properties: [text()] })
    const toggle = wrapper.get('.doc-props-toggle')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(wrapper.get('.doc-props-rows').isVisible()).toBe(true)

    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(wrapper.get('.doc-props-rows').isVisible()).toBe(false)
    expect(localStorage.getItem(COLLAPSED_KEY)).toBe('1')

    wrapper.unmount()
    mountPanel({ properties: [text()] })
    expect(wrapper.get('.doc-props-toggle').attributes('aria-expanded')).toBe('false')

    await wrapper.get('.doc-props-toggle').trigger('click')
    expect(localStorage.getItem(COLLAPSED_KEY)).toBeNull()
  })
})
