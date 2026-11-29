// How an automation is written and read. An automation is a name, an AI Task
// (`instruction`, carried out by a model on every run) and a schedule: the
// cookie-web-automations Worker's trigger,
//   { type: 'cron', expression: 'minute hour day-of-month month day-of-week', timeZone }
// where the minute is a single number, so an automation runs at most once an
// hour.

// Starting points a Templates card can fill the form in with (?job=<id>).
/** @internal */
export const AUTOMATION_JOBS = [
  {
    id: 'reschedule_overdue',
    title: 'Reschedule Overdue Tasks to Today',
    description:
      'Moves every overdue task to today. Repeating schedules and times stay as they are, and tasks synced from Todoist are not moved.',
    icon: 'task_alt',
    instruction: 'Move every overdue task to today.',
    expression: '0 0 * * *',
  },
]

export function automationJob(id) {
  return AUTOMATION_JOBS.find((job) => job.id === id) ?? null
}

// What a new automation's schedule starts as: every day at 09:00.
export const DEFAULT_EXPRESSION = '0 9 * * *'

// The zone the person is in, which is the one a new schedule keeps time in.
export function localTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

// As the Worker stores an expression: lower case, single spaces.
export function normalizeExpression(expression) {
  return String(expression ?? '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .join(' ')
}

export function cronTrigger(expression, timeZone = localTimeZone()) {
  return { type: 'cron', expression: normalizeExpression(expression), timeZone }
}

// The two mistakes worth catching before a save, in the Worker's own words;
// null when neither applies. Anything else is left to the Worker, which
// reads the whole expression and says what is wrong with it.
export function cronProblem(expression) {
  const fields = normalizeExpression(expression).split(' ')
  if (fields.length !== 5) {
    return 'A schedule is five cron fields: minute, hour, day of month, month and day of week'
  }
  if (!/^\d{1,2}$/.test(fields[0]) || Number(fields[0]) > 59) {
    return 'The minute must be one number from 0 to 59: an automation runs at most once an hour'
  }
  return null
}

const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
// Monday first, as the calendar shows a week.
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]

// A whole number from `min` to `max` written as digits, or null.
function wholeNumber(text, min, max) {
  if (!/^\d{1,2}$/.test(text)) return null
  const value = Number(text)
  return value >= min && value <= max ? value : null
}

function dayNumber(text) {
  const named = DAY_NAMES.indexOf(text)
  if (named !== -1) return named
  const value = wholeNumber(text, 0, 7)
  return value === null ? null : value % 7
}

// The days a day-of-week field names, Sunday as 0; null for anything this
// reading does not follow (steps, or a range that runs backwards).
function weekDays(field) {
  if (field === '*') return new Set([0, 1, 2, 3, 4, 5, 6])
  const days = new Set()
  for (const part of field.split(',')) {
    const ends = part.split('-')
    if (ends.length > 2) return null
    const low = dayNumber(ends[0])
    // 7 is Sunday too, so a range may end on it: 1-7 is Monday to Sunday.
    const high = ends.length === 2 ? (ends[1] === '7' ? 7 : dayNumber(ends[1])) : low
    if (low === null || high === null || low > high) return null
    for (let day = low; day <= high; day += 1) days.add(day % 7)
  }
  return days
}

function sameDays(days, expected) {
  return days.size === expected.length && expected.every((day) => days.has(day))
}

// "Every day", "Weekdays", "Weekends", or the days listed: "Mon, Wed".
function daysOf(days) {
  if (days.size === 7) return { named: 'Every day' }
  if (sameDays(days, [1, 2, 3, 4, 5])) return { named: 'Weekdays' }
  if (sameDays(days, [0, 6])) return { named: 'Weekends' }
  return {
    list: WEEK_ORDER.filter((day) => days.has(day))
      .map((day) => DAY_LABELS[day])
      .join(', '),
  }
}

// An hour field as one of the shapes read here: a list of hours, or every
// `step` hours from `start` to `end` (the last hour it really runs at).
function hoursOf(field) {
  if (field === '*') return { every: true }
  if (/^[\d,]+$/.test(field)) {
    const hours = field.split(',').map((text) => wholeNumber(text, 0, 23))
    if (hours.some((hour) => hour === null)) return null
    return { at: [...new Set(hours)].sort((a, b) => a - b) }
  }
  const match = /^(\*|\d{1,2}(?:-\d{1,2})?)(?:\/(\d{1,2}))?$/.exec(field)
  if (!match) return null
  const step = match[2] === undefined ? 1 : wholeNumber(match[2], 1, 23)
  const [lowText, highText] = match[1] === '*' ? ['0', '23'] : match[1].split('-')
  const low = wholeNumber(lowText, 0, 23)
  // A lone number with a step runs to the end of the day: 9/2 is 9-23/2.
  const high = highText === undefined ? 23 : wholeNumber(highText, 0, 23)
  if (step === null || low === null || high === null || low > high) return null
  return { step, start: low, end: low + Math.floor((high - low) / step) * step }
}

const clock = (hour, minute) =>
  `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`

function listed(items) {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
}

// A cron expression in plain words: "Every day at 06:30", "Every hour from
// 07:00 to 20:00, every day", "Every 2 hours from 09:00 to 19:00, weekdays",
// "Every hour". Null for any expression it does not fully follow, such as one
// that names days of the month or months: a schedule is never described
// wrongly, only not described.
export function cronLabel(expression) {
  const fields = normalizeExpression(expression).split(' ')
  if (fields.length !== 5) return null
  const [minuteField, hourField, dayOfMonth, month, dayOfWeek] = fields
  const minute = wholeNumber(minuteField, 0, 59)
  if (minute === null || dayOfMonth !== '*' || month !== '*') return null
  const hours = hoursOf(hourField)
  const days = weekDays(dayOfWeek)
  if (!hours || !days) return null
  const { named, list } = daysOf(days)
  // A named set reads as words in the middle of the line; day names keep
  // their capitals.
  const on = named ? named.toLowerCase() : list

  if (hours.every) {
    const past = minute ? ` at ${minute} minute${minute === 1 ? '' : 's'} past` : ''
    return `Every hour${past}${days.size === 7 ? '' : `, ${on}`}`
  }
  if (hours.at) {
    return `${named ?? list} at ${listed(hours.at.map((hour) => clock(hour, minute)))}`
  }
  if (hours.start === hours.end) return `${named ?? list} at ${clock(hours.start, minute)}`
  const every = hours.step === 1 ? 'Every hour' : `Every ${hours.step} hours`
  return `${every} from ${clock(hours.start, minute)} to ${clock(hours.end, minute)}, ${on}`
}

const MOMENT = {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
}
const momentFormats = new Map()

function momentFormat(timeZone) {
  if (!momentFormats.has(timeZone)) {
    let format
    try {
      format = new Intl.DateTimeFormat('en-GB', { ...MOMENT, timeZone })
    } catch {
      // A zone this browser does not know: the person's own.
      format = new Intl.DateTimeFormat('en-GB', MOMENT)
    }
    momentFormats.set(timeZone, format)
  }
  return momentFormats.get(timeZone)
}

// "Sun 29 Nov, 00:00"; '' for no time or a bad one. In `timeZone` when given
// (a schedule's own zone), otherwise in the zone the person is in.
export function formatMoment(value, timeZone) {
  const date = new Date(value ?? NaN)
  return Number.isNaN(date.getTime()) ? '' : momentFormat(timeZone).format(date)
}

// A schedule in words, or the expression itself when it is not one of the
// shapes cronLabel reads.
/** @internal */
export function scheduleText(trigger) {
  return cronLabel(trigger?.expression) ?? trigger?.expression ?? ''
}

// An automation's schedule line on the Dashboard: "Every day at 00:00 · Next
// run Sun 29 Nov, 00:00", or that it is switched off. The schedule keeps
// time in the zone saved with it, so the next run is written in that zone
// too and the two always agree; the zone is named whenever the person is
// somewhere else, where neither time is their local one.
export function automationWhen(automation, zone = localTimeZone()) {
  const trigger = automation.trigger
  const parts = [scheduleText(trigger)]
  if (!automation.enabled) parts.push('Switched off')
  else {
    const next = formatMoment(automation.nextRunAt, trigger?.timeZone)
    if (next) parts.push(`Next run ${next}`)
  }
  if (trigger?.timeZone && trigger.timeZone !== zone) parts.push(`${trigger.timeZone} time`)
  return parts.join(' · ')
}
