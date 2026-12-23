import {
  DAY_MINUTES,
  minutesToTimeString,
  shiftDateKey,
  timeStringToMinutes,
} from '../../utils/calendarTime'
import { eventDaySegments } from '../../utils/calendarEventSegments'

export const bufferFields = [
  { key: 'prepMinutes', label: 'Preparation' },
  { key: 'travelBeforeMinutes', label: 'Travel there' },
  { key: 'travelAfterMinutes', label: 'Travel back' },
]

export function bufferValues(event) {
  return {
    prepMinutes: event?.prepMinutes || 0,
    travelBeforeMinutes: event?.travelBeforeMinutes || 0,
    travelAfterMinutes: event?.travelAfterMinutes || 0,
  }
}

export function hasBuffers(event) {
  return bufferFields.some(({ key }) => event?.[key] > 0)
}

export function validBuffers(event) {
  return Object.values(bufferValues(event)).every((n) => Number.isInteger(n) && n >= 0 && n <= 720)
}

// The API stores floating wall times. Keep the calendar day separate from
// the clock so a departure before midnight rolls back to the right date.
function atMinute(date, minute) {
  const offset = Math.floor(minute / DAY_MINUTES)
  return {
    date: offset ? shiftDateKey(date, offset) : date,
    start: minutesToTimeString(minute - offset * DAY_MINUTES),
  }
}

// Minutes from midnight on the appointment's day, including negative
// offsets. Conflicts and the drawn timeline use the same floating clock
// even on dates where a local DST change skips or repeats an hour.
export function busyMinutes(event) {
  const { prepMinutes, travelBeforeMinutes, travelAfterMinutes } = bufferValues(event)
  const start = timeStringToMinutes(event.start)
  const departure = start - travelBeforeMinutes
  const returnStart = start + Number(event.duration)
  return {
    from: departure - prepMinutes,
    departure,
    returnStart,
    to: returnStart + travelAfterMinutes,
  }
}

export function busyWindow(event) {
  const { from, to } = busyMinutes(event)
  return { from: atMinute(event.date, from), to: atMinute(event.date, to) }
}

// Derived blocks live only in the timeline. Editing any piece opens its
// appointment, including after a journey crosses midnight.
export function timelineSegments(event) {
  const pieces = eventDaySegments(event)
  if (event.allDay || !hasBuffers(event)) return pieces
  const { from, departure, returnStart } = busyMinutes(event)
  const starts = {
    prepMinutes: from,
    travelBeforeMinutes: departure,
    travelAfterMinutes: returnStart,
  }
  for (const { key, label } of bufferFields) {
    if (!event[key]) continue
    pieces.push(
      ...eventDaySegments({
        ...atMinute(event.date, starts[key]),
        id: `buffer:${event.id}:${key}`,
        kind: 'buffer',
        bufferFor: event,
        calendar: event.calendar,
        title: `${label} · ${event.title}`,
        duration: event[key],
        allDay: false,
      }),
    )
  }
  return pieces
}
