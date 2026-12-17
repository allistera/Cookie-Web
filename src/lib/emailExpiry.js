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

const DAY_MS = 86_400_000

/**
 * What the notice says about a message's delete date, or '' without one. The
 * sweep runs every 15 minutes, so a date just passed still reads "today".
 * @param {string | null | undefined} expiresAt
 * @param {number} now
 */
export function expiryLabel(expiresAt, now) {
  const left = Date.parse(expiresAt ?? '') - now
  if (Number.isNaN(left)) return ''
  if (left <= DAY_MS) return 'Will be deleted today'
  return `Will be deleted in ${Math.ceil(left / DAY_MS)} days`
}
