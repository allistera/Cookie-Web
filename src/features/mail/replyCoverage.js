import { AI_API_URL } from '../../lib/apiWorkers'
import { authHeaders } from '../../lib/authHeaders'
import { jsonRequest, UNTRACKED } from '../../lib/jsonRequest'

// Reply Coverage: before a reply is sent, Cookie AI is asked which questions
// in the email being answered it leaves open (Cookie-Worker cookie-web-ai,
// POST /reply-coverage). Smart Send Checks holds the send and lists them.

// On unless switched off in Settings. Kept in this browser only, like the
// writing suggestions.
/** @internal */
export const REPLY_COVERAGE_STORAGE_KEY = 'cookie.replyCoverage.off'

export function replyCoverageEnabled() {
  try {
    return globalThis.localStorage?.getItem(REPLY_COVERAGE_STORAGE_KEY) !== '1'
  } catch {
    return true
  }
}

export function setReplyCoverageEnabled(enabled) {
  try {
    if (enabled) globalThis.localStorage?.removeItem(REPLY_COVERAGE_STORAGE_KEY)
    else globalThis.localStorage?.setItem(REPLY_COVERAGE_STORAGE_KEY, '1')
  } catch {
    // Storage can be blocked; the choice then lasts for this page load only.
  }
}

// The writer has pressed Send and is waiting. Past this the reply goes
// unchecked: the check advises, it never holds mail up.
/** @internal */
export const COVERAGE_TIMEOUT_MS = 4000
const MAX_QUESTIONS = 5

/**
 * The questions the reply leaves open, as exact quotes from the email it
 * answers: empty when there are none or there is nothing to ask (not a reply,
 * switched off). Null when it could not be found out: offline, refused, too
 * slow. Either way the reply may go.
 *
 * @param {{ replyToMessageId?: string | null, text: string }} reply `text` is
 *   what the writer wrote, without quoted mail or the signature.
 * @returns {Promise<string[] | null>}
 */
export async function findUnanswered({ replyToMessageId, text }) {
  if (!replyToMessageId || !text.trim() || !replyCoverageEnabled()) return []
  const controller = new AbortController()
  let timer
  // The limit covers signing the request too, which can wait on a slow token
  // refresh that aborting the fetch would not interrupt.
  const tooSlow = new Promise((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve(null)
    }, COVERAGE_TIMEOUT_MS)
  })
  try {
    return await Promise.race([ask({ replyToMessageId, text }, controller.signal), tooSlow])
  } finally {
    clearTimeout(timer)
  }
}

async function ask(reply, signal) {
  try {
    // Best effort: any failure (catch below) means no hint.
    const { unanswered } = await jsonRequest(`${AI_API_URL}/reply-coverage`, {
      ...UNTRACKED,
      method: 'POST',
      headers: await authHeaders({ 'Content-Type': 'application/json' }),
      body: reply,
      signal,
    })
    if (!Array.isArray(unanswered)) return null
    return unanswered
      .map((quote) => String(quote ?? '').trim())
      .filter(Boolean)
      .slice(0, MAX_QUESTIONS)
  } catch {
    return null
  }
}
