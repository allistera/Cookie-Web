// The Calendar view's time axis: the hours each grid lays out, how a pointer
// offset becomes a time, and how times are written. Shared by the view, its
// grids and its drag composables.
import { dateKey } from './calendarDates'

export const addDays = (date, days) => {
  const next = new Date(date)
  next.setDate(next.getDate() + days)
  return next
}

export const startOfWeek = (date) => {
  const start = new Date(date)
  const mondayOffset = (start.getDay() + 6) % 7
  start.setDate(start.getDate() - mondayOffset)
  return start
}

export const WEEK_HOUR_HEIGHT = 72
export const START_HOUR = 8
export const END_HOUR = 19
export const DAY_MINUTES = 24 * 60
// The minutes each surface lays out. The week grid shows the working hours;
// the day strip holds the whole day and is swiped through, opening on the
// same working hours.
export const AXES = {
  day: { first: 0, last: DAY_MINUTES },
  week: { first: START_HOUR * 60, last: END_HOUR * 60 },
}

export const SNAP_MINUTES = 15

// One formatter instance per shape, not per call — Intl.DateTimeFormat
// construction is expensive and several of these run inside render paths
// (header title, week headings, drag re-renders).
const LONG_DATE_FMT = new Intl.DateTimeFormat('en-US', {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  year: 'numeric',
})
const MONTH_FMT = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' })
const SHORT_MONTH_DAY_FMT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
const WEEKDAY_SHORT_FMT = new Intl.DateTimeFormat('en-US', { weekday: 'short' })
export const TIME_FMT = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })

export const formatLongDate = (date) => LONG_DATE_FMT.format(date)
export const formatMonth = (date) => MONTH_FMT.format(date)
export const formatShortMonthDay = (date) => SHORT_MONTH_DAY_FMT.format(date)
export const formatWeekdayShort = (date) => WEEKDAY_SHORT_FMT.format(date)

export const timeLabel = (hour) => `${hour % 12 || 12} ${hour % 24 >= 12 ? 'PM' : 'AM'}`

export const parseStart = (start) => {
  const [hour, minute] = start.split(':').map(Number)
  return { hour, minute }
}

// Day view runs time left to right across the full width of its lane, so its
// positions are shares of the day rather than pixels.
export const dayShare = (minutes) => `${(minutes / DAY_MINUTES) * 100}%`

export const snapMinutes = (minutes) => Math.round(minutes / SNAP_MINUTES) * SNAP_MINUTES
export const clampMinutes = (minutes, view) =>
  Math.min(Math.max(minutes, AXES[view].first), AXES[view].last)

export const minutesFromOffset = (offset, hourSize, view) =>
  clampMinutes(snapMinutes(AXES[view].first + (offset / hourSize) * 60), view)

export const minutesToTimeString = (minutes) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

export const timeStringToMinutes = (value) => {
  const [hour, minute] = value.split(':').map(Number)
  return hour * 60 + minute
}

// Whole days from one YYYY-MM-DD to another. Both parse as UTC midnight, so a
// clock change between them does not cost an hour.
export const daysBetween = (from, to) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000)
export const shiftDateKey = (key, days) => dateKey(addDays(new Date(`${key}T00:00:00`), days))

export const eventTime = (event) => {
  const { hour, minute } = parseStart(event.start)
  const suffix = hour >= 12 ? 'PM' : 'AM'
  const displayHour = hour % 12 || 12
  return `${displayHour}:${String(minute).padStart(2, '0')} ${suffix}`
}

// "9:00 AM – 9:30 AM", from the event's own times rather than the part of it
// the visible hours show.
export const eventTimeRange = (event) => {
  const { hour, minute } = parseStart(event.start)
  const endMinutes = (hour * 60 + minute + Number(event.duration)) % (24 * 60)
  return `${eventTime(event)} – ${eventTime({ start: minutesToTimeString(endMinutes) })}`
}

// A task's chip carries a checkbox glyph, ticked once the task is done.
export const taskEventIcon = (event) => (event.done ? 'check_box' : 'check_box_outline_blank')

// Sets the --event-color custom property an event chip reads for its tint, so
// entries visually match their owning calendar the same way the sidebar list
// does. Left unset (falls back to the neutral default) for a calendar that's
// been removed or hasn't loaded yet — status tones (conflict/accepted/
// suggested/dark) still take over via CSS class specificity regardless.
// `colors` maps calendar ids to their colours.
export function eventColorVars(colors, event) {
  const color = colors.get(event.calendar)
  return color ? { '--event-color': color } : {}
}
