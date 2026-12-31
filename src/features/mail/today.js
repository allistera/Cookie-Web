import { parseCookieLink } from '../documents/documentLinks'
import { addDays, dateFromIso } from '../tasks/taskSchedule'
import { isSomeday } from '../tasks/taskSomeday'
import { commitmentPerson } from '../tasks/commitmentPerson'
import {
  minutesToTimeString as time,
  SNAP_MINUTES,
  timeStringToMinutes,
} from '../../utils/calendarTime'

const LIVE_CODE_WINDOW_MS = 15 * 60 * 1000
const SOON_WINDOW_MINUTES = 15
const DEFAULT_TASK_DURATION_MINUTES = 30

const dayMonth = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' })
const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long' })
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const numbers = [
  'No',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
]

export function attentionHeading(count) {
  if (!count) return "You're all caught up."
  if (count === 1) return 'One thing needs you.'
  return `${numbers[count] ?? count} things need you.`
}

// Task and commitment deadlines are calendar dates. Parsing a date-only
// string as a UTC instant can change the day on the user's clock.
function deadline(value) {
  const date = value?.slice(0, 10)
  return dateFromIso(date) && !isSomeday(date) ? date : null
}

export function dueLabel(date, today) {
  if (!date) return 'No due date'
  if (date === today) return 'Due today'
  const local = dateFromIso(date)
  if (date > today && date <= addDays(today, 6)) return `Due ${weekday.format(local)}`
  const year = date.slice(0, 4) === today.slice(0, 4) ? '' : ` ${local.getFullYear()}`
  return `Due ${dayMonth.format(local)}${year}`
}

function relativeTimeLabel(iso, now) {
  const timestamp = Date.parse(iso ?? '')
  if (!Number.isFinite(timestamp)) return 'Just now'
  const diffMinutes = Math.max(0, Math.floor((now.getTime() - timestamp) / 60_000))
  if (diffMinutes < 1) return 'Just now'
  if (diffMinutes < 60) return `${diffMinutes} min ago`
  if (diffMinutes < 24 * 60) return `${Math.floor(diffMinutes / 60)} hr ago`
  return clock.format(new Date(timestamp))
}

/** @internal */
export function copyableCode(code) {
  return String(code ?? '').replace(/\s+/g, '')
}

// Fresh one-time verification codes. Automatically expire off Today once
// LIVE_CODE_WINDOW_MS has elapsed on the live clock.
export function liveCodes(codes, now, handledMessages = new Set()) {
  const nowMs = now.getTime()
  const result = []
  for (const entry of Array.isArray(codes) ? codes : []) {
    if (!entry?.message_id || handledMessages.has(entry.message_id)) continue
    const receivedMs = Date.parse(entry.received_at ?? '')
    if (Number.isFinite(receivedMs) && nowMs - receivedMs > LIVE_CODE_WINDOW_MS) continue
    result.push({
      key: `code:${entry.message_id}`,
      messageId: entry.message_id,
      sender: entry.from_name || entry.from_address || 'Verification',
      subject: entry.subject || 'Verification code',
      code: entry.code ? String(entry.code) : null,
      copyValue: entry.code ? copyableCode(entry.code) : '',
      snippet: entry.snippet || '',
      receivedAt: entry.received_at ?? null,
      age: relativeTimeLabel(entry.received_at, now),
    })
  }
  return result
}

function linkedTaskIdOf(event) {
  if (event?.kind === 'task' && event.taskId) return event.taskId
  const description = String(event?.description ?? '').trim()
  if (!description) return null
  let path = description
  const origin = globalThis.location?.origin
  if (origin && description.startsWith(`${origin}/tasks?`)) {
    path = description.slice(origin.length)
  } else if (/^https?:\/\/[^/]+\/tasks\?/.test(description)) {
    try {
      const parsed = new URL(description)
      path = `${parsed.pathname}${parsed.search}`
    } catch {
      return null
    }
  }
  const parsed = parseCookieLink(path)
  return parsed?.type === 'task' ? parsed.id : null
}

// Maps task id -> scheduled start time (HH:MM or 'All day') for tasks already
// placed on today's calendar via a linked calendar event.
function linkedTaskTimes(events) {
  const map = new Map()
  for (const event of Array.isArray(events) ? events : []) {
    const taskId = linkedTaskIdOf(event)
    if (!taskId) continue
    const label = event.allDay ? 'All day' : String(event.start ?? '').slice(0, 5)
    if (!map.has(taskId) || (label && label < map.get(taskId))) map.set(taskId, label)
  }
  return map
}

// Converts built-in tasks that already have a due_time today into timeline
// entries so Today's calendar reflects timed tasks alongside calendar events.
function todayTaskEvents(tasks, day, existingEvents = []) {
  if (!day) return []
  const linked = linkedTaskTimes(existingEvents)
  const items = []
  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (task.source !== 'task') continue
    if (task.completedAt || task.completed_at || task.done) continue
    if (deadline(task.due_date) !== day || !task.due_time) continue
    if (linked.has(task.id)) continue
    items.push({
      id: `task:${task.id}`,
      kind: 'task',
      taskId: task.id,
      title: task.content,
      date: day,
      start: String(task.due_time).slice(0, 5),
      duration:
        Number(task.duration_minutes) > 0
          ? Number(task.duration_minutes)
          : DEFAULT_TASK_DURATION_MINUTES,
      allDay: false,
    })
  }
  return items
}

export function combineTodayEvents(calendarEvents, tasks, day) {
  const taskEvents = todayTaskEvents(tasks, day, calendarEvents)
  if (!taskEvents.length) return calendarEvents
  return [...calendarEvents, ...taskEvents].sort(
    (left, right) =>
      Number(Boolean(right.allDay)) - Number(Boolean(left.allDay)) ||
      String(left.start).localeCompare(String(right.start)) ||
      String(left.title).localeCompare(String(right.title)),
  )
}

function liveMailLabel(entry, now) {
  if (entry.reason === 'follow_up') return 'Follow-up due'
  if (entry.reason === 'snoozed') return 'Back in inbox'
  return now ? relativeTimeLabel(entry.sent_at, now) : 'Just arrived'
}

// A digest entry often summarises the same message as a gathered action,
// promise, or live mail row. Keep separate promises/tasks intact, but count
// that source email only once. A converted commitment already has a real task.
export function todayRows(
  tasks,
  commitments,
  digest,
  {
    today = null,
    events = [],
    liveMail = [],
    liveCodeIds = new Set(),
    now = null,
    calendarReady = false,
  } = {},
) {
  const rows = []
  const messages = new Set(liveCodeIds)
  const linked = linkedTaskTimes(events)
  for (const task of tasks) {
    if (task.completedAt || task.completed_at || task.done || isSomeday(task.due_date)) continue
    if (task.message_id) messages.add(task.message_id)
    const due = deadline(task.due_date)
    const scheduledTime =
      task.source === 'task'
        ? (today && due === today && task.due_time ? String(task.due_time).slice(0, 5) : null) ||
          linked.get(task.id) ||
          null
        : null
    const unscheduledToday = Boolean(
      today && calendarReady && task.source === 'task' && due && due <= today && !scheduledTime,
    )
    rows.push({
      key: `task:${task.id}`,
      title: task.content,
      summary: task.description || task.message_subject || '',
      due,
      messageId: task.message_id,
      task,
      scheduledTime,
      unscheduledToday,
      durationMinutes: Number(task.duration_minutes) > 0 ? Number(task.duration_minutes) : null,
    })
  }
  for (const commitment of commitments) {
    const { message, quote, dueOn } = commitment
    if (commitment.status !== 'open' || commitment.taskId) continue
    messages.add(message.id)
    const person = commitmentPerson(message)
    rows.push({
      key: `commitment:${commitment.id}`,
      title: message.subject || quote,
      summary: `${message.is_sent ? 'You promised' : 'Waiting on'} ${person}. ${quote}`,
      due: deadline(dueOn),
      messageId: message.id,
      commitment,
    })
  }
  for (const mail of Array.isArray(liveMail) ? liveMail : []) {
    if (!mail?.message_id || messages.has(mail.message_id)) continue
    messages.add(mail.message_id)
    const sender = mail.from_name || mail.from_address || ''
    rows.push({
      key: `mail:${mail.message_id}`,
      title: mail.subject || 'No subject',
      summary: mail.preview || (sender ? `From ${sender}.` : ''),
      sender,
      due: null,
      messageId: mail.message_id,
      live: true,
      liveReason: mail.reason || 'important',
      liveLabel: liveMailLabel(mail, now),
      sortAt: Date.parse(mail.sort_at ?? mail.sent_at ?? '') || 0,
      item: { message_id: mail.message_id, unread: Boolean(mail.unread), done: false },
    })
  }
  for (const topic of digest?.topics ?? []) {
    for (const item of topic.items) {
      if (item.done || messages.has(item.message_id)) continue
      messages.add(item.message_id)
      rows.push({
        key: `mail:${item.message_id}`,
        title: item.headline,
        summary: item.note || topic.title,
        due: deadline(item.due_date),
        messageId: item.message_id,
        item,
      })
    }
  }

  const hasLiveContext = Boolean(today || liveMail.length)
  if (!hasLiveContext) {
    return rows.sort((a, b) => (a.due || 'z').localeCompare(b.due || 'z'))
  }

  const rank = (row) => {
    if (row.live) return 0
    if (row.unscheduledToday) return 1
    if (today && row.due && row.due <= today) return 2
    return 3
  }
  return rows.sort((a, b) => {
    const rankDiff = rank(a) - rank(b)
    if (rankDiff !== 0) return rankDiff
    if (a.live && b.live) return (b.sortAt ?? 0) - (a.sortAt ?? 0)
    const dueDiff = (a.due || 'z').localeCompare(b.due || 'z')
    if (dueDiff !== 0) return dueDiff
    const schedDiff = Number(Boolean(a.scheduledTime)) - Number(Boolean(b.scheduledTime))
    if (schedDiff !== 0) return schedDiff
    if (a.scheduledTime && b.scheduledTime) {
      return a.scheduledTime.localeCompare(b.scheduledTime)
    }
    return 0
  })
}

function durationText(minutes) {
  return [minutes >= 60 && `${Math.floor(minutes / 60)} hr`, minutes % 60 && `${minutes % 60} min`]
    .filter(Boolean)
    .join(' ')
}

function gap(minutes) {
  return `${durationText(minutes)} free`
}

// Today's segments already use local wall-clock times. Advance the busy
// boundary only forwards, including nested and overlapping events.
export function todayTimeline(events, now) {
  const at = now.getHours() * 60 + now.getMinutes()
  let busyUntil = at
  let currentEnd = at
  const entries = []
  const past = []
  const allDay = []
  for (const event of events) {
    if (event.allDay) {
      allDay.push(event)
      continue
    }
    const start = timeStringToMinutes(String(event.start))
    const end = start + Number(event.duration)
    if (!Number.isFinite(end)) continue
    const entry = {
      event,
      start: time(start),
      end: time(end),
      startMinutes: start,
      endMinutes: end,
    }
    if (end <= at) {
      past.push({ event, start: entry.start, end: entry.end })
      continue
    }
    const free = Math.max(0, start - busyUntil)
    const ongoing = start <= at
    if (start <= currentEnd) currentEnd = Math.max(currentEnd, end)
    entries.push({
      ...entry,
      free,
      gap: free ? gap(free) : '',
      ongoing,
      startingSoon: !ongoing && start - at <= SOON_WINDOW_MINUTES,
    })
    busyUntil = Math.max(busyUntil, end)
  }
  let heading = 'Clear for the rest of today.'
  if (currentEnd > at) {
    heading = currentEnd >= 1440 ? 'Busy for the rest of today.' : `Busy until ${time(currentEnd)}.`
  } else if (entries.length) heading = `Clear until ${entries[0].start}.`
  const tail =
    busyUntil >= 1440
      ? ''
      : busyUntil <= 1080 && at < 1080
        ? 'Evening is free'
        : 'No more events today'

  let liveCue = null
  const active = entries.find((entry) => entry.ongoing)
  if (active) {
    const remaining = Math.max(1, active.endMinutes - at)
    liveCue = {
      kind: 'ongoing',
      title: active.event.title,
      label: `Now: ${active.event.title} · ${durationText(remaining)} left`,
      event: active.event,
    }
  } else if (entries[0]?.startingSoon) {
    const until = Math.max(1, entries[0].startMinutes - at)
    liveCue = {
      kind: 'soon',
      title: entries[0].event.title,
      label: `In ${until} min: ${entries[0].event.title}`,
      event: entries[0].event,
    }
  }

  return { past, entries, allDay, heading, time: time(at), tail, liveCue }
}

// Finds the earliest free slot remaining today at a 15-minute boundary that
// fits a task of `durationMinutes` (default 30 min).
export function nextFreeSlotToday(schedule, now, durationMinutes = DEFAULT_TASK_DURATION_MINUTES) {
  const duration =
    Number(durationMinutes) > 0 ? Number(durationMinutes) : DEFAULT_TASK_DURATION_MINUTES
  const nowMinutes = now.getHours() * 60 + now.getMinutes()
  let cursor = Math.ceil(nowMinutes / SNAP_MINUTES) * SNAP_MINUTES
  const entries = schedule?.entries ?? []

  for (const entry of entries) {
    const start = Number.isFinite(entry.startMinutes)
      ? entry.startMinutes
      : timeStringToMinutes(String(entry.start))
    const end = Number.isFinite(entry.endMinutes)
      ? entry.endMinutes
      : timeStringToMinutes(String(entry.end))
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue
    if (cursor + duration <= start) {
      return { start: time(cursor), end: time(cursor + duration), duration }
    }
    if (end > cursor) {
      cursor = Math.ceil(end / SNAP_MINUTES) * SNAP_MINUTES
    }
  }

  if (cursor + duration <= 24 * 60) {
    return { start: time(cursor), end: time(cursor + duration), duration }
  }
  return null
}
