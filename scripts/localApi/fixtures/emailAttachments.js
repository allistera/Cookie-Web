// Fixture files for GET /messages/attachments (cookie-web-messages), in the
// shape that Worker returns. The floor plan is the attachment of the first inbox row in
// fixtures/messages.js, the one file /messages/attachment-content can download; the
// others exist only here.
import { fixtureNow } from './emails.js'
import { fixtureAttachmentId, fixtureMessageId, fixtureOtherMessageId } from './ids.js'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

const files = [
  {
    id: fixtureAttachmentId(1),
    filename: 'Revised-Floor-Plan.pdf',
    passage: { page: 2, snippet: 'The skylight above the stairwell measures 1200 mm.' },
    contentType: 'application/pdf',
    sizeBytes: 245_760,
    direction: 'received',
    messageId: fixtureMessageId(1),
    subject: 'Revised Floor Plan - Natural Light adjustments',
    correspondent: {
      name: 'City Construction',
      address: 'updates@cityconstruction.com',
      others: 0,
    },
    ageMs: 0.5 * HOUR,
    unread: true,
  },
  {
    id: fixtureAttachmentId(2),
    filename: 'Signed-Contract.pdf',
    contentType: 'application/pdf',
    sizeBytes: 412_300,
    direction: 'sent',
    messageId: fixtureOtherMessageId(2),
    subject: 'Signed contract for the extension',
    correspondent: { name: 'Sam Carter', address: 'sam@cityconstruction.com', others: 2 },
    ageMs: 2 * DAY,
  },
  {
    id: fixtureAttachmentId(3),
    filename: 'image001.png',
    contentType: 'image/png',
    sizeBytes: 8_412,
    direction: 'received',
    embedded: true,
    messageId: fixtureOtherMessageId(3),
    subject: 'Kitchen budget, second pass',
    correspondent: { name: 'Priya Nair', address: 'priya@nairdesign.example', others: 0 },
    ageMs: 3 * DAY,
  },
  {
    id: fixtureAttachmentId(4),
    filename: 'Kitchen-Budget.xlsx',
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    sizeBytes: 58_200,
    direction: 'received',
    messageId: fixtureOtherMessageId(3),
    subject: 'Kitchen budget, second pass',
    correspondent: { name: 'Priya Nair', address: 'priya@nairdesign.example', others: 0 },
    ageMs: 3 * DAY,
  },
  {
    id: fixtureAttachmentId(5),
    filename: 'invite.ics',
    contentType: 'text/calendar',
    sizeBytes: 1_420,
    direction: 'received',
    messageId: fixtureOtherMessageId(4),
    subject: 'Invitation: Site walkthrough',
    correspondent: { name: null, address: 'calendar@cityconstruction.com', others: 0 },
    ageMs: 40 * DAY,
  },
  {
    id: fixtureAttachmentId(6),
    filename: 'bay-window.jpg',
    contentType: 'image/jpeg',
    sizeBytes: 1_843_200,
    direction: 'sent',
    messageId: fixtureOtherMessageId(5),
    subject: 'Photo of the bay window',
    correspondent: { name: 'Priya Nair', address: 'priya@nairdesign.example', others: 0 },
    ageMs: 41 * DAY,
  },
  {
    // Its bytes were never stored, so it is listed but cannot be downloaded.
    id: fixtureAttachmentId(7),
    filename: 'Site-Survey.pdf',
    contentType: 'application/pdf',
    sizeBytes: 3_302_400,
    direction: 'received',
    downloadable: false,
    messageId: fixtureOtherMessageId(6),
    subject: null,
    correspondent: null,
    ageMs: 75 * DAY,
  },
]

export function fixtureFileMatches(terms, uploads) {
  const attachments = files
    .filter((file) => file.passage)
    .map((file) => ({
      type: 'file',
      id: file.id,
      messageId: file.messageId,
      title: file.filename,
      ...file.passage,
    }))
  const saved = uploads
    .filter((file) => /\.(pdf|docx?)$/i.test(file.name))
    .map((file) => {
      const passage = attachments.find((item) => item.id === file.source_attachment_id)
      return {
        type: 'file',
        id: file.id,
        messageId: null,
        title: file.name,
        page: passage?.page ?? null,
        snippet: passage?.snippet ?? '',
      }
    })
  return [...attachments, ...saved].filter((file) =>
    terms.every((term) => (file.title + ' ' + file.snippet).toLowerCase().includes(term)),
  )
}

// `direction` keeps one side ('received' or 'sent'); `embedded` also lists the
// pictures that belong to an email's body; `q` keeps the files whose name,
// email subject or correspondent contains the words, whatever their case.
// The fixture never fills a page.
export function fixtureEmailAttachments({ direction = '', embedded = false, q = '' } = {}) {
  const now = fixtureNow()
  const words = q.trim().toLowerCase()
  const searched = (file) =>
    [
      file.filename,
      file.passage?.snippet,
      file.subject,
      file.correspondent?.name,
      file.correspondent?.address,
    ]
      .filter(Boolean)
      .join('\n')
      .toLowerCase()
  return {
    attachments: files
      .filter((file) => !direction || file.direction === direction)
      .filter((file) => embedded || !file.embedded)
      .filter((file) => !words || searched(file).includes(words))
      .map(({ ageMs, passage: _passage, ...file }) => ({
        downloadable: true,
        embedded: false,
        unread: false,
        starred: false,
        archived: false,
        ...file,
        date: new Date(now - ageMs).toISOString(),
      })),
    nextCursor: null,
  }
}
