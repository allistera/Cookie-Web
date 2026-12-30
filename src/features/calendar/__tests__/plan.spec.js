import { describe, expect, it } from 'vitest'
import {
  dueText,
  findTaskSlot,
  mondayOf,
  planItems,
  planWeek,
  taskLink,
  taskSlotOnDay,
  weekAxis,
} from '../plan'
import { SOMEDAY } from '../../tasks/taskSomeday'

const now = new Date(2026, 6, 14, 10, 12)
const today = '2026-07-14'
const monday = mondayOf(now)
const task = { id: 'prep', content: 'Prepare slides', dueDate: '2026-07-16' }
const meeting = { id: 'work', date: today, title: 'Workshop', start: '10:25', duration: 40 }

describe('Plan', () => {
  it('shows real deadlines, including the year across New Year, and leaves Someday undated', () => {
    expect(dueText(task, today)).toBe('Due 16 July')
    expect(dueText({ dueDate: '2027-01-05' }, today)).toBe('Due 5 January 2027')
    expect(dueText({ dueDate: SOMEDAY }, today)).toBe('')
    expect(dueText({}, today)).toBe('')
  })
  it('excludes dividers, completed tasks, undated/Someday tasks and linked bookings without losing deadlines', () => {
    const dated = { id: 'dated', content: 'Review contract', dueDate: '2026-07-18' }
    const { waiting, pieces, plannedByTaskId } = planItems(
      [
        task,
        dated,
        { id: 'closed', completedAt: today, dueDate: '2026-07-16' },
        { id: 'line', kind: 'divider' },
        { id: 'new', content: 'Read', dueDate: SOMEDAY },
        { id: 'undated', content: 'Backlog item', dueDate: null },
      ],
      [{ ...meeting, description: taskLink(task.id) }],
      today,
    )
    expect(waiting.map((row) => row.id)).toEqual(['dated'])
    expect(plannedByTaskId.get(task.id)).toMatchObject({ date: today, start: meeting.start })
    expect(pieces).toContainEqual(
      expect.objectContaining({ taskId: 'prep', date: '2026-07-16', allDay: true }),
    )
    expect(pieces).toContainEqual(expect.objectContaining({ linkedTask: 'prep', date: today }))
    expect(
      planItems([task], [{ ...meeting, date: monday, description: taskLink('prep') }], today)
        .waiting,
    ).toEqual([task])
  })
  it('preserves the estimate and avoids busy time, overlaps, travel and scheduled tasks', () => {
    const { pieces } = planItems(
      [{ ...task, dueDate: today, dueTime: '11:30', durationMinutes: 50 }],
      [
        { ...meeting, travelBeforeMinutes: 10, travelAfterMinutes: 25 },
        { ...meeting, id: 'later', start: '10:40', duration: 40 },
      ],
      today,
    )
    expect(findTaskSlot({ ...task, durationMinutes: 75 }, pieces, monday, now)).toEqual({
      date: today,
      start: '12:30',
      duration: 75,
    })
    expect(findTaskSlot(task, [], monday, now)).toEqual({
      date: today,
      start: '10:15',
      duration: 30,
    })
  })
  it('skips all-day bookings but leaves time for the task on its deadline', () => {
    const { pieces } = planItems(
      [{ ...task, dueDate: '2026-07-15' }],
      [{ ...meeting, allDay: true, start: '00:00', duration: 1440 }],
      today,
    )
    expect(findTaskSlot(task, pieces, monday, now)).toMatchObject({
      date: '2026-07-15',
      start: '09:00',
    })
  })
  it('avoids overnight bookings and prep that starts on the previous day', () => {
    const events = [
      { ...meeting, date: monday, start: '23:30', duration: 720 },
      { ...meeting, id: 'next', date: '2026-07-15', start: '00:30', prepMinutes: 540 },
    ]
    const { pieces } = planItems([], events, today)
    expect(findTaskSlot(task, pieces, monday, now)).toMatchObject({ date: today, start: '11:30' })
    expect(
      findTaskSlot({ ...task, dueDate: today, durationMinutes: 360 }, pieces, monday, now),
    ).toBeNull()
  })
  it('skips weekends and stops before a future deadline or the end of the next workweek', () => {
    const late = new Date(2026, 6, 17, 16, 30, 1)
    expect(findTaskSlot({ dueDate: '2026-07-17' }, [], monday, late)).toBeNull()
    expect(findTaskSlot({ dueDate: SOMEDAY }, [], monday, late)).toEqual({
      date: '2026-07-20',
      start: '09:00',
      duration: 30,
    })
    expect(findTaskSlot({ durationMinutes: 481 }, [], monday, now)).toBeNull()
  })
  it('expands to include weekends, handles year boundaries and shows the correct week', () => {
    const start = mondayOf(new Date(2026, 11, 31))
    expect(start).toBe('2026-12-28')
    expect(planWeek(start, [], today).range).toBe('28 December to 1 January')
    expect(planWeek(start, [], '2027-01-03').days.at(-1).label).toBe('Today 3')
    expect(planWeek(start, [{ ...meeting, date: '2027-01-02' }], today).days).toHaveLength(7)
  })
  it('only books the exact drop when it still fits and respects actual deadlines', () => {
    const pieces = planItems([task], [{ ...meeting, travelAfterMinutes: 20 }], today).pieces
    const at = (date, minute) => taskSlotOnDay(task, pieces, date, now, minute)
    expect(at(today, 600)).toBeNull()
    expect(at(today, 615)).toBeNull()
    expect(at(today, 675)).toBeNull()
    expect(at(today, 690)).toEqual({ date: today, start: '11:30', duration: 30 })
    expect(at('2026-07-16', 900)).toMatchObject({ start: '15:00' })
    expect(at('2026-07-17', 900)).toBeNull()
    expect(at('2026-07-15', 1005)).toBeNull()
    expect(taskSlotOnDay(task, [{ date: today, allDay: true }], today, now)).toBeNull()
  })
  it('aligns identical start times across days while keeping crowded targets separate', () => {
    const { days } = planWeek(
      monday,
      [
        meeting,
        { ...meeting, id: 'other' },
        { ...meeting, id: 'quick', start: '10:30' },
        { ...meeting, id: 'review', date: monday, start: '10:30' },
      ],
      today,
    )
    const { positions, nowTop, targets } = weekAxis(days, today, 612)
    const [first, second, third] = days[1].timed.map((item) => positions.get(item))
    expect(second - first).toBeGreaterThanOrEqual(44)
    expect(third - second).toBeGreaterThanOrEqual(44)
    expect(positions.get(days[0].timed[0])).toBe(third)
    expect(nowTop).toBeLessThan(first)
    expect(targets.find((point) => point.minute === 630).top).toBe(third)
  })
})
