import { htmlToText, plainTextToHtml } from './composeHtml'

// Reads a mailto: link into the fields the composer uses. Recipients come from
// the address part and the to/cc/bcc headers; subject and body come from their
// headers. RFC 6068 percent-encoding is decoded without treating '+' as a
// space, since a literal plus in an address or body is not a space.
const MAX_MAILTO_LENGTH = 32 * 1024
const MAX_SUBJECT_LENGTH = 1000
const MAX_BODY_LENGTH = 32 * 1024
const MAX_RECIPIENTS = 50
const MAX_RECIPIENT_LENGTH = 320
const MAX_RECIPIENT_FIELD_LENGTH = 4000

function decode(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function stripControl(value, replacement = '') {
  let clean = ''
  for (const char of String(value)) {
    const code = char.codePointAt(0)
    if (code <= 0x1f || code === 0x7f) {
      if (replacement) clean += replacement
      continue
    }
    clean += char
  }
  return clean
}

function cleanRecipient(raw) {
  return stripControl(decode(raw), ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_RECIPIENT_LENGTH)
}

function collectRecipients(rawValues) {
  const addresses = []
  let length = 0
  for (const raw of rawValues) {
    for (const part of String(raw).split(',')) {
      const address = cleanRecipient(part)
      if (!address) continue
      const nextLength = length + (addresses.length ? 2 : 0) + address.length
      if (addresses.length >= MAX_RECIPIENTS || nextLength > MAX_RECIPIENT_FIELD_LENGTH) {
        return addresses.join(', ')
      }
      addresses.push(address)
      length = nextLength
    }
  }
  return addresses.join(', ')
}

function cleanSubject(value) {
  return stripControl(value, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_SUBJECT_LENGTH)
}

function cleanBody(value) {
  const normalized = String(value).replace(/\r\n?/g, '\n')
  let body = ''
  for (const char of normalized) {
    const code = char.codePointAt(0)
    if (code === 0x00 || code === 0x7f || (code < 0x20 && char !== '\n' && char !== '\t')) {
      continue
    }
    body += char
  }
  return body.trim().slice(0, MAX_BODY_LENGTH)
}

/** @internal */
export function parseMailtoComposer(raw) {
  const value = String(raw ?? '').trim()
  if (!value || value.length > MAX_MAILTO_LENGTH) return null
  let url
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'mailto:') return null

  const toValues = []
  const ccValues = []
  const bccValues = []
  if (url.pathname) toValues.push(...url.pathname.split(','))

  let subject = ''
  let body = ''
  let subjectSeen = false
  let bodySeen = false
  const query = url.search.startsWith('?') ? url.search.slice(1) : url.search
  for (const field of query.split('&')) {
    if (!field) continue
    const at = field.indexOf('=')
    const name = decode(at === -1 ? field : field.slice(0, at))
      .trim()
      .toLowerCase()
    const rawValue = at === -1 ? '' : field.slice(at + 1)
    if (name === 'to') toValues.push(rawValue)
    else if (name === 'cc') ccValues.push(rawValue)
    else if (name === 'bcc') bccValues.push(rawValue)
    else if (name === 'subject' && !subjectSeen) {
      subject = cleanSubject(decode(rawValue))
      subjectSeen = true
    } else if (name === 'body' && !bodySeen) {
      body = cleanBody(decode(rawValue))
      bodySeen = true
    }
  }

  return {
    to: collectRecipients(toValues),
    cc: collectRecipients(ccValues),
    bcc: collectRecipients(bccValues),
    subject,
    body,
  }
}

export function openMailtoComposer(store, href) {
  const mailto = parseMailtoComposer(href)
  if (!mailto) return false
  store.setComposerAside()
  store.openComposer()
  store.composerTo = mailto.to
  store.composerCc = mailto.cc
  store.composerBcc = mailto.bcc
  store.composerSubject = mailto.subject
  if (mailto.body) {
    store.composerHtml = plainTextToHtml(mailto.body) + store.composerHtml
    store.composerTextArea = [mailto.body, htmlToText(store.signatureHtml)]
      .filter(Boolean)
      .join('\n\n')
  }
  return true
}
