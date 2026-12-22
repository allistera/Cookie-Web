// In-app links between documents, emails, tasks, calendar events and uploaded files. They are
// plain relative anchors; parsing is strict (fixed shapes, no URL base) so a
// pasted `//evil.com/...` or a hostile query never counts as a Cookie link.
// The Worker has a twin parser (shared/documentLinks.js) with the same rules.

/** @internal */
export const LINK_TYPES = ['document', 'email', 'task', 'event', 'file']

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
const DOCUMENT = new RegExp(`^/documents/(${UUID})$`)
const FILE = new RegExp(`^/documents/file/(${UUID})$`)
const EMAIL = new RegExp(`^/inbox\\?open=(${UUID})$`)
// What encodeURIComponent can produce, so `&`, `#`, `+`, `/`, `=` never appear raw.
const ENCODED_ID = "[A-Za-z0-9\\-_.!~*'()%]+"
const TASK = new RegExp(`^/tasks\\?task=(${ENCODED_ID})$`)
const EVENT = new RegExp(`^/calendar\\?date=(\\d{4}-\\d{2}-\\d{2})&event=(${ENCODED_ID})$`)
// Whitespace, control characters (C0 and C1) and characters that break out of
// an attribute, a path or markup.
const BAD_ID_CHARS = new RegExp(String.raw`[\s\u0000-\u001f\u007f-\u009f/\\<>"'\x60]`)

function validDate(date) {
  const parsed = new Date(`${date}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
}

function decodeId(raw) {
  let id
  try {
    id = decodeURIComponent(raw)
  } catch {
    return null
  }
  return id.length >= 1 && id.length <= 512 && !BAD_ID_CHARS.test(id) ? id : null
}

export function parseCookieLink(href) {
  if (String(href) !== href) return null
  let match = DOCUMENT.exec(href)
  if (match) return { type: 'document', id: match[1].toLowerCase(), date: null }
  match = FILE.exec(href)
  if (match) return { type: 'file', id: match[1].toLowerCase(), date: null }
  match = EMAIL.exec(href)
  if (match) return { type: 'email', id: match[1].toLowerCase(), date: null }
  match = TASK.exec(href)
  if (match) {
    const id = decodeId(match[1])
    return id ? { type: 'task', id, date: null } : null
  }
  match = EVENT.exec(href)
  if (match && validDate(match[1])) {
    const id = decodeId(match[2])
    return id ? { type: 'event', id, date: match[1] } : null
  }
  return null
}

export function cookieLinkHref({ type, id, date }) {
  switch (type) {
    case 'document':
      return `/documents/${id}`
    case 'file':
      return `/documents/file/${id}`
    case 'email':
      return `/inbox?open=${id}`
    case 'task':
      return `/tasks?task=${encodeURIComponent(id)}`
    case 'event':
      return `/calendar?date=${date}&event=${encodeURIComponent(id)}`
    default:
      throw new Error(`Unknown link type: ${type}`)
  }
}

/** @internal */
export function cookieLinkType(anchor) {
  return parseCookieLink(anchor?.getAttribute?.('href'))?.type ?? null
}
