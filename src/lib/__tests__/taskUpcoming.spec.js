import { describe, expect, it } from 'vitest'

import { isInUpcoming, upcomingDayAfterStep, upcomingEnd, upcomingGroups } from '../taskUpcoming'

const TODAY = '2026-12-02'

describe('the Upcoming week', () => {
  it('runs from today through the six days after it', () => {
    expect(upcomingEnd(TODAY)).toBe('2026-12-08')
    expect(isInUpcoming('2026-12-01', TODAY)).toBe(false)
    expect(isInUpcoming('2026-12-02', TODAY)).toBe(true)
    expect(isInUpcoming('2026-12-08', TODAY)).toBe(true)
    expect(isInUpcoming('2026-12-09', TODAY)).toBe(false)
    expect(isInUpcoming(null, TODAY)).toBe(false)
  })

  it('makes a group for every day, empty ones included, across a month end', () => {
    const groups = upcomingGroups([], '2026-12-29')
    expect(groups.map((group) => group.name)).toEqual([
      'Today · Tue 29 Dec',
      'Tomorrow · Wed 30 Dec',
      'Thu 31 Dec',
      'Fri 1 Jan',
      'Sat 2 Jan',
      'Sun 3 Jan',
      'Mon 4 Jan',
    ])
    expect(groups.every((group) => group.items.length === 0)).toBe(true)
  })

  it('puts each task under its day, timed tasks first by time', () => {
    const items = [
      { id: 'a', dueDate: '2026-12-03', dueTime: null },
      { id: 'b', dueDate: '2026-12-03', dueTime: '15:00' },
      { id: 'c', dueDate: '2026-12-03', dueTime: '09:30' },
      { id: 'd', dueDate: '2026-12-02', dueTime: null },
      { id: 'late', dueDate: '2026-12-01', dueTime: null },
    ]
    const groups = upcomingGroups(items, TODAY)
    expect(groups[0]).toMatchObject({ id: 'day:2026-12-02', date: '2026-12-02' })
    expect(groups[0].items.map((item) => item.id)).toEqual(['d'])
    expect(groups[1].items.map((item) => item.id)).toEqual(['c', 'b', 'a'])
    expect(groups.flatMap((group) => group.items).some((item) => item.id === 'late')).toBe(false)
  })

  it('steps a task a day at a time, never out of the week', () => {
    expect(upcomingDayAfterStep('2026-12-03', 1, TODAY)).toBe('2026-12-04')
    expect(upcomingDayAfterStep('2026-12-03', -1, TODAY)).toBe('2026-12-02')
    expect(upcomingDayAfterStep('2026-12-02', -1, TODAY)).toBeNull()
    expect(upcomingDayAfterStep('2026-12-08', 1, TODAY)).toBeNull()
  })
})
