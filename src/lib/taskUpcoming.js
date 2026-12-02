import { addDays } from './taskFilters'

// Upcoming: the week ahead in the Tasks app, today and the six days after
// it, one group per day. Like Today it is a rule rather than a project, read
// across every project. Dates are plain YYYY-MM-DD strings and are named
// from their own parts, never through Intl: short month and weekday names
// differ between ICU versions.

export const UPCOMING = 'upcoming'
const UPCOMING_DAYS = 7

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

// The last day the list shows, counted from `today`.
export function upcomingEnd(today) {
  return addDays(today, UPCOMING_DAYS - 1)
}

export function isInUpcoming(dueDate, today) {
  return Boolean(dueDate) && dueDate >= today && dueDate <= upcomingEnd(today)
}

// '2026-12-04' reads 'Fri 4 Dec'; today and tomorrow are named first.
function dayName(date, today) {
  const [year, month, day] = date.split('-').map(Number)
  const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()]
  const label = `${weekday} ${day} ${MONTHS[month - 1]}`
  if (date === today) return `Today · ${label}`
  if (date === addDays(today, 1)) return `Tomorrow · ${label}`
  return label
}

// Timed tasks first, by time; the rest keep the order they came in.
function byTime(a, b) {
  return String(a.dueTime ?? '99:99').localeCompare(String(b.dueTime ?? '99:99'))
}

// One group per day of the week ahead, empty days included so each stays a
// place to drop a task.
export function upcomingGroups(items, today) {
  return Array.from({ length: UPCOMING_DAYS }, (_, offset) => {
    const date = addDays(today, offset)
    return {
      id: `day:${date}`,
      date,
      name: dayName(date, today),
      items: items.filter((item) => item.dueDate === date).sort(byTime),
    }
  })
}

// The day a task lands on when moved `step` days from `dueDate` with the
// keyboard, or null when that would leave the week on screen.
export function upcomingDayAfterStep(dueDate, step, today) {
  const next = addDays(dueDate, step)
  return isInUpcoming(next, today) ? next : null
}
