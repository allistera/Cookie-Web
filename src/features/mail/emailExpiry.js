import { MESSAGES_API_URL } from '../../lib/apiWorkers'
import { jsonRequest, UNTRACKED } from '../../lib/jsonRequest'
import { matchingEmailCopies } from '../../stores/mailboxModel'

// The types of short-lived mail the ingest classifier recognises
// (message_ai.expiry_type), as Settings lists them and the notice names them.
export const EXPIRY_TYPES = [
  {
    id: 'code',
    name: 'Verification code',
    label: 'Verification codes',
    hint: 'One-time codes for signing in or confirming something',
  },
  {
    id: 'promotion',
    name: 'Promotion',
    label: 'Promotions',
    hint: 'Sales, discounts and other marketing',
  },
  {
    id: 'other',
    name: 'Short-lived',
    label: 'Other short-lived mail',
    hint: 'Sign-in links, reminders of events about to happen and similar',
  },
]

export const isKept = (store, id) => store.keptMessageIds.has(id)

const STALE = Symbol('stale')

// STALE once another account is signed in, before sending or after the answer.
const request = async (store, path, options = {}) => {
  const generation = store.composeGeneration
  const current = () => generation === store.composeGeneration
  const headers = await store.authHeaders(
    options.body ? { 'Content-Type': 'application/json' } : {},
  )
  if (!current()) return STALE
  const data = await jsonRequest(`${MESSAGES_API_URL}/messages${path}`, {
    ...UNTRACKED,
    ...options,
    headers,
  }).catch((error) => {
    if (current()) throw error
  })
  return current() ? data : STALE
}

const lookups = new Map()

/**
 * Asks whether and when a message will be deleted, and puts the answer on
 * its cached body. The notice does this each time it is shown: the date
 * moves or goes with a reply, a note or a change of settings, and a message
 * read as it arrived had not been classified yet. A failure leaves the body
 * as it was.
 */
export async function refreshExpiry(store, id) {
  const asked = (lookups.get(id) ?? 0) + 1
  lookups.set(id, asked)
  try {
    const data = await request(store, `/expiry?id=${encodeURIComponent(id)}`)
    // Only the latest answer for a message counts.
    if (data === STALE || lookups.get(id) !== asked) return
    const { expiry_type: expiryType, expires_at: expiresAt } = data
    store.replaceMessageBody(id, { expiryType: expiryType ?? null, expiresAt: expiresAt ?? null })
  } catch {
    // The notice is only as old as the body it came with.
  }
}

/** Exempts a message from Email Expiry for good. */
export async function keepMessage(store, id) {
  try {
    const result = await request(store, '', {
      method: 'PATCH',
      body: { id, is_kept: true },
      responseType: 'none',
    })
    if (result === STALE) return
    store.keptMessageIds.add(id)
    store.replaceMessageBody(id, { expiresAt: null })
    // The list marker reads the date off the rows, wherever the email is
    // listed or opened from (a search result is the linked email).
    const linked = store.linkedEmail?.id === id ? store.linkedEmail : null
    for (const row of matchingEmailCopies(store, linked ?? { id })) row.expiresAt = null
    store.notify('This email will be kept.')
  } catch (error) {
    console.error('Failed to keep message:', error)
    store.notify('Could not keep this email. Please try again.', 'error')
  }
}

const DAY_MS = 86_400_000

/**
 * Whole days until a message's delete date: 0 for today, null without one.
 * The sweep runs every 15 minutes, so a date just passed still counts as
 * today.
 * @param {string | null | undefined} expiresAt
 * @param {number} now
 */
export function daysUntilExpiry(expiresAt, now) {
  const left = Date.parse(expiresAt ?? '') - now
  if (Number.isNaN(left)) return null
  return left <= DAY_MS ? 0 : Math.ceil(left / DAY_MS)
}
