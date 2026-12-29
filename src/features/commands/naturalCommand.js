import { AI_API_URL, CALENDAR_API_URL, TASKS_API_URL } from '../../lib/apiWorkers'
import { jsonRequest } from '../../lib/jsonRequest'
import { localToday } from '../../lib/localDate'

const MIN_NATURAL_LANGUAGE_WORDS = 3

const DATE_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
})

const SHORT_DATE_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})

const SCOPE_LABELS = {
  all: 'All of Cookie',
  mail: 'Mail',
  documents: 'Documents',
  tasks: 'Tasks',
  events: 'Calendar',
  files: 'Files',
}

export function isNaturalLanguageQuery(query) {
  const words = String(query ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  return words.length >= MIN_NATURAL_LANGUAGE_WORDS
}

export function formatPlanDate(iso) {
  if (iso === 'someday') return 'Someday'
  const raw = String(iso ?? '').trim()
  if (!raw) return 'No date'
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const parsed = new Date(`${raw}T00:00:00Z`)
    if (Number.isFinite(parsed.getTime())) return DATE_FORMATTER.format(parsed)
  }
  const parsed = new Date(raw)
  return Number.isFinite(parsed.getTime()) ? SHORT_DATE_FORMATTER.format(parsed) : raw
}

export function formatDuration(minutes) {
  const mins = Math.max(0, Math.trunc(Number(minutes) || 0))
  if (mins < 60) return `${mins} min`
  const hours = Math.floor(mins / 60)
  const remainder = mins % 60
  if (!remainder) return `${hours} ${hours === 1 ? 'hour' : 'hours'}`
  return `${hours} hr ${remainder} min`
}

export function scopeLabel(scope) {
  return SCOPE_LABELS[scope] ?? 'All of Cookie'
}

export function planIcon(kind) {
  if (kind === 'move_tasks' || kind === 'create_task') return 'task_alt'
  if (kind === 'find_invoices') return 'receipt_long'
  if (kind === 'create_document') return 'description'
  if (kind === 'schedule_event') return 'calendar_month'
  if (kind === 'search') return 'search'
  return 'auto_awesome'
}

export function canConfirmPlan(plan, selectedTaskIds = []) {
  if (!plan) return false
  if (plan.kind === 'move_tasks') return selectedTaskIds.length > 0
  if (plan.kind === 'create_document') {
    return Boolean(plan.document?.title && plan.document?.blocks?.length)
  }
  if (plan.kind === 'schedule_event') {
    return Boolean(plan.event?.date && plan.event?.start && plan.event?.calendarId)
  }
  if (plan.kind === 'create_task') return Boolean(plan.task?.content)
  if (plan.kind === 'search') return Boolean(plan.query)
  if (plan.kind === 'find_invoices') return Boolean(plan.searchQuery)
  return false
}

export function planConfirmLabel(plan, selectedTaskCount = 0) {
  if (!plan) return 'Confirm'
  if (plan.kind === 'move_tasks') {
    return selectedTaskCount === 1 ? 'Move 1 task' : `Move ${selectedTaskCount} tasks`
  }
  if (plan.kind === 'create_document') return 'Create document'
  if (plan.kind === 'schedule_event') return 'Add to Calendar'
  if (plan.kind === 'create_task') return 'Create task'
  if (plan.kind === 'find_invoices') return 'Open in Search'
  if (plan.kind === 'search') return 'Open search'
  return 'Confirm'
}

export async function requestCommandPlan(
  { instruction, openEmailId = null, openEmailSubject = '' },
  { authHeaders, today = localToday(), timeZone, signal } = {},
) {
  const headers = await authHeaders({ 'Content-Type': 'application/json' })
  const resolvedZone = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  const data = await jsonRequest(`${AI_API_URL}/command-plan`, {
    method: 'POST',
    headers,
    signal,
    body: {
      instruction: String(instruction ?? '').trim(),
      today,
      timeZone: resolvedZone,
      context: {
        openEmailId: openEmailId || null,
        openEmailSubject: String(openEmailSubject ?? '').trim(),
      },
    },
  })
  if (!data?.plan) throw new Error('Invalid command plan response')
  return data.plan
}

export async function executeCommandPlan(plan, options, deps) {
  if (!plan) return { ok: false, error: 'Nothing to run.' }

  if (plan.kind === 'search') {
    await deps.navigate({
      name: 'search',
      query: { q: plan.query, scope: plan.scope || 'all' },
    })
    return { ok: true }
  }

  if (plan.kind === 'find_invoices') {
    await deps.navigate({
      name: 'search',
      query: { q: plan.searchQuery, scope: plan.searchScope || 'mail' },
    })
    return { ok: true }
  }

  if (plan.kind === 'move_tasks') {
    const selectedSet = new Set(options?.selectedTaskIds ?? [])
    const targets = (plan.tasks ?? []).filter((task) => selectedSet.has(task.id))
    if (!targets.length) return { ok: false, error: 'Select at least one task to move.' }
    const headers = await deps.authHeaders({ 'Content-Type': 'application/json' })
    let moved = 0
    let failed = 0
    for (const task of targets) {
      try {
        await jsonRequest(`${TASKS_API_URL}/task-items`, {
          method: 'PATCH',
          headers,
          body: {
            id: task.id,
            dueDate: plan.toDate,
            ifDueDate: task.dueDate,
            ifOpen: true,
          },
        })
        moved += 1
      } catch {
        failed += 1
      }
    }
    await deps.refreshTasks?.()
    const targetLabel = formatPlanDate(plan.toDate)
    if (moved > 0 && failed === 0) {
      deps.notify(`Moved ${moved} task${moved === 1 ? '' : 's'} to ${targetLabel}.`, 'success')
      return { ok: true, moved, failed }
    }
    if (moved > 0) {
      deps.notify(`Moved ${moved} of ${targets.length} tasks to ${targetLabel}.`, 'error')
      return { ok: true, moved, failed }
    }
    deps.notify('Could not move the selected tasks.', 'error')
    return { ok: false, moved, failed, error: 'Could not move the selected tasks.' }
  }

  if (plan.kind === 'create_document') {
    const documentsStore = await deps.getDocumentsStore()
    const doc = await documentsStore.createDocument({ title: plan.document.title })
    if (!doc?.id) return { ok: false, error: 'Could not create the document.' }
    try {
      await documentsStore.request('PATCH', {
        body: { id: doc.id, blocks: plan.document.blocks, source: 'ai' },
      })
    } catch {
      deps.notify('The document was created, but its content could not be saved.', 'error')
    }
    deps.notify(`Created "${doc.title || plan.document.title}".`, 'success')
    await deps.navigate(`/documents/${encodeURIComponent(doc.id)}`)
    return { ok: true, id: doc.id }
  }

  if (plan.kind === 'schedule_event') {
    const slot = options?.selectedSlot ?? plan.event
    if (!slot || !plan.event) return { ok: false, error: 'No calendar slot selected.' }
    const headers = await deps.authHeaders({ 'Content-Type': 'application/json' })
    const body = {
      title: plan.event.title,
      date: slot.date,
      start: slot.start,
      duration: plan.event.duration,
      calendar: plan.event.calendarId,
    }
    if (plan.event.description) body.description = plan.event.description
    const { event } = await jsonRequest(`${CALENDAR_API_URL}/calendar-events`, {
      method: 'POST',
      headers,
      body,
    })
    deps.notify(
      `Scheduled "${plan.event.title}" for ${formatPlanDate(slot.date)} at ${slot.start}.`,
      'success',
    )
    await deps.navigate({
      name: 'calendar',
      query: { date: slot.date, event: event?.id },
    })
    return { ok: true, id: event?.id }
  }

  if (plan.kind === 'create_task') {
    const taskItemsStore = await deps.getTaskItemsStore()
    const fields = {
      content: plan.task.content,
      projectId: plan.task.projectId ?? null,
    }
    if (plan.task.description) fields.description = plan.task.description
    if (plan.task.dueDate) fields.dueDate = plan.task.dueDate
    if (plan.task.priority) fields.priority = plan.task.priority
    const item = await taskItemsStore.createItem(fields)
    if (!item?.id) return { ok: false, error: 'Could not create the task.' }
    deps.notify(`Added task "${item.content}".`, 'success')
    const today = deps.today ? deps.today() : localToday()
    const project = plan.task.projectId
      ? plan.task.projectId
      : plan.task.dueDate === today
        ? 'today'
        : 'inbox'
    await deps.navigate({ name: 'tasks', query: { project } })
    return { ok: true, id: item.id }
  }

  return { ok: false, error: plan.error || 'That action cannot be run.' }
}
