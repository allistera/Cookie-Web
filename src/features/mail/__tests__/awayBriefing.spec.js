import { describe, expect, it } from 'vitest'
import {
  awayBriefing,
  confirmedResolution,
  dateSpan,
  recentAbsence,
  sinceDay,
} from '../awayBriefing'

const today = '2026-07-14'
const range = { from: '2026-07-10', to: '2026-07-13' }
const leave = { allDay: true, title: 'Annual leave' }

describe('catching up after time away', () => {
  it('uses local dates across a new year and the previous Friday on a Friday', () => {
    expect(sinceDay('yesterday', '2027-01-01').from).toBe('2026-12-31')
    expect(sinceDay('friday', '2027-01-01').from).toBe('2026-12-25')
    expect(sinceDay('friday', today).from).toBe('2026-07-10')
    expect(dateSpan(range, today)).toBe('10 to 13 July')
  })

  it('uses the last contiguous leave dates, or a more recent out-of-office period', () => {
    const days = ['01', '10', '11', '12', '20'].map((day) => ({ ...leave, date: '2026-07-' + day }))
    days.push({ ...leave, date: '2026-07-13', taskId: 'task' })
    expect(recentAbsence(days, {}, today)).toEqual({
      from: range.from,
      to: '2026-07-12',
      source: 'calendar',
    })
    expect(recentAbsence(days, { startDate: '2026-07-13', endDate: '2026-07-16' }, today)).toEqual({
      from: '2026-07-13',
      to: today,
      source: 'out of office',
    })
    expect(recentAbsence([], {}, today)).toBeNull()
  })

  it('requires a current conversation with no personal reply before reporting a resolution', () => {
    const latest = { id: 'latest' }
    const detail = { thread_latest_message_id: latest.id, thread: [{ id: 'question' }, latest] }
    expect(confirmedResolution(latest, detail, range.from)).toBe(true)
    expect(confirmedResolution({ id: 'older' }, detail, range.from)).toBe(false)
    detail.thread.push({ id: 'mine', is_sent: true, sent_at: '2026-07-11T11:00:00Z' })
    expect(confirmedResolution(latest, detail, range.from)).toBe(false)
  })

  it('keeps decisions distinct from proposals and uses current task and commitment states', () => {
    const emails = [
      { id: 'yes', snippet: 'We agreed to publish in stages.' },
      { id: 'no', snippet: 'What if we agreed to wait?' },
      { id: 'pending', subject: 'Estimate', snippet: 'Please send by 20 July.' },
      { id: 'first', subject: 'Room', snippet: 'Please confirm by tomorrow.' },
      { id: 'done', subject: 'Room', snippet: 'All sorted.', resolvedThread: ['first', 'done'] },
      { id: 'cancel', subject: 'Cancelled: Planning meeting' },
      { id: 'proposal', subject: 'Has the planning meeting been cancelled?' },
    ]
    const items = [
      ...emails.map((mail) => ({ kind: 'mail_received', ref: mail.id })),
      { kind: 'task_reopened', ref: 'reopened' },
      { kind: 'task_completed', ref: 'reopened' },
      { kind: 'task_completed', ref: 'closed' },
    ]
    const report = awayBriefing({
      today,
      range,
      activity: { items, emails },
      pieces: [],
      gathered: {
        tasks: [
          { id: 'due', message_id: 'pending', content: 'Send quote', due_date: '2026-07-20' },
        ],
      },
      tasks: [
        { id: 'reopened', content: 'Reopened', dueDate: '2026-07-16' },
        { id: 'undated', content: 'Undated backlog', createdAt: '2026-07-11T10:00:00Z' },
        { id: 'before', content: 'Outside', dueDate: '2026-07-01' },
      ],
      commitments: [],
    })
    expect(report.decisions.map((row) => row.title)).toEqual(['We agreed to publish in stages.'])
    expect(report.changes.map((row) => row.title)).toEqual(['Cancelled: Planning meeting'])
    expect(report.completed.map((row) => row.ref)).toEqual(['closed'])
    expect(report.outstanding.map((row) => row.title)).toEqual(['Reopened'])
    expect(report.attention.map((row) => row.title)).toEqual(['Reopened', 'Send quote'])
    expect(report.deadlines).toHaveLength(1)
    expect(report.resolved.map((row) => row.title)).toEqual(['Room'])
  })
})
