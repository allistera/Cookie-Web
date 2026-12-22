import { describe, it, expect } from 'vitest'
import { habitDay, habitProgress, isHabitDue, scheduleLabel } from '../habits'

const weekdays = [1, 2, 3, 4, 5]
const daily = [...weekdays, 6, 7]
const habit = {
  schedules: [{ from: '2026-03-02', days: [1, 3, 5] }],
  completions: ['2026-03-02', '2026-03-04', '2026-03-06'],
}

describe('habit tracking', () => {
  it('keeps streaks through weekends, daylight saving and an open due day', () => {
    expect(habitProgress(habit, '2026-03-06')).toEqual({
      current: 3,
      best: 3,
      total: 3,
      done: true,
      due: true,
    })
    expect(habitProgress(habit, '2026-03-08')).toMatchObject({
      current: 3,
      done: false,
      due: false,
    })
    expect(habitProgress(habit, '2026-03-09')).toMatchObject({
      current: 3,
      best: 3,
      done: false,
      due: true,
    })
    expect(habitProgress(habit, '2026-03-10')).toMatchObject({ current: 0, best: 3, total: 3 })
  })
  it('recomputes current and best after backfilling and undoing a missed check-in', () => {
    const day = '2026-03-11'
    const edited = { ...habit, completions: [...habit.completions, day] }
    expect(habitProgress(edited, day)).toMatchObject({ current: 1, best: 3, total: 4 })
    edited.completions.splice(3, 0, '2026-03-09')
    expect(habitProgress(edited, day)).toMatchObject({ current: 5, best: 5, total: 5 })
    edited.completions.splice(1, 1)
    expect(habitProgress(edited, day)).toMatchObject({ current: 3, best: 3, total: 4 })
  })
  it('uses the schedule effective on each day and skips pauses across year boundaries', () => {
    const paused = {
      schedules: [
        ...habit.schedules,
        { from: '2026-03-09', days: daily, paused: true },
        { from: '2027-01-02', days: [6, 7] },
      ],
      completions: [...habit.completions, '2027-01-02'],
    }
    expect(habitProgress(paused, '2026-12-31')).toMatchObject({
      current: 3,
      best: 3,
      total: 3,
      due: false,
    })
    expect(habitProgress(paused, '2027-01-02')).toMatchObject({ current: 4, best: 4, total: 4 })
    expect(habitProgress(paused, '2027-01-04')).toMatchObject({ current: 0, best: 4, total: 4 })
    expect(isHabitDue(paused.schedules, '2026-03-07')).toBe(false)
    expect(isHabitDue(paused.schedules, '2027-01-03')).toBe(true)
  })
  it('distinguishes days before the start, rest days, future dates, missed and completed days', () => {
    const today = '2026-03-11'
    expect(habitDay(habit, '2026-02-27', today)).toBe('off')
    expect(habitDay(habit, '2026-03-06', today)).toBe('completed')
    expect(habitDay(habit, '2026-03-08', today)).toBe('off')
    expect(habitDay(habit, '2026-03-09', today)).toBe('missed')
    expect(habitDay(habit, today, today)).toBe('due')
    expect(habitDay(habit, '2026-03-13', today)).toBe('future')
    expect(habitProgress({ ...habit, completions: [] }, today)).toMatchObject({
      current: 0,
      best: 0,
      total: 0,
    })
  })
  it('counts consecutive leap days and names the selected weekdays', () => {
    const leap = {
      schedules: [{ from: '2028-02-28', days: daily }],
      completions: ['2028-02-28', '2028-02-29', '2028-03-01'],
    }
    expect(habitProgress(leap, '2028-03-01').current).toBe(3)
    expect(scheduleLabel({ days: daily })).toBe('Every day')
    expect(scheduleLabel({ days: weekdays })).toBe('Weekdays')
    expect(scheduleLabel({ days: [6, 7] })).toBe('Weekends')
    expect(scheduleLabel({ days: [1, 7] })).toBe('Mon, Sun')
    expect(scheduleLabel({ days: [6], paused: true })).toBe('Paused')
    expect(scheduleLabel({ days: [6], paused: true, from: '2026-03-10' }, '2026-03-09')).toBe(
      'Paused from Tue 10 Mar',
    )
  })
})
