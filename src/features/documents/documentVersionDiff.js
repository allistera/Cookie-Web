import { deepEqual } from '../../lib/deepEqual'
import { buildTabTree, flattenTabTree, resolveDocumentTabs } from './documentTabs'

// Version history's diff: blocks aligned by Editor.js id, and a word diff
// inside text blocks. Own LCS, no dependency; loaded only with the
// read-only version view. Both LCS tables have a cell cap so a huge
// document cannot freeze the tab: past it the diff gets coarser, not slower.

export const TEXT_BLOCK_TYPES = ['paragraph', 'header', 'list', 'code']

const WORD_CELL_CAP = 1_000_000
// What one diffDocuments run may spend on word diffs altogether: each pair is
// capped, but a document of many edited paragraphs would add up to seconds.
// Past it, the remaining text blocks show as a whole-text replacement.
const DOCUMENT_WORD_CELLS = 3_000_000
const BLOCK_CELL_CAP = 4_000_000

function htmlText(html) {
  const value = String(html ?? '')
  if (!/[<&]/.test(value)) return value
  return new DOMParser().parseFromString(value, 'text/html').body.textContent ?? ''
}

function listLines(items, style, lines) {
  for (const item of items ?? []) {
    // Legacy lists hold plain strings; nested lists hold { content, meta, items }.
    const text = htmlText(item?.content ?? item)
    lines.push(style === 'checklist' ? `${item?.meta?.checked ? '☑' : '☐'} ${text}` : text)
    listLines(item?.items, style, lines)
  }
  return lines
}

// The plain text a text block shows, for the word diff.
export function blockText(block) {
  const data = block?.data ?? {}
  if (block?.type === 'list') return listLines(data.items, data.style, []).join('\n')
  if (block?.type === 'code') return String(data.code ?? '')
  return htmlText(data.text)
}

// The longest common subsequence of a[from..] and b[from..] as a forward
// walk: 'same' pairs, and the unmatched items between them, removals before
// additions. Items are compared with ===. Returns null past `cap` cells, or
// past what is left of `budget.cells`, which it spends.
function lcsOps(a, b, cap, budget) {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1
    endB -= 1
  }
  const n = endA - start
  const m = endB - start
  if (n * m > cap || (budget && n * m > budget.cells)) return null
  if (budget) budget.cells -= n * m
  // table[i * (m + 1) + j]: the LCS length of the suffixes a[start + i..endA]
  // and b[start + j..endB].
  const width = m + 1
  const table = new Uint32Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i -= 1) {
    const ai = a[start + i]
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        ai === b[start + j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
    }
  }
  const ops = []
  for (let k = 0; k < start; k += 1) ops.push(['same', k, k])
  let i = 0
  let j = 0
  while (i < n || j < m) {
    if (i < n && j < m && a[start + i] === b[start + j]) {
      ops.push(['same', start + i, start + j])
      i += 1
      j += 1
    } else if (j >= m || (i < n && table[(i + 1) * width + j] >= table[i * width + j + 1])) {
      ops.push(['del', start + i, -1])
      i += 1
    } else {
      ops.push(['add', -1, start + j])
      j += 1
    }
  }
  for (let k = 0; endA + k < a.length; k += 1) ops.push(['same', endA + k, endB + k])
  return ops
}

function tokens(text) {
  return String(text ?? '')
    .split(/(\s+)/)
    .filter(Boolean)
}

function pushPart(parts, op, text) {
  if (!text) return
  const last = parts.at(-1)
  if (last?.op === op) last.text += text
  else parts.push({ op, text })
}

/**
 * Word-level diff of two strings, spaces kept with the text around them.
 * Used through diffDocuments; exported for its tests.
 * @internal
 */
export function wordDiff(before, after, budget) {
  before = String(before ?? '')
  after = String(after ?? '')
  const a = tokens(before)
  const b = tokens(after)
  const ops = lcsOps(a, b, WORD_CELL_CAP, budget)
  const parts = []
  if (!ops) {
    pushPart(parts, 'del', before)
    pushPart(parts, 'add', after)
    return parts
  }
  for (const [op, i, j] of ops) pushPart(parts, op, op === 'add' ? b[j] : a[i])
  return parts
}

function blockKey(block) {
  return block?.id ?? `${block?.type}:${JSON.stringify(block?.data ?? null)}`
}

function isTextType(type) {
  return TEXT_BLOCK_TYPES.includes(type)
}

function pairRow(before, after, budget) {
  if (deepEqual(before, after)) return { kind: 'unchanged', type: after.type, before, after }
  const row = { kind: 'changed', type: after.type, before, after }
  if (before.type === after.type && isTextType(after.type))
    row.words = wordDiff(blockText(before), blockText(after), budget)
  return row
}

// A run of unmatched blocks: removals, then additions. Same-type text
// blocks at the same place in the run are one block edited, not a removal
// plus an addition (legacy blocks without ids align by content).
function pushUnmatched(rows, removed, added, budget) {
  for (let k = 0; k < Math.max(removed.length, added.length); k += 1) {
    const before = removed[k]
    const after = added[k]
    if (before && after && before.type === after.type && isTextType(after.type)) {
      rows.push(pairRow(before, after, budget))
      continue
    }
    if (before) rows.push({ kind: 'removed', type: before.type, before })
    if (after) rows.push({ kind: 'added', type: after.type, after })
  }
  removed.length = 0
  added.length = 0
}

function diffBlocks(before, after, budget) {
  // Compare small integers, not long keys, in the LCS table.
  const ids = new Map()
  const intern = (block) => {
    const key = blockKey(block)
    if (!ids.has(key)) ids.set(key, ids.size)
    return ids.get(key)
  }
  const a = before.map(intern)
  const b = after.map(intern)
  const rows = []
  const ops = lcsOps(a, b, BLOCK_CELL_CAP)
  if (!ops) {
    // Too many blocks to align: compare them by position.
    for (let k = 0; k < Math.max(before.length, after.length); k += 1) {
      if (before[k] && after[k]) rows.push(pairRow(before[k], after[k], budget))
      else if (before[k]) rows.push({ kind: 'removed', type: before[k].type, before: before[k] })
      else rows.push({ kind: 'added', type: after[k].type, after: after[k] })
    }
    return rows
  }
  const removed = []
  const added = []
  for (const [op, i, j] of ops) {
    if (op === 'del') {
      if (added.length) pushUnmatched(rows, removed, added, budget)
      removed.push(before[i])
    } else if (op === 'add') added.push(after[j])
    else {
      pushUnmatched(rows, removed, added, budget)
      rows.push(pairRow(before[i], after[j], budget))
    }
  }
  pushUnmatched(rows, removed, added, budget)
  return rows
}

// The document's tabs matched by id, in the newer state's order, then the ones
// it no longer has. A state from before tabs is one tab holding its blocks.
function diffTabs(before, after, budget) {
  const older = new Map(tabsInOrder(before).map((tab) => [tab.id, tab]))
  const rows = tabsInOrder(after).map((tab) => {
    const previous = older.get(tab.id)
    older.delete(tab.id)
    return {
      id: tab.id,
      title: tab.title,
      kind: previous ? 'kept' : 'added',
      renamedFrom: previous && previous.title !== tab.title ? previous.title : '',
      blocks: diffBlocks(previous?.blocks ?? [], tab.blocks, budget),
    }
  })
  for (const tab of older.values())
    rows.push({
      id: tab.id,
      title: tab.title,
      kind: 'removed',
      renamedFrom: '',
      blocks: diffBlocks(tab.blocks, [], budget),
    })
  return rows
}

function tabsInOrder(doc) {
  return flattenTabTree(buildTabTree(resolveDocumentTabs(doc)))
}

// What changed from `before` (the older state) to `after` (the newer).
export function diffDocuments(before, after) {
  const budget = { cells: DOCUMENT_WORD_CELLS }
  const titleBefore = String(before?.title ?? '')
  const titleAfter = String(after?.title ?? '')
  const tabs = diffTabs(before, after, budget)
  return {
    title: {
      before: titleBefore,
      after: titleAfter,
      words: titleBefore === titleAfter ? null : wordDiff(titleBefore, titleAfter, budget),
    },
    emojiChanged: (before?.emoji || '') !== (after?.emoji || ''),
    colorChanged: (before?.color || null) !== (after?.color || null),
    tabs,
    // Every tab's rows together.
    blocks: tabs.flatMap((tab) => tab.blocks),
  }
}
