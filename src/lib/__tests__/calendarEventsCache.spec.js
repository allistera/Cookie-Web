import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCalendarsOwner } from '../../composables/calendarOwner'
import {
  fetchCalendarEventsRange,
  invalidateCalendarEventsCache,
  seedCalendarEventsCache,
} from '../calendarEventsCache'

describe('calendarEventsCache', () => {
  beforeEach(() => {
    invalidateCalendarEventsCache()
    setCalendarsOwner('user-a')
  })

  afterEach(() => {
    invalidateCalendarEventsCache()
    vi.unstubAllGlobals()
  })

  it('reuses a fresh cached superset range without refetching', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ events: [{ id: 'e1', date: '2026-12-30' }], truncated: false }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const first = await fetchCalendarEventsRange('2026-12-23', '2027-01-06', { headers: {} })
    const second = await fetchCalendarEventsRange('2026-12-23', '2026-12-30', { headers: {} })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(second.events).toEqual(first.events)
  })

  it('deduplicates concurrent in-flight requests whose window covers the caller range', async () => {
    let resolveFetch
    const fetchMock = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const wide = fetchCalendarEventsRange('2026-12-20', '2027-01-10', { headers: {} })
    const narrow = fetchCalendarEventsRange('2026-12-23', '2026-12-30', { headers: {} })
    resolveFetch(Response.json({ events: [{ id: 'e2' }], truncated: false }))

    const [a, b] = await Promise.all([wide, narrow])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(a.events).toEqual([{ id: 'e2' }])
    expect(b.events).toEqual([{ id: 'e2' }])
  })

  it('clears cached ranges when the calendar owner changes', async () => {
    seedCalendarEventsCache('2026-12-01', '2027-01-31', {
      events: [{ id: 'user-a-event' }],
      truncated: false,
    })
    setCalendarsOwner('user-b')

    const fetchMock = vi.fn(async () =>
      Response.json({ events: [{ id: 'user-b-event' }], truncated: false }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const result = await fetchCalendarEventsRange('2026-12-23', '2026-12-30', { headers: {} })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result.events).toEqual([{ id: 'user-b-event' }])
  })
})
