import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setAuth0Client } from '../../auth0-client'
import { MESSAGES_API_URL } from '../apiWorkers'
import {
  attachmentEmailRow,
  attachmentSummary,
  correspondentLabel,
  fetchEmailAttachments,
  groupAttachmentsByMonth,
  openSourceEmail,
  refreshSavedFile,
  sourceEmailRow,
  sourceEmailSummary,
} from '../emailAttachments'

const LIST_URL = `${MESSAGES_API_URL}/messages/attachments`

function attachment(overrides = {}) {
  return {
    id: 'attachment-1',
    filename: 'invoice.pdf',
    contentType: 'application/pdf',
    sizeBytes: 2048,
    downloadable: true,
    embedded: false,
    direction: 'received',
    messageId: 'message-1',
    subject: 'Your invoice',
    correspondent: { name: 'Northwind Billing', address: 'billing@northwind.example', others: 0 },
    date: '2026-11-20T08:00:00.000Z',
    unread: true,
    starred: false,
    archived: true,
    ...overrides,
  }
}

beforeEach(() => {
  setAuth0Client(null)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('fetchEmailAttachments', () => {
  function stubList(payload) {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => payload }))
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  it('asks for both directions without a query', async () => {
    const fetchMock = stubList({ attachments: [attachment()], nextCursor: 'cursor-1' })

    expect(await fetchEmailAttachments({ direction: 'all' })).toEqual({
      attachments: [attachment()],
      nextCursor: 'cursor-1',
    })
    expect(fetchMock.mock.calls[0][0]).toBe(LIST_URL)
  })

  it('names the direction, the embedded pictures and the page it wants', async () => {
    const fetchMock = stubList({ attachments: [], nextCursor: null })

    await fetchEmailAttachments({ direction: 'sent', embedded: true, before: 'a|b' })

    expect(fetchMock.mock.calls[0][0]).toBe(`${LIST_URL}?direction=sent&embedded=1&before=a%7Cb`)
  })

  it('asks for the files that match a search, and for no search when it is blank', async () => {
    const fetchMock = stubList({ attachments: [], nextCursor: null })

    await fetchEmailAttachments({ direction: 'received', q: '  floor plan ' })
    await fetchEmailAttachments({ q: '   ' })

    expect(fetchMock.mock.calls[0][0]).toBe(`${LIST_URL}?direction=received&q=floor+plan`)
    expect(fetchMock.mock.calls[1][0]).toBe(LIST_URL)
  })

  it('reads a response without a list as an empty last page', async () => {
    stubList({})

    expect(await fetchEmailAttachments()).toEqual({ attachments: [], nextCursor: null })
  })
})

describe('groupAttachmentsByMonth', () => {
  it('puts neighbouring files of one month under one heading, in the order given', () => {
    const groups = groupAttachmentsByMonth([
      attachment({ id: 'a', date: '2026-11-20T08:00:00.000Z' }),
      attachment({ id: 'b', date: '2026-11-02T08:00:00.000Z' }),
      attachment({ id: 'c', date: '2026-10-15T08:00:00.000Z' }),
      attachment({ id: 'd', date: '2025-11-15T08:00:00.000Z' }),
    ])

    expect(
      groups.map((group) => [group.label, group.attachments.map((entry) => entry.id)]),
    ).toEqual([
      ['November 2026', ['a', 'b']],
      ['October 2026', ['c']],
      ['November 2025', ['d']],
    ])
  })

  it('files an attachment without a usable date under Undated', () => {
    const groups = groupAttachmentsByMonth([attachment({ date: null }), attachment({ date: 'x' })])

    expect(groups).toHaveLength(1)
    expect(groups[0].label).toBe('Undated')
    expect(groups[0].attachments).toHaveLength(2)
  })
})

describe('correspondentLabel', () => {
  it('says who a received file came from', () => {
    expect(correspondentLabel(attachment())).toBe('From Northwind Billing')
  })

  it('falls back to the address and counts the other recipients of a sent file', () => {
    const sent = (others) =>
      attachment({
        direction: 'sent',
        correspondent: { name: null, address: 'sam@example.com', others },
      })

    expect(correspondentLabel(sent(0))).toBe('To sam@example.com')
    expect(correspondentLabel(sent(1))).toBe('To sam@example.com and 1 other')
    expect(correspondentLabel(sent(3))).toBe('To sam@example.com and 3 others')
  })

  it('is empty when the mail names nobody', () => {
    expect(correspondentLabel(attachment({ correspondent: null }))).toBe('')
  })
})

describe('attachmentSummary', () => {
  it('joins the correspondent and the subject of the email', () => {
    expect(attachmentSummary(attachment())).toBe('From Northwind Billing · Your invoice')
  })

  it('stands in for a missing subject and leaves out a missing correspondent', () => {
    expect(attachmentSummary(attachment({ subject: null }))).toBe(
      'From Northwind Billing · (no subject)',
    )
    expect(attachmentSummary(attachment({ subject: '', correspondent: null }))).toBe('(no subject)')
  })
})

describe('attachmentEmailRow', () => {
  it('describes a received email the way the inbox list does', () => {
    expect(attachmentEmailRow(attachment())).toEqual({
      id: 'message-1',
      from_name: 'Northwind Billing',
      from_address: 'billing@northwind.example',
      recipients: { to: [] },
      subject: 'Your invoice',
      sent_at: '2026-11-20T08:00:00.000Z',
      is_sent: false,
      is_unread: true,
      is_starred: false,
      is_archived: true,
      has_html: true,
      has_attachments: true,
    })
  })

  it('puts the correspondent of a sent email on the To line', () => {
    const row = attachmentEmailRow(
      attachment({
        direction: 'sent',
        correspondent: { name: 'Sam Carter', address: 'sam@example.com', others: 2 },
      }),
    )

    expect(row.is_sent).toBe(true)
    expect(row.from_address).toBeNull()
    expect(row.recipients).toEqual({ to: [{ name: 'Sam Carter', address: 'sam@example.com' }] })
  })
})

function source(overrides = {}) {
  return {
    message_id: 'message-1',
    subject: 'Signed lease',
    from_name: 'Ada',
    from_address: 'ada@example.com',
    sent_to: [],
    sent_at: '2026-12-01T09:00:00.000Z',
    is_sent: false,
    is_unread: false,
    is_starred: true,
    is_archived: false,
    ...overrides,
  }
}

describe('sourceEmailSummary', () => {
  it('names a received email by its subject, sender and day', () => {
    expect(sourceEmailSummary(source())).toBe('Signed lease · Ada · 1 Dec 2026')
  })

  it('falls back to the address, and to a stand-in subject', () => {
    expect(sourceEmailSummary(source({ subject: '', from_name: null }))).toBe(
      '(no subject) · ada@example.com · 1 Dec 2026',
    )
  })

  it('names a sent email by who it went to', () => {
    const sent = source({
      is_sent: true,
      sent_to: [
        { name: 'Bo', address: 'bo@example.com' },
        { name: null, address: 'cy@example.com' },
      ],
    })

    expect(sourceEmailSummary(sent)).toBe('Signed lease · To Bo +1 · 1 Dec 2026')
  })

  it('leaves out a date it cannot read', () => {
    expect(sourceEmailSummary(source({ sent_at: null }))).toBe('Signed lease · Ada')
  })

  it('gives the day where the reader is, as the inbox does', async () => {
    // Half past eleven at night in UTC is already the next day in Auckland.
    vi.stubEnv('TZ', 'Pacific/Auckland')
    vi.resetModules()
    try {
      const there = await import('../emailAttachments')
      expect(there.sourceEmailSummary(source({ sent_at: '2026-12-01T23:30:00.000Z' }))).toBe(
        'Signed lease · Ada · 2 Dec 2026',
      )
    } finally {
      vi.unstubAllEnvs()
      vi.resetModules()
    }
  })
})

describe('sourceEmailRow', () => {
  it('is the email in the shape the reader opens', () => {
    expect(sourceEmailRow(source())).toEqual({
      id: 'message-1',
      from_name: 'Ada',
      from_address: 'ada@example.com',
      recipients: { to: [] },
      subject: 'Signed lease',
      sent_at: '2026-12-01T09:00:00.000Z',
      is_sent: false,
      is_unread: false,
      is_starred: true,
      is_archived: false,
      has_html: true,
      has_attachments: true,
    })
  })

  it('carries the recipients of a sent email, not its sender', () => {
    const to = [{ name: 'Bo', address: 'bo@example.com' }]

    expect(sourceEmailRow(source({ is_sent: true, sent_to: to }))).toMatchObject({
      from_name: null,
      from_address: null,
      recipients: { to },
      is_sent: true,
    })
  })
})

describe('openSourceEmail', () => {
  const FILE = { id: 'file-1', name: 'lease.pdf', source_email: source() }

  function context(answer) {
    return {
      documents: {
        files: { [FILE.id]: FILE },
        filesRequest: vi.fn(answer),
        notify: vi.fn(),
      },
      inbox: { openEmailFromSearch: vi.fn() },
      router: { push: vi.fn(), currentRoute: { value: { fullPath: '/documents/file/file-1' } } },
    }
  }
  // A read of the file that answers when the test says so.
  function held() {
    const reads = []
    const answer = () => new Promise((resolve, reject) => reads.push({ resolve, reject }))
    return { reads, answer }
  }

  it('reads the file again, then opens its email in the reader', async () => {
    const fresh = { ...FILE, source_email: source({ is_starred: false }) }
    const ctx = context(async () => ({ file: fresh }))

    expect(await openSourceEmail(ctx, FILE)).toEqual(fresh)

    expect(ctx.documents.filesRequest).toHaveBeenCalledWith('GET', '/file-1')
    expect(ctx.documents.files['file-1']).toEqual(fresh)
    expect(ctx.inbox.openEmailFromSearch).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'message-1', is_starred: false }),
    )
    expect(ctx.router.push).toHaveBeenCalledWith('/inbox')
  })

  it('says the email is gone when it was deleted after the page loaded', async () => {
    const fresh = { ...FILE, source_email: { deleted: true } }
    const ctx = context(async () => ({ file: fresh }))

    expect(await openSourceEmail(ctx, FILE)).toEqual(fresh)

    expect(ctx.documents.files['file-1']).toEqual(fresh)
    expect(ctx.documents.notify).toHaveBeenCalledWith('The email this came from has been deleted.')
    expect(ctx.inbox.openEmailFromSearch).not.toHaveBeenCalled()
    expect(ctx.router.push).not.toHaveBeenCalled()
  })

  it('opens the email it knows of when the file cannot be read again', async () => {
    const ctx = context(async () => {
      throw new Error('offline')
    })

    expect(await openSourceEmail(ctx, FILE)).toBe(FILE)

    expect(ctx.inbox.openEmailFromSearch).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'message-1' }),
    )
  })

  it('leaves the reader alone when the user has gone elsewhere by the time the file is read', async () => {
    const { reads, answer } = held()
    const ctx = context(answer)

    const opening = openSourceEmail(ctx, FILE)
    ctx.router.currentRoute.value = { fullPath: '/documents' }
    reads[0].resolve({ file: { ...FILE, source_email: { deleted: true } } })
    await opening

    expect(ctx.inbox.openEmailFromSearch).not.toHaveBeenCalled()
    expect(ctx.router.push).not.toHaveBeenCalled()
    expect(ctx.documents.notify).not.toHaveBeenCalled()
    // What was learned is still kept.
    expect(ctx.documents.files['file-1'].source_email).toEqual({ deleted: true })
  })
})

describe('refreshSavedFile', () => {
  const FILE = { id: 'file-1', name: 'lease.pdf', folder_id: null, source_email: source() }

  function documentsWith(answer) {
    return { files: { [FILE.id]: FILE }, filesRequest: vi.fn(answer) }
  }
  function held() {
    const reads = []
    const answer = () => new Promise((resolve, reject) => reads.push({ resolve, reject }))
    return { reads, answer }
  }

  it('keeps a rename that finished while the file was being read again', async () => {
    const { reads, answer } = held()
    const documents = documentsWith(answer)

    const reading = refreshSavedFile(documents, FILE)
    documents.files['file-1'] = { ...FILE, name: 'signed-lease.pdf', folder_id: 'folder-1' }
    reads[0].resolve({ file: { ...FILE, source_email: { deleted: true } } })

    expect(await reading).toEqual({
      ...FILE,
      name: 'signed-lease.pdf',
      folder_id: 'folder-1',
      source_email: { deleted: true },
    })
    expect(documents.files['file-1'].name).toBe('signed-lease.pdf')
  })

  it('does not let an earlier read that answers late undo a later one', async () => {
    const { reads, answer } = held()
    const documents = documentsWith(answer)

    const first = refreshSavedFile(documents, FILE)
    const second = refreshSavedFile(documents, FILE)
    reads[1].resolve({ file: { ...FILE, source_email: { deleted: true } } })
    await second
    reads[0].resolve({ file: FILE })

    expect((await first).source_email).toEqual({ deleted: true })
    expect(documents.files['file-1'].source_email).toEqual({ deleted: true })
  })

  it('does not let a read that fails late undo what a later one learned', async () => {
    const { reads, answer } = held()
    const documents = documentsWith(answer)

    const first = refreshSavedFile(documents, FILE)
    const second = refreshSavedFile(documents, FILE)
    reads[1].resolve({ file: { ...FILE, source_email: { deleted: true } } })
    await second
    reads[0].reject(new Error('offline'))

    expect((await first).source_email).toEqual({ deleted: true })
  })

  it('does not bring back a file deleted while it was being read', async () => {
    const { reads, answer } = held()
    const documents = documentsWith(answer)

    const reading = refreshSavedFile(documents, FILE)
    delete documents.files['file-1']
    reads[0].resolve({ file: FILE })
    await reading

    expect(documents.files['file-1']).toBeUndefined()
  })
})
