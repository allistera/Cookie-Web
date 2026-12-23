// An inbox row dragged onto the calendar sidebar's timeline becomes a
// 30-minute event at that time (CalendarRail.vue). The row carries the email
// as a private MIME type, so other drags (files, text, tasks) never land.
import { ref } from 'vue'
import { minutesToTimeString } from '../../utils/calendarTime'

const EMAIL_DRAG_TYPE = 'application/x-cookie-email'
const BLOCK_MINUTES = 30
const SNAP_MINUTES = 15
const LAST_START = 24 * 60 - BLOCK_MINUTES

// A drag's data can only be read on drop, so the email being dragged is also
// kept here for the timeline's preview while it passes over.
export const draggedEmail = ref(null)

export function startEmailDrag(dataTransfer, email) {
  const payload = { id: String(email.id), subject: email.subject ?? '' }
  dataTransfer.setData(EMAIL_DRAG_TYPE, JSON.stringify(payload))
  dataTransfer.effectAllowed = 'copy'
  draggedEmail.value = payload
}

export function endEmailDrag() {
  draggedEmail.value = null
}

export const isEmailDrag = (dataTransfer) =>
  Boolean(dataTransfer && Array.from(dataTransfer.types ?? []).includes(EMAIL_DRAG_TYPE))

export function readEmailDrag(dataTransfer) {
  try {
    const { id, subject } = JSON.parse(dataTransfer.getData(EMAIL_DRAG_TYPE))
    return id ? { id: String(id), subject: String(subject ?? '') } : null
  } catch {
    return null
  }
}

// Minutes after midnight for a drop `offsetY` pixels down the timeline,
// snapped down to the quarter hour; the block always ends by midnight.
export function dropMinute(offsetY, hourHeight) {
  const minute = Math.floor((offsetY / hourHeight) * (60 / SNAP_MINUTES)) * SNAP_MINUTES
  return Math.min(Math.max(minute, 0), LAST_START)
}

// The calendar Worker refuses a title over 200 characters.
const MAX_TITLE = 200
export function emailEventTitle(email) {
  const title = email.subject.trim() || '(no subject)'
  return title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1)}…` : title
}

export function emailEventFields({ email, date, minute, calendar, timeZone, origin }) {
  const title = emailEventTitle(email)
  return {
    title,
    date,
    start: minutesToTimeString(minute),
    duration: BLOCK_MINUTES,
    location: '',
    description: `From email: ${title}\n${origin}/inbox?open=${encodeURIComponent(email.id)}`,
    calendar,
    repeat: 'none',
    repeatUntil: null,
    repeatDays: null,
    timeZone,
  }
}
