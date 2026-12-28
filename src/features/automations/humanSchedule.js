// Plain-English schedule parser and normalizer. Lets people type schedules like
// "every weekday at 8am", "every Friday at 5pm", or "every 2 hours from 9am to
// 5pm on weekdays" while Cookie compiles them into the 5-field cron expression
// that cookie-web-automations stores and runs. Raw 5-field cron expressions are
// still accepted as a fallback for advanced schedules.

import { cronLabel, cronProblem, normalizeExpression } from './automationJobs'

const DAY_ALIASES = {
  sun: 0,
  sunday: 0,
  sundays: 0,
  mon: 1,
  monday: 1,
  mondays: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  tuesdays: 2,
  wed: 3,
  weds: 3,
  wednesday: 3,
  wednesdays: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  thursdays: 4,
  fri: 5,
  friday: 5,
  fridays: 5,
  sat: 6,
  saturday: 6,
  saturdays: 6,
}

const CRON_TOKEN =
  /^(?:\*|[\d*,/-]+|(?:sun|mon|tue|wed|thu|fri|sat|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?:[,-](?:sun|mon|tue|wed|thu|fri|sat|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|\d+))*)$/

const UNRECOGNIZED_PROBLEM =
  'Try a schedule like “every weekday at 8am”, “every day at 9:30am”, “every Friday at 5pm”, or “every 2 hours from 9am to 5pm”'

const SUB_HOURLY_PROBLEM =
  'An automation runs at most once an hour. Try “every hour” or “every 2 hours”'

function looksLikeCron(normalized) {
  const parts = normalized.split(' ').filter(Boolean)
  if (!parts.length) return false
  if (parts.length === 5 && parts.every((part) => CRON_TOKEN.test(part))) return true
  if (
    parts.length >= 4 &&
    parts.length <= 6 &&
    parts.every((part) => CRON_TOKEN.test(part)) &&
    parts.some((part) => part.includes('*') || part.includes('/'))
  ) {
    return true
  }
  return false
}

function parseTimeToken(raw, { allowBareHour = false } = {}) {
  const text = raw.trim().toLowerCase()
  if (text === 'midnight') return { hour: 0, minute: 0 }
  if (text === 'noon' || text === 'midday') return { hour: 12, minute: 0 }

  const twelve = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/.exec(text)
  if (twelve) {
    const h = Number(twelve[1])
    const m = twelve[2] === undefined ? 0 : Number(twelve[2])
    if (h < 1 || h > 12 || m < 0 || m > 59) return null
    const hour = h === 12 ? (twelve[3] === 'am' ? 0 : 12) : twelve[3] === 'pm' ? h + 12 : h
    return { hour, minute: m }
  }

  const twentyFour = /^(\d{1,2}):(\d{2})$/.exec(text)
  if (twentyFour) {
    const hour = Number(twentyFour[1])
    const minute = Number(twentyFour[2])
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null
    return { hour, minute }
  }

  if (allowBareHour) {
    const bare = /^(\d{1,2})$/.exec(text)
    if (bare) {
      const hour = Number(bare[1])
      if (hour < 0 || hour > 23) return null
      return { hour, minute: 0 }
    }
  }
  return null
}

function parseTimeList(raw) {
  const parts = raw
    .split(/\s*(?:,|\band\b)\s*/i)
    .map((part) => part.trim())
    .filter(Boolean)
  if (!parts.length) return null
  const times = parts.map((part) => parseTimeToken(part))
  if (times.some((time) => time === null)) return null
  const minute = times[0].minute
  if (times.some((time) => time.minute !== minute)) {
    return {
      error: 'Times on the same schedule must share the same minute (for example, “9am and 5pm”)',
    }
  }
  const hours = [...new Set(times.map((time) => time.hour))].sort((a, b) => a - b)
  return { minute, hours }
}

function formatDaySet(days) {
  if (days.size === 7) return '*'
  const sorted = [...days].sort((a, b) => a - b)
  if (sorted.length === 5 && sorted.join(',') === '1,2,3,4,5') return '1-5'
  if (sorted.length === 2 && sorted.join(',') === '0,6') return '0,6'
  return sorted.join(',')
}

function parseDaysClause(raw) {
  const cleaned = raw
    .trim()
    .replace(/^[,.\s]+|[,.\s]+$/g, '')
    .replace(/^(?:on|every|each)\s+/i, '')
    .trim()
  if (!cleaned) return null
  if (/^(?:day|days|everyday|daily|every\s+day)$/.test(cleaned)) return '*'
  if (/^(?:weekday|weekdays|every\s+weekday|workday|workdays|working\s+days)$/.test(cleaned)) {
    return '1-5'
  }
  if (/^(?:weekend|weekends|every\s+weekend)$/.test(cleaned)) return '0,6'

  const parts = cleaned
    .split(/\s*(?:,|\band\b)\s*/i)
    .map((part) => part.replace(/^(?:on|every|each)\s+/i, '').trim())
    .filter(Boolean)
  if (!parts.length) return null

  const days = new Set()
  for (const part of parts) {
    const range = /^([a-z]+)\s*(?:-|\bto\b|\bthrough\b|\bthru\b)\s*([a-z]+)$/.exec(part)
    if (range) {
      const start = DAY_ALIASES[range[1]]
      const end = DAY_ALIASES[range[2]]
      if (start === undefined || end === undefined) return null
      // Support Mon–Sun (1..0 wrapped as 1..7) as well as Mon–Fri (1..5).
      const target = end < start ? end + 7 : end
      for (let day = start; day <= target; day += 1) days.add(day % 7)
      continue
    }
    const single = DAY_ALIASES[part]
    if (single === undefined) return null
    days.add(single)
  }
  return days.size ? formatDaySet(days) : null
}

function parseDayOfMonthList(raw) {
  const parts = raw
    .split(/\s*(?:,|\band\b)\s*/i)
    .map((part) => part.replace(/^(?:the|day)\s+/i, '').trim())
    .filter(Boolean)
  if (!parts.length) return null
  const numbers = []
  for (const part of parts) {
    const match = /^(\d{1,2})(?:st|nd|rd|th)?$/.exec(part)
    if (!match) return null
    const value = Number(match[1])
    if (value < 1 || value > 31) return null
    numbers.push(value)
  }
  return [...new Set(numbers)].sort((a, b) => a - b).join(',')
}

function parseHourly(text) {
  // Optional leading days clause: "weekdays, every 2 hours from 9am to 5pm"
  let work = text
  let leadingDow = null
  const leadingMatch = /^([^,]+?),\s*(every\s+(?:\d+\s+)?hours?\b|hourly\b)([\s\S]*)$/.exec(work)
  if (leadingMatch) {
    const parsedDays = parseDaysClause(leadingMatch[1])
    if (parsedDays) {
      leadingDow = parsedDays
      work = `${leadingMatch[2]}${leadingMatch[3]}`
    }
  }

  const head = /^(?:hourly|every\s+(?:(\d+)\s+)?hours?)\b(.*)$/.exec(work)
  if (!head) return null
  const step = head[1] ? Number(head[1]) : 1
  if (!Number.isInteger(step) || step < 1 || step > 23) {
    return { expression: '', problem: 'The hour interval must be between 1 and 23' }
  }
  let rest = head[2].trim()
  let minute = 0
  let hourField = step === 1 ? '*' : `*/${step}`
  let dow = leadingDow ?? '*'

  // Optional "at 30 minutes past" / "at 15 past" / "at :15"
  const pastMatch = /^at\s+(?::(\d{2})|(\d{1,2})\s*(?:min(?:ute)?s?\s+)?past)\b(.*)$/.exec(rest)
  if (pastMatch) {
    const m = Number(pastMatch[1] ?? pastMatch[2])
    if (m < 0 || m > 59) return { expression: '', problem: 'Minutes must be between 0 and 59' }
    minute = m
    rest = pastMatch[3].trim()
  }

  // Optional "from 9am to 5pm" / "between 09:00 and 17:00"
  const rangeMatch =
    /^(?:from|between)\s+([^\s,]+(?:\s*[ap]m)?)\s+(?:to|and|-|until)\s+([^\s,]+(?:\s*[ap]m)?)\b(.*)$/.exec(
      rest,
    )
  if (rangeMatch) {
    const start = parseTimeToken(rangeMatch[1], { allowBareHour: true })
    const end = parseTimeToken(rangeMatch[2], { allowBareHour: true })
    if (!start || !end) return null
    if (start.minute !== end.minute) {
      return {
        expression: '',
        problem: 'Start and end times must share the same minute (for example, “9am to 5pm”)',
      }
    }
    if (start.hour > end.hour) {
      return {
        expression: '',
        problem: 'The start hour must be earlier than the end hour',
      }
    }
    minute = start.minute
    hourField =
      start.hour === end.hour
        ? String(start.hour)
        : step === 1
          ? `${start.hour}-${end.hour}`
          : `${start.hour}-${end.hour}/${step}`
    rest = rangeMatch[3].trim()
  }

  // Optional trailing days clause: ", weekdays" / "on weekdays" / "every day"
  if (rest) {
    const trailingDow = parseDaysClause(rest)
    if (!trailingDow) return null
    dow = trailingDow
  }

  return { expression: `${minute} ${hourField} * * ${dow}`, problem: null }
}

function parseMonthly(text) {
  if (/^(?:monthly|every\s+month)$/.test(text)) {
    return { expression: '0 9 1 * *', problem: null }
  }
  // "monthly at 9am" / "every month at 9am"
  const simple = /^(?:monthly|every\s+month)\s+at\s+(.+)$/.exec(text)
  if (simple) {
    const times = parseTimeList(simple[1])
    if (!times) return null
    if (times.error) return { expression: '', problem: times.error }
    return { expression: `${times.minute} ${times.hours.join(',')} 1 * *`, problem: null }
  }
  // "monthly on the 1st at 9am" / "every month on day 15 at 10:30am"
  const onDay = /^(?:monthly|every\s+month)\s+on\s+(.+?)(?:\s+at\s+(.+))?$/.exec(text)
  if (onDay) {
    const dom = parseDayOfMonthList(onDay[1])
    if (!dom) return null
    if (!onDay[2]) return { expression: `0 9 ${dom} * *`, problem: null }
    const times = parseTimeList(onDay[2])
    if (!times) return null
    if (times.error) return { expression: '', problem: times.error }
    return { expression: `${times.minute} ${times.hours.join(',')} ${dom} * *`, problem: null }
  }
  // "(on) the 1st of every month at 9am" / "1st and 15th of the month at 09:00"
  const ofMonth = /^(?:on\s+)?(.+?)\s+of\s+(?:every|each|the)\s+month(?:\s+at\s+(.+))?$/.exec(text)
  if (ofMonth) {
    const dom = parseDayOfMonthList(ofMonth[1])
    if (!dom) return null
    if (!ofMonth[2]) return { expression: `0 9 ${dom} * *`, problem: null }
    const times = parseTimeList(ofMonth[2])
    if (!times) return null
    if (times.error) return { expression: '', problem: times.error }
    return { expression: `${times.minute} ${times.hours.join(',')} ${dom} * *`, problem: null }
  }
  return null
}

function parsePartOfDay(text) {
  const match =
    /^(?:every\s+)?(morning|afternoon|evening|night)(?:\s+at\s+(.+))?$/.exec(text) ??
    /^(.+?)\s+(morning|afternoon|evening|night)s?(?:\s+at\s+(.+))?$/.exec(text)
  if (!match) return null

  const hasDays = match.length === 4
  const dow = hasDays ? parseDaysClause(match[1]) : '*'
  if (!dow) return null
  const period = hasDays ? match[2] : match[1]
  const timeText = hasDays ? match[3] : match[2]

  if (timeText) {
    const times = parseTimeList(timeText)
    if (!times) return null
    if (times.error) return { expression: '', problem: times.error }
    return { expression: `${times.minute} ${times.hours.join(',')} * * ${dow}`, problem: null }
  }
  const defaultHour =
    period === 'morning' ? 9 : period === 'afternoon' ? 14 : period === 'evening' ? 18 : 21
  return { expression: `0 ${defaultHour} * * ${dow}`, problem: null }
}

function parseDayAndTime(text) {
  // "<days> at <time(s)>"
  const daysFirst = /^(.+?)\s+at\s+(.+)$/.exec(text)
  if (daysFirst) {
    const dow = parseDaysClause(daysFirst[1])
    if (dow) {
      const times = parseTimeList(daysFirst[2])
      if (times?.error) return { expression: '', problem: times.error }
      if (times) {
        return { expression: `${times.minute} ${times.hours.join(',')} * * ${dow}`, problem: null }
      }
    }
  }

  // "(at) <time(s)> <days>" (e.g. "8am every weekday", "at 9:30am on weekdays", "9am daily")
  const timeFirst =
    /^(?:at\s+)?(.+?)\s+(?:(on|every|each)\s+.+|daily|everyday|weekdays?|weekends?)$/.exec(text)
  if (timeFirst) {
    const splitAt = text.indexOf(timeFirst[1]) + timeFirst[1].length
    const timePart = timeFirst[1].replace(/^at\s+/, '').trim()
    const daysPart = text.slice(splitAt).trim()
    const dow = parseDaysClause(daysPart)
    const times = parseTimeList(timePart)
    if (dow && times) {
      if (times.error) return { expression: '', problem: times.error }
      return { expression: `${times.minute} ${times.hours.join(',')} * * ${dow}`, problem: null }
    }
  }

  // Bare days without time: "daily", "every weekday", "every Monday" -> default 09:00
  const bareDays = parseDaysClause(text)
  if (bareDays) return { expression: `0 9 * * ${bareDays}`, problem: null }

  return null
}

/**
 * Parses a human-readable schedule (like "every weekday at 8am") OR a raw
 * 5-field cron expression into `{ expression, problem }`.
 */
export function parseSchedule(input) {
  const raw = String(input ?? '').trim()
  if (!raw) {
    return {
      expression: '',
      problem: 'Enter a schedule such as “every weekday at 8am” or “every day at 9:30am”',
    }
  }

  const normalizedCron = normalizeExpression(raw)
  if (looksLikeCron(normalizedCron)) {
    return { expression: normalizedCron, problem: cronProblem(normalizedCron) }
  }

  const text = raw
    .toLowerCase()
    .replaceAll(/[–—]/g, '-')
    .replaceAll(/\ba\.m\.?\b/g, 'am')
    .replaceAll(/\bp\.m\.?\b/g, 'pm')
    .replaceAll(/\s+/g, ' ')
    .replace(/\.$/, '')
    .trim()

  if (/\bevery\s+(?:\d+\s+)?min(?:ute)?s?\b/.test(text)) {
    return { expression: '', problem: SUB_HOURLY_PROBLEM }
  }

  const parsed =
    parseHourly(text) ?? parseMonthly(text) ?? parsePartOfDay(text) ?? parseDayAndTime(text)
  if (parsed) return parsed

  return { expression: '', problem: UNRECOGNIZED_PROBLEM }
}

/**
 * Formats a stored cron expression for display in the schedule input: plain
 * English whenever Cookie can read it, otherwise the cron expression itself.
 */
export function scheduleInputValue(expression) {
  const normalized = normalizeExpression(expression)
  return cronLabel(normalized) ?? normalized
}

/**
 * Normalizes equivalent cron day-of-week aliases (such as "fri" vs "5",
 * "mon-fri" vs "1-5", "7" vs "0") so unchanged schedules in Settings are not
 * treated as edits when displayed and re-parsed in human-readable form.
 */
export function canonicalCron(expression) {
  const normalized = normalizeExpression(expression)
  const fields = normalized.split(' ')
  if (fields.length !== 5) return normalized
  const [minute, hour, dom, month, dow] = fields
  if (dow === '*') return normalized

  const days = new Set()
  for (const part of dow.split(',')) {
    const ends = part.split('-')
    if (ends.length > 2) return normalized
    const read = (token) => {
      if (Object.hasOwn(DAY_ALIASES, token)) return DAY_ALIASES[token]
      if (/^[0-7]$/.test(token)) return Number(token)
      return null
    }
    const low = read(ends[0])
    const high = ends.length === 2 ? (ends[1] === '7' ? 7 : read(ends[1])) : low
    if (low === null || high === null || low > high) return normalized
    for (let day = low; day <= high; day += 1) days.add(day % 7)
  }
  return `${minute} ${hour} ${dom} ${month} ${formatDaySet(days)}`
}
