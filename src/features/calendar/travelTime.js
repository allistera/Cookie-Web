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

export function busyWindow(event) {
  const { prepMinutes, travelBeforeMinutes, travelAfterMinutes } = bufferValues(event)
  const start = timeStringToMinutes(event.start)
  return {
    from: atMinute(event.date, start - prepMinutes - travelBeforeMinutes),
    to: atMinute(event.date, start + Number(event.duration) + travelAfterMinutes),
  }
}

// Derived blocks live only in the timeline. Editing any piece opens its
// appointment, including after a journey crosses midnight.
export function timelineSegments(event) {
  const pieces = eventDaySegments(event)
  if (event.allDay || !hasBuffers(event)) return pieces
  const { prepMinutes, travelBeforeMinutes } = bufferValues(event)
  const start = timeStringToMinutes(event.start)
  const starts = {
    prepMinutes: start - travelBeforeMinutes - prepMinutes,
    travelBeforeMinutes: start - travelBeforeMinutes,
    travelAfterMinutes: start + Number(event.duration),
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
