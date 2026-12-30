import { describe, expect, it } from 'vitest'
import { addDays } from '../localDate'

describe('addDays', () => {
  it('shifts valid YYYY-MM-DD strings across month, year, and leap-day boundaries', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31')
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29')
    expect(addDays('2024-02-29', 1)).toBe('2024-03-01')
    expect(addDays('2026-03-29', 1)).toBe('2026-03-30')
  })

  it('returns null for malformed or impossible dates', () => {
    expect(addDays('2026-02-30', 1)).toBeNull()
    expect(addDays('not-a-date', 1)).toBeNull()
    expect(addDays(null, 1)).toBeNull()
    expect(addDays('', 0)).toBeNull()
  })
})
