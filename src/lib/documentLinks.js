// In-app links between documents, emails, tasks and calendar events. They are
// plain relative anchors; parsing is strict (fixed shapes, no URL base) so a
// pasted `//evil.com/...` or a hostile query never counts as a Cookie link.
// The Worker has a twin parser (shared/documentLinks.js) with the same rules.

export const LINK_TYPES = ['document', 'email', 'task', 'event']

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
const DOCUMENT = new RegExp(`^/documents/(${UUID})$`)
const EMAIL = new RegExp(`^/inbox\\?open=(${UUID})$`)
const TASK = /^\/tasks\?task=([^&#?\s]+)$/
const EVENT = /^\/calendar\?date=(\d{4}-\d{2}-\d{2})&event=([^&#?\s]+)$/
const BAD_ID_CHARS = /[\s/\\<>"'`]/
const isControl = (char) => char <= '\u001f' || char === '\u007f'

function validDate(date) {
  const [y, m, d] = date.split('-').map(Number)
  const parsed = new Date(Date.UTC(y, m - 1, d))
  return parsed.getUTCFullYear() === y && parsed.getUTCMonth() === m - 1 && parsed.getUTCDate() === d
}

function decodeId(raw) {
  let id
  try {
    id = decodeURIComponent(raw)
  } catch {
    return null
  }
  return id.length >= 1 && id.length <= 512 && !BAD_ID_CHARS.test(id) && ![...id].some(isControl) ? id : null
}

export function parseCookieLink(href) {
  if (String(href) !== href) return null
  let match = DOCUMENT.exec(href)
  if (match) return { type: 'document', id: match[1], date: null }
  match = EMAIL.exec(href)
  if (match) return { type: 'email', id: match[1], date: null }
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

export function cookieLinkType(anchor) {
  return parseCookieLink(anchor?.getAttribute?.('href'))?.type ?? null
}
