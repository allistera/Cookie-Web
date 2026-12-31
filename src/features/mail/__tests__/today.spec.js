import { describe, expect, it } from 'vitest'
import {
  attentionHeading,
  combineTodayEvents,
  copyableCode,
  dueLabel,
  liveCodes,
  nextFreeSlotToday,
  todayRows,
  todayTimeline,
} from '../today'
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

  it('surfaces live mail and flags tasks due today that are not in the calendar', () => {
    const now = new Date('2026-07-14T09:20:00Z')
    const tasks = [
      {
        id: 't-timed',
        source: 'task',
        content: 'Write release notes',
        due_date: '2026-07-14',
        due_time: '14:00',
        duration_minutes: 45,
      },
      {
        id: 't-linked',
        source: 'task',
        content: 'Review design',
        due_date: '2026-07-14',
        due_time: null,
      },
      {
        id: 't-unscheduled',
        source: 'task',
        content: 'Pay electricity bill',
        due_date: '2026-07-14',
        due_time: null,
        duration_minutes: 30,
      },
    ]
    const events = [
      {
        id: 'ev-1',
        title: 'Review design',
        date: '2026-07-14',
        start: '11:00',
        duration: 30,
        description: 'https://mail.infinitywave.online/tasks?task=t-linked',
      },
    ]
    const liveMail = [
      {
        message_id: 'm-urgent',
        from_name: 'Maya',
        subject: 'Need approval now',
        preview: 'Can you confirm before 10 am?',
        sent_at: '2026-07-14T09:18:00Z',
        sort_at: '2026-07-14T09:18:00Z',
        reason: 'important',
        unread: true,
      },
      {
        message_id: 'm-otp',
        from_name: 'GitHub',
        subject: 'Your code',
        sent_at: '2026-07-14T09:19:00Z',
        reason: 'important',
      },
    ]
    const digest = {
      topics: [
        {
          title: 'Reply Needed',
          items: [{ message_id: 'm-urgent', headline: 'Old digest duplicate' }],
        },
      ],
    }

    const rows = todayRows(tasks, [], digest, {
      today: '2026-07-14',
      events,
      liveMail,
      liveCodeIds: new Set(['m-otp']),
      now,
      calendarReady: true,
    })

    expect(rows.map((row) => row.key)).toEqual([
      'mail:m-urgent',
      'task:t-unscheduled',
      'task:t-linked',
      'task:t-timed',
    ])
    expect(rows[0]).toMatchObject({ live: true, liveLabel: '2 min ago' })
    expect(rows[1]).toMatchObject({ unscheduledToday: true, scheduledTime: null })
    expect(rows[2]).toMatchObject({ unscheduledToday: false, scheduledTime: '11:00' })
    expect(rows[3]).toMatchObject({ unscheduledToday: false, scheduledTime: '14:00' })
  })

  it('keeps fresh live OTP codes, drops expired/handled ones, and strips spaces for copy', () => {
    const now = new Date('2026-07-14T09:20:00Z')
    const codes = liveCodes(
      [
        {
          message_id: 'c1',
          from_name: 'Stripe',
          subject: 'Your login code',
          code: '482 910',
          received_at: '2026-07-14T09:18:30Z',
        },
        {
          message_id: 'c2',
          from_name: 'Old',
          subject: 'Expired code',
          code: '111111',
          received_at: '2026-07-14T09:00:00Z',
        },
        {
          message_id: 'c3',
          from_name: 'Handled',
          subject: 'Done code',
          code: '222222',
          received_at: '2026-07-14T09:19:00Z',
        },
      ],
      now,
      new Set(['c3']),
    )

    expect(codes).toHaveLength(1)
    expect(codes[0]).toMatchObject({
      messageId: 'c1',
      sender: 'Stripe',
      code: '482 910',
      copyValue: '482910',
      age: '1 min ago',
    })
    expect(copyableCode('G-482 910')).toBe('G-482910')
  })
})

describe('Today availability', () => {
  const now = new Date(2026, 6, 14, 9, 15)
  const event = (start, duration, extra = {}) => ({ start, duration, date: '2026-07-14', ...extra })
  it('keeps ended events above Now without counting them towards free time', () => {
    const holiday = { allDay: true }
    const finished = event('09:00', 15)
    const result = todayTimeline([holiday, finished, event('11:30', 30), event('12:05', 15)], now)
    expect(result.heading).toBe('Clear until 11:30.')
    expect(result.allDay).toEqual([holiday])
    expect(result.past).toEqual([{ event: finished, start: '09:00', end: '09:15' }])
    expect(result.entries.map((entry) => entry.gap)).toEqual(['2 hr 15 min free', '5 min free'])
    expect(result.time).toBe('09:15')
    expect(result.liveCue).toBeNull()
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
  it('surfaces live cues for ongoing and starting-soon events', () => {
    const ongoing = todayTimeline([event('09:00', 45, { title: 'Design review' })], now)
    expect(ongoing.liveCue).toMatchObject({
      kind: 'ongoing',
      label: 'Now: Design review · 30 min left',
    })

    const soon = todayTimeline([event('09:25', 30, { title: 'Standup' })], now)
    expect(soon.liveCue).toMatchObject({
      kind: 'soon',
      label: 'In 10 min: Standup',
    })
  })
  it('merges timed tasks onto today’s timeline without duplicating linked calendar events', () => {
    const events = [
      event('10:00', 30, {
        id: 'ev-1',
        title: 'Booked task',
        description: '/tasks?task=t-linked',
      }),
    ]
    const tasks = [
      {
        id: 't-linked',
        source: 'task',
        content: 'Booked task',
        due_date: '2026-07-14',
        due_time: '10:00',
      },
      {
        id: 't-timed',
        source: 'task',
        content: 'Ship update',
        due_date: '2026-07-14',
        due_time: '11:00',
        duration_minutes: 45,
      },
      {
        id: 't-unscheduled',
        source: 'task',
        content: 'No time',
        due_date: '2026-07-14',
        due_time: null,
      },
    ]
    const combined = combineTodayEvents(events, tasks, '2026-07-14')
    expect(combined.map((item) => [item.id, item.start, item.duration])).toEqual([
      ['ev-1', '10:00', 30],
      ['task:t-timed', '11:00', 45],
    ])
  })
  it('picks the earliest free 15-minute slot today that fits a task', () => {
    const busy = todayTimeline([event('09:00', 60), event('10:15', 45)], now)
    // Gap 10:00-10:15 is only 15 min, so a 30-min task skips to 11:00.
    expect(nextFreeSlotToday(busy, now, 30)).toEqual({ start: '11:00', end: '11:30', duration: 30 })
    // A 15-min task fits right at 10:00.
    expect(nextFreeSlotToday(busy, now, 15)).toEqual({ start: '10:00', end: '10:15', duration: 15 })
    // No slot fits after 23:45 for a 30-min task.
    const late = new Date(2026, 6, 14, 23, 45)
    expect(nextFreeSlotToday(todayTimeline([], late), late, 30)).toBeNull()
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
