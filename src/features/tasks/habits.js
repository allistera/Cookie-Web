import { addDays } from './taskFilters.js'
import { formatDay } from './taskSchedule.js'

export const WEEKDAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
]

const weekday = (date) => new Date(date).getUTCDay() || 7

function repeatLabel({ days, paused }) {
  if (paused) return 'Paused'
  if (days.length === 7) return 'Every day'
  if (days.join() === '1,2,3,4,5') return 'Weekdays'
  if (days.join() === '6,7') return 'Weekends'
  return days.map((day) => WEEKDAYS[day - 1].slice(0, 3)).join(', ')
}

export function scheduleLabel(schedule, today) {
  const label = repeatLabel(schedule)
  return schedule.from > today ? label + ' from ' + formatDay(schedule.from, today) : label
}

export function isHabitDue(schedules, date) {
  const rule = schedules.findLast((entry) => entry.from <= date)
  return Boolean(rule && !rule.paused && rule.days.includes(weekday(date)))
}

// Find the last scheduled day on or before 'through'. Jump across rest days
// and entire pauses, even if a routine has years of sparse history.
function lastDue(schedules, through) {
  for (let i = schedules.length - 1; i >= 0; i--) {
    const { from, days, paused } = schedules[i]
    if (through < from) continue
    if (!paused) {
      const current = weekday(through)
      const distance = Math.min(...days.map((day) => (current - day + 7) % 7))
      const candidate = addDays(through, -distance)
      if (candidate >= from) return candidate
    }
    through = addDays(from, -1)
  }
  return null
}

export function habitProgress({ schedules, completions }, today) {
  let current = 0
  let best = 0
  let total = 0
  let previous = null
  // The API returns unique, ascending local dates. A change of timezone
  // can temporarily put a saved check-in ahead of this browser's date.
  for (const date of completions) {
    if (date > today) break
    const consecutive = previous && lastDue(schedules, addDays(date, -1)) === previous
    current = consecutive ? current + 1 : 1
    best = Math.max(best, current)
    total++
    previous = date
  }
  // An unfinished day only breaks the streak once the day is over.
  const done = previous === today
  if (!done && previous !== lastDue(schedules, addDays(today, -1))) current = 0
  return { current, best, total, done, due: isHabitDue(schedules, today) }
}

// Every habit with its progress, under the heading it belongs to. One paused
// after today's check-in is still due today: its pause starts tomorrow.
export function habitGroups(habits, today) {
  const groups = { due: [], rest: [], paused: [] }
  for (const habit of habits) {
    const row = { habit, schedule: habit.schedules.at(-1), ...habitProgress(habit, today) }
    if (row.due) groups.due.push(row)
    else if (row.schedule.paused) groups.paused.push(row)
    else groups.rest.push(row)
  }
  return groups
}

export function habitDay(habit, date, today) {
  if (!isHabitDue(habit.schedules, date)) return 'off'
  if (date > today) return 'future'
  if (habit.completions.includes(date)) return 'completed'
  return date === today ? 'due' : 'missed'
}
