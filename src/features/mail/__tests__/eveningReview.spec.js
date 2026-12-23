import { describe, expect, it } from 'vitest'
import { eveningPlan, freeTime } from '../eveningReview'

const now = new Date(2026, 6, 24, 18, 30)
const today = '2026-07-24'
const tomorrow = '2026-07-25'
const event = (start, duration, date = tomorrow) => ({ date, start, duration })
describe('Evening Edition', () => {
  it('counts only ended timed events, including a meeting crossing midnight', () => {
    const events = [
      event('23:30', 60, '2026-07-23'),
      event('18:00', 30, today),
      event('18:00', 60, today),
      event('00:00', 1440, today),
      event('00:00', 1440),
      event('19:00', 30),
    ]
    expect(eveningPlan({ reserved: [], candidates: [] }, events, now)).toMatchObject({
      ended: 2,
      meetings: 1,
      free: 480,
      tomorrow,
    })
  })
  it('counts an overnight meeting once and leaves its travel out of the count', () => {
    const meetings = [{ ...event('23:30', 630, today), travelAfterMinutes: 30 }]
    expect(eveningPlan({ reserved: [], candidates: [] }, meetings, now)).toMatchObject({
      ended: 0,
      meetings: 1,
      free: 390,
    })
  })
  it('counts overlapping busy time once and fits tasks around travel, preparation and timed work', () => {
    const events = [
      { ...event('10:00', 60), prepMinutes: 10, travelBeforeMinutes: 20, travelAfterMinutes: 30 },
      event('10:30', 30),
      event('13:00', 180),
    ]
    const reserved = [{ dueDate: tomorrow, dueTime: '16:00', durationMinutes: null }]
    const candidates = [
      { id: 1, durationMinutes: 120 },
      { id: 2, durationMinutes: 60 },
      { id: 3, durationMinutes: null },
      { id: 4, durationMinutes: 30 },
    ]
    const plan = eveningPlan({ reserved, candidates }, events, now)
    expect(freeTime(plan.free)).toBe('2½ hours')
    expect(plan.suggestions).toMatchObject([
      { id: 2, start: '11:30', end: '12:30' },
      { id: 3, start: '09:00', end: '09:30' },
      { id: 4, start: '12:30', end: '13:00' },
    ])
  })
  it('protects overnight tasks and early departures the following day', () => {
    const reserved = [{ dueDate: today, dueTime: '23:00', durationMinutes: 660 }]
    const events = [{ ...event('01:00', 30, '2026-07-26'), travelBeforeMinutes: 540 }]
    const plan = eveningPlan(
      { reserved, candidates: Array.from({ length: 10 }, (_, id) => ({ id })) },
      events,
      now,
    )
    expect(plan.free).toBe(360)
    expect(plan.suggestions).toHaveLength(5)
    expect(plan.suggestions[0].start).toBe('10:00')
    expect(freeTime(60)).toBe('1 hour')
    expect(freeTime(0)).toBe('0 minutes')
  })
})
