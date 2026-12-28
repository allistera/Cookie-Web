import { describe, expect, it, vi } from 'vitest'
import {
  buildMeetingNotesBlocks,
  createMeetingNotesDocument,
  formatEventTime,
  meetingNotesTitle,
} from '../meetingNotes'
import { parseCookieLink } from '../documentLinks'

describe('meetingNotes', () => {
  it('formats timed, multi-day, and all-day event times', () => {
    expect(
      formatEventTime({ date: '2026-12-28', start: '14:00', duration: 60, allDay: false }),
    ).toBe('Mon, 28 Dec 2026, 14:00 – 15:00')

    expect(
      formatEventTime({ date: '2026-12-28', start: '23:00', duration: 120, allDay: false }),
    ).toBe('Mon, 28 Dec 2026, 23:00 – Tue, 29 Dec 2026, 01:00')

    expect(formatEventTime({ date: '2026-12-28', duration: 1440, allDay: true })).toBe(
      'Mon, 28 Dec 2026 (All day)',
    )

    expect(formatEventTime({ date: '2026-12-28', duration: 2880, allDay: true })).toBe(
      'Mon, 28 Dec 2026 – Tue, 29 Dec 2026 (All day)',
    )
  })

  it('builds a concise title from the event title and date', () => {
    expect(meetingNotesTitle({ title: '  Design   review ', date: '2026-12-28' })).toBe(
      'Design review — 2026-12-28',
    )
    expect(meetingNotesTitle({ title: '', date: '2026-12-28' })).toBe('Meeting notes — 2026-12-28')
  })

  it('builds Editor.js blocks with a parseable Cookie event link and escaped details', () => {
    const blocks = buildMeetingNotesBlocks({
      id: 'evt-1:2026-12-28',
      date: '2026-12-28',
      start: '10:00',
      duration: 45,
      title: 'Q1 <Plan> & Sync',
      location: 'Room A',
      description: 'Line 1\nLine 2\n\nSecond <paragraph>',
    })

    const eventBlock = blocks[0].data.text
    const hrefMatch = eventBlock.match(/href="([^"]+)"/)
    expect(hrefMatch).not.toBeNull()
    const rawHref = hrefMatch[1].replace(/&amp;/g, '&')
    expect(parseCookieLink(rawHref)).toEqual({
      type: 'event',
      id: 'evt-1:2026-12-28',
      date: '2026-12-28',
    })
    expect(eventBlock).toContain('Q1 &lt;Plan&gt; &amp; Sync')
    expect(blocks[1].data.text).toContain('Mon, 28 Dec 2026, 10:00 – 10:45')
    expect(blocks[2].data.text).toContain('Room A')
    expect(blocks.some((b) => b.type === 'header' && b.data.text === 'Details')).toBe(true)
    expect(blocks.some((b) => b.data.text === 'Line 1<br>Line 2')).toBe(true)
    expect(blocks.some((b) => b.data.text === 'Second &lt;paragraph&gt;')).toBe(true)
    expect(blocks.some((b) => b.type === 'header' && b.data.text === 'Notes')).toBe(true)
    expect(blocks.some((b) => b.type === 'header' && b.data.text === 'Decisions')).toBe(true)
  })

  it('creates a document and patches it with initial meeting blocks', async () => {
    const doc = { id: 'doc-123', title: 'Sync — 2026-12-28' }
    const store = {
      createDocument: vi.fn(async () => doc),
      request: vi.fn(async () => ({})),
      notify: vi.fn(),
    }

    const result = await createMeetingNotesDocument(store, {
      id: 'evt-1',
      date: '2026-12-28',
      start: '09:00',
      duration: 30,
      title: 'Sync',
    })

    expect(result).toBe(doc)
    expect(store.createDocument).toHaveBeenCalledWith({ title: 'Sync — 2026-12-28' })
    expect(store.request).toHaveBeenCalledWith(
      'PATCH',
      expect.objectContaining({
        body: expect.objectContaining({ id: 'doc-123', blocks: expect.any(Array) }),
      }),
    )
    expect(store.notify).not.toHaveBeenCalled()
  })

  it('returns the created document and notifies if patching blocks fails', async () => {
    const doc = { id: 'doc-456', title: 'Sync — 2026-12-28' }
    const store = {
      createDocument: vi.fn(async () => doc),
      request: vi.fn(async () => {
        throw new Error('boom')
      }),
      notify: vi.fn(),
    }
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const result = await createMeetingNotesDocument(store, {
        id: 'evt-1',
        date: '2026-12-28',
        title: 'Sync',
      })
      expect(result).toBe(doc)
      expect(store.notify).toHaveBeenCalledWith(
        'The document was created but its details could not be saved.',
        'error',
      )
    } finally {
      errSpy.mockRestore()
    }
  })
})
