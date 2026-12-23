import { describe, expect, it } from 'vitest'
import { busyWindow, timelineSegments, validBuffers } from '../travelTime'

const visit = {
  id: 'series:2026-01-01',
  date: '2026-01-01',
  start: '00:15',
  duration: 30,
  title: 'Visit',
  prepMinutes: 15,
  travelBeforeMinutes: 30,
  travelAfterMinutes: 20,
}

describe('travel time', () => {
  it('places preparation before departure and splits a journey across the year boundary', () => {
    const [event, prep, departure, arrival, back] = timelineSegments(visit)
    expect(event).toBe(visit)
    expect(prep).toMatchObject({ date: '2025-12-31', start: '23:30', duration: 15 })
    expect(departure).toMatchObject({ date: '2025-12-31', start: '23:45', duration: 15 })
    expect(arrival).toMatchObject({ date: '2026-01-01', start: '00:00', duration: 15 })
    expect(arrival.bufferFor).toBe(visit)
    expect(back).toMatchObject({ start: '00:45', duration: 20 })
    expect(busyWindow(visit)).toEqual({
      from: { date: '2025-12-31', start: '23:30' },
      to: { date: '2026-01-01', start: '01:05' },
    })
  })

  it('starts the return on the last day of an overnight appointment', () => {
    const appointment = { ...visit, start: '23:45', prepMinutes: 0, travelBeforeMinutes: 0 }
    const blocks = timelineSegments(appointment).filter((item) => item.bufferFor)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toMatchObject({ date: '2026-01-02', start: '00:15', duration: 20 })
  })

  it('allows cleared fields and rejects fractional, negative and excessive minutes', () => {
    expect(validBuffers({ prepMinutes: '', travelAfterMinutes: 720 })).toBe(true)
    for (const value of [0.5, -1, 721])
      expect(validBuffers({ travelBeforeMinutes: value })).toBe(false)
  })
})
