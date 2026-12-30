import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import DocumentTabsOutline from '../DocumentTabsOutline.vue'

const TABS = [
  { id: 't1', parentId: null, title: 'Overview', blocks: [] },
  { id: 't2', parentId: 't1', title: 'Architecture', blocks: [] },
  { id: 't3', parentId: null, title: 'Notes', blocks: [] },
]

describe('DocumentTabsOutline', () => {
  it('renders tabs and subtabs and nests headings under the active tab only when there are at least two', async () => {
    const wrapper = mount(DocumentTabsOutline, {
      props: {
        tabs: TABS,
        activeTabId: 't1',
        headings: [{ id: 'h1', level: 2, text: 'Only heading' }],
      },
    })

    // Fewer than 2 headings -> no outline shown
    expect(wrapper.find('.doc-tabs-headings').exists()).toBe(false)
    expect(wrapper.findAll('.doc-tab-item')).toHaveLength(3)

    // 2+ headings -> nested inside the active tab item only
    await wrapper.setProps({
      headings: [
        { id: 'h1', level: 2, text: 'Goals' },
        { id: 'h2', level: 3, text: 'Non-goals' },
      ],
    })
    const items = wrapper.findAll('.doc-tab-item')
    expect(items[0].find('.doc-tabs-headings').exists()).toBe(true)
    expect(items[1].find('.doc-tabs-headings').exists()).toBe(false)
    expect(items[2].find('.doc-tabs-headings').exists()).toBe(false)
    expect(items[0].findAll('.doc-tabs-heading-btn').map((btn) => btn.text())).toEqual([
      'Goals',
      'Non-goals',
    ])

    await items[0].findAll('.doc-tabs-heading-btn')[1].trigger('click')
    expect(wrapper.emitted('jump-heading')[0][0]).toMatchObject({ id: 'h2', text: 'Non-goals' })
  })

  it('switches tabs, collapses subtabs, and emits add/subtab/rename/delete actions', async () => {
    const wrapper = mount(DocumentTabsOutline, {
      props: { tabs: TABS, activeTabId: 't3', headings: [] },
    })

    // Collapse Overview's subtab (Architecture)
    await wrapper.get('button[aria-label="Collapse subtabs of Overview"]').trigger('click')
    expect(wrapper.findAll('.doc-tab-item')).toHaveLength(2)
    await wrapper.get('button[aria-label="Expand subtabs of Overview"]').trigger('click')
    expect(wrapper.findAll('.doc-tab-item')).toHaveLength(3)

    // Switch tab
    await wrapper.findAll('.doc-tab-button')[1].trigger('click')
    expect(wrapper.emitted('select-tab')).toEqual([['t2']])

    // Add top-level tab
    await wrapper.get('button[aria-label="Add tab"]').trigger('click')
    expect(wrapper.emitted('add-tab')).toHaveLength(1)

    // Open menu on Overview -> Add subtab
    await wrapper.get('button[aria-label="Options for Overview"]').trigger('click')
    await wrapper.findAll('.doc-tab-menu button')[0].trigger('click')
    expect(wrapper.emitted('add-subtab')).toEqual([['t1']])

    // Open menu on Notes -> Rename
    await wrapper.get('button[aria-label="Options for Notes"]').trigger('click')
    await wrapper.findAll('.doc-tab-menu button')[1].trigger('click')
    const input = wrapper.get('input[aria-label="Rename Notes"]')
    await input.setValue('Meeting Notes')
    await input.trigger('keydown.enter')
    expect(wrapper.emitted('rename-tab')).toEqual([[{ id: 't3', title: 'Meeting Notes' }]])

    // Open menu on Notes -> Delete
    await wrapper.get('button[aria-label="Options for Notes"]').trigger('click')
    await wrapper.findAll('.doc-tab-menu button')[2].trigger('click')
    expect(wrapper.emitted('delete-tab')).toEqual([['t3']])
  })

  it('does not offer Delete when only one tab remains', async () => {
    const wrapper = mount(DocumentTabsOutline, {
      props: {
        tabs: [{ id: 'main', parentId: null, title: 'Tab 1', blocks: [] }],
        activeTabId: 'main',
        headings: [],
      },
    })
    await wrapper.get('button[aria-label="Options for Tab 1"]').trigger('click')
    const menuItems = wrapper.findAll('.doc-tab-menu button').map((btn) => btn.text())
    expect(menuItems).toEqual(['Add subtab', 'Rename'])
  })
})
