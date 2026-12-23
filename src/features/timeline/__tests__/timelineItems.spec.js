import { describe, expect, it } from 'vitest'
import {
  eventItems,
  groupByDay,
  itemLine,
  itemLink,
  mergeItems,
  timelineUrl,
} from '../timelineItems'
import { SEARCH_API_URL } from '../../../lib/apiWorkers'

const local = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min)
const item = (fields) => ({
  id: 'x',
  kind: 'mail_received',
  at: local(2026, 12, 23, 9).toISOString(),
  title: 'Proposal',
  person: null,
  project: null,
  ai: false,
  ref: 'r1',
  ...fields,
})

describe('timelineUrl', () => {
  it('asks the search Worker for the window, kinds and filters', () => {
    const url = new URL(
      timelineUrl({
        from: '2026-12-21',
        to: '2026-12-28',
        timeZone: 'Europe/London',
        kinds: ['mail_sent', 'task_created'],
        person: 'james@example.com',
        project: null,
      }),
    )
    expect(`${url.origin}${url.pathname}`).toBe(`${SEARCH_API_URL}/timeline`)
    expect(Object.fromEntries(url.searchParams)).toEqual({
      from: '2026-12-21',
      to: '2026-12-28',
      timeZone: 'Europe/London',
      types: 'mail_sent,task_created',
      person: 'james@example.com',
    })
  })
})

describe('eventItems', () => {
  const now = local(2026, 12, 23, 12).getTime()
  const event = (fields) => ({
    id: 'e1',
    title: 'Project meeting',
    date: '2026-12-23',
    start: '11:00',
    duration: 30,
    allDay: false,
    ...fields,
  })

  it('adds ended timed events only', () => {
    const items = eventItems(
      [
        event({}),
        event({ id: 'later', start: '11:45' }),
        event({ id: 'tomorrow', date: '2026-12-24' }),
        event({ id: 'bins', start: '00:00', duration: 1440, allDay: true }),
        event({ id: 'series:2026-12-21', date: '2026-12-21', start: '09:00' }),
        event({ id: 'series:2026-12-22', date: '2026-12-22', start: '09:00' }),
      ],
      now,
    )
    expect(items.map((entry) => entry.ref)).toEqual([
      'e1',
      'series:2026-12-21',
      'series:2026-12-22',
    ])
    expect(items[0]).toEqual({
      id: 'event:e1',
      kind: 'event',
      at: local(2026, 12, 23, 11).toISOString(),
      title: 'Project meeting',
      person: null,
      project: null,
      ai: false,
      ref: 'e1',
      date: '2026-12-23',
    })
  })
})

describe('mergeItems and groupByDay', () => {
  it('puts everything newest first under Today, Yesterday and dated days', () => {
    const merged = mergeItems(
      [
        item({ id: 'a', at: local(2026, 12, 23, 9).toISOString() }),
        item({ id: 'b', at: local(2026, 12, 21, 8).toISOString() }),
      ],
      [item({ id: 'event:e', kind: 'event', at: local(2026, 12, 22, 11).toISOString() })],
    )
    expect(merged.map((entry) => entry.id)).toEqual(['a', 'event:e', 'b'])
    const days = groupByDay(merged, local(2026, 12, 23, 15))
    expect(days.map(({ key, label, items }) => [key, label, items.length])).toEqual([
      ['2026-12-23', 'Today', 1],
      ['2026-12-22', 'Yesterday', 1],
      ['2026-12-21', 'Mon 21 Dec', 1],
    ])
  })
})

describe('groupByDay in another year', () => {
  it('names the year on days outside the current one', () => {
    const days = groupByDay(
      [item({ at: local(2025, 3, 4, 9).toISOString() })],
      local(2026, 12, 23, 15),
    )
    expect(days[0].label).toBe('Tue, 4 Mar 2025')
  })
})

describe('itemLine', () => {
  it.each([
    [
      { kind: 'mail_received', person: { name: 'James Ward', address: 'j@x.test' } },
      ['Received', 'Proposal', 'from James Ward'],
    ],
    [
      { kind: 'mail_sent', person: { name: null, address: 'ann@x.test' } },
      ['Sent', 'Proposal', 'to ann@x.test'],
    ],
    [{ kind: 'mail_sent', person: null }, ['Sent', 'Proposal', '']],
    [{ kind: 'task_created' }, ['Created task', 'Proposal', '']],
    [{ kind: 'task_completed' }, ['Completed', 'Proposal', '']],
    [{ kind: 'task_reopened' }, ['Reopened', 'Proposal', '']],
    [{ kind: 'task_deleted' }, ['Deleted task', 'Proposal', '']],
    [{ kind: 'document_created' }, ['Created', 'Proposal', '']],
    [{ kind: 'document_edited' }, ['Edited', 'Proposal', '']],
    [{ kind: 'document_edited', ai: true }, ['Edited', 'Proposal', 'with AI']],
    [{ kind: 'event' }, ['Meeting', 'Proposal', '']],
  ])('words %o', (fields, [verb, title, rest]) => {
    expect(itemLine(item(fields))).toEqual({ verb, title, rest })
  })
})

describe('itemLink', () => {
  it('opens each kind where it lives', () => {
    // linked=1 opens mail that isn't in the loaded inbox list (sent, archived, older).
    expect(itemLink(item({ kind: 'mail_sent', ref: 'm 1' }))).toEqual({
      path: '/inbox',
      query: { open: 'm 1', linked: '1' },
    })
    expect(itemLink(item({ kind: 'task_completed', ref: 't1' }))).toEqual({
      path: '/tasks',
      query: { task: 't1' },
    })
    expect(itemLink(item({ kind: 'document_edited', ref: 'd1' }))).toBe('/documents/d1')
    expect(itemLink(item({ kind: 'event', ref: 'e1', date: '2026-12-22' }))).toEqual({
      name: 'calendar',
      query: { date: '2026-12-22', event: 'e1' },
    })
  })

  it('gives a deleted task no link', () => {
    expect(itemLink(item({ kind: 'task_created', ref: null }))).toBeNull()
  })
})
