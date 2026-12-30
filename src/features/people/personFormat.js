const DAY_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})
const SHORT_DAY_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
})

export function initialsFor(name, address) {
  const source = name || String(address ?? '').split('@')[0] || ''
  return (
    source
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join('') || '?'
  )
}

export function formatYmd(ymd) {
  if (!ymd) return ''
  return DAY_FMT.format(new Date(`${ymd}T00:00:00Z`))
}

export function formatShortYmd(ymd) {
  if (!ymd) return ''
  return SHORT_DAY_FMT.format(new Date(`${ymd}T00:00:00Z`))
}

export function formatDaysAgo(days) {
  if (days === null || days === undefined) return 'No emails yet'
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 30) return `${days}d ago`
  const months = Math.round(days / 30)
  if (months < 12) return months === 1 ? '1 month ago' : `${months} months ago`
  const years = Math.floor(days / 365)
  return years === 1 ? '1 year ago' : `${years} years ago`
}

export function formatDuration(minutes) {
  const total = Number(minutes) || 0
  if (total < 60) return `${total}m`
  const h = Math.floor(total / 60)
  const m = total % 60
  return m ? `${h}h ${m}m` : `${h}h`
}

export function safeLinkedinHref(raw) {
  if (!raw) return ''
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : ''
  } catch {
    return ''
  }
}

export function upcomingDateIcon(kind) {
  if (kind === 'birthday') return 'favorite'
  if (kind === 'anniversary') return 'star'
  return 'calendar_month'
}
