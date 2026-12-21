import { htmlToText } from './composeHtml.js'
import { sanitizeEmailHtml } from './sanitizeEmailHtml.js'

// The old key was shared by every account using this browser. Read it only
// for the reviewed import in Settings; active signatures live on the server.
const SIGNATURE_KEY = 'cookie-signature-html'

export function getLegacySignature() {
  try {
    return sanitizeEmailHtml(localStorage.getItem(SIGNATURE_KEY))
  } catch {
    return ''
  }
}

export function clearLegacySignature() {
  try {
    localStorage.removeItem(SIGNATURE_KEY)
  } catch {
    // Storage may be disabled; the server save has still succeeded.
  }
}

// Whether replies carry the signature is a per-account choice remembered in
// this browser; the key holds the account so a shared browser keeps them apart.
const REPLY_SIGNATURE_KEY_PREFIX = 'cookie-reply-signature:'

export function replySignatureEnabled(userId) {
  if (!userId) return false
  try {
    return localStorage.getItem(REPLY_SIGNATURE_KEY_PREFIX + userId) === 'true'
  } catch {
    return false
  }
}

export function saveReplySignatureEnabled(userId, enabled) {
  if (!userId) return
  try {
    localStorage.setItem(REPLY_SIGNATURE_KEY_PREFIX + userId, String(Boolean(enabled)))
  } catch {
    // Storage may be disabled; the choice still holds for this page.
  }
}

// Adds the signature under a message body, as a fresh compose lays it out.
// A body that already ends with it (a failed send being retried from its
// saved copy) is returned unchanged, so the signature never appears twice.
export function appendSignature({ html, text }, signatureHtml) {
  const signatureText = htmlToText(signatureHtml).trim()
  if (!signatureText || text.trimEnd().endsWith(signatureText)) return { html, text }
  return {
    html: `${html}<p><br></p>${signatureHtml}`,
    text: `${text.trimEnd()}\n\n${signatureText}`,
  }
}
