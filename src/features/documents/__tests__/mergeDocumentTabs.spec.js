import { describe, expect, it } from 'vitest'

import { mergeDocumentTabs } from '../documentSaves'

const text = (id, value) => ({ id, type: 'paragraph', data: { text: value } })
const tab = (id, value, extra = {}) => ({
  id,
  parentId: null,
  title: id,
  blocks: [text(`${id}-1`, value)],
  ...extra,
})

describe('mergeDocumentTabs', () => {
  const base = [tab('a', 'A'), tab('b', 'B')]

  it('keeps an edit made elsewhere to a tab that was not touched here', () => {
    const local = [tab('a', 'A local'), tab('b', 'B')]
    const remote = [tab('a', 'A'), tab('b', 'B remote')]
    expect(mergeDocumentTabs(base, local, remote)).toEqual([
      tab('a', 'A local'),
      tab('b', 'B remote'),
    ])
  })

  it('merges two edits to one tab block by block', () => {
    const start = [tab('a', '', { blocks: [text('1', 'One'), text('2', 'Two')] })]
    const local = [tab('a', '', { blocks: [text('1', 'One local'), text('2', 'Two')] })]
    const remote = [tab('a', '', { blocks: [text('1', 'One'), text('2', 'Two remote')] })]
    expect(mergeDocumentTabs(start, local, remote)[0].blocks).toEqual([
      text('1', 'One local'),
      text('2', 'Two remote'),
    ])
  })

  it('takes an untouched tab from elsewhere even when its blocks have no ids', () => {
    const plain = (value) => [{ type: 'paragraph', data: { text: value } }]
    const start = [tab('a', 'A'), tab('b', '', { blocks: plain('B') })]
    const local = [tab('a', 'A local'), tab('b', '', { blocks: plain('B') })]
    const remote = [tab('a', 'A'), tab('b', '', { blocks: plain('B remote') })]
    expect(mergeDocumentTabs(start, local, remote)[1].blocks).toEqual(plain('B remote'))
  })

  it('merges titles and moves separately from blocks', () => {
    const local = [tab('a', 'A'), tab('b', 'B', { title: 'Renamed here' })]
    const remote = [tab('a', 'A'), tab('b', 'B remote', { parentId: 'a' })]
    expect(mergeDocumentTabs(base, local, remote)[1]).toEqual(
      tab('b', 'B remote', { title: 'Renamed here', parentId: 'a' }),
    )
  })

  it('keeps a reorder that happened only on the other device', () => {
    const start = [tab('a', 'A'), tab('b', 'B'), tab('c', 'C')]
    const local = [tab('a', 'A local'), tab('b', 'B'), tab('c', 'C')]
    const remote = [tab('c', 'C'), tab('a', 'A'), tab('b', 'B')]
    expect(mergeDocumentTabs(start, local, remote)).toEqual([
      tab('c', 'C'),
      tab('a', 'A local'),
      tab('b', 'B'),
    ])
  })

  it('keeps the local order when this device reordered the tabs', () => {
    const start = [tab('a', 'A'), tab('b', 'B'), tab('c', 'C')]
    const local = [tab('c', 'C'), tab('a', 'A'), tab('b', 'B')]
    const remote = [tab('a', 'A'), tab('b', 'B remote'), tab('c', 'C')]
    expect(mergeDocumentTabs(start, local, remote).map(({ id }) => id)).toEqual(['c', 'a', 'b'])
  })

  it('keeps every tab in local order when both sides reordered', () => {
    const start = [tab('a', 'A'), tab('b', 'B'), tab('c', 'C')]
    const local = [tab('b', 'B'), tab('a', 'A'), tab('c', 'C')]
    const remote = [tab('c', 'C'), tab('b', 'B'), tab('a', 'A')]
    expect(mergeDocumentTabs(start, local, remote).map(({ id }) => id)).toEqual(['b', 'a', 'c'])
  })

  it('keeps tabs added on either side, each after the tab it followed', () => {
    const local = [tab('a', 'A'), tab('b', 'B'), tab('mine', 'New here')]
    const remote = [tab('a', 'A'), tab('theirs', 'New there'), tab('b', 'B')]
    expect(mergeDocumentTabs(base, local, remote).map(({ id }) => id)).toEqual([
      'a',
      'theirs',
      'b',
      'mine',
    ])
  })

  it('applies a deletion unless the other side edited the tab', () => {
    const ids = (tabs) => tabs.map(({ id }) => id)
    expect(ids(mergeDocumentTabs(base, [base[0]], base))).toEqual(['a'])
    expect(ids(mergeDocumentTabs(base, base, [base[0]]))).toEqual(['a'])
    expect(ids(mergeDocumentTabs(base, [base[0]], [base[0], tab('b', 'B remote')]))).toEqual([
      'a',
      'b',
    ])
    expect(ids(mergeDocumentTabs(base, [base[0], tab('b', 'B local')], [base[0]]))).toEqual([
      'a',
      'b',
    ])
  })

  it('moves a tab to the root when its parent was deleted elsewhere', () => {
    const start = [tab('a', 'A'), tab('p', 'P'), tab('c', 'C', { parentId: 'p' })]
    const local = [start[0], start[1], tab('c', 'C local', { parentId: 'p' })]
    expect(mergeDocumentTabs(start, local, [start[0]])).toEqual([
      tab('a', 'A'),
      tab('c', 'C local'),
    ])
  })

  it('keeps the local tabs, and any only the server has, without a common version', () => {
    const local = [tab('a', 'A local')]
    const remote = [tab('a', 'A'), tab('b', 'B')]
    expect(mergeDocumentTabs(undefined, local, remote)).toEqual([
      tab('a', 'A local'),
      tab('b', 'B'),
    ])
  })
})
