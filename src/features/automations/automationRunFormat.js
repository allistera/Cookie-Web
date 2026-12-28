// Shared formatting helpers for automation run activity, inputs, and tool logs.

const TRIGGER_LABELS = {
  schedule: 'Scheduled',
  manual: 'Manual',
  event: 'Event',
  dry_run: 'Dry run',
}

export function formatArgValue(value) {
  if (value === null || value === undefined) return '—'
  if (value === true) return 'Yes'
  if (value === false) return 'No'
  if (Array.isArray(value)) return value.map((item) => formatArgValue(item)).join(', ') || '[]'
  if (Object(value) === value) return JSON.stringify(value)
  return String(value)
}

export function argEntries(args) {
  if (!args || Array.isArray(args) || Object(args) !== args) return []
  return Object.entries(args)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => ({ key, value: formatArgValue(value) }))
}

export function runTriggerLabel(trigger, event) {
  if (event?.type === 'email_received') return 'Email received'
  if (event?.type === 'automation_succeeded') return 'Chained automation'
  if (trigger && Object.hasOwn(TRIGGER_LABELS, trigger)) return TRIGGER_LABELS[trigger]
  return ''
}

export function modelDisplayName(model) {
  return String(model ?? '').trim()
}
