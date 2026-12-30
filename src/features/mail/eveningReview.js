import { normalizeCalendarEvent } from '../../utils/calendarDates'
import { minutesToTimeString, timeStringToMinutes } from '../../utils/calendarTime'
import { timelineSegments } from '../calendar/travelTime'
import { taskToCalendarItems } from '../calendar/taskCalendarItems'
import { DEFAULT_WORKING_HOURS, workingHoursMinutes } from '../calendar/workingHours'
import { UNESTIMATED_MINUTES } from '../tasks/dailyCapacity'
import { addDays, toIso } from '../tasks/taskSchedule'

// Merge overlaps within the configured local workday before placing tasks so
// neither a meeting nor its travel time can be booked twice.
export function availableSlots(pieces, date, earliest = 0, workingHours = DEFAULT_WORKING_HOURS) {
  const { start: open, end: close } = workingHoursMinutes(workingHours)
  const busy = pieces
    .filter((piece) => piece.date === date && !piece.allDay)
    .map((piece) => {
      const start = timeStringToMinutes(piece.start)
      return { start, end: start + Number(piece.duration) }
    })
    .sort((a, b) => a.start - b.start)
  const slots = []
  let cursor = Math.max(open, earliest)
  for (const { start, end } of busy) {
    if (start >= close) break
    if (start > cursor) slots.push({ start: cursor, end: start })
    cursor = Math.max(cursor, end)
  }
  if (cursor < close) slots.push({ start: cursor, end: close })
  return slots
}

export function eveningPlan(review, events, now, workingHours = DEFAULT_WORKING_HOURS) {
  const day = toIso(now)
  const tomorrow = addDays(day, 1)
  const timed = events.map(normalizeCalendarEvent).filter((event) => !event.allDay)
  const ended = timed.filter((event) => {
    const end = new Date(`${event.date}T${event.start}`)
    end.setMinutes(end.getMinutes() + Number(event.duration))
    return toIso(end) === day && end <= now
  }).length
  const pieces = timed.flatMap(timelineSegments)
  const meetings = pieces.filter(
    (piece) => piece.date === tomorrow && piece.kind !== 'buffer',
  ).length
  const slots = availableSlots(
    [...pieces, ...review.reserved.flatMap(taskToCalendarItems)],
    tomorrow,
    0,
    workingHours,
  )
  const free = slots.reduce((sum, slot) => sum + slot.end - slot.start, 0)
  const suggestions = []
  for (const task of review.candidates) {
    const minutes = task.durationMinutes ?? UNESTIMATED_MINUTES
    const slot = slots.find((gap) => gap.end - gap.start >= minutes)
    if (!slot) continue
    const start = minutesToTimeString(slot.start)
    slot.start += minutes
    suggestions.push({ ...task, start, end: minutesToTimeString(slot.start) })
    if (suggestions.length === 5) break
  }
  return { ended, meetings, free, suggestions, tomorrow }
}

export function freeTime(minutes) {
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (!hours) return `${rest} ${rest === 1 ? 'minute' : 'minutes'}`
  if (rest === 30) return `${hours}½ hours`
  const label = `${hours} ${hours === 1 ? 'hour' : 'hours'}`
  return rest ? `${label} ${rest} min` : label
}
