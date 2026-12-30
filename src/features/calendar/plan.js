import { cookieLinkHref, parseCookieLink } from '../documents/documentLinks'
import { availableSlots } from '../mail/eveningReview'
import { addDays, dateFromIso, toIso } from '../tasks/taskSchedule'
import { isSomeday } from '../tasks/taskSomeday'
import {
  minutesToTimeString,
  SNAP_MINUTES,
  startOfWeek,
  timeStringToMinutes,
} from '../../utils/calendarTime'
import { taskToCalendarItems, TIMED_TASK_MINUTES } from './taskCalendarItems'
import { timelineSegments } from './travelTime'
import { DEFAULT_WORKING_HOURS, isWorkingDay, workingHoursMinutes } from './workingHours'

export const mondayOf = (date) => toIso(startOfWeek(date))
const dayMonth = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' })
const dayName = new Intl.DateTimeFormat('en-GB', { weekday: 'short' })

export function dueText(task, today) {
  if (!task.dueDate || isSomeday(task.dueDate)) return ''
  const date = dateFromIso(task.dueDate)
  if (!date) return ''
  const year = task.dueDate.slice(0, 4) === today.slice(0, 4) ? '' : ' ' + date.getFullYear()
  return 'Due ' + dayMonth.format(date) + year
}

// Scheduling makes an ordinary calendar entry with a link back to the task.
// The separate date on the task is still its deadline, even after a reload.
export function taskLink(id) {
  return new URL(cookieLinkHref({ type: 'task', id }), location.origin).href
}

function linkedId(event) {
  const link = event.description
  if (!link?.startsWith(location.origin + '/tasks?')) return null
  return parseCookieLink(link.slice(location.origin.length))?.id
}

export function planItems(tasks, events, today) {
  const open = tasks.filter((task) => task.kind !== 'divider' && !task.completedAt)
  const planned = new Set()
  const plannedByTaskId = new Map()
  const pieces = events.flatMap((event) => {
    const taskId = linkedId(event)
    if (taskId && event.date >= today) {
      planned.add(taskId)
      const existing = plannedByTaskId.get(taskId)
      if (
        !existing ||
        event.date < existing.date ||
        (event.date === existing.date && String(event.start ?? '') < String(existing.start ?? ''))
      ) {
        plannedByTaskId.set(taskId, {
          date: event.date,
          start: event.start ?? null,
          duration: event.duration ?? null,
          eventId: event.id,
        })
      }
    }
    return timelineSegments(taskId ? { ...event, linkedTask: taskId } : event)
  })
  for (const task of open) {
    if (task.dueDate && !isSomeday(task.dueDate)) {
      pieces.push(...taskToCalendarItems(task))
      if (task.dueTime && task.dueDate >= today && !plannedByTaskId.has(task.id)) {
        plannedByTaskId.set(task.id, {
          date: task.dueDate,
          start: task.dueTime,
          duration: task.durationMinutes ?? TIMED_TASK_MINUTES,
          eventId: null,
        })
      }
    }
  }
  const waiting = open
    .filter(
      (task) =>
        Boolean(task.dueDate) && !isSomeday(task.dueDate) && !task.dueTime && !planned.has(task.id),
    )
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
  return { waiting, pieces, plannedByTaskId }
}

// With no minute, offer the first gap on this day. An explicit drop must
// still fit at the exact time shown in the preview after we refresh.
export function taskSlotOnDay(
  task,
  pieces,
  date,
  now,
  minute = null,
  workingHours = DEFAULT_WORKING_HOURS,
) {
  const today = toIso(now)
  if (date < today || (task.dueDate >= today && date > task.dueDate)) return null
  if (pieces.some((piece) => piece.date === date && piece.allDay && !piece.taskId)) return null
  const duration = task.durationMinutes ?? TIMED_TASK_MINUTES
  const minutes =
    now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60 + now.getMilliseconds() / 60000
  for (const gap of availableSlots(pieces, date, date === today ? minutes : 0, workingHours)) {
    const start = minute ?? Math.ceil(gap.start / SNAP_MINUTES) * SNAP_MINUTES
    if (start >= gap.start && start + duration <= gap.end)
      return { date, start: minutesToTimeString(start), duration }
  }
  return null
}

// Check the displayed workweek and the next one.
export function findTaskSlot(task, pieces, monday, now, workingHours = DEFAULT_WORKING_HOURS) {
  for (let day = 0; day < 14; day++) {
    const date = addDays(monday, day)
    if (!isWorkingDay(date, workingHours)) continue
    const slot = taskSlotOnDay(task, pieces, date, now, null, workingHours)
    if (slot) return slot
  }
  return null
}

export function planWeek(monday, pieces, today, workingHours = DEFAULT_WORKING_HOURS) {
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = addDays(monday, index)
    const local = dateFromIso(date)
    const label = (date === today ? 'Today' : dayName.format(local)) + ' ' + local.getDate()
    const items = pieces.filter((item) => item.date === date)
    const allDay = items.filter((item) => item.allDay)
    const timed = items
      .filter((item) => !item.allDay)
      .map((item) => ({ ...item, minute: timeStringToMinutes(item.start) }))
      .sort((a, b) => a.minute - b.minute)
    return { date, label, allDay, timed }
  })
  // Keep a quiet working week compact. Never hide today, a working day, or a weekend item.
  if (
    days
      .slice(5)
      .every(
        (day) =>
          day.date !== today &&
          !isWorkingDay(day.date, workingHours) &&
          !day.allDay.length &&
          !day.timed.length,
      )
  )
    days.length = 5
  const range =
    dayMonth.format(dateFromIso(monday)) + ' to ' + dayMonth.format(dateFromIso(days.at(-1).date))
  return { days, range, start: dayMonth.format(dateFromIso(monday)) }
}

// A shared time scale. Leave room across the whole week for back-to-back
// targets, including multiple meetings starting at exactly the same time.
export function weekAxis(days, today, minute, workingHours = DEFAULT_WORKING_HOURS) {
  const hour = 56
  const { start: workStart, end: workEnd } = workingHoursMinutes(workingHours)
  const marks = new Map()
  for (const day of days) {
    for (const item of day.timed) {
      if (!marks.has(item.minute)) marks.set(item.minute, [])
      marks.get(item.minute).push({ date: day.date, item })
    }
  }
  const showNow = days.some((day) => day.date === today)
  const anchorStart = workStart < 9 * 60 ? workStart : 600
  const first =
    Math.floor(Math.min(anchorStart, ...marks.keys(), showNow ? minute : anchorStart) / 60) * 60
  const last = Math.max(workEnd, ...marks.keys(), showNow ? minute : 0)
  // Use the same stretched axis for drop targets and calendar entries.
  const levels = []
  const targets = []
  for (let at = first; at <= last; at += SNAP_MINUTES) levels.push(at)
  const bottom = new Map()
  const ticks = []
  let extra = 0
  let nowTop = 0
  const positions = new Map()
  const points = new Set([...levels, ...marks.keys(), ...(showNow ? [minute] : [])])
  for (const at of [...points].sort((a, b) => a - b)) {
    const base = ((at - first) * hour) / 60
    const events = marks.get(at) ?? []
    for (const { date } of events) extra = Math.max(extra, (bottom.get(date) ?? 0) - base)
    const top = base + extra
    if (at % SNAP_MINUTES === 0) targets.push({ minute: at, top })
    if (at === minute) nowTop = top
    if (at % 120 === 0 && at < last) ticks.push({ top, text: minutesToTimeString(at) })
    for (const { date, item } of events) {
      const y = Math.max(top, bottom.get(date) ?? 0)
      positions.set(item, y)
      bottom.set(date, y + hour)
    }
  }
  return {
    positions,
    targets,
    ticks,
    nowTop,
    height: Math.max(((last - first) * hour) / 60 + extra + 40, ...bottom.values()),
  }
}
