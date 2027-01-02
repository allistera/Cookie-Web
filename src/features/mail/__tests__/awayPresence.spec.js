import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { acknowledgeAway, awaySinceOf, clearAwayPresence, recordActivity } from '../awayPresence'

const HOUR = 60 * 60 * 1000
const BASE = Date.parse('2026-07-13T18:00:00Z')

describe('away presence detection', () => {
  beforeEach(() => {
    localStorage.clear()
    globalThis.dispatchEvent(new StorageEvent('storage', { key: 'cookie:away-presence' }))
  })

  afterEach(() => {
    localStorage.clear()
    globalThis.dispatchEvent(new StorageEvent('storage', { key: 'cookie:away-presence' }))
  })

  it('does not mark a first visit or a return under 12 hours as away', () => {
    recordActivity('user-1', BASE)
    expect(awaySinceOf('user-1')).toBeNull()

    recordActivity('user-1', BASE + 12 * HOUR - 1000)
    expect(awaySinceOf('user-1')).toBeNull()
  })

  it('marks the user as away when returning after 12 or more hours and keeps it until acknowledged', () => {
    recordActivity('user-1', BASE)
    recordActivity('user-1', BASE + 12 * HOUR)
    expect(awaySinceOf('user-1')).toBe(BASE)

    // Subsequent activity before visiting Catch up keeps the link visible.
    recordActivity('user-1', BASE + 13 * HOUR)
    expect(awaySinceOf('user-1')).toBe(BASE)

    // Visiting Catch up acknowledges the away period and hides the link.
    acknowledgeAway('user-1', BASE + 13 * HOUR + 5 * 60 * 1000)
    expect(awaySinceOf('user-1')).toBeNull()

    // Returning again within 12 hours stays hidden.
    recordActivity('user-1', BASE + 20 * HOUR)
    expect(awaySinceOf('user-1')).toBeNull()
  })

  it('keeps accounts separate, ignores backwards clock jumps, and clears on sign-out', () => {
    recordActivity('user-1', BASE)
    recordActivity('user-1', BASE - 24 * HOUR)
    expect(awaySinceOf('user-1')).toBeNull()

    recordActivity('user-1', BASE + 15 * HOUR)
    expect(awaySinceOf('user-1')).toBe(BASE)
    expect(awaySinceOf('user-2')).toBeNull()
    expect(awaySinceOf(null)).toBeNull()

    clearAwayPresence('user-1')
    expect(awaySinceOf('user-1')).toBeNull()
  })

  it('syncs changes made in another tab via storage events', () => {
    localStorage.setItem(
      'cookie:away-presence',
      JSON.stringify({
        'user-1': {
          lastActiveAt: new Date(BASE + 14 * HOUR).toISOString(),
          awaySince: new Date(BASE).toISOString(),
        },
      }),
    )
    globalThis.dispatchEvent(new StorageEvent('storage', { key: 'cookie:away-presence' }))
    expect(awaySinceOf('user-1')).toBe(BASE)
  })
})
