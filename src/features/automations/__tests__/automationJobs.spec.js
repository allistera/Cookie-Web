import { describe, expect, it } from 'vitest'

import {
  AUTOMATION_JOBS,
  automationJob,
  automationWhen,
  cronLabel,
  cronProblem,
  cronTrigger,
  formatMoment,
  localTimeZone,
  normalizeExpression,
  scheduleText,
} from '../automationJobs'
import { TEMPLATE_GROUPS } from '../automationTemplates'
import { MATERIAL_SYMBOL_NAMES } from '../../../lib/iconFont'

describe('automation jobs', () => {
  it('gives every starting point an id of its own, an icon the font carries and a usable schedule', () => {
    const ids = AUTOMATION_JOBS.map((job) => job.id)

    expect(new Set(ids).size).toBe(ids.length)
    for (const job of AUTOMATION_JOBS) {
      expect(MATERIAL_SYMBOL_NAMES).toContain(job.icon)
      expect(job.instruction.length).toBeGreaterThan(0)
      expect(cronProblem(job.expression)).toBeNull()
    }
  })

  it('finds a starting point by its id and nothing for anything else', () => {
    expect(automationJob('reschedule_overdue')).toMatchObject({
      title: 'Reschedule Overdue Tasks to Today',
      instruction: 'Move every overdue task to today.',
      expression: '0 0 * * *',
    })
    expect(automationJob('send_everything')).toBeNull()
    expect(automationJob(undefined)).toBeNull()
  })

  it('backs every template with a starting point of its own, under the same name', () => {
    const templates = TEMPLATE_GROUPS.flatMap((group) => group.templates)

    expect(templates.map((template) => template.job).sort()).toEqual(
      AUTOMATION_JOBS.map((job) => job.id).sort(),
    )
    for (const template of templates) {
      expect(automationJob(template.job)?.title).toBe(template.title)
    }
  })
})

describe('cronTrigger', () => {
  it('writes the Worker’s trigger with the expression as the Worker stores it', () => {
    expect(cronTrigger('  0   9 * *  MON-FRI ', 'Europe/London')).toEqual({
      type: 'cron',
      expression: '0 9 * * mon-fri',
      timeZone: 'Europe/London',
    })
  })

  it('keeps time in the person’s own zone unless given another', () => {
    expect(cronTrigger('0 9 * * *').timeZone).toBe(localTimeZone())
    expect(localTimeZone()).not.toBe('')
  })

  it('normalises an empty expression to nothing', () => {
    expect(normalizeExpression('   ')).toBe('')
    expect(normalizeExpression(null)).toBe('')
  })
})

describe('cronProblem', () => {
  const FIELDS = 'A schedule is five cron fields: minute, hour, day of month, month and day of week'
  const MINUTE =
    'The minute must be one number from 0 to 59: an automation runs at most once an hour'

  it.each([
    ['', FIELDS],
    ['0 9 * *', FIELDS],
    ['0 9 * * * *', FIELDS],
    ['* 9 * * *', MINUTE],
    ['*/15 * * * *', MINUTE],
    ['0,30 9 * * *', MINUTE],
    ['60 9 * * *', MINUTE],
  ])('refuses %j', (expression, problem) => {
    expect(cronProblem(expression)).toBe(problem)
  })

  it('leaves everything else to the Worker', () => {
    expect(cronProblem('0 9 * * *')).toBeNull()
    expect(cronProblem(' 59  23 31 12 7 ')).toBeNull()
    // Not a cron value, but the Worker reads the fields and says which.
    expect(cronProblem('0 25 * * *')).toBeNull()
  })
})

describe('cronLabel', () => {
  it.each([
    ['30 6 * * *', 'Every day at 06:30'],
    ['0 0 * * *', 'Every day at 00:00'],
    ['30 6 * * 1-5', 'Weekdays at 06:30'],
    ['30 6 * * mon-fri', 'Weekdays at 06:30'],
    ['0 9 * * sat,sun', 'Weekends at 09:00'],
    ['0 9 * * 0,6', 'Weekends at 09:00'],
    ['0 9 * * 3,1', 'Mon, Wed at 09:00'],
    ['0 9 * * 7', 'Sun at 09:00'],
    ['0 9 * * 5-7', 'Fri, Sat, Sun at 09:00'],
    ['0 9 * * 1-7', 'Every day at 09:00'],
    ['0 9,13,17 * * *', 'Every day at 09:00, 13:00 and 17:00'],
    ['0 7-20 * * *', 'Every hour from 07:00 to 20:00, every day'],
    ['0 9-19/2 * * 1-5', 'Every 2 hours from 09:00 to 19:00, weekdays'],
    // The last hour it really runs at, not the end of the range.
    ['15 9-18/2 * * mon,wed', 'Every 2 hours from 09:15 to 17:15, Mon, Wed'],
    ['0 */6 * * *', 'Every 6 hours from 00:00 to 18:00, every day'],
    ['0 9/4 * * *', 'Every 4 hours from 09:00 to 21:00, every day'],
    ['0 * * * *', 'Every hour'],
    ['30 * * * 1-5', 'Every hour at 30 minutes past, weekdays'],
    ['1 * * * *', 'Every hour at 1 minute past'],
    ['0 9 1 * *', 'Monthly on the 1st at 09:00'],
    ['0 9 1,15 * *', 'Monthly on the 1st and 15th at 09:00'],
    ['  0  9 *  * * ', 'Every day at 09:00'],
  ])('reads %j as %s', (expression, label) => {
    expect(cronLabel(expression)).toBe(label)
  })

  it.each([
    // Months are not read in words.
    '0 9 * 1 *',
    // Shapes it does not follow, or that are not cron at all.
    '0 9-17,20 * * *',
    '0 9 * * */2',
    '0 9 * * fri-mon',
    '0 25 * * *',
    '0 17-9 * * *',
    '0 9/0 * * *',
    '*/5 9 * * *',
    '0 9 * *',
    '',
    null,
  ])('describes %j not at all rather than wrongly', (expression) => {
    expect(cronLabel(expression)).toBeNull()
  })
})

describe('scheduleText', () => {
  it('reads a schedule in words, or gives the expression it cannot read', () => {
    expect(scheduleText({ type: 'cron', expression: '0 9 * * *' })).toBe('Every day at 09:00')
    expect(scheduleText({ type: 'cron', expression: '0 9 1 * *' })).toBe(
      'Monthly on the 1st at 09:00',
    )
    expect(scheduleText({ type: 'cron', expression: '0 9 * 1 *' })).toBe('0 9 * 1 *')
    expect(scheduleText(undefined)).toBe('')
  })
})

describe('formatMoment', () => {
  it('writes a day and a 24-hour time', () => {
    // Midday UTC is the same calendar day in every zone the suite runs in.
    expect(formatMoment('2026-11-29T12:00:00Z')).toMatch(/^Sun,? 29 Nov,? \d\d:\d\d$/)
  })

  it('writes nothing for a missing or unreadable time', () => {
    expect(formatMoment(null)).toBe('')
    expect(formatMoment('soon')).toBe('')
  })

  it('writes the time in the zone it is given', () => {
    const midnightInLondon = '2026-11-29T00:00:00Z'

    expect(formatMoment(midnightInLondon, 'Europe/London')).toMatch(/^Sun,? 29 Nov,? 00:00$/)
    expect(formatMoment(midnightInLondon, 'America/New_York')).toMatch(/^Sat,? 28 Nov,? 19:00$/)
  })

  it('falls back to the person’s own zone for one the browser does not know', () => {
    expect(formatMoment('2026-11-29T12:00:00Z', 'Mars/Olympus')).toBe(
      formatMoment('2026-11-29T12:00:00Z'),
    )
  })
})

describe('automationWhen', () => {
  const automation = {
    enabled: true,
    nextRunAt: '2026-11-29T00:00:00Z',
    trigger: { type: 'cron', expression: '0 0 * * *', timeZone: 'Europe/London' },
  }

  it('gives the schedule and the next run for someone in the schedule’s zone', () => {
    expect(automationWhen(automation, 'Europe/London')).toMatch(
      /^Every day at 00:00 · Next run Sun,? 29 Nov,? 00:00$/,
    )
  })

  it('keeps both times in the schedule’s zone, and names it, for someone elsewhere', () => {
    // In New York the next run is 19:00 on Saturday. Written that way beside
    // "at 00:00" the line would contradict itself.
    expect(automationWhen(automation, 'America/New_York')).toMatch(
      /^Every day at 00:00 · Next run Sun,? 29 Nov,? 00:00 · Europe\/London time$/,
    )
  })

  it('says an automation is switched off instead of naming a next run', () => {
    const off = { ...automation, enabled: false, nextRunAt: null }

    expect(automationWhen(off, 'Europe/London')).toBe('Every day at 00:00 · Switched off')
    expect(automationWhen(off, 'Asia/Tokyo')).toBe(
      'Every day at 00:00 · Switched off · Europe/London time',
    )
  })

  it('gives the expression itself for a schedule it cannot put in words', () => {
    const january = { ...automation, trigger: { ...automation.trigger, expression: '0 0 * 1 *' } }

    expect(automationWhen(january, 'Europe/London')).toMatch(
      /^0 0 \* 1 \* · Next run Sun,? 29 Nov,? 00:00$/,
    )
  })
})
