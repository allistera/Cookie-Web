import { describe, expect, it } from 'vitest'

import {
  AUTOMATION_JOBS,
  SCHEDULE_DAYS,
  automationJob,
  automationWhen,
  formatMoment,
  localTimeZone,
  scheduleLabel,
  scheduleTrigger,
  systemAutomation,
} from '../automationJobs'
import { TEMPLATE_GROUPS } from '../automationTemplates'
import { MATERIAL_SYMBOL_NAMES } from '../iconFont'

const ALL_DAYS = SCHEDULE_DAYS.map((day) => day.id)

describe('automation jobs', () => {
  it('gives every job a handler of its own, an icon the font carries and a usable time', () => {
    const handlers = AUTOMATION_JOBS.map((job) => job.handler)

    expect(new Set(handlers).size).toBe(handlers.length)
    for (const job of AUTOMATION_JOBS) {
      expect(MATERIAL_SYMBOL_NAMES).toContain(job.icon)
      expect(job.defaultTime).toMatch(/^([01]\d|2[0-3]):[0-5]\d$/)
    }
  })

  it('finds a job by its handler and nothing for anything else', () => {
    expect(automationJob('reschedule_overdue').title).toBe('Reschedule Overdue Tasks to Today')
    expect(automationJob('send_everything')).toBeNull()
    expect(automationJob(undefined)).toBeNull()
  })

  it('backs every template that says it can be set up', () => {
    const jobs = TEMPLATE_GROUPS.flatMap((group) => group.templates)
      .map((template) => template.job)
      .filter(Boolean)

    expect(jobs).toEqual(['reschedule_overdue'])
    for (const handler of jobs) expect(automationJob(handler)).not.toBeNull()
  })
})

describe('scheduleTrigger', () => {
  it('writes the Worker’s trigger with the days in week order', () => {
    expect(
      scheduleTrigger({ time: '07:30', days: ['fri', 'mon'], timeZone: 'Europe/London' }),
    ).toEqual({ type: 'schedule', time: '07:30', days: ['mon', 'fri'], timeZone: 'Europe/London' })
  })

  it('keeps time in the person’s own zone unless given another', () => {
    expect(scheduleTrigger({ time: '00:00', days: ALL_DAYS }).timeZone).toBe(localTimeZone())
    expect(localTimeZone()).not.toBe('')
  })
})

describe('scheduleLabel', () => {
  it.each([
    [ALL_DAYS, 'Every day at 00:00'],
    [['mon', 'tue', 'wed', 'thu', 'fri'], 'Weekdays at 00:00'],
    [['sun', 'sat'], 'Weekends at 00:00'],
    [['wed', 'mon'], 'Mon, Wed at 00:00'],
    [['sat'], 'Sat at 00:00'],
  ])('reads %j as %s', (days, label) => {
    expect(scheduleLabel({ time: '00:00', days })).toBe(label)
  })
})

describe('scheduleLabel for an interval', () => {
  const interval = (overrides = {}) => ({
    type: 'interval',
    intervalHours: 1,
    startHour: 7,
    endHour: 20,
    days: ALL_DAYS,
    timeZone: 'Europe/London',
    ...overrides,
  })

  it.each([
    [{}, 'Every hour from 07:00 to 20:00, every day'],
    [
      { intervalHours: 2, startHour: 9, endHour: 19, days: ['mon', 'tue', 'wed', 'thu', 'fri'] },
      'Every 2 hours from 09:00 to 19:00, weekdays',
    ],
    [
      { intervalHours: 12, startHour: 0, endHour: 23, days: ['sat', 'sun'] },
      'Every 12 hours from 00:00 to 23:00, weekends',
    ],
    [{ days: ['wed', 'mon'] }, 'Every hour from 07:00 to 20:00, Mon, Wed'],
    [{ days: ['sat'] }, 'Every hour from 07:00 to 20:00, Sat'],
  ])('reads %j as %s', (overrides, label) => {
    expect(scheduleLabel(interval(overrides))).toBe(label)
  })
})

describe('systemAutomation', () => {
  it('names the Settings page that owns the schedule of each one Cookie runs itself', () => {
    expect(systemAutomation({ system: true, handler: 'todoist_sync' })).toEqual({
      settings: '/settings/todoist',
      where: 'Settings, Todoist',
    })
    expect(systemAutomation({ system: true, handler: 'ai_today' })).toEqual({
      settings: '/settings/ai-today',
      where: 'Settings, AI Today',
    })
  })

  it('points a system automation it does not know at Settings', () => {
    expect(systemAutomation({ system: true, handler: 'something_new' })).toEqual({
      settings: '/settings',
      where: 'Settings',
    })
    expect(systemAutomation({ system: true, handler: 'toString' }).settings).toBe('/settings')
  })

  it('answers nothing for an automation the person set up', () => {
    expect(systemAutomation({ system: false, handler: 'reschedule_overdue' })).toBeNull()
    expect(systemAutomation({ handler: 'todoist_sync' })).toBeNull()
    expect(systemAutomation(null)).toBeNull()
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
    trigger: { type: 'schedule', time: '00:00', days: ALL_DAYS, timeZone: 'Europe/London' },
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
})
