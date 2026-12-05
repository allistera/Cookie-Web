import { describe, expect, it, vi } from 'vitest'

import { attachTablePaste, readTablePaste, tableBlockData } from '../tablePaste.js'

function clipboard(data) {
  return { getData: (type) => data[type] ?? '' }
}

describe('readTablePaste', () => {
  it('reads a spreadsheet copy from its HTML table, ignoring the style sheet', () => {
    const grid = readTablePaste(
      clipboard({
        'text/plain': 'Name\tQty\nTea & <milk>\t2',
        'text/html':
          '<google-sheets-html-origin><style>td {border: 1px solid}</style><table><tbody>' +
          '<tr><td>Name</td><td>Qty</td></tr>' +
          '<tr><td>Tea &amp; &lt;milk&gt;<br>fresh</td><td> 2 </td></tr>' +
          '</tbody></table></google-sheets-html-origin>',
      }),
    )
    expect(grid).toEqual([
      ['Name', 'Qty'],
      ['Tea &amp; &lt;milk&gt; fresh', '2'],
    ])
  })

  it('lays out colspan and rowspan and pads ragged rows', () => {
    const grid = readTablePaste(
      clipboard({
        'text/html':
          '<table><tr><th colspan="2">Wide</th><th>C</th></tr>' +
          '<tr><td rowspan="2">Tall</td><td>b</td></tr>' +
          '<tr><td>e</td><td>f</td></tr></table>',
      }),
    )
    expect(grid).toEqual([
      ['Wide', '', 'C'],
      ['Tall', 'b', ''],
      ['', 'e', 'f'],
    ])
  })

  it('leaves prose with a table, several tables and a lone cell to Editor.js', () => {
    const table = '<table><tr><td>a</td><td>b</td></tr></table>'
    expect(readTablePaste(clipboard({ 'text/html': `<p>Intro</p>${table}` }))).toBeNull()
    expect(readTablePaste(clipboard({ 'text/html': table + table }))).toBeNull()
    expect(
      readTablePaste(clipboard({ 'text/html': '<table><tr><td>only</td></tr></table>' })),
    ).toBeNull()
  })

  it('reads a Markdown pipe table, dropping the rule and keeping escaped pipes', () => {
    const grid = readTablePaste(
      clipboard({
        'text/plain': '| Name | Note |\n|:-----|-----:|\n| a \\| b | x |\n| c | |\n',
      }),
    )
    expect(grid).toEqual([
      ['Name', 'Note'],
      ['a | b', 'x'],
      ['c', ''],
    ])
  })

  it('reads tab-separated rows but not tab-indented or ragged text', () => {
    expect(readTablePaste(clipboard({ 'text/plain': 'a\tb\r\nc\td\r\n' }))).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ])
    expect(readTablePaste(clipboard({ 'text/plain': '\tif (x)\n\treturn' }))).toBeNull()
    expect(readTablePaste(clipboard({ 'text/plain': 'a\tb\nplain line' }))).toBeNull()
    expect(readTablePaste(clipboard({ 'text/plain': 'one | two\nthree' }))).toBeNull()
    expect(readTablePaste(clipboard({ 'text/plain': 'just text' }))).toBeNull()
    expect(readTablePaste(null)).toBeNull()
  })
})

describe('tableBlockData', () => {
  it('keeps small pastes as a plain table and opens large ones as a spreadsheet', () => {
    expect(tableBlockData([['a', 'b']])).toEqual({ content: [['a', 'b']] })
    const big = Array.from({ length: 300 }, (_, row) => [`r${row}`, 'x'])
    const data = tableBlockData(big)
    expect(data.content).toBeUndefined()
    expect(data.workbook.sheets.sheet1.cellData[299][0]).toEqual({ v: 'r299' })
  })
})

describe('attachTablePaste', () => {
  function setup(blockIsEmpty) {
    const holder = document.createElement('div')
    holder.innerHTML = '<div class="ce-paragraph">text</div><div class="code-block">x</div>'
    document.body.append(holder)
    const editor = {
      blocks: {
        getCurrentBlockIndex: () => 2,
        getBlockByIndex: () => ({ isEmpty: blockIsEmpty }),
        insert: vi.fn(),
      },
    }
    const detach = attachTablePaste({ editor, holder })
    const paste = (selector, data, prevented = false) => {
      const event = new Event('paste', { bubbles: true, cancelable: true })
      event.clipboardData = clipboard(data)
      if (prevented) event.preventDefault()
      holder.querySelector(selector).dispatchEvent(event)
      return event
    }
    return { editor, detach, paste, holder }
  }
  const TSV = { 'text/plain': 'a\tb\nc\td' }
  const CONTENT = {
    content: [
      ['a', 'b'],
      ['c', 'd'],
    ],
  }

  it('inserts a table block after a paragraph that has text', () => {
    const { editor, paste, holder } = setup(false)
    const event = paste('.ce-paragraph', TSV)
    expect(event.defaultPrevented).toBe(true)
    expect(editor.blocks.insert).toHaveBeenCalledWith('table', CONTENT, undefined, 3, true, false)
    holder.remove()
  })

  it('replaces an empty paragraph', () => {
    const { editor, paste, holder } = setup(true)
    paste('.ce-paragraph', TSV)
    expect(editor.blocks.insert).toHaveBeenCalledWith('table', CONTENT, undefined, 2, true, true)
    holder.remove()
  })

  it('ignores other blocks, ordinary text, claimed pastes, and detaches', () => {
    const { editor, paste, detach, holder } = setup(false)
    paste('.code-block', TSV)
    expect(paste('.ce-paragraph', { 'text/plain': 'hello' }).defaultPrevented).toBe(false)
    paste('.ce-paragraph', TSV, true)
    detach()
    paste('.ce-paragraph', TSV)
    expect(editor.blocks.insert).not.toHaveBeenCalled()
    holder.remove()
  })
})
