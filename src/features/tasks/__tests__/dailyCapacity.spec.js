import { describe, expect, it } from 'vitest'

import { capacityLine, dayCapacity, formatMinutes, freeMinutes } from '../dailyCapacity'

const event = (start, duration, extra = {}) => ({ start, duration, ...extra })
const task = (durationMinutes, dueTime = null) => ({ durationMinutes, dueTime })

describe('freeMinutes', () => {
  it('is the whole window on an empty day', () => {
    expect(freeMinutes([], 540, 1020)).toBe(480)
  })

  it('takes out meetings, counting an overlap once', () => {
    expect(
      freeMinutes([event('10:00', 60), event('10:30', 60), event('14:00', 30)], 540, 1020),
    ).toBe(480 - 90 - 30)
  })

  it('counts only the part of a meeting inside the window', () => {
    expect(freeMinutes([event('08:00', 90), event('16:30', 120)], 540, 1020)).toBe(480 - 30 - 30)
    expect(freeMinutes([event('07:00', 60), event('18:00', 60)], 540, 1020)).toBe(480)
  })

  it('does not let an all-day event fill the day', () => {
    expect(freeMinutes([event('00:00', 1440, { allDay: true })], 540, 1020)).toBe(480)
  })

  it('passes over events it cannot place', () => {
    expect(freeMinutes([event(null, 60), event('10:00', 0), event('x', 30)], 540, 1020)).toBe(480)
  })

  it('is nothing once the window has closed', () => {
    expect(freeMinutes([], 1020, 1020)).toBe(0)
    expect(freeMinutes([], 1100, 1020)).toBe(0)
  })
})

describe('dayCapacity', () => {
  it('adds the estimates up against the free time', () => {
    expect(dayCapacity({ tasks: [task(120), task(45)], events: [event('09:00', 60)] })).toEqual({
      taskMinutes: 165,
      freeMinutes: 420,
      overMinutes: 0,
      unestimated: 0,
      workingDay: true,
    })
  })

  it('takes a task with no estimate as half an hour, and says how many', () => {
    const capacity = dayCapacity({ tasks: [task(null), task(0), task(60)], events: [] })
    expect(capacity.taskMinutes).toBe(120)
    expect(capacity.unestimated).toBe(2)
  })

  it('is over by what does not fit', () => {
    const capacity = dayCapacity({
      tasks: [task(300), task(120)],
      events: [event('09:00', 180), event('13:00', 60)],
    })
    expect(capacity).toMatchObject({ taskMinutes: 420, freeMinutes: 240, overMinutes: 180 })
  })

  it('counts only what is left of today', () => {
    expect(dayCapacity({ tasks: [task(60)], events: [], nowMinutes: 15 * 60 }).freeMinutes).toBe(
      120,
    )
    expect(dayCapacity({ tasks: [task(60)], events: [], nowMinutes: 7 * 60 }).freeMinutes).toBe(480)
    expect(dayCapacity({ tasks: [task(60)], events: [], nowMinutes: 20 * 60 })).toMatchObject({
      freeMinutes: 0,
      overMinutes: 60,
    })
  })

  it('leaves out a task set for outside the working day, but not one whose time has passed', () => {
    const tasks = [task(60, '19:00'), task(30, '07:00'), task(60, '10:00'), task(60, '16:30')]
    expect(dayCapacity({ tasks, events: [], nowMinutes: 15 * 60 }).taskMinutes).toBe(120)
  })

  it('counts a task left over from an earlier day whatever time it was set for', () => {
    const tasks = [
      { durationMinutes: 60, dueTime: '18:00', dueDate: '2026-12-17' },
      { durationMinutes: 30, dueTime: '18:00', dueDate: '2026-12-18' },
    ]
    expect(dayCapacity({ tasks, events: [], date: '2026-12-18' }).taskMinutes).toBe(60)
  })

  it('counts a task once when it is set for the time of a meeting', () => {
    const capacity = dayCapacity({ tasks: [task(60, '10:00')], events: [event('10:00', 60)] })
    expect(capacity).toMatchObject({ taskMinutes: 60, freeMinutes: 420 })
  })

  it('uses configured working hours and marks non-working days', () => {
    const workingHours = { days: [1, 2, 3, 4], start: '08:00', end: '14:00' }
    // 2026-12-21 is Monday (working day, 6h window)
    const monday = dayCapacity({
      tasks: [task(120)],
      events: [event('09:00', 60)],
      date: '2026-12-21',
      workingHours,
    })
    expect(monday).toEqual({
      taskMinutes: 120,
      freeMinutes: 300,
      overMinutes: 0,
      unestimated: 0,
      workingDay: true,
    })
    // 2026-12-18 is Friday (non-working day under Mon–Thu)
    const friday = dayCapacity({
      tasks: [task(90)],
      events: [],
      date: '2026-12-18',
      workingHours,
    })
    expect(friday).toEqual({
      taskMinutes: 90,
      freeMinutes: 0,
      overMinutes: 0,
      unestimated: 0,
      workingDay: false,
    })
    expect(capacityLine(friday)).toBe('1h 30m of tasks · Not a working day')
  })
})

describe('the line', () => {
  it.each([
    [0, '0m'],
    [45, '45m'],
    [60, '1h'],
    [135, '2h 15m'],
    [-5, '0m'],
  ])('writes %i minutes as %s', (minutes, text) => {
    expect(formatMinutes(minutes)).toBe(text)
  })

  it('says what there is and what is free', () => {
    expect(capacityLine({ taskMinutes: 165, freeMinutes: 420, overMinutes: 0 })).toBe(
      '2h 45m of tasks · 7h free',
    )
  })

  it('says how far over', () => {
    expect(capacityLine({ taskMinutes: 330, freeMinutes: 195, overMinutes: 135 })).toBe(
      '5h 30m of tasks · 3h 15m free · 2h 15m over',
    )
  })

  it('states only the tasks until the calendar is known', () => {
    expect(capacityLine({ taskMinutes: 330, freeMinutes: 480, overMinutes: 0 }, false)).toBe(
      '5h 30m of tasks',
    )
  })

  it('says nothing about a day with no tasks', () => {
    expect(capacityLine({ taskMinutes: 0, freeMinutes: 480, overMinutes: 0 })).toBe('')
  })
})
