import { describe, expect, it } from 'vitest'

import { dayCapacity } from '../dailyCapacity'
import { activityEntries } from '../taskActivity'
import { blockedLine, isBlocked } from '../taskDependencies'
import { taskMatchesQuery, parseTaskFilterQuery } from '../taskFilterQuery'

const LEASE = { id: 'lease', content: 'Sign the lease' }

describe('task dependencies', () => {
  it('says what a task is blocked by, counting the rest', () => {
    expect(blockedLine({ blockedBy: [LEASE] })).toBe('Blocked by “Sign the lease”')
    expect(blockedLine({ blockedBy: [LEASE, { id: 'b' }, { id: 'c' }] })).toBe(
      'Blocked by “Sign the lease” and 2 more',
    )
    expect(blockedLine({ blockedBy: [] })).toBe('')
    expect(blockedLine({})).toBe('')
    expect(isBlocked({ blockedBy: [LEASE] })).toBe(true)
    expect(isBlocked({ blockedBy: [] })).toBe(false)
    // A Worker from before the feature sends no such field.
    expect(isBlocked({})).toBe(false)
  })

  it('leaves blocked tasks out of the day’s capacity', () => {
    const tasks = [
      { durationMinutes: 60 },
      { durationMinutes: 120, blockedBy: [LEASE] },
      { blockedBy: [LEASE] },
      { durationMinutes: 30, blockedBy: [] },
    ]
    const capacity = dayCapacity({ tasks, events: [], nowMinutes: null })
    expect(capacity.taskMinutes).toBe(90)
    expect(capacity.unestimated).toBe(0)
  })

  it('matches the blocked and blocking filter terms', () => {
    const matches = (query, item) =>
      taskMatchesQuery(parseTaskFilterQuery(query).ast, item, '2026-12-18', [])
    expect(matches('blocked', { blockedBy: [LEASE] })).toBe(true)
    expect(matches('blocked', { blockedBy: [] })).toBe(false)
    expect(matches('blocked', {})).toBe(false)
    expect(matches('Blocking', { isBlocking: true })).toBe(true)
    expect(matches('blocking', {})).toBe(false)
    expect(matches('!blocked & p1', { priority: 1 })).toBe(true)
  })

  it('reads the links in a task’s history', () => {
    const row = (changes, id) => ({ id, action: 'edited', changes, occurredAt: 'now' })
    const texts = activityEntries([
      row({ blocked_by: { before: null, after: 'Sign the lease' } }, 1),
      row({ blocked_by: { before: 'Sign the lease', after: null } }, 2),
      row({ unblocked_by: { before: null, after: 'Sign the lease' } }, 3),
    ]).map((entry) => entry.text)
    expect(texts).toEqual([
      'Blocked by “Sign the lease”',
      'No longer blocked by “Sign the lease”',
      'Unblocked: “Sign the lease” was completed',
    ])
  })
})
