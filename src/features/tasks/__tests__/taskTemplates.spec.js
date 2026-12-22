import { describe, expect, it } from 'vitest'
import { editableStep, templatePayload, moveStep, sibling, subtreeEnd } from '../taskTemplates'

function outline() {
  return [0, 1, 2, 1, 0, 1, 0].map((depth, i) => ({ depth, content: 'ABCDEFG'[i] }))
}
const titles = (rows) => rows.map((r) => r.content).join('')

describe('task template outlines', () => {
  it('moves an entire branch and only across siblings', () => {
    const rows = outline()
    expect(subtreeEnd(rows, 0)).toBe(4)
    expect(sibling(rows, 4, -1)).toBe(0)
    expect(sibling(rows, 0, -1)).toBe(-1)
    expect(sibling(rows, 6, 1)).toBe(-1)
    moveStep(rows, 0, 1)
    expect(titles(rows)).toBe('EFABCDG')
    moveStep(rows, 2, -1)
    expect(titles(rows)).toBe('ABCDEFG')
    moveStep(rows, 3, -1)
    expect(titles(rows)).toBe('ADBCEFG')
    moveStep(rows, 1, -1)
    moveStep(rows, 2, 1)
    expect(titles(rows)).toBe('ADBCEFG')
  })
  it('keeps task metadata and distinguishes day zero from no date', () => {
    const first = editableStep({
      content: '  Ship ',
      labels: ['work', 'review'],
      durationMinutes: null,
      dayOffset: 0,
      priority: 1,
    })
    const second = editableStep({ content: 'Deliver', depth: 1 })
    expect(first.key).not.toBe(second.key)
    expect(templatePayload(' Send ', [first, second])).toEqual({
      name: 'Send',
      steps: [
        {
          content: 'Ship',
          priority: 1,
          depth: 0,
          labels: ['work', 'review'],
          description: null,
          durationMinutes: null,
          dayOffset: 0,
        },
        {
          content: 'Deliver',
          priority: 4,
          depth: 1,
          labels: [],
          description: null,
          durationMinutes: 30,
          dayOffset: null,
        },
      ],
    })
  })
})
