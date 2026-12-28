import { cookieLinkHref, parseCookieLink } from './documentLinks'
import { escapeHtml } from '../mail/composeHtml'
import {
  DAY_MINUTES,
  minutesToTimeString,
  shiftDateKey,
  timeStringToMinutes,
} from '../../utils/calendarTime'

const MAX_TITLE = 200
const DATE_FMT = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})

const blockId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 10)
const escapeAttr = (value) => escapeHtml(value).replace(/"/g, '&quot;')

function formatDateLabel(dateKey) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateKey ?? ''))) return String(dateKey ?? '')
  const parsed = new Date(`${dateKey}T00:00:00Z`)
  return Number.isNaN(parsed.getTime()) ? String(dateKey) : DATE_FMT.format(parsed)
}

/**
 * Formats an event's date and time range for the meeting notes header block.
 * @internal
 */
export function formatEventTime(event) {
  const startDate = String(event?.date ?? '')
  const startLabel = formatDateLabel(startDate)
  const duration = Math.max(Number(event?.duration) || 0, 0)

  if (event?.allDay) {
    const days = Math.max(Math.ceil(duration / DAY_MINUTES), 1)
    if (days > 1 && /^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
      const endLabel = formatDateLabel(shiftDateKey(startDate, days - 1))
      return `${startLabel} – ${endLabel} (All day)`
    }
    return `${startLabel} (All day)`
  }

  const start = event?.start ? String(event.start) : ''
  let end = event?.end ? String(event.end) : ''
  let endDate = event?.endDate ? String(event.endDate) : startDate

  if (!end && start && duration > 0) {
    const endMinutes = timeStringToMinutes(start) + duration
    end = minutesToTimeString(endMinutes % DAY_MINUTES)
    endDate =
      /^\d{4}-\d{2}-\d{2}$/.test(startDate) && endMinutes >= DAY_MINUTES
        ? shiftDateKey(startDate, Math.floor(endMinutes / DAY_MINUTES))
        : startDate
  }

  if (start && end) {
    return endDate && endDate !== startDate
      ? `${startLabel}, ${start} – ${formatDateLabel(endDate)}, ${end}`
      : `${startLabel}, ${start} – ${end}`
  }
  return start ? `${startLabel}, ${start}` : startLabel
}

/**
 * Title for a new meeting notes document started from a calendar event.
 * @internal
 */
export function meetingNotesTitle(event) {
  const rawTitle = String(event?.title ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  const base = rawTitle || 'Meeting notes'
  const date = event?.date ? String(event.date) : ''
  const title = date ? `${base} — ${date}` : base
  return title.slice(0, MAX_TITLE)
}

/**
 * Builds the initial Editor.js blocks for meeting notes started from an event.
 * The relative `/calendar?date=...&event=...` anchor is extracted by the
 * Worker into `document_links`, linking the event and document both ways.
 * @internal
 */
export function buildMeetingNotesBlocks(event) {
  const title = String(event?.title ?? '').trim() || 'Meeting'
  const eventId = String(event?.id ?? '')
  const eventDate = String(event?.date ?? '')
  const href =
    eventId && /^\d{4}-\d{2}-\d{2}$/.test(eventDate)
      ? cookieLinkHref({ type: 'event', id: eventId, date: eventDate })
      : null
  const safeHref = href && parseCookieLink(href) ? href : null

  const blocks = []

  const eventLabel = safeHref
    ? `<a href="${escapeAttr(safeHref)}">${escapeHtml(title)}</a>`
    : escapeHtml(title)
  blocks.push({
    id: blockId(),
    type: 'paragraph',
    data: { text: `<b>Event:</b> ${eventLabel}` },
  })

  blocks.push({
    id: blockId(),
    type: 'paragraph',
    data: { text: `<b>When:</b> ${escapeHtml(formatEventTime(event))}` },
  })

  const location = String(event?.location ?? '').trim()
  if (location) {
    blocks.push({
      id: blockId(),
      type: 'paragraph',
      data: { text: `<b>Location:</b> ${escapeHtml(location)}` },
    })
  }

  const description = String(event?.description ?? '').trim()
  if (description) {
    blocks.push({
      id: blockId(),
      type: 'header',
      data: { text: 'Details', level: 2 },
    })
    for (const part of description.split(/\n{2,}/)) {
      const cleaned = part.trim()
      if (!cleaned) continue
      blocks.push({
        id: blockId(),
        type: 'paragraph',
        data: { text: escapeHtml(cleaned).replace(/\n/g, '<br>') },
      })
    }
  }

  blocks.push(
    { id: blockId(), type: 'header', data: { text: 'Notes', level: 2 } },
    { id: blockId(), type: 'paragraph', data: { text: '' } },
    { id: blockId(), type: 'header', data: { text: 'Decisions', level: 2 } },
    { id: blockId(), type: 'paragraph', data: { text: '' } },
  )

  return blocks
}

/**
 * Creates a meeting notes document filled with the event's time, location,
 * details, and a bidirectional link back to the event. Returns the created
 * document (even if filling its initial blocks fails, so the user can still
 * open and edit it).
 */
export async function createMeetingNotesDocument(documentsStore, event) {
  const document = await documentsStore.createDocument({
    title: meetingNotesTitle(event),
  })
  if (!document) return null
  try {
    await documentsStore.request('PATCH', {
      body: { id: document.id, blocks: buildMeetingNotesBlocks(event) },
    })
  } catch (error) {
    console.error('Failed to fill meeting notes:', error)
    documentsStore.notify?.('The document was created but its details could not be saved.', 'error')
  }
  return document
}
