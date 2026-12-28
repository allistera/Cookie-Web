import { describe, expect, it } from 'vitest'

import { cronLabel } from '../automationJobs'
import { canonicalCron, parseSchedule, scheduleInputValue } from '../humanSchedule'

describe('parseSchedule', () => {
  it.each([
    ['every weekday at 8am', '0 8 * * 1-5'],
    ['every weekday at 8:30am', '30 8 * * 1-5'],
    ['Weekdays at 06:30', '30 6 * * 1-5'],
    ['on weekdays at 9am', '0 9 * * 1-5'],
    ['every day at 9am', '0 9 * * *'],
    ['Every day at 09:00', '0 9 * * *'],
    ['daily at 6:30pm', '30 18 * * *'],
    ['every day at midnight', '0 0 * * *'],
    ['every day at noon', '0 12 * * *'],
    ['every day at 9am, 1pm and 5pm', '0 9,13,17 * * *'],
    ['Every day at 09:00, 13:00 and 17:00', '0 9,13,17 * * *'],
    ['8am every weekday', '0 8 * * 1-5'],
    ['9:30am daily', '30 9 * * *'],
    ['every weekend at 10am', '0 10 * * 0,6'],
    ['Weekends at 09:00', '0 9 * * 0,6'],
    ['every Friday at 5pm', '0 17 * * 5'],
    ['Fri at 17:00', '0 17 * * 5'],
    ['Mon, Wed at 09:00', '0 9 * * 1,3'],
    ['Monday and Thursday at 2pm', '0 14 * * 1,4'],
    ['Mon-Fri at 8am', '0 8 * * 1-5'],
    ['every morning', '0 9 * * *'],
    ['every evening at 6pm', '0 18 * * *'],
    ['every hour', '0 * * * *'],
    ['hourly', '0 * * * *'],
    ['every hour at 30 minutes past, weekdays', '30 * * * 1-5'],
    ['every hour at 1 minute past', '1 * * * *'],
    ['every 2 hours', '0 */2 * * *'],
    ['every hour from 9am to 5pm', '0 9-17 * * *'],
    ['Every hour from 07:00 to 20:00, every day', '0 7-20 * * *'],
    ['every 2 hours from 9am to 5pm on weekdays', '0 9-17/2 * * 1-5'],
    ['Every 2 hours from 09:00 to 19:00, weekdays', '0 9-19/2 * * 1-5'],
    ['Every 2 hours from 09:15 to 17:15, Mon, Wed', '15 9-17/2 * * 1,3'],
    ['monthly', '0 9 1 * *'],
    ['monthly on the 1st at 9am', '0 9 1 * *'],
    ['Monthly on the 1st at 09:00', '0 9 1 * *'],
    ['1st and 15th of every month at 9am', '0 9 1,15 * *'],
    // Raw cron expressions remain accepted as a fallback.
    ['30 6 * * 1-5', '30 6 * * 1-5'],
    [' 0  17 * * FRI ', '0 17 * * fri'],
    ['0 9 * 1 *', '0 9 * 1 *'],
  ])('parses %j into %s', (input, expected) => {
    expect(parseSchedule(input)).toEqual({ expression: expected, problem: null })
  })

  it('round-trips every readable cronLabel back to an equivalent cron expression', () => {
    const samples = [
      '30 6 * * *',
      '0 0 * * *',
      '30 6 * * 1-5',
      '0 9 * * 0,6',
      '0 9 * * 1,3',
      '0 9,13,17 * * *',
      '0 7-20 * * *',
      '0 9-19/2 * * 1-5',
      '15 9-17/2 * * 1,3',
      '0 * * * *',
      '30 * * * 1-5',
      '0 9 1 * *',
      '0 9 1,15 * *',
    ]
    for (const cron of samples) {
      const words = cronLabel(cron)
      expect(words).not.toBeNull()
      expect(parseSchedule(words)).toEqual({ expression: cron, problem: null })
    }
  })

  it('refuses sub-hourly phrases, mismatched minutes, invalid cron, and unrecognized text', () => {
    expect(parseSchedule('every 15 minutes').problem).toContain('at most once an hour')
    expect(parseSchedule('every weekday at 9am and 9:30am').problem).toContain('same minute')
    expect(parseSchedule('*/15 * * * *').problem).toContain('minute must be one number')
    expect(parseSchedule('0 9 * *').problem).toContain('five cron fields')
    expect(parseSchedule('whenever I feel like it').problem).toContain('every weekday at 8am')
    expect(parseSchedule('').problem).toContain('every weekday at 8am')
  })
})

describe('scheduleInputValue and canonicalCron', () => {
  it('displays human-readable schedules when possible and falls back to raw cron otherwise', () => {
    expect(scheduleInputValue('0 8 * * 1-5')).toBe('Weekdays at 08:00')
    expect(scheduleInputValue('0 9 1 * *')).toBe('Monthly on the 1st at 09:00')
    expect(scheduleInputValue('0 9 * 1 *')).toBe('0 9 * 1 *')
  })

  it('treats equivalent day-of-week cron aliases as the same schedule', () => {
    expect(canonicalCron('0 17 * * fri')).toBe(canonicalCron('0 17 * * 5'))
    expect(canonicalCron('0 8 * * mon-fri')).toBe(canonicalCron('0 8 * * 1-5'))
    expect(canonicalCron('0 9 * * sat,sun')).toBe(canonicalCron('0 9 * * 0,6'))
    expect(canonicalCron('0 9 * * 7')).toBe(canonicalCron('0 9 * * 0'))
  })
})
