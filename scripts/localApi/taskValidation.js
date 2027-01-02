// Mirrors the validation in cookie-web-tasks/src/taskItems.js so the /task-items
// fixture rejects what the real Worker handler rejects. See cleanText/isUuid there.
const TASK_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const TASK_MAX_CONTENT_LENGTH = 500

export function isTaskUuid(value) {
  return value === String(value ?? '') && TASK_UUID_RE.test(value)
}

// Mirrors isCalendarDate in cookie-web-tasks/src/taskItems.js, so the fixture
// refuses the dates the real Worker refuses.
export function isTaskCalendarDate(value) {
  const text = String(value ?? '')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false
  const date = new Date(`${text}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text
}

export function cleanTaskText(value, max) {
  if (!(value?.trim instanceof Function)) return null
  const text = value.trim().slice(0, max)
  return text || null
}
