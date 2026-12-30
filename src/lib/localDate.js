// The local calendar date, as YYYY-MM-DD. en-CA formats in exactly that
// order, which avoids building the string out of a Date's UTC parts — at
// 23:30 in a zone behind UTC, toISOString() already says tomorrow.
const LOCAL_DATE = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

export function localToday() {
  return LOCAL_DATE.format(new Date())
}

// Shift a validated YYYY-MM-DD string by `days` in UTC so DST transitions
// never skip or duplicate a calendar day. Returns null for invalid dates.
export function addDays(iso, days) {
  const match = ISO_DATE_RE.exec(String(iso ?? ''))
  if (!match) return null
  const [year, month, day] = match.slice(1).map(Number)
  const base = new Date(Date.UTC(year, month - 1, day))
  if (
    base.getUTCFullYear() !== year ||
    base.getUTCMonth() !== month - 1 ||
    base.getUTCDate() !== day
  ) {
    return null
  }
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10)
}
