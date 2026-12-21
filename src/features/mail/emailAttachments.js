// Email attachments: the built-in folder of the Documents area that lists
// every file the mailbox received or sent. The list is read from the mail
// itself (Cookie-Worker cookie-web-messages, attachmentLibrary.js); nothing
// is copied into Documents.
import { MESSAGES_API_URL } from '../../lib/apiWorkers'
import { authHeaders } from '../../lib/authHeaders'
import { jsonRequest } from '../../lib/jsonRequest'

// Stands in for a folder id in /documents?folder=. Real folder ids are UUIDs,
// so it cannot collide with one.
export const EMAIL_ATTACHMENTS_FOLDER = 'email-attachments'
export const EMAIL_ATTACHMENTS_TITLE = 'Email attachments'
export const EMAIL_ATTACHMENTS_ROUTE = {
  path: '/documents',
  query: { folder: EMAIL_ATTACHMENTS_FOLDER },
}

// One page, newest first. `direction` is 'received', 'sent' or anything else
// for both; `embedded` also lists the pictures that belong to an email's
// body; `q` keeps the files whose name, email subject or correspondent
// contains the words; `before` is the previous page's nextCursor.
export async function fetchEmailAttachments({
  direction,
  embedded = false,
  q = '',
  before = '',
} = {}) {
  const query = new URLSearchParams()
  if (direction === 'received' || direction === 'sent') query.set('direction', direction)
  if (embedded) query.set('embedded', '1')
  if (q.trim()) query.set('q', q.trim())
  if (before) query.set('before', before)
  const suffix = query.size ? `?${query}` : ''
  const data = await jsonRequest(`${MESSAGES_API_URL}/messages/attachments${suffix}`, {
    headers: await authHeaders(),
  })
  return {
    attachments: Array.isArray(data?.attachments) ? data.attachments : [],
    nextCursor: data?.nextCursor ? String(data.nextCursor) : null,
  }
}

// The attachment's date, or null when it has none that can be read. A missing
// date must not become 1 January 1970, which is what new Date(null) gives.
export function attachmentDate(attachment) {
  if (!attachment?.date) return null
  const date = new Date(attachment.date)
  return Number.isNaN(date.getTime()) ? null : date
}

const MONTH_FMT = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' })

// Consecutive attachments of the same calendar month, in the order given
// (the server sends newest first), each group under a "November 2026"
// heading. An attachment without a usable date goes under "Undated".
export function groupAttachmentsByMonth(attachments) {
  const groups = []
  for (const attachment of attachments) {
    const date = attachmentDate(attachment)
    const key = date ? `${date.getFullYear()}-${date.getMonth()}` : 'undated'
    const last = groups[groups.length - 1]
    if (last?.key === key) last.attachments.push(attachment)
    else {
      groups.push({
        key,
        label: date ? MONTH_FMT.format(date) : 'Undated',
        attachments: [attachment],
      })
    }
  }
  return groups
}

// The line under a file's name: who it came from or went to, then the
// subject of its email.
export function attachmentSummary(attachment) {
  return [correspondentLabel(attachment), attachment.subject || '(no subject)']
    .filter(Boolean)
    .join(' · ')
}

// "From Northwind Billing", "To Sam Carter and 2 others", or nothing when the
// mail names nobody.
/** @internal */
export function correspondentLabel(attachment) {
  const person = attachment.correspondent
  if (!person) return ''
  const name = person.name || person.address
  const others = Number(person.others) || 0
  const rest = others === 0 ? '' : others === 1 ? ' and 1 other' : ` and ${others} others`
  return `${attachment.direction === 'sent' ? 'To' : 'From'} ${name}${rest}`
}

// The attachment's email in the shape the inbox store opens (the raw row of
// GET /emails), so the reader can show it straight from this list.
export function attachmentEmailRow(attachment) {
  const person = attachment.correspondent
  const sent = attachment.direction === 'sent'
  return {
    id: attachment.messageId,
    from_name: sent ? null : (person?.name ?? null),
    from_address: sent ? null : (person?.address ?? null),
    recipients: {
      to: sent && person ? [{ name: person.name ?? null, address: person.address }] : [],
    },
    subject: attachment.subject,
    sent_at: attachment.date,
    is_sent: sent,
    is_unread: Boolean(attachment.unread),
    is_starred: Boolean(attachment.starred),
    is_archived: Boolean(attachment.archived),
    has_html: true,
    has_attachments: true,
  }
}

// Save to Documents: a file in Documents that is a copy of an email attachment
// carries `source_email`, the email it came from (Cookie-Worker
// cookie-web-tasks, files.js). These read it for the file's page.
// The day is the reader's own, as it is in the inbox and in this folder.
const SOURCE_DAY_FMT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})

function sourcePerson(source) {
  if (!source.is_sent) return source.from_name || source.from_address || ''
  const [first, ...others] = Array.isArray(source.sent_to) ? source.sent_to : []
  if (!first) return ''
  return `To ${first.name || first.address}${others.length ? ` +${others.length}` : ''}`
}

// The email a saved file came from, in a line: its subject, who it was from
// or to, and its day.
export function sourceEmailSummary(source) {
  const date = source.sent_at ? new Date(source.sent_at) : null
  const day = date && !Number.isNaN(date.getTime()) ? SOURCE_DAY_FMT.format(date) : ''
  return [source.subject || '(no subject)', sourcePerson(source), day].filter(Boolean).join(' · ')
}

/**
 * That email in the shape the inbox store opens (the raw row of GET /emails),
 * as attachmentEmailRow does for the Email attachments folder.
 * @internal
 */
export function sourceEmailRow(source) {
  const sent = Boolean(source.is_sent)
  return {
    id: source.message_id,
    from_name: sent ? null : (source.from_name ?? null),
    from_address: sent ? null : (source.from_address ?? null),
    recipients: { to: sent && Array.isArray(source.sent_to) ? source.sent_to : [] },
    subject: source.subject,
    sent_at: source.sent_at,
    is_sent: sent,
    is_unread: Boolean(source.is_unread),
    is_starred: Boolean(source.is_starred),
    is_archived: Boolean(source.is_archived),
    has_html: true,
    has_attachments: true,
  }
}

// The read most recently begun for each file. One that answers after a later
// one began has older news, and is passed over.
const latestRead = new Map()

// What a page knows of a saved file's email is as old as its last load, and
// the email may have gone to Trash since. This reads the file again and keeps
// what it says of the email. Only that is kept: a rename or a move that
// finished meanwhile stays, and a file deleted meanwhile is not brought back.
// When the file cannot be read, what is known stands. Resolves to the file as
// it is now.
export async function refreshSavedFile(fileStore, file) {
  const read = Symbol('read')
  latestRead.set(file.id, read)
  let answer = null
  try {
    answer = await fileStore.filesRequest('GET', `/${encodeURIComponent(file.id)}`)
  } catch {
    // Offline, or the request failed.
  }
  if (latestRead.get(file.id) === read) {
    latestRead.delete(file.id)
    if (answer) {
      const current = fileStore.files[file.id]
      const fresh = { ...(current ?? file), source_email: answer.file.source_email ?? null }
      if (current) fileStore.files[file.id] = fresh
      return fresh
    }
  }
  return fileStore.files[file.id] ?? file
}

// Opens the email a saved file came from, after checking it is still there,
// and says so when it is not. Reading takes a moment: someone who has gone
// elsewhere by then is left where they are. Resolves to the file as it is now.
export async function openSourceEmail({ files, inbox, router }, file) {
  const from = router.currentRoute.value.fullPath
  const fresh = await refreshSavedFile(files, file)
  if (router.currentRoute.value.fullPath !== from) return fresh
  const source = fresh.source_email
  if (!source || source.deleted) {
    files.notify('The email this came from has been deleted.')
    return fresh
  }
  inbox.openEmailFromSearch(sourceEmailRow(source))
  router.push('/inbox')
  return fresh
}
