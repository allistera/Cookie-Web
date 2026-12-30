import { addDays, dateFromIso } from '../tasks/taskSchedule'
import { isSomeday } from '../tasks/taskSomeday'
import { commitmentPerson } from '../tasks/commitmentPerson'
import { minutesToTimeString as time, timeStringToMinutes } from '../../utils/calendarTime'

const dayMonth = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' })
const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long' })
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

// A digest entry often summarises the same message as a gathered action
// or promise. Keep separate promises/tasks intact, but count that source
// email only once. A converted commitment already has a real task.
export function todayRows(tasks, commitments, digest) {
  const rows = []
  const messages = new Set()
  for (const task of tasks) {
    if (task.completedAt || task.completed_at || task.done || isSomeday(task.due_date)) continue
    if (task.message_id) messages.add(task.message_id)
    rows.push({
      key: `task:${task.id}`,
      title: task.content,
      summary: task.description || task.message_subject || '',
      due: deadline(task.due_date),
      messageId: task.message_id,
      task,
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
  return rows.sort((a, b) => (a.due || 'z').localeCompare(b.due || 'z'))
}

function gap(minutes) {
  return [
    minutes >= 60 && `${Math.floor(minutes / 60)} hr`,
    minutes % 60 && `${minutes % 60} min`,
    'free',
  ]
    .filter(Boolean)
    .join(' ')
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
    const entry = { event, start: time(start), end: time(end) }
    if (end <= at) {
      past.push(entry)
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
  return { past, entries, allDay, heading, time: time(at), tail }
}
