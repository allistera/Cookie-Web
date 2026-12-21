// Daily Capacity: how long a day's tasks should take against the time its
// calendar leaves free, so an overfull day shows before it goes wrong.
// Everything here is arithmetic on what the Tasks app and the calendar already
// hold; nothing is stored and nothing leaves the browser.

// The working day the free time is counted in, as minutes from midnight.
const WORK_START = 9 * 60
const WORK_END = 17 * 60
// A task with no estimate is taken to need this long, as it is given on the
// calendar (TIMED_TASK_MINUTES in taskCalendarItems.js).
export const UNESTIMATED_MINUTES = 30

const minutesOf = (time) => {
  const [hour, minute] = String(time ?? '')
    .split(':')
    .map(Number)
  return Number.isFinite(hour) && Number.isFinite(minute) ? hour * 60 + minute : null
}

/**
 * The minutes of `[from, to)` not taken by a timed event. Events are the
 * calendar's day pieces (`{ start: 'HH:MM', duration, allDay }`); all-day ones
 * mark a day without filling it, and overlapping ones are counted once.
 *
 * @internal
 */
export function freeMinutes(events, from, to) {
  if (!(to > from)) return 0
  const busy = events
    .filter((event) => !event.allDay)
    .map((event) => {
      const start = minutesOf(event.start)
      return start === null ? null : [start, start + Number(event.duration)]
    })
    .filter((span) => span && span[1] > span[0])
    .map(([start, end]) => [Math.max(start, from), Math.min(end, to)])
    .filter(([start, end]) => end > start)
    .sort((a, b) => a[0] - b[0])
  let taken = 0
  let reached = from
  for (const [start, end] of busy) {
    if (end <= reached) continue
    taken += end - Math.max(start, reached)
    reached = end
  }
  return to - from - taken
}

/**
 * One day's load. `tasks` are the open tasks to do that day, `events` its
 * calendar pieces, and `nowMinutes` the time of day when the day is today (the
 * hours already gone are not free), null for a day still to come.
 *
 * A task set for a time that day wholly outside the working day is planned
 * for then and is left out. One set for a time that has passed still needs
 * doing, as does one left over from an earlier day (`date` tells them apart).
 */
export function dayCapacity({ tasks, events, nowMinutes = null, date = null }) {
  let taskMinutes = 0
  let unestimated = 0
  for (const task of tasks) {
    // A blocked task cannot be started yet, so it asks nothing of the day.
    if (task.blockedBy?.length) continue
    const estimate = Number(task.durationMinutes)
    const minutes = estimate > 0 ? estimate : UNESTIMATED_MINUTES
    const late = Boolean(date && task.dueDate && task.dueDate !== date)
    const at = late ? null : minutesOf(task.dueTime)
    if (at !== null && (at >= WORK_END || at + minutes <= WORK_START)) continue
    if (!(estimate > 0)) unestimated += 1
    taskMinutes += minutes
  }
  const from =
    nowMinutes === null ? WORK_START : Math.min(Math.max(nowMinutes, WORK_START), WORK_END)
  const free = freeMinutes(events, from, WORK_END)
  return {
    taskMinutes,
    freeMinutes: free,
    overMinutes: Math.max(0, taskMinutes - free),
    unestimated,
  }
}

/** @internal */
export function formatMinutes(total) {
  const minutes = Math.max(0, Math.round(total))
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (!hours) return `${rest}m`
  return rest ? `${hours}h ${rest}m` : `${hours}h`
}

/**
 * The line shown for a day, or '' when it has no tasks to weigh. Until the
 * calendar is known (`calendarKnown` false) only the tasks are stated.
 */
export function capacityLine(
  { taskMinutes, freeMinutes: free, overMinutes },
  calendarKnown = true,
) {
  if (!taskMinutes) return ''
  const parts = [`${formatMinutes(taskMinutes)} of tasks`]
  if (!calendarKnown) return parts[0]
  parts.push(`${formatMinutes(free)} free`)
  if (overMinutes) parts.push(`${formatMinutes(overMinutes)} over`)
  return parts.join(' · ')
}
