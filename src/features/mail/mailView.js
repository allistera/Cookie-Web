import { FEED_ROUTE } from './theFeed'
import { PAPER_TRAIL_ROUTE } from './paperTrail'

export const mailTabs = [
  { id: '', label: 'Needs you', path: '/mail', query: {}, empty: 'No emails need you right now.' },
  {
    id: 'feed',
    label: 'Feed',
    path: '/mail/feed',
    query: FEED_ROUTE.query,
    empty: 'No newsletters or posts today.',
  },
  {
    id: 'paper-trail',
    label: 'Paper trail',
    path: '/mail/paper-trail',
    query: PAPER_TRAIL_ROUTE.query,
    empty: 'No receipts or confirmations yet.',
  },
]

export const allMail = { name: 'search', query: { q: 'in:all', scope: 'mail', mode: 'keyword' } }

const sentDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' })
const olderDate = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
})
export function mailDate(value, now = new Date()) {
  const date = new Date(value)
  if (!value || Number.isNaN(date.getTime())) return ''
  return (date.getFullYear() === now.getFullYear() ? sentDate : olderDate).format(date)
}

// Preserve the existing thread summary. A single message may only have
// the classifier's preview or a plain-text excerpt. Never parse sender HTML.
const sentences = new Intl.Segmenter('en-GB', { granularity: 'sentence' })
export function mailPoints(summary, preview, text) {
  const source = [summary, preview, text].find((value) => value?.trim())
  if (!source) return []
  const points = []
  const excerpt = source.length > 700 ? source.slice(0, 700).trimEnd() + '…' : source
  for (const line of excerpt.split(/[\n•]+/)) {
    const plain = line.trim().replace(/^[-*]\s+/, '')
    if (!plain) continue
    for (const { segment } of sentences.segment(plain)) {
      points.push(segment.trim())
      if (points.length === 4) return points
    }
  }
  return points
}
