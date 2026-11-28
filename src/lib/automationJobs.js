// The automations that can be set up on Create Automation, and how a schedule
// is written and read. Each job's `handler` is a built-in job of the
// cookie-web-automations Worker (its src/handlers.js); a schedule is that
// Worker's trigger, in one of two shapes:
//   { type: 'schedule', time: 'HH:MM', days, timeZone }
//   { type: 'interval', intervalHours, startHour, endHour, days, timeZone }

export const AUTOMATION_JOBS = [
  {
    handler: 'reschedule_overdue',
    title: 'Reschedule Overdue Tasks to Today',
    description:
      'Moves every overdue task to today. Repeating schedules and times stay as they are, and tasks synced from Todoist are not moved.',
    icon: 'task_alt',
    defaultTime: '00:00',
  },
]

// Automations Cookie schedules itself (the Worker's src/systemAutomations.js).
// Each is listed and can be run, but its schedule and its switch are a
// setting on the page named here, so the Dashboard links there instead of
// offering an On switch or a bin.
const SYSTEM_AUTOMATIONS = {
  todoist_sync: { settings: '/settings/todoist', where: 'Settings, Todoist' },
  ai_today: { settings: '/settings/ai-today', where: 'Settings, AI Today' },
}

export function systemAutomation(automation) {
  if (!automation?.system) return null
  return Object.hasOwn(SYSTEM_AUTOMATIONS, automation.handler)
    ? SYSTEM_AUTOMATIONS[automation.handler]
    : { settings: '/settings', where: 'Settings' }
}

export function automationJob(handler) {
  return AUTOMATION_JOBS.find((job) => job.handler === handler) ?? null
}

// Monday first, as the calendar shows a week.
export const SCHEDULE_DAYS = [
  { id: 'mon', label: 'Mon' },
  { id: 'tue', label: 'Tue' },
  { id: 'wed', label: 'Wed' },
  { id: 'thu', label: 'Thu' },
  { id: 'fri', label: 'Fri' },
  { id: 'sat', label: 'Sat' },
  { id: 'sun', label: 'Sun' },
]

const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri']
const WEEKEND = ['sat', 'sun']

// The zone the person is in, which is the one a new schedule keeps time in.
export function localTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

export function scheduleTrigger({ time, days, timeZone = localTimeZone() }) {
  return {
    type: 'schedule',
    time,
    days: SCHEDULE_DAYS.map((day) => day.id).filter((id) => days.includes(id)),
    timeZone,
  }
}

function sameDays(days, expected) {
  return days.length === expected.length && expected.every((id) => days.includes(id))
}

// The days a trigger runs on: one of the named sets, or the days listed.
function daysOf(trigger) {
  const days = SCHEDULE_DAYS.filter((day) => (trigger?.days ?? []).includes(day.id))
  const ids = days.map((day) => day.id)
  if (ids.length === SCHEDULE_DAYS.length) return { named: 'Every day' }
  if (sameDays(ids, WEEKDAYS)) return { named: 'Weekdays' }
  if (sameDays(ids, WEEKEND)) return { named: 'Weekends' }
  return { list: days.map((day) => day.label).join(', ') }
}

const hourLabel = (hour) => `${String(hour).padStart(2, '0')}:00`

// "Every day at 00:00", "Weekdays at 07:30", "Mon, Wed at 09:00"; for an
// interval, "Every hour from 07:00 to 20:00, every day" or "Every 2 hours
// from 09:00 to 19:00, Mon, Wed".
export function scheduleLabel(trigger) {
  const { named, list } = daysOf(trigger)
  if (trigger?.type !== 'interval') return `${named ?? list} at ${trigger?.time ?? ''}`
  const every = trigger.intervalHours === 1 ? 'Every hour' : `Every ${trigger.intervalHours} hours`
  // A named set reads as words in the middle of the line; day names keep
  // their capitals.
  const on = named ? named.toLowerCase() : list
  return `${every} from ${hourLabel(trigger.startHour)} to ${hourLabel(trigger.endHour)}, ${on}`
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

// An automation's schedule line on the Dashboard: "Every day at 00:00 · Next
// run Sun 29 Nov, 00:00", or that it is switched off. The schedule keeps
// time in the zone saved with it, so the next run is written in that zone
// too and the two always agree; the zone is named whenever the person is
// somewhere else, where neither time is their local one.
export function automationWhen(automation, zone = localTimeZone()) {
  const trigger = automation.trigger
  const parts = [scheduleLabel(trigger)]
  if (!automation.enabled) parts.push('Switched off')
  else {
    const next = formatMoment(automation.nextRunAt, trigger?.timeZone)
    if (next) parts.push(`Next run ${next}`)
  }
  if (trigger?.timeZone && trigger.timeZone !== zone) parts.push(`${trigger.timeZone} time`)
  return parts.join(' · ')
}
