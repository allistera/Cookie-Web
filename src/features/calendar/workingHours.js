// Shared Working Hours model used by Calendar settings, Daily Capacity,
// Share availability, Plan, and Evening edition.
// Days use ISO weekday numbers: 1 = Monday .. 7 = Sunday.

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export const WORKING_DAY_OPTIONS = Object.freeze([
  Object.freeze({ value: 1, short: 'Mon', full: 'Monday' }),
  Object.freeze({ value: 2, short: 'Tue', full: 'Tuesday' }),
  Object.freeze({ value: 3, short: 'Wed', full: 'Wednesday' }),
  Object.freeze({ value: 4, short: 'Thu', full: 'Thursday' }),
  Object.freeze({ value: 5, short: 'Fri', full: 'Friday' }),
  Object.freeze({ value: 6, short: 'Sat', full: 'Saturday' }),
  Object.freeze({ value: 7, short: 'Sun', full: 'Sunday' }),
])

export const DEFAULT_WORKING_HOURS = Object.freeze({
  days: Object.freeze([1, 2, 3, 4, 5]),
  start: '09:00',
  end: '17:00',
})

export function parseWorkingHours(raw) {
  if (!raw || Array.isArray(raw) || Object(raw) !== raw) return null
  if (!Array.isArray(raw.days) || raw.days.length === 0) return null
  const days = []
  for (const value of raw.days) {
    if (!Number.isInteger(value) || value < 1 || value > 7) return null
    if (!days.includes(value)) days.push(value)
  }
  days.sort((a, b) => a - b)
  const start = String(raw.start ?? '')
  const end = String(raw.end ?? '')
  if (!TIME_RE.test(start) || !TIME_RE.test(end) || start >= end) return null
  return { days, start, end }
}

export function normalizeWorkingHours(raw) {
  return (
    parseWorkingHours(raw) ?? {
      days: [...DEFAULT_WORKING_HOURS.days],
      start: DEFAULT_WORKING_HOURS.start,
      end: DEFAULT_WORKING_HOURS.end,
    }
  )
}

function timeToMinutes(time) {
  const text = String(time ?? '')
  if (!TIME_RE.test(text)) return null
  const [hour, minute] = text.split(':').map(Number)
  return hour * 60 + minute
}

export function workingHoursMinutes(workingHours) {
  const normalized = normalizeWorkingHours(workingHours)
  return {
    start: timeToMinutes(normalized.start) ?? 9 * 60,
    end: timeToMinutes(normalized.end) ?? 17 * 60,
  }
}

export function isoWeekdayOf(isoDate) {
  const text = String(isoDate ?? '')
  if (!ISO_DATE_RE.test(text)) return null
  const [year, month, day] = text.split('-').map(Number)
  const utc = new Date(Date.UTC(year, month - 1, day))
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    return null
  }
  return utc.getUTCDay() || 7
}

export function isWorkingDay(isoDate, workingHours = DEFAULT_WORKING_HOURS) {
  const day = isoWeekdayOf(isoDate)
  if (day === null) return true
  const normalized = normalizeWorkingHours(workingHours)
  return normalized.days.includes(day)
}

export function weekdayNameOf(isoDate) {
  const day = isoWeekdayOf(isoDate)
  return day ? WORKING_DAY_OPTIONS[day - 1].full : ''
}

function formatWorkingDays(days) {
  const normalized = [...new Set(days)].filter((d) => Number.isInteger(d) && d >= 1 && d <= 7)
  normalized.sort((a, b) => a - b)
  if (!normalized.length) return ''
  if (normalized.length === 7) return 'Every day'
  const contiguous = normalized.every((day, index) =>
    index === 0 ? true : day === normalized[index - 1] + 1,
  )
  if (contiguous && normalized.length >= 3) {
    return `${WORKING_DAY_OPTIONS[normalized[0] - 1].short}–${WORKING_DAY_OPTIONS[normalized.at(-1) - 1].short}`
  }
  return normalized.map((day) => WORKING_DAY_OPTIONS[day - 1].short).join(', ')
}

export function formatWorkingHoursSummary(workingHours) {
  const normalized = normalizeWorkingHours(workingHours)
  return `${formatWorkingDays(normalized.days)}, ${normalized.start}–${normalized.end}`
}

export function formatDisplayTime(hhmm) {
  return String(hhmm ?? '').replace(/^0/, '')
}
