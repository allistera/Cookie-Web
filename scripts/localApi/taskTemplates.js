import { randomUUID } from 'node:crypto'
import { addDays } from '../../src/features/tasks/taskFilters.js'

// Local Tasks API used by Playwright and the development mailbox. Keep the
// template outline separate from the task rows just as the Worker does.
export function taskTemplateResponse(state, method, [, id, action], body, reply) {
  const templates = (state.taskTemplates ??= [])
  const template = templates.find((entry) => entry.id === id)
  const missing = () => reply({ error: 'Template not found.' }, 404)
  if (method === 'GET') {
    if (id) return template ? reply({ template }) : missing()
    return reply({
      templates: templates.map(({ id, name, revision, steps }) => ({
        id,
        name,
        revision,
        count: steps.length,
      })),
    })
  }
  if (method === 'POST' && id === 'capture') {
    const steps = []
    const included = new Set()
    function add(item, depth) {
      if (included.has(item.id)) return
      included.add(item.id)
      const { content, description, priority, labels, durationMinutes } = item
      steps.push({
        content,
        description,
        priority,
        labels,
        durationMinutes,
        depth,
        dayOffset: null,
      })
      const children = state.taskItems.filter((row) => row.parentId === item.id)
      for (const child of children.sort((a, b) => a.position - b.position)) add(child, depth + 1)
    }
    const selected = body.ids.map((key) => state.taskItems.find((item) => item.id === key))
    if (selected.some((item) => !item))
      return reply({ error: 'A selected task is unavailable.' }, 404)
    for (const item of selected) {
      let parent = item.parentId
      while (parent && !body.ids.includes(parent))
        parent = state.taskItems.find((row) => row.id === parent)?.parentId
      if (!parent) add(item, 0)
    }
    if (steps.length > 50 || steps.some((row) => row.depth > 4))
      return reply({ error: 'Select fewer tasks.' }, 400)
    return reply({ steps })
  }
  if (id && !template) return missing()
  if (id && template.revision !== body.revision)
    return reply({ error: 'This template changed. Reopen it before trying again.' }, 409)
  if (method === 'DELETE') {
    templates.splice(templates.indexOf(template), 1)
    return reply({ ok: true })
  }
  if (method === 'POST' && action === 'apply') {
    if (body.projectId && !state.projects.some((p) => p.id === body.projectId))
      return reply({ error: 'Project not found.' }, 404)
    const parents = []
    const roots = []
    for (const { depth, dayOffset, ...step } of template.steps) {
      const id = randomUUID()
      const parentId = depth ? parents[depth - 1] : null
      parents[depth] = id
      if (!depth) roots.push(id)
      for (const name of step.labels) {
        if (!state.taskLabels.some((label) => label.name === name))
          state.taskLabels.push({ id: randomUUID(), name, color: null })
      }
      state.taskItems.push({
        ...step,
        id,
        parentId,
        projectId: body.projectId,
        kind: 'task',
        dueDate: dayOffset === null ? null : addDays(body.startDate, dayOffset),
        completedAt: null,
        recurrence: null,
        dueTime: null,
        timeZone: null,
        todayPosition: null,
        position: Date.now() / 1000 + state.taskItems.length,
        createdAt: new Date().toISOString(),
      })
    }
    return reply({ roots, count: template.steps.length }, 201)
  }
  if ((method === 'POST' && !id) || (method === 'PATCH' && id)) {
    if (!body.name?.trim() || !body.steps?.length || body.steps.length > 50)
      return reply({ error: 'Give the template a name and tasks.' }, 400)
    const saved = {
      id: id ?? randomUUID(),
      revision: (template?.revision ?? 0) + 1,
      name: body.name,
      steps: body.steps,
    }
    if (template) templates.splice(templates.indexOf(template), 1)
    templates.unshift(saved)
    return reply({ template: saved }, id ? 200 : 201)
  }
  return reply({ error: 'Method not allowed' }, 405)
}
