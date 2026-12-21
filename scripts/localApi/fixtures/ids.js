// Ids for fixture rows. Production ids are uuids and the client relies on it
// (a Cookie link to a document or an email only parses with one, Realtime
// events are matched by one), so the fixtures use uuids too, readable ones:
// 00000000-0000-4000-8000-<kind><number>, where <kind> is four hex digits
// naming what the row is and <number> its 1-based index, padded to eight.
import { createHash } from 'node:crypto'

const KINDS = {
  message: 'a000',
  sentMessage: 'a001',
  otherMessage: 'a002',
  attachment: 'a003',
  invitation: 'b000',
  category: 'c000',
  document: 'd000',
  folder: 'd001',
}

const fixtureUuid = (kind, number) =>
  `00000000-0000-4000-8000-${KINDS[kind]}${String(number).padStart(8, '0')}`

/** The inbox row at this 1-based position of fixtures/emails.js. */
export const fixtureMessageId = (number) => fixtureUuid('message', number)
/** The sent row at this 1-based position of fixtures/emails.js. */
export const fixtureSentMessageId = (number) => fixtureUuid('sentMessage', number)
/** Mail referred to elsewhere (attachments, subscriptions) but not in the mailbox list. */
export const fixtureOtherMessageId = (number) => fixtureUuid('otherMessage', number)
export const fixtureAttachmentId = (number) => fixtureUuid('attachment', number)
export const fixtureInvitationId = (number) => fixtureUuid('invitation', number)
export const fixtureCategoryId = (number) => fixtureUuid('category', number)
export const fixtureDocumentId = (number) => fixtureUuid('document', number)
export const fixtureFolderId = (number) => fixtureUuid('folder', number)

/** The earlier message in the first inbox row's conversation (fixtures/messages.js). */
export const FIXTURE_EARLIER_MESSAGE_ID = fixtureOtherMessageId(1)

/**
 * The thread a message belongs to. Every fixture message is its own thread
 * except the first inbox row, which shares one with the earlier message
 * before it. Other ids (mail sent during a test) get a thread derived from
 * the id, so the same message always lands in the same thread.
 */
export function fixtureThreadId(messageId) {
  const id = String(messageId ?? '')
  const owner = id === FIXTURE_EARLIER_MESSAGE_ID ? fixtureMessageId(1) : id
  const hex = createHash('sha256').update(`thread:${owner}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}
