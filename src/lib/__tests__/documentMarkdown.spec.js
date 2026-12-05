import { describe, expect, it } from 'vitest'

import { markdownToDocumentBlocks } from '../documentMarkdown'

describe('markdownToDocumentBlocks', () => {
  it('creates checklist, code, and table blocks in source order', () => {
    const source =
      '- [x] Done\n- [ ] Later\n\n~~~js\n  log(1)\n~~~\n\n| A | B |\n|---|---|\n| <i> | 2 |'
    const [list, code, table] = markdownToDocumentBlocks(source)
    expect(list.data.style).toBe('checklist')
    expect(list.data.items.map((item) => item.meta.checked)).toEqual([true, false])
    expect(code).toEqual({ type: 'code', data: { language: 'javascript', code: '  log(1)' } })
    expect(table.data.content).toEqual([
      ['A', 'B'],
      ['&lt;i&gt;', '2'],
    ])
  })

  it('keeps pasted HTML literal and sanitizes link destinations', () => {
    const [paragraph] = markdownToDocumentBlocks(
      'Hi <img src=x> [open](javascript:alert) [site](https://example.com)',
    )
    expect(paragraph.data.text).toContain('&lt;img src=x&gt;')
    expect(paragraph.data.text).not.toContain('javascript:')
    expect(paragraph.data.text).toContain('href="https://example.com"')
  })
})
