import { describe, expect, it } from 'vitest'
import {
  DEFAULT_WORKING_HOURS,
  formatDisplayTime,
  formatWorkingHoursSummary,
  isoWeekdayOf,
  isWorkingDay,
  normalizeWorkingHours,
  parseWorkingHours,
  workingHoursMinutes,
} from '../workingHours'

describe('workingHours', () => {
  it('validates, deduplicates, and sorts working hours', () => {
    expect(parseWorkingHours({ days: [5, 1, 3, 1], start: '08:30', end: '16:45' })).toEqual({
      days: [1, 3, 5],
      start: '08:30',
      end: '16:45',
    })
  })

  it('rejects invalid shapes and falls back to Mon–Fri 09:00–17:00', () => {
    for (const invalid of [
      null,
      '09:00-17:00',
      { days: [], start: '09:00', end: '17:00' },
      { days: [0], start: '09:00', end: '17:00' },
      { days: [8], start: '09:00', end: '17:00' },
      { days: [1], start: '17:00', end: '17:00' },
      { days: [1], start: '18:00', end: '09:00' },
      { days: [1], start: '9:00', end: '17:00' },
    ]) {
      expect(parseWorkingHours(invalid)).toBeNull()
      expect(normalizeWorkingHours(invalid)).toEqual(DEFAULT_WORKING_HOURS)
    }
  })

  it('resolves ISO weekdays and working-day checks accurately', () => {
    // 2026-12-18 is Friday (5), 2026-12-19 is Saturday (6), 2026-12-20 is Sunday (7)
    expect(isoWeekdayOf('2026-12-18')).toBe(5)
    expect(isoWeekdayOf('2026-12-19')).toBe(6)
    expect(isoWeekdayOf('2026-12-20')).toBe(7)
    expect(isoWeekdayOf('2026-12-21')).toBe(1)
    expect(isoWeekdayOf('bad')).toBeNull()

    expect(isWorkingDay('2026-12-18')).toBe(true)
    expect(isWorkingDay('2026-12-19')).toBe(false)
    expect(
      isWorkingDay('2026-12-19', { days: [2, 3, 4, 5, 6], start: '09:00', end: '17:00' }),
    ).toBe(true)
  })

  it('formats working days and hours summaries cleanly', () => {
    expect(formatWorkingHoursSummary({ days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00' })).toBe(
      'Mon–Fri, 09:00–17:00',
    )
    expect(formatWorkingHoursSummary({ days: [1, 2, 3, 4], start: '08:00', end: '16:30' })).toBe(
      'Mon–Thu, 08:00–16:30',
    )
    expect(formatWorkingHoursSummary({ days: [1, 3, 5], start: '09:00', end: '17:00' })).toBe(
      'Mon, Wed, Fri, 09:00–17:00',
    )
    expect(
      formatWorkingHoursSummary({ days: [1, 2, 3, 4, 5, 6, 7], start: '09:00', end: '17:00' }),
    ).toBe('Every day, 09:00–17:00')
    expect(formatDisplayTime('09:00')).toBe('9:00')
    expect(formatDisplayTime('17:00')).toBe('17:00')
    expect(workingHoursMinutes({ days: [1], start: '08:30', end: '16:15' })).toEqual({
      start: 510,
      end: 975,
    })
  })
})
