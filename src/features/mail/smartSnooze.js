export function snoozeLabel(condition) {
  if (!condition) return ''
  if (condition.kind === 'reply') return `Until ${condition.target} replies`
  if (condition.kind === 'task') return `Until completed · ${condition.title}`
  return `Until meeting ends · ${condition.title}`
}

export function meetingOptions(events, now = Date.now()) {
  return events
    .filter((event) => !event.allDay && !event.id.startsWith('google:'))
    .map((event) => {
      const start = new Date(`${event.date}T${event.start}`)
      const end = new Date(start)
      end.setMinutes(end.getMinutes() + event.duration)
      return { ...event, end, start }
    })
    .filter((event) => event.end.getTime() > now)
    .sort((a, b) => a.start - b.start)
}
