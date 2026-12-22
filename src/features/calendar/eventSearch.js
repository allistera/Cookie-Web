// Stored calendar times are local wall times. Format the day separately
// from the clock so dates never move when the browser is west of UTC.
const eventDate = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})

export function eventWhen(event) {
  const day = eventDate.format(new Date(`${event.date}T00:00:00Z`))
  return `${day} · ${event.allDay ? 'All day' : event.start}`
}

export function eventRoute(event) {
  return { path: '/calendar', query: { date: event.date, event: event.id } }
}
