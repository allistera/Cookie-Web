import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import DocumentVersionView from '../DocumentVersionView.vue'

const p = (id, text) => ({ id, type: 'paragraph', data: { text } })
const state = (blocks, extra = {}) => ({ title: 'Plan', emoji: '', color: null, blocks, ...extra })

function mountView(older, newer) {
  return mount(DocumentVersionView, {
    props: { older, newer, olderLabel: 'Before rewrite', newerLabel: 'Current version' },
  })
}

describe('DocumentVersionView', () => {
  it('highlights added blocks, strikes removed ones, and diffs words in changed text', () => {
    const wrapper = mountView(
      state([p('a', 'Keep this'), p('b', 'Old paragraph'), p('c', 'the quick fox')]),
      state([p('a', 'Keep this'), p('c', 'the slow fox'), p('d', 'New paragraph')]),
    )
    expect(wrapper.get('h2').text()).toBe('Changes from Before rewrite to Current version')
    expect(wrapper.find('[contenteditable]').exists()).toBe(false)
    expect(wrapper.get('.version-block-unchanged').text()).toBe('Keep this')
    expect(wrapper.find('.version-block-removed').text()).toContain('Old paragraph')
    expect(wrapper.get('.version-block-added').text()).toContain('New paragraph')
    const changed = wrapper.get('.version-block-changed')
    expect(changed.find('ins').text()).toBe('slow')
    expect(changed.find('del').text()).toBe('quick')
    expect(changed.text()).toContain('the')
    // Screen readers hear what each highlighted block is.
    expect(wrapper.get('.version-block-added').text()).toMatch(/Added/)
  })

  it('a changed table shows Changed with no inner diff', () => {
    const table = (content) => ({ id: 't', type: 'table', data: { content } })
    const wrapper = mountView(
      state([table([['a']]), { id: 'k', type: 'kanban', data: { columns: [] } }]),
      state([
        table([['b']]),
        { id: 'k', type: 'kanban', data: { columns: [] } },
        { id: 'x', type: 'excalidraw', data: {} },
      ]),
    )
    const [row, board, drawing] = wrapper.findAll('.version-block')
    expect(row.text()).toContain('Table')
    expect(row.text()).toContain('Changed')
    expect(row.find('ins').exists()).toBe(false)
    expect(board.text()).toContain('Board')
    expect(board.text()).toContain('Unchanged')
    expect(drawing.classes()).toContain('version-block-added')
    expect(drawing.text()).toContain('Drawing')
    expect(drawing.text()).toContain('Added')
  })

  it('renders block HTML as text', () => {
    const wrapper = mountView(
      state([p('a', 'plain')]),
      state([p('a', 'a <b>bold</b> word'), p('z', '<img src=x onerror=alert(1)>')]),
    )
    expect(wrapper.find('b').exists()).toBe(false)
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.text()).toContain('bold')
  })

  it('shows the title diff and icon or background notes', () => {
    const wrapper = mountView(
      state([], { title: 'Kitchen plan', emoji: '📄' }),
      state([], { title: 'Kitchen budget', emoji: '🍳', color: '#1a73e8' }),
    )
    const title = wrapper.get('.version-title')
    expect(title.get('del').text()).toBe('plan')
    expect(title.get('ins').text()).toBe('budget')
    expect(wrapper.text()).toContain('Icon changed')
    expect(wrapper.text()).toContain('Background changed')
    expect(wrapper.text()).toContain('No changes to the content.')
  })

  it('shows lists and headers as text, one item per line', () => {
    const list = {
      id: 'l',
      type: 'list',
      data: {
        style: 'checklist',
        items: [{ content: 'Milk', meta: { checked: true }, items: [] }],
      },
    }
    const wrapper = mountView(
      state([list, { id: 'h', type: 'header', data: { text: 'Plan', level: 2 } }]),
      state([list, { id: 'h', type: 'header', data: { text: 'Plan', level: 2 } }]),
    )
    expect(wrapper.findAll('.version-block')[0].text()).toBe('☑ Milk')
    expect(wrapper.find('.version-block-header').exists()).toBe(true)
  })

  describe('tabs', () => {
    const tab = (id, title, blocks) => ({ id, parentId: null, title, blocks })
    const tabbed = (...tabs) => state(tabs[0].blocks, { tabs })
    const main = tab('main', 'Plan', [p('a', 'Same')])

    it('shows what changed in a tab other than the first', () => {
      const wrapper = mountView(
        tabbed(main, tab('n', 'Notes', [p('b', 'the quick fox')])),
        tabbed(main, tab('n', 'Notes', [p('b', 'the slow fox')])),
      )
      expect(wrapper.text()).not.toContain('No changes to the content.')
      const sections = wrapper.findAll('.version-tab')
      expect(sections.map((section) => section.get('h2').text())).toEqual(['Plan', 'Notes'])
      expect(sections[1].get('ins').text()).toBe('slow')
    })

    it('shows added, removed and renamed tabs', () => {
      const wrapper = mountView(
        tabbed(main, tab('n', 'Notes', [p('b', 'Gone')]), tab('r', 'Draft', [])),
        tabbed(main, tab('r', 'Final', []), tab('x', 'Extra', [])),
      )
      const headings = wrapper.findAll('.version-tab h2').map((heading) => heading.text())
      expect(headings).toHaveLength(4)
      expect(headings[1]).toContain('Final')
      expect(headings[1]).toContain('Renamed from Draft')
      expect(headings[2]).toMatch(/Extra.*Added/)
      expect(headings[3]).toMatch(/Notes.*Removed/)
      expect(wrapper.text()).toContain('Gone')
      expect(wrapper.text()).not.toContain('No changes to the content.')
    })

    it('matches a version from before tabs with the first tab', () => {
      const wrapper = mountView(state([p('a', 'Same')]), tabbed({ ...main, title: 'Tab 1' }))
      expect(wrapper.text()).toContain('No changes to the content.')
      expect(wrapper.find('.version-tab h2').exists()).toBe(false)
    })
  })
})
