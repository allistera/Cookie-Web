import { describe, expect, it } from 'vitest'
import { mailDate, mailPoints } from '../mailView'

describe('Mail reading pane', () => {
  it('prefers the thread summary and keeps dates, punctuation and amounts together', () => {
    expect(mailPoints('• £43.25 is due. • Pay by 20 July.', 'Old preview', 'Body')).toEqual([
      '£43.25 is due.',
      'Pay by 20 July.',
    ])
    expect(mailPoints(null, 'Meet at noon. Bring lunch.', 'Body')).toEqual([
      'Meet at noon.',
      'Bring lunch.',
    ])
  })

  it('uses plain text when there is no summary, keeping the rest in the full message', () => {
    expect(mailPoints('', '  ', 'First\nSecond\nThird\nFourth\nFifth')).toEqual([
      'First',
      'Second',
      'Third',
      'Fourth',
    ])
    expect(mailPoints(null, '', null)).toEqual([])
    expect(mailPoints(null, '', 'a'.repeat(2000))[0]).toBe('a'.repeat(700) + '…')
  })

  it('uses local dates and includes the year for older messages', () => {
    const now = new Date(2026, 1, 10, 12)
    expect(mailDate(new Date(2026, 1, 9, 23).toISOString(), now)).toBe('9 February')
    expect(mailDate('2025-12-31T12:00:00', now)).toBe('31 December 2025')
    expect(mailDate(null, now)).toBe('')
  })
})
