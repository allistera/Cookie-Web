import { describe, expect, it } from 'vitest'
import {
  addDocumentTab,
  buildTabTree,
  DEFAULT_TAB_ID,
  flattenTabTree,
  outlineHeadingsForTab,
  primaryTabBlocks,
  removeDocumentTab,
  renameDocumentTab,
  resolveDocumentTabs,
  tabAncestorIds,
  tabsForAiRead,
  updateDocumentTabBlocks,
} from '../documentTabs'

describe('documentTabs', () => {
  it('wraps legacy single-tab documents in an implicit Tab 1 backed by doc.blocks', () => {
    const blocks = [{ type: 'paragraph', data: { text: 'Hello' } }]
    expect(resolveDocumentTabs({ blocks, tabs: [] })).toEqual([
      { id: DEFAULT_TAB_ID, parentId: null, title: 'Tab 1', blocks },
    ])
  })

  it('builds and flattens nested tabs and subtabs while respecting collapsed branches', () => {
    const tabs = [
      { id: 't1', parentId: null, title: 'Overview', blocks: [] },
      { id: 't2', parentId: 't1', title: 'Specs', blocks: [] },
      { id: 't3', parentId: 't2', title: 'API', blocks: [] },
      { id: 't4', parentId: null, title: 'Notes', blocks: [] },
    ]
    const tree = buildTabTree(tabs)
    expect(tree).toHaveLength(2)
    expect(tree[0].children[0].children[0].id).toBe('t3')
    expect(flattenTabTree(tree).map((row) => [row.id, row.depth])).toEqual([
      ['t1', 0],
      ['t2', 1],
      ['t3', 2],
      ['t4', 0],
    ])
    expect(flattenTabTree(tree, new Set(['t1'])).map((row) => row.id)).toEqual(['t1', 't4'])
    expect(tabAncestorIds(tabs, 't3')).toEqual(['t2', 't1'])
  })

  it('adds, renames, updates blocks, and deletes tabs with descendant cleanup', () => {
    let tabs = resolveDocumentTabs({ blocks: [{ type: 'paragraph', data: { text: 'Root' } }] })
    tabs = addDocumentTab(tabs, { id: 'sub-1', parentId: DEFAULT_TAB_ID })
    expect(tabs[1]).toMatchObject({ id: 'sub-1', parentId: DEFAULT_TAB_ID, title: 'Subtab 1' })

    tabs = addDocumentTab(tabs, { id: 'tab-2' })
    expect(tabs[2]).toMatchObject({ id: 'tab-2', parentId: null, title: 'Tab 3' })

    tabs = renameDocumentTab(tabs, 'tab-2', 'Decisions')
    expect(tabs[2].title).toBe('Decisions')

    const updatedBlocks = [{ type: 'paragraph', data: { text: 'Updated root' } }]
    tabs = updateDocumentTabBlocks(tabs, DEFAULT_TAB_ID, updatedBlocks)
    expect(primaryTabBlocks(tabs)).toEqual(updatedBlocks)

    // Deleting the parent removes its subtab too.
    tabs = removeDocumentTab(tabs, DEFAULT_TAB_ID)
    expect(tabs.map((tab) => tab.id)).toEqual(['tab-2'])

    // Refuses to delete the last remaining tab.
    expect(removeDocumentTab(tabs, 'tab-2').map((tab) => tab.id)).toEqual(['tab-2'])
  })

  it('shows headings only when the active tab has at least two headings', () => {
    expect(outlineHeadingsForTab([])).toEqual([])
    expect(outlineHeadingsForTab([{ id: 'h1', level: 2, text: 'Only one' }])).toEqual([])

    const outline = outlineHeadingsForTab([
      { id: 'a', level: 2, text: 'Context' },
      { id: 'b', level: 3, text: 'Details' },
      { id: 'c', level: 2, text: 'Context' },
    ])
    expect(outline.map(({ text, depth, occurrence }) => ({ text, depth, occurrence }))).toEqual([
      { text: 'Context', depth: 0, occurrence: 0 },
      { text: 'Details', depth: 1, occurrence: 0 },
      { text: 'Context', depth: 0, occurrence: 1 },
    ])
  })

  it('keeps later-tab blocks when assembling an AI read of the open tab', () => {
    const open = [{ type: 'paragraph', data: { text: 'Live overview' } }]
    const later = [{ type: 'paragraph', data: { text: 'Later notes' } }]
    const doc = {
      blocks: [{ type: 'paragraph', data: { text: 'Saved overview' } }],
      tabs: [
        {
          id: 'tab-1',
          parentId: null,
          title: 'Overview',
          blocks: [{ type: 'paragraph', data: { text: 'Saved overview' } }],
        },
        { id: 'tab-2', parentId: null, title: 'Details', blocks: later },
      ],
    }
    expect(tabsForAiRead(doc, 'tab-1', open)).toEqual([
      { id: 'tab-1', parentId: null, title: 'Overview', blocks: open },
      { id: 'tab-2', parentId: null, title: 'Details', blocks: later },
    ])
  })
})
