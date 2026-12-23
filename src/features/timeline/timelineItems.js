// The Timeline page's rows: activity from GET /timeline (search Worker) and
// ended meetings from the calendar, merged, grouped by local day and worded.
import { SEARCH_API_URL } from '../../lib/apiWorkers'
import { dateKey } from '../../utils/calendarDates'

export function timelineUrl({ from, to, timeZone, kinds, person, project }) {
  const params = new URLSearchParams({ from, to, timeZone })
  if (kinds?.length) params.set('types', kinds.join(','))
  if (person) params.set('person', person)
  if (project) params.set('project', project)
  return `${SEARCH_API_URL}/timeline?${params}`
}

// A calendar event counts once it has ended; all-day events mark a day
// rather than something done in it.
export function eventItems(events, nowMs) {
  const items = []
  for (const event of events) {
    if (event.allDay) continue
    const [year, month, day] = event.date.split('-').map(Number)
    const [hour, minute] = event.start.split(':').map(Number)
    const start = new Date(year, month - 1, day, hour, minute)
    if (start.getTime() + event.duration * 60_000 > nowMs) continue
    items.push({
      id: `event:${event.id}`,
      kind: 'event',
      at: start.toISOString(),
      title: event.title?.trim() || 'Untitled event',
      person: null,
      project: null,
      ai: false,
      ref: event.id,
      date: event.date,
    })
  }
  return items
}

const newestFirst = (a, b) => (a.at === b.at ? (a.id < b.id ? 1 : -1) : a.at < b.at ? 1 : -1)

export const mergeItems = (serverItems, calendarItems) =>
  [...serverItems, ...calendarItems].sort(newestFirst)

const DAY_FMT = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
})
// Days outside the current year name it, so a jump back a year reads clearly.
const DAY_YEAR_FMT = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})

export function groupByDay(items, now = new Date()) {
  const today = dateKey(now)
  const yesterday = dateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
  const days = new Map()
  for (const entry of items) {
    const at = new Date(entry.at)
    const key = dateKey(at)
    if (!days.has(key)) {
      const format = at.getFullYear() === now.getFullYear() ? DAY_FMT : DAY_YEAR_FMT
      const label = key === today ? 'Today' : key === yesterday ? 'Yesterday' : format.format(at)
      days.set(key, { key, label, items: [] })
    }
    days.get(key).items.push(entry)
  }
  return [...days.values()]
}

const VERBS = {
  mail_received: 'Received',
  mail_sent: 'Sent',
  task_created: 'Created task',
  task_completed: 'Completed',
  task_reopened: 'Reopened',
  task_deleted: 'Deleted task',
  document_created: 'Created',
  document_edited: 'Edited',
  event: 'Meeting',
}

export function itemLine(entry) {
  const who = entry.person ? entry.person.name || entry.person.address : ''
  let rest = ''
  if (entry.kind === 'mail_received' && who) rest = `from ${who}`
  else if (entry.kind === 'mail_sent' && who) rest = `to ${who}`
  else if (entry.kind === 'document_edited' && entry.ai) rest = 'with AI'
  return { verb: VERBS[entry.kind] ?? '', title: entry.title, rest }
}

// Where a row opens; a task deleted since has nowhere to go.
export function itemLink(entry) {
  if (!entry.ref) return null
  // linked opens mail that isn't in the loaded inbox list (sent, archived, older).
  if (entry.kind.startsWith('mail_'))
    return { path: '/inbox', query: { open: entry.ref, linked: '1' } }
  if (entry.kind.startsWith('task_')) return { path: '/tasks', query: { task: entry.ref } }
  if (entry.kind.startsWith('document_')) return `/documents/${entry.ref}`
  if (entry.kind === 'event')
    return { name: 'calendar', query: { date: entry.date, event: entry.ref } }
  return null
}
