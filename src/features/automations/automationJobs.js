// How an automation is written and read. An automation is a name, an AI Task
// (`instruction`, carried out by a model on every run) and a schedule: the
// cookie-web-automations Worker's trigger,
//   { type: 'cron', expression: 'minute hour day-of-month month day-of-week', timeZone }
// where the minute is a single number, so an automation runs at most once an
// hour.

// Starting points a Templates card can fill the form in with (?job=<id>):
// one for each template. The Worker runs a schedule at most once an hour, so
// a template that reacts to something (a starred email, a meeting coming up)
// is written as a check on a schedule.
/** @internal */
export const AUTOMATION_JOBS = [
  {
    id: 'morning_digest',
    title: 'Morning Digest of Mail and Calendar',
    icon: 'mail',
    instruction:
      'Write one short morning briefing: the mail that arrived since yesterday evening, with what each message needs from me, today’s calendar events in order, and the tasks due today. Save it as a document titled “Morning Digest” with today’s date.',
    expression: '0 7 * * *',
  },
  {
    id: 'time_block_tasks',
    title: 'Time Block Tasks by Calendar Availability',
    icon: 'calendar_month',
    instruction:
      'Look at the tasks due today and at today’s calendar. Add a calendar event for each task in a free block during working hours, as long as the task’s estimate, or 30 minutes when it has none. Do not move or overlap existing events, and skip a task that already has a block today.',
    expression: '30 7 * * *',
  },
  {
    id: 'reschedule_overdue',
    title: 'Reschedule Overdue Tasks to Today',
    icon: 'task_alt',
    instruction: 'Move every overdue task to today.',
    expression: '0 0 * * *',
  },
  {
    id: 'starred_mail_to_tasks',
    title: 'Starred Emails to Tasks',
    icon: 'mail',
    instruction:
      'For each starred email that does not yet have a task linking to it, add a task titled with what the email asks for, with a link back to the message and a due date read from what it asks for. Leave the due date empty when the email names none.',
    expression: '0 * * * *',
  },
  {
    id: 'eye_break',
    title: '20/20/20: Eye Break Reminder',
    icon: 'notifications',
    instruction:
      'Send a push notification: “Eye break: look at something 20 feet away for 20 seconds.”',
    expression: '0 9-17 * * 1-5',
  },
  {
    id: 'important_sender',
    title: 'Alert Me When Someone Important Writes',
    icon: 'mail',
    instruction:
      'Check the mail that arrived in the last hour. For each message from a sender marked as important, send a push notification with the sender’s name and the subject. Do nothing for any other mail.',
    expression: '0 * * * *',
  },
  {
    id: 'follow_up_unanswered',
    title: 'Follow Up on Unanswered Sent Mail',
    icon: 'mail',
    instruction:
      'Find the emails I sent three days ago that ask a question and have had no reply. For each one, add a task due today to chase it, with a link back to the message. Skip any that already has such a task.',
    expression: '0 9 * * *',
  },
  {
    id: 'newsletter_roundup',
    title: 'Weekly Newsletter Round-Up',
    icon: 'mail',
    instruction:
      'Collect the newsletters that arrived in the last seven days into one document titled “Newsletter Round-Up” with today’s date: for each, its headline and a summary of two or three sentences. Then mark those newsletters done.',
    expression: '0 16 * * 5',
  },
  {
    id: 'receipts_to_document',
    title: 'File Receipts in a Monthly Document',
    icon: 'description',
    instruction:
      'Find the receipts and invoices that arrived by email in the last day. Add each one’s sender, amount and date as a line in this month’s expenses document, creating the document if it is not there yet. Skip any already listed.',
    expression: '0 18 * * *',
  },
  {
    id: 'meeting_prep',
    title: 'Meeting Prep Notes',
    icon: 'calendar_month',
    instruction:
      'For each meeting that starts in the next two hours and has no prep notes yet, write a notes document: who is attending and a summary of the recent mail from each of them. Link the document from the event.',
    expression: '0 7-18 * * 1-5',
  },
  {
    id: 'week_ahead',
    title: 'Week Ahead Briefing',
    icon: 'calendar_month',
    instruction:
      'Write a briefing for the coming week as a document titled “Week Ahead” with Monday’s date: each day’s events and the tasks due that day. Flag the days that are already full.',
    expression: '0 18 * * 0',
  },
  {
    id: 'weekly_review',
    title: 'Weekly Review Document',
    icon: 'task_alt',
    instruction:
      'Write a weekly review as a document titled “Weekly Review” with today’s date: the tasks I completed this week, and the tasks that were due this week and are still open.',
    expression: '0 15 * * 5',
  },
  {
    id: 'stale_task_sweep',
    title: 'Sweep Stale Tasks to Someday',
    icon: 'task_alt',
    instruction:
      'Find the open tasks that have not been changed for sixty days and put them off to Someday. Leave repeating tasks and tasks with a due date still to come as they are.',
    expression: '0 9 1 * *',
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

export function isEventTrigger(trigger) {
  return trigger?.type === 'event'
}

export function isChainTrigger(trigger) {
  return isEventTrigger(trigger) && trigger?.event === 'automation_succeeded'
}

export function chainTrigger({ sourceAutomationId = '', timeZone = localTimeZone() } = {}) {
  return {
    type: 'event',
    event: 'automation_succeeded',
    sourceAutomationId: String(sourceAutomationId ?? '').trim(),
    timeZone,
  }
}

export function eventTrigger({
  event = 'email_received',
  from = '',
  subject = '',
  label = '',
  timeZone = localTimeZone(),
} = {}) {
  const clean = (value, max) =>
    String(value ?? '')
      .trim()
      .slice(0, max)
  const trigger = { type: 'event', event, timeZone }
  const f = clean(from, 200)
  const s = clean(subject, 200)
  const l = clean(label, 100)
  if (f) trigger.from = f
  if (s) trigger.subject = s
  if (l) trigger.label = l
  return trigger
}

export function eventTriggerLabel(trigger, automations = []) {
  if (isChainTrigger(trigger)) {
    const source = Array.isArray(automations)
      ? automations.find((row) => row.id === trigger.sourceAutomationId)
      : null
    return source ? `After “${source.name}” succeeds` : 'After another automation succeeds'
  }
  const parts = ['When an email arrives']
  if (trigger?.from) parts.push(`from “${trigger.from}”`)
  if (trigger?.subject) parts.push(`mentioning “${trigger.subject}”`)
  if (trigger?.label) parts.push(`labeled “${trigger.label}”`)
  return parts.join(' ')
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

function ordinal(day) {
  const mod100 = day % 100
  if (mod100 >= 11 && mod100 <= 13) return `${day}th`
  const suffix = day % 10 === 1 ? 'st' : day % 10 === 2 ? 'nd' : day % 10 === 3 ? 'rd' : 'th'
  return `${day}${suffix}`
}

function monthDays(field) {
  if (!/^[\d,]+$/.test(field)) return null
  const days = field.split(',').map((text) => wholeNumber(text, 1, 31))
  if (days.some((day) => day === null)) return null
  return [...new Set(days)].sort((a, b) => a - b)
}

// A cron expression in plain words: "Every day at 06:30", "Every hour from
// 07:00 to 20:00, every day", "Every 2 hours from 09:00 to 19:00, weekdays",
// "Monthly on the 1st at 09:00", "Every hour". Null for any expression it does
// not fully follow, such as one that names months: a schedule is never
// described wrongly, only not described.
export function cronLabel(expression) {
  const fields = normalizeExpression(expression).split(' ')
  if (fields.length !== 5) return null
  const [minuteField, hourField, dayOfMonth, month, dayOfWeek] = fields
  const minute = wholeNumber(minuteField, 0, 59)
  if (minute === null || month !== '*') return null
  const hours = hoursOf(hourField)
  if (!hours) return null
  if (dayOfMonth !== '*') {
    if (dayOfWeek !== '*' || !hours.at) return null
    const doms = monthDays(dayOfMonth)
    if (!doms) return null
    return `Monthly on the ${listed(doms.map(ordinal))} at ${listed(hours.at.map((hour) => clock(hour, minute)))}`
  }
  const days = weekDays(dayOfWeek)
  if (!days) return null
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
export function automationWhen(automation, zone = localTimeZone(), automations = []) {
  const trigger = automation.trigger
  if (isEventTrigger(trigger)) {
    const parts = [eventTriggerLabel(trigger, automations)]
    if (!automation.enabled) parts.push('Switched off')
    return parts.join(' · ')
  }
  const parts = [scheduleText(trigger)]
  if (!automation.enabled) parts.push('Switched off')
  else {
    const next = formatMoment(automation.nextRunAt, trigger?.timeZone)
    if (next) parts.push(`Next run ${next}`)
  }
  if (trigger?.timeZone && trigger.timeZone !== zone) parts.push(`${trigger.timeZone} time`)
  return parts.join(' · ')
}
