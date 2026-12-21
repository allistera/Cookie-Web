// Turns a table pasted from a spreadsheet, a web page, a word processor or
// Markdown into a table block instead of letting Editor.js flatten it into
// one paragraph per cell.

import { contentGridToWorkbookData } from './univerTableData'

// Past this many cells the plain grid (one contenteditable per cell) gets
// sluggish, so the paste opens as a spreadsheet straight away.
const BASIC_TABLE_CELL_LIMIT = 500

// Table blocks store each cell as HTML-escaped text (see basicTableEditor.js).
function cell(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

// Squares the grid off, drops blank trailing rows, and rejects anything that
// isn't really a table: a lone cell is ordinary text.
function finish(rows) {
  while (rows.length && rows.at(-1).every((value) => !value)) rows.pop()
  const width = Math.max(0, ...rows.map((row) => row.length))
  if (rows.length * width < 2) return null
  return rows.map((row) => Array.from({ length: width }, (_, column) => row[column] ?? ''))
}

function cellText(element) {
  const copy = element.cloneNode(true)
  for (const br of copy.querySelectorAll('br')) br.replaceWith(' ')
  return cell(copy.textContent)
}

// Lays a <table> out on a grid, honouring colspan and rowspan: the spanning
// cell's text goes in its top-left slot and the rest of the span stays blank.
function gridFromTable(table) {
  const grid = []
  ;[...table.rows].forEach((tr, rowIndex) => {
    grid[rowIndex] ??= []
    let column = 0
    for (const td of tr.cells) {
      while (grid[rowIndex][column] !== undefined) column++
      const colSpan = Math.min(Math.max(td.colSpan || 1, 1), 100)
      const rowSpan = Math.min(Math.max(td.rowSpan || 1, 1), 1000)
      for (let r = 0; r < rowSpan; r++) {
        grid[rowIndex + r] ??= []
        for (let c = 0; c < colSpan; c++) grid[rowIndex + r][column + c] = ''
      }
      grid[rowIndex][column] = cellText(td)
      column += colSpan
    }
  })
  // A rowspan may reach past the last <tr>; those rows hold nothing.
  return finish(grid.slice(0, table.rows.length).map((row) => Array.from(row, (v) => v ?? '')))
}

function hasTextOutside(root, keep) {
  const walker = root.ownerDocument.createTreeWalker(root, 4)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (keep.contains(node) || !node.textContent.trim()) continue
    // Google Sheets ships a <style> sheet alongside its table.
    if (node.parentElement?.closest('style, script, title')) continue
    return true
  }
  return false
}

// Exactly one table and nothing else worth keeping: Excel, Google Sheets,
// Numbers, Word, or a table selected on a web page. Prose with a table in it
// is left to Editor.js.
function fromHtml(html) {
  const body = new DOMParser().parseFromString(html, 'text/html').body
  const tables = [...body.querySelectorAll('table')].filter(
    (table) => !table.parentElement?.closest('table'),
  )
  if (tables.length !== 1 || hasTextOutside(body, tables[0])) return null
  return gridFromTable(tables[0])
}

const MARKDOWN_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/

function markdownRow(line) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
    .map((value) => cell(value.replace(/\\\|/g, '|')))
}

// A Markdown pipe table: a header row, a |---|---| rule, then the rows.
function fromMarkdown(lines) {
  if (lines.length < 2 || !lines.every((line) => line.includes('|'))) return null
  if (!MARKDOWN_SEPARATOR.test(lines[1])) return null
  return finish([lines[0], ...lines.slice(2)].map(markdownRow))
}

// Tab-separated rows, as spreadsheets and terminals put on the clipboard.
// Every line must have the same number of tabs, and not every line may start
// with one — that is tab-indented text, not a table.
function fromTabs(lines) {
  if (lines.length < 2) return null
  const tabs = lines[0].split('\t').length - 1
  if (!tabs || lines.some((line) => line.split('\t').length - 1 !== tabs)) return null
  if (lines.every((line) => line.startsWith('\t'))) return null
  return finish(lines.map((line) => line.split('\t').map(cell)))
}

/**
 * Recognises a pasted table and returns its cells as rows of HTML-escaped
 * text, or null when the clipboard holds anything else.
 *
 * @param {DataTransfer | null | undefined} clipboard
 * @returns {string[][] | null}
 */
export function readTablePaste(clipboard) {
  if (!clipboard) return null
  const html = clipboard.getData('text/html') ?? ''
  const fromTable = html ? fromHtml(html) : null
  if (fromTable) return fromTable

  const lines = (clipboard.getData('text/plain') ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/^\n+|\n+$/g, '')
    .split('\n')
  return fromMarkdown(lines) ?? fromTabs(lines)
}

/**
 * Table block data for a pasted grid: a plain table, or a spreadsheet when
 * it is too large for one.
 * @internal
 */
export function tableBlockData(content) {
  const cells = content.length * (content[0]?.length ?? 0)
  return cells > BASIC_TABLE_CELL_LIMIT
    ? { workbook: contentGridToWorkbookData(content) }
    : { content }
}

/**
 * Intercepts pastes into an ordinary text block before Editor.js sees them
 * and inserts a recognised table as a table block: replacing the block when
 * it is empty, otherwise right after it.
 *
 * @param {{ editor: any, holder: HTMLElement }} options
 * @returns {() => void} detach
 */
export function attachTablePaste({ editor, holder }) {
  function onPaste(event) {
    // Pasted code (codePaste.js) is claimed first.
    if (event.defaultPrevented) return
    const target = event.target instanceof Element ? event.target : event.target?.parentElement
    // Code blocks, tables and boards handle their own pastes.
    if (!target?.closest('.ce-paragraph')) return
    const content = readTablePaste(event.clipboardData)
    if (!content) return
    event.preventDefault()
    event.stopPropagation()

    const index = editor.blocks.getCurrentBlockIndex()
    const current = index >= 0 ? editor.blocks.getBlockByIndex(index) : null
    const replace = Boolean(current?.isEmpty)
    const at = replace ? index : index + 1
    editor.blocks.insert('table', tableBlockData(content), undefined, at, true, replace)
  }
  // Capture phase: runs before Editor.js's own paste handler on its wrapper.
  holder.addEventListener('paste', onPaste, true)
  return () => holder.removeEventListener('paste', onPaste, true)
}
