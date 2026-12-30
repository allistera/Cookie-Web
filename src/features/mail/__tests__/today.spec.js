import { describe, expect, it } from 'vitest'
import { attentionHeading, dueLabel, todayRows, todayTimeline } from '../today'
import { eventDaySegments } from '../../../utils/calendarEventSegments'

describe('Today actions', () => {
  it('retains every distinct action, omits converted promises and merges matching source mail', () => {
    const task = {
      id: 't',
      content: 'Plan visit',
      message_id: 'm',
      due_date: '2026-11-13T00:00:00Z',
    }
    const promise = {
      id: 'a',
      status: 'open',
      message: { id: 'b', subject: 'Budget', from_name: 'Taylor' },
      quote: 'I will check.',
      dueOn: '2026-11-09',
    }
    const digest = {
      topics: [
        {
          title: 'Review',
          items: [
            { message_id: 'm' },
            { message_id: 'b' },
            { message_id: 'c', headline: 'Decision' },
            { message_id: 'd', done: true },
          ],
        },
      ],
    }
    const rows = todayRows(
      [task, { id: 'later', due_date: '9999-12-31' }],
      [promise, { ...promise, id: 'l', taskId: 't' }, { ...promise, id: 'd', status: 'dismissed' }],
      digest,
    )
    expect(rows.map((row) => [row.key, row.due])).toEqual([
      ['commitment:a', '2026-11-09'],
      ['task:t', '2026-11-13'],
      ['mail:c', null],
    ])
    expect(rows[0].summary).toContain('Taylor')
    expect(rows[2].summary).toBe('Review')
  })

  it('labels future and overdue calendar dates without shifting days at month or year boundaries', () => {
    const today = '2026-12-30'
    expect(dueLabel(today, today)).toBe('Due today')
    expect(dueLabel('2026-12-29', today)).toBe('Due 29 December')
    expect(dueLabel('2027-01-01', today)).toBe('Due Friday')
    expect(dueLabel('2027-01-19', today)).toBe('Due 19 January 2027')
    expect(dueLabel(null, today)).toBe('No due date')
    expect(attentionHeading(2)).toBe('Two things need you.')
    expect(attentionHeading(1)).toBe('One thing needs you.')
    expect(attentionHeading(0)).toBe("You're all caught up.")
    expect(attentionHeading(13)).toBe('13 things need you.')
  })
})

describe('Today availability', () => {
  const now = new Date(2026, 6, 14, 9, 15)
  const event = (start, duration) => ({ start, duration, date: '2026-07-14' })
  it('keeps ended events above Now without counting them towards free time', () => {
    const holiday = { allDay: true }
    const finished = event('09:00', 15)
    const result = todayTimeline([holiday, finished, event('11:30', 30), event('12:05', 15)], now)
    expect(result.heading).toBe('Clear until 11:30.')
    expect(result.allDay).toEqual([holiday])
    expect(result.past).toEqual([{ event: finished, start: '09:00', end: '09:15' }])
    expect(result.entries.map((entry) => entry.gap)).toEqual(['2 hr 15 min free', '5 min free'])
    expect(result.time).toBe('09:15')
  })
  it('keeps earlier meetings in time order when nothing remains', () => {
    const earlier = [event('07:00', 60), event('07:30', 15)]
    const result = todayTimeline(earlier, now)
    expect(result.past.map((entry) => entry.event)).toEqual(earlier)
    expect(result.entries).toEqual([])
    expect(result.heading).toBe('Clear for the rest of today.')
  })
  it('does not report gaps inside overlapping or contiguous events', () => {
    const result = todayTimeline(
      [event('08:30', 120), event('09:10', 10), event('10:30', 30), event('12:00', 60)],
      now,
    )
    expect(result.heading).toBe('Busy until 11:00.')
    expect(result.entries.map((entry) => entry.free)).toEqual([0, 0, 0, 60])
  })
  it('handles an overnight event and the end of the day', () => {
    const [, overnight] = eventDaySegments(event('23:30', 90))
    expect(todayTimeline([overnight], new Date(2026, 6, 15, 0, 5)).heading).toBe(
      'Busy until 01:00.',
    )
    const late = todayTimeline([event('23:30', 30)], new Date(2026, 6, 14, 23, 50))
    expect(late.heading).toBe('Busy for the rest of today.')
    expect(late.tail).toBe('')
    expect(todayTimeline([], now).heading).toBe('Clear for the rest of today.')
  })
})
