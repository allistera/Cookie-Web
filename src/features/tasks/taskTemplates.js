import { TASKS_API_URL } from '../../lib/apiWorkers'
import { authHeaders } from '../../lib/authHeaders'
import { jsonRequest } from '../../lib/jsonRequest'

export const MAX_STEPS = 50
export const MAX_DEPTH = 4

export async function templateRequest(path = '', method = 'GET', body) {
  const headers = await authHeaders(body ? { 'Content-Type': 'application/json' } : {})
  return jsonRequest(TASKS_API_URL + '/task-templates' + path, { method, headers, body })
}

export function editableStep(step = {}) {
  return {
    key: crypto.randomUUID(),
    content: step.content ?? '',
    depth: step.depth ?? 0,
    priority: step.priority ?? 4,
    description: step.description ?? '',
    labels: (step.labels ?? []).join(', '),
    durationMinutes: step.durationMinutes === undefined ? 30 : (step.durationMinutes ?? ''),
    dayOffset: step.dayOffset ?? '',
  }
}

export function templatePayload(name, rows) {
  return {
    name: name.trim(),
    steps: rows.map(
      ({ content, depth, priority, description, labels, durationMinutes, dayOffset }) => ({
        content: content.trim(),
        depth,
        priority,
        description: description.trim() || null,
        labels: labels.split(/[,\s]+/).filter(Boolean),
        durationMinutes: durationMinutes === '' ? null : Number(durationMinutes),
        dayOffset: dayOffset === '' ? null : Number(dayOffset),
      }),
    ),
  }
}

// The outline is in reading order. Moving or removing a task always takes
// its descendants with it and never reparents the neighbouring rows.
export function subtreeEnd(rows, index) {
  let end = index + 1
  while (end < rows.length && rows[end].depth > rows[index].depth) end++
  return end
}

export function sibling(rows, index, direction) {
  let target = direction > 0 ? subtreeEnd(rows, index) : index - 1
  while (direction < 0 && target >= 0 && rows[target].depth > rows[index].depth) target--
  return rows[target]?.depth === rows[index].depth ? target : -1
}

export function moveStep(rows, index, direction) {
  const other = sibling(rows, index, direction)
  if (other < 0) return
  const start = Math.min(index, other)
  const middle = Math.max(index, other)
  const end = subtreeEnd(rows, middle)
  rows.splice(start, end - start, ...rows.slice(middle, end), ...rows.slice(start, middle))
}
