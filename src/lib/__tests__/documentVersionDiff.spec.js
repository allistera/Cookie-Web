import { describe, expect, it } from 'vitest'

import { TEXT_BLOCK_TYPES, blockText, diffDocuments, wordDiff } from '../documentVersionDiff'

const p = (id, text) => ({ id, type: 'paragraph', data: { text } })
const doc = (blocks, extra = {}) => ({ title: 'Plan', emoji: '', color: null, blocks, ...extra })
const words = (count, prefix) => Array.from({ length: count }, (_, i) => `${prefix}${i}`).join(' ')

describe('wordDiff', () => {
  it('diffs words, keeping the spaces with the unchanged text', () => {
    expect(wordDiff('the quick fox', 'the slow fox')).toEqual([
      { op: 'same', text: 'the ' },
      { op: 'del', text: 'quick' },
      { op: 'add', text: 'slow' },
      { op: 'same', text: ' fox' },
    ])
  })

  it('handles empty sides', () => {
    expect(wordDiff('', 'new')).toEqual([{ op: 'add', text: 'new' }])
    expect(wordDiff('old', '')).toEqual([{ op: 'del', text: 'old' }])
    expect(wordDiff('', '')).toEqual([])
    expect(wordDiff('same text', 'same text')).toEqual([{ op: 'same', text: 'same text' }])
  })

  it('merges adjacent parts of the same kind', () => {
    expect(wordDiff('a b c', 'a x y c')).toEqual([
      { op: 'same', text: 'a ' },
      { op: 'del', text: 'b' },
      { op: 'add', text: 'x y' },
      { op: 'same', text: ' c' },
    ])
  })

  it('falls back to whole-text replace past the cell cap, without an LCS table', () => {
    const a = words(5000, 'a')
    const b = words(5000, 'b')
    const started = performance.now()
    const parts = wordDiff(a, b)
    expect(performance.now() - started).toBeLessThan(2000)
    expect(parts).toEqual([
      { op: 'del', text: a },
      { op: 'add', text: b },
    ])
  })

  it('still diffs one changed word in a 5,000-word paragraph', () => {
    const a = `${words(2500, 'w')} quick ${words(2500, 'v')}`
    const b = `${words(2500, 'w')} slow ${words(2500, 'v')}`
    const started = performance.now()
    const parts = wordDiff(a, b)
    expect(performance.now() - started).toBeLessThan(2000)
    expect(parts.filter((part) => part.op !== 'same')).toEqual([
      { op: 'del', text: 'quick' },
      { op: 'add', text: 'slow' },
    ])
  })
})

describe('blockText', () => {
  it('strips inline HTML for the text it diffs', () => {
    expect(blockText({ type: 'paragraph', data: { text: 'a <b>bold</b> word' } })).toBe(
      'a bold word',
    )
    expect(blockText({ type: 'header', data: { text: 'Title &amp; more', level: 2 } })).toBe(
      'Title & more',
    )
  })

  it('flattens nested and checklist list items', () => {
    const nested = {
      type: 'list',
      data: {
        style: 'unordered',
        items: [
          { content: 'One', meta: {}, items: [{ content: '<i>Inner</i>', meta: {}, items: [] }] },
          { content: 'Two', meta: {}, items: [] },
        ],
      },
    }
    expect(blockText(nested)).toBe('One\nInner\nTwo')
    const checklist = {
      type: 'list',
      data: {
        style: 'checklist',
        items: [
          { content: 'Done', meta: { checked: true }, items: [] },
          { content: 'Todo', meta: { checked: false }, items: [] },
        ],
      },
    }
    expect(blockText(checklist)).toBe('☑ Done\n☐ Todo')
    // Legacy lists hold plain strings.
    expect(blockText({ type: 'list', data: { style: 'ordered', items: ['a', 'b'] } })).toBe('a\nb')
  })

  it('reads code as written', () => {
    expect(blockText({ type: 'code', data: { code: 'if (a < b) {}' } })).toBe('if (a < b) {}')
  })

  it('treats paragraph, header, list and code as the text blocks', () => {
    expect(TEXT_BLOCK_TYPES).toEqual(['paragraph', 'header', 'list', 'code'])
  })
})

describe('diffDocuments', () => {
  it('marks added, removed, changed and unchanged blocks by id', () => {
    const diff = diffDocuments(
      doc([p('a', 'one'), p('b', 'two'), p('c', 'the quick fox')]),
      doc([p('a', 'one'), p('c', 'the slow fox'), p('d', 'four')]),
    )
    expect(diff.blocks.map((row) => row.kind)).toEqual(['unchanged', 'removed', 'changed', 'added'])
    expect(diff.blocks[1].before.id).toBe('b')
    expect(diff.blocks[2].words).toEqual(wordDiff('the quick fox', 'the slow fox'))
    expect(diff.blocks[3]).toMatchObject({ type: 'paragraph', after: { id: 'd' } })
  })

  it('a changed table, image or drawing is changed with no words', () => {
    const table = (content) => ({ id: 't', type: 'table', data: { content } })
    const [row] = diffDocuments(doc([table([['a']])]), doc([table([['b']])])).blocks
    expect(row).toMatchObject({ kind: 'changed', type: 'table' })
    expect(row.words).toBeUndefined()
    const image = (url) => ({ id: 'i', type: 'image', data: { file: { url } } })
    const [same] = diffDocuments(doc([image('x')]), doc([image('x')])).blocks
    expect(same.kind).toBe('unchanged')
  })

  it('aligns legacy blocks without ids by content', () => {
    const legacy = (text) => ({ type: 'paragraph', data: { text } })
    const diff = diffDocuments(
      doc([legacy('first'), legacy('second')]),
      doc([legacy('first'), legacy('inserted'), legacy('second')]),
    )
    expect(diff.blocks.map((row) => row.kind)).toEqual(['unchanged', 'added', 'unchanged'])
  })

  it('pairs a removed text block followed by an added one of the same type into a change', () => {
    const legacy = (text) => ({ type: 'paragraph', data: { text } })
    const diff = diffDocuments(doc([legacy('the quick fox')]), doc([legacy('the slow fox')]))
    expect(diff.blocks).toHaveLength(1)
    expect(diff.blocks[0]).toMatchObject({ kind: 'changed', type: 'paragraph' })
    expect(diff.blocks[0].words).toEqual(wordDiff('the quick fox', 'the slow fox'))
    // A different type is not a change of the same block.
    const header = { type: 'header', data: { text: 'the slow fox', level: 2 } }
    const apart = diffDocuments(doc([legacy('the quick fox')]), doc([header]))
    expect(apart.blocks.map((row) => row.kind)).toEqual(['removed', 'added'])
  })

  it('reports a title word diff and emoji or colour changes', () => {
    const diff = diffDocuments(
      doc([], { title: 'Kitchen plan', emoji: '📄' }),
      doc([], { title: 'Kitchen budget', emoji: '🍳', color: '#1a73e8' }),
    )
    expect(diff.title).toEqual({
      before: 'Kitchen plan',
      after: 'Kitchen budget',
      words: wordDiff('Kitchen plan', 'Kitchen budget'),
    })
    expect(diff.emojiChanged).toBe(true)
    expect(diff.colorChanged).toBe(true)
    const same = diffDocuments(doc([], { color: null }), doc([], { color: undefined }))
    expect(same.title.words).toBeNull()
    expect(same.emojiChanged).toBe(false)
    expect(same.colorChanged).toBe(false)
  })

  it('shares one word-diff budget across the document, then replaces whole text', () => {
    // 300 edited paragraphs of 500 words with new ids: each pair fits its own
    // cap, but together they would freeze the tab.
    const text = (i, word) =>
      Array.from({ length: 500 }, (_, k) => (k % 10 === 5 ? `${word}${k}` : `w${i}_${k}`)).join(' ')
    const before = Array.from({ length: 300 }, (_, i) => p(`a${i}`, text(i, 'old')))
    const after = Array.from({ length: 300 }, (_, i) => p(`b${i}`, text(i, 'new')))
    const started = performance.now()
    const diff = diffDocuments(doc(before), doc(after))
    expect(performance.now() - started).toBeLessThan(5000)
    expect(diff.blocks).toHaveLength(300)
    expect(diff.blocks.every((row) => row.kind === 'changed')).toBe(true)
    // The first pairs get a word diff; once the budget is spent the rest are
    // a whole-text replacement.
    expect(diff.blocks[0].words.length).toBeGreaterThan(2)
    expect(diff.blocks.at(-1).words).toEqual([
      { op: 'del', text: text(299, 'old') },
      { op: 'add', text: text(299, 'new') },
    ])
  })

  it('aligns thousands of blocks by position past the cell cap', () => {
    const before = Array.from({ length: 3000 }, (_, i) => p(`a${i}`, `old ${i}`))
    const after = Array.from({ length: 3000 }, (_, i) => p(`b${i}`, `new ${i}`))
    const started = performance.now()
    const diff = diffDocuments(doc(before), doc(after))
    expect(performance.now() - started).toBeLessThan(5000)
    expect(diff.blocks).toHaveLength(3000)
    expect(diff.blocks.every((row) => row.kind === 'changed')).toBe(true)
  })
})
