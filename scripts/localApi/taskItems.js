import { randomUUID } from 'node:crypto'
import { isQueryFilter, taskMatchesFilter } from '../../src/features/tasks/taskFilters.js'
import { parseTaskRecurrence, taskOccurrence } from './taskRecurrence.js'
import { readBody, json } from './http.js'
import {
  TASK_MAX_CONTENT_LENGTH,
  isTaskUuid,
  isTaskCalendarDate,
  cleanTaskText,
} from './taskValidation.js'

// Mirrors cookie-web-tasks/src/taskDependencies.js: `taskId` waits on
// `blockerId`. Every row carries blockedBy (its open blockers) and
// isBlocking, worked out afresh before each read.
export const refreshTaskBlockers = (state) => {
  const byId = new Map(state.taskItems.map((row) => [row.id, row]))
  state.taskDependencies = state.taskDependencies.filter(
    (link) => byId.has(link.taskId) && byId.has(link.blockerId),
  )
  for (const row of state.taskItems) {
    row.blockedBy = state.taskDependencies
      .filter((link) => link.taskId === row.id && !byId.get(link.blockerId).completedAt)
      .map((link) => ({ id: link.blockerId, content: byId.get(link.blockerId).content }))
    row.isBlocking =
      !row.completedAt &&
      state.taskDependencies.some(
        (link) => link.blockerId === row.id && !byId.get(link.taskId).completedAt,
      )
  }
}

export async function handleTaskDependencies(req, res, state, url) {
  refreshTaskBlockers(state)
  const find = (id) => state.taskItems.find((row) => row.id === id && row.kind !== 'divider')
  const brief = ({ id, content, projectId, completedAt }) => ({
    id,
    content,
    projectId: projectId ?? null,
    completedAt: completedAt ?? null,
  })
  if (req.method === 'GET') {
    const task = find(url.searchParams.get('task'))
    if (!task) return json(res, { error: 'Task not found' }, 404)
    const search = url.searchParams.get('search')
    if (search !== null) {
      const text = search.trim().toLowerCase()
      const linked = new Set(
        state.taskDependencies
          .filter((link) => link.taskId === task.id)
          .map((link) => link.blockerId),
      )
      return json(res, {
        tasks: state.taskItems
          .filter(
            (row) =>
              row.kind !== 'divider' &&
              !row.completedAt &&
              row.id !== task.id &&
              !linked.has(row.id) &&
              String(row.content ?? '')
                .toLowerCase()
                .includes(text),
          )
          .slice(0, 20)
          .map(({ id, content, projectId }) => ({ id, content, projectId: projectId ?? null })),
      })
    }
    return json(res, {
      blockedBy: state.taskDependencies
        .filter((link) => link.taskId === task.id)
        .map((link) => brief(find(link.blockerId))),
      blocking: state.taskDependencies
        .filter((link) => link.blockerId === task.id)
        .map((link) => brief(find(link.taskId))),
    })
  }
  if (req.method !== 'POST' && req.method !== 'DELETE') {
    return json(res, { error: 'Method not allowed' }, 405)
  }
  const { taskId, blockerId } = (await readBody(req)) ?? {}
  if (req.method === 'DELETE') {
    state.taskDependencies = state.taskDependencies.filter(
      (link) => link.taskId !== taskId || link.blockerId !== blockerId,
    )
    return json(res, { ok: true })
  }
  if (taskId === blockerId) {
    return json(res, { error: 'A task cannot be blocked by itself' }, 400)
  }
  const task = find(taskId)
  const blocker = find(blockerId)
  if (!task || !blocker) return json(res, { error: 'Task not found' }, 404)
  if (blocker.completedAt) return json(res, { error: 'That task is already completed' }, 400)
  const ancestors = (row) => {
    const found = []
    for (let at = find(row.parentId); at && found.length < 50; at = find(at.parentId)) {
      found.push(at.id)
    }
    return found
  }
  if (ancestors(task).includes(blocker.id) || ancestors(blocker).includes(task.id)) {
    return json(res, { error: 'A task cannot be blocked by its own parent or sub-task' }, 400)
  }
  const waits = new Set([blocker.id])
  for (const id of waits) {
    for (const link of state.taskDependencies) if (link.taskId === id) waits.add(link.blockerId)
  }
  if (waits.has(task.id)) {
    return json(
      res,
      { error: 'That task is already waiting on this one, so neither could start' },
      409,
    )
  }
  if (
    !state.taskDependencies.some((link) => link.taskId === taskId && link.blockerId === blockerId)
  ) {
    state.taskDependencies.push({ taskId, blockerId })
  }
  return json(res, { ok: true }, 201)
}

export async function handleTaskItems(req, res, state, url, segments) {
  refreshTaskBlockers(state)
  if (req.method === 'GET' && url.searchParams.get('view') === 'tree') {
    const items = state.taskItems
      .filter((item) => item.kind !== 'divider')
      .sort(
        (a, b) =>
          (a.position ?? 0) - (b.position ?? 0) ||
          String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')),
      )
    return json(res, { items })
  }
  if (req.method === 'POST' && segments[1] === 'batch-complete') {
    const body = await readBody(req)
    const ids = Array.isArray(body?.ids) ? body.ids : null
    if (
      !ids?.length ||
      new Set(ids).size !== ids.length ||
      ![true, false].includes(body?.completed)
    ) {
      return json(res, { error: 'ids and boolean completed are required' }, 400)
    }
    const stamp = body.completed ? new Date().toISOString() : null
    const idSet = new Set(ids)
    const items = []
    for (const row of state.taskItems) {
      if (row.kind !== 'divider' && idSet.has(row.id)) {
        row.completedAt = stamp
        items.push({ id: row.id, completedAt: row.completedAt })
      }
    }
    refreshTaskBlockers(state)
    return json(res, { items })
  }
  if (req.method === 'GET' && url.searchParams.get('view') === 'count') {
    const ids = new Set((url.searchParams.get('projects') ?? '').split(','))
    return json(res, {
      count: state.taskItems.filter((item) => ids.has(item.projectId) && item.kind !== 'divider')
        .length,
    })
  }
  if (req.method === 'GET' && url.searchParams.get('view') === 'detail') {
    // Mirrors getTaskDetail: one task, whichever list it is in, with its
    // sub-tasks. The fixture never holds enough of them to page.
    const id = url.searchParams.get('id')
    if (!isTaskUuid(id)) return json(res, { error: 'Invalid task id' }, 400)
    const item = state.taskItems.find((row) => row.id === id)
    if (!item) return json(res, { error: 'Task not found' }, 404)
    // A detail read is the one that names the source document, or null.
    const detailed = (row) => ({
      ...row,
      sourceDocument: row.sourceDocument ?? null,
      sourceCommitment: row.sourceCommitment ?? null,
    })
    const subtasks = state.taskItems
      .filter((row) => row.parentId === id)
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
      .map(detailed)
    return json(res, {
      item: { ...detailed(item), summary: false },
      subtasks,
      counts: {
        total: subtasks.length,
        done: subtasks.filter((row) => row.completedAt !== null).length,
      },
      nextCursor: null,
    })
  }
  if (req.method === 'GET' && url.searchParams.get('view') === 'calendar') {
    // Mirrors getCalendarTaskItems: every open task due inside the
    // window, across every project, for Cookie Calendar, and with
    // completed=1 the done ones too.
    const from = url.searchParams.get('from')
    const to = url.searchParams.get('to')
    if (!isTaskCalendarDate(from) || !isTaskCalendarDate(to)) {
      return json(res, { error: 'calendar requires from=YYYY-MM-DD and to=YYYY-MM-DD' }, 400)
    }
    const includeCompleted = url.searchParams.get('completed') === '1'
    const items = state.taskItems
      .filter(
        (item) =>
          item.kind !== 'divider' &&
          (includeCompleted || item.completedAt === null) &&
          Boolean(item.dueDate) &&
          item.dueDate >= from &&
          item.dueDate <= to,
      )
      .sort(
        (a, b) =>
          String(a.dueDate).localeCompare(String(b.dueDate)) ||
          String(a.dueTime ?? '99:99').localeCompare(String(b.dueTime ?? '99:99')),
      )
      .map(
        ({
          id,
          projectId,
          parentId,
          content,
          dueDate,
          dueTime,
          timeZone,
          durationMinutes,
          priority,
          recurrence,
          completedAt,
          blockedBy,
          isBlocking,
        }) => ({
          id,
          projectId,
          parentId,
          content,
          dueDate,
          dueTime,
          durationMinutes: durationMinutes ?? null,
          timeZone,
          priority,
          recurrence: recurrence ?? null,
          completedAt: completedAt ?? null,
          blockedBy: blockedBy ?? [],
          isBlocking: Boolean(isBlocking),
        }),
      )
    return json(res, { items })
  }
  // view=page (getTaskPage): the same rows as summaries, descriptions cut
  // to 240 characters. The fixture never holds more than one page.
  const page = url.searchParams.get('view') === 'page'
  const summaries = (items) => ({
    items: items.map((row) => ({
      ...row,
      description: row.description?.slice(0, 240) ?? null,
      summary: true,
    })),
    nextCursor: null,
  })
  if (req.method === 'GET' && (url.searchParams.get('project') ?? '').startsWith('filter:')) {
    // Mirrors getTaskPage with a saved filter: the open tasks its rules
    // fit, across every project, by due date with undated rows last,
    // judged on the caller's own date. Sub-tasks ride along with a
    // listed parent, as Today's do; a query filter instead lists the
    // sub-tasks it fits itself, unless their parent is done.
    const date = url.searchParams.get('date')
    if (!isTaskCalendarDate(date)) return json(res, { error: 'Invalid date' }, 400)
    const id = url.searchParams.get('project').slice('filter:'.length)
    const filter = state.taskFilters.filters.find((row) => row.id === id)
    if (!filter) return json(res, { error: 'Filter not found' }, 404)
    const { projects } = state
    const fits = (item) =>
      item.completedAt === null && taskMatchesFilter(item, filter, date, { projects })
    const items = state.taskItems
      .filter((item) => {
        if (item.parentId === null) return fits(item)
        const parent = state.taskItems.find((row) => row.id === item.parentId)
        if (!parent) return false
        return isQueryFilter(filter) ? !parent.completedAt && fits(item) : fits(parent)
      })
      .sort(
        (a, b) =>
          String(a.dueDate ?? '9999-12-31').localeCompare(String(b.dueDate ?? '9999-12-31')) ||
          (a.position ?? 0) - (b.position ?? 0),
      )
    if (page) {
      // A page lists sub-tasks only for a query filter, as the Worker does.
      return json(
        res,
        summaries(items.filter((item) => isQueryFilter(filter) || item.parentId === null)),
      )
    }
    return json(res, { items })
  }
  if (req.method === 'GET') {
    const project = url.searchParams.get('project') ?? 'inbox'
    const today = project === 'today'
    if (project !== 'inbox' && !today && !isTaskUuid(project)) {
      return json(res, { error: 'project must be a project id, "inbox" or "today"' }, 400)
    }
    const date = url.searchParams.get('date')
    if (today && !isTaskCalendarDate(date)) {
      return json(res, { error: 'today requires a date=YYYY-MM-DD' }, 400)
    }
    const includeCompleted = url.searchParams.get('completed') === '1'
    const dueToday = (item) => Boolean(item.dueDate) && item.dueDate <= date
    const items = state.taskItems
      .filter((item) => {
        // Today spans every project and carries overdue tasks forward,
        // so it matches on or before the date. ISO dates compare as
        // strings. It also carries the sub-tasks of every task it lists,
        // since the panel resolves sub-tasks out of the loaded list. The
        // others filter by one project.
        if (today) {
          const parent = state.taskItems.find((row) => row.id === item.parentId)
          return dueToday(item) || (parent && dueToday(parent))
        }
        return project === 'inbox' ? item.projectId === null : item.projectId === project
      })
      // Completed sub-tasks stay listed so the panel can count them into
      // its "done/total" progress; only completed top-level tasks hide.
      .filter((item) => includeCompleted || item.completedAt === null || item.parentId !== null)
      // Project and Inbox lists come back in arranged order (position,
      // migration 0062); Today orders by due date first.
      .sort((a, b) => {
        if (today) {
          const byDue = String(a.dueDate ?? '').localeCompare(String(b.dueDate ?? ''))
          if (byDue) return byDue
          // Today's own arrangement (migration 0063); never-arranged last.
          const at = a.todayPosition ?? Number.POSITIVE_INFINITY
          const bt = b.todayPosition ?? Number.POSITIVE_INFINITY
          if (at !== bt) return at < bt ? -1 : 1
        }
        return (a.position ?? 0) - (b.position ?? 0)
      })
    // A page is top-level rows only; sub-tasks come with a detail read.
    if (page) {
      return json(
        res,
        summaries(
          items.filter((item) => item.parentId === null && (includeCompleted || !item.completedAt)),
        ),
      )
    }
    return json(res, { items })
  }
  const body = await readBody(req)
  // The browser suite cannot call OpenAI. This fixture keeps the same
  // route and response contract while deterministically handling the
  // shortcuts and date phrase used by the end-to-end quick-add flow.
  if (segments[1] === 'interpret') {
    if (req.method !== 'POST') return json(res, { error: 'Method not allowed' }, 405)
    const input = String(body.text ?? '').trim()
    if (!input) return json(res, { error: 'Describe a task' }, 400)

    const priorityToken = input.match(/(?:^|\s)p([1-4])(?=\s|$)/i)
    const projectToken = input.match(/(?:^|\s)#(?:"([^"]+)"|([^\s]+))(?=\s|$)/)
    const labels = [
      ...new Set(
        [...input.matchAll(/(?:^|\s)@([^\s]+)(?=\s|$)/g)].map((match) => match[1].toLowerCase()),
      ),
    ]
    const projectName = projectToken?.[1] ?? projectToken?.[2] ?? null
    const project = projectName
      ? state.projects.find((row) => row.name.toLowerCase() === projectName.toLowerCase())
      : null
    if (projectName && !project) {
      return json(res, { error: 'Project not found. Choose an existing project in Advanced.' }, 400)
    }

    const timeMatch = input.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i)
    let dueTime = null
    if (timeMatch) {
      let hour = Number(timeMatch[1]) % 12
      if (timeMatch[3].toLowerCase() === 'pm') hour += 12
      dueTime = `${String(hour).padStart(2, '0')}:${timeMatch[2] ?? '00'}`
    }
    let dueDate = null
    if (/\bfriday\b/i.test(input)) {
      const next = new Date()
      const days = (5 - next.getUTCDay() + 7) % 7
      next.setUTCDate(next.getUTCDate() + days)
      dueDate = next.toISOString().slice(0, 10)
    } else if (dueTime) {
      dueDate = new Date().toISOString().slice(0, 10)
    }
    const content = input
      .replace(/(^|\s)(p[1-4]|#(?:"[^"]+"|[^\s]+)|@[^\s]+)(?=\s|$)/gi, '$1')
      .replace(/\bfriday\b/gi, '')
      .replace(/\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim()
    return json(res, {
      draft: {
        content,
        description: null,
        projectId: project?.id ?? null,
        dueDate,
        dueTime,
        timeZone: dueTime ? body.timeZone : null,
        priority: priorityToken ? Number(priorityToken[1]) : 4,
        recurrence: null,
        labels,
      },
    })
  }
  // POST /task-items/reorder: rows in their new order; their existing
  // positions are dealt back out in that order, as the Worker does.
  if (segments[1] === 'reorder') {
    if (req.method !== 'POST') return json(res, { error: 'Method not allowed' }, 405)
    const ids = Array.isArray(body.ids) ? body.ids : null
    if (!ids?.length || !ids.every(isTaskUuid)) {
      return json(res, { error: 'ids must be a list of task ids' }, 400)
    }
    const rows = ids.map((id) => state.taskItems.find((row) => row.id === id)).filter(Boolean)
    if (body.view === 'today') {
      const updated = rows.map((row, index) => {
        row.todayPosition = index + 1
        return { id: row.id, todayPosition: row.todayPosition }
      })
      return json(res, { items: updated })
    }
    const slots = rows.map((row) => row.position ?? 0).sort((a, b) => a - b)
    for (let i = 1; i < slots.length; i += 1) {
      if (slots[i] <= slots[i - 1]) slots[i] = slots[i - 1] + 0.001
    }
    const updated = rows.map((row, index) => {
      row.position = slots[index]
      return { id: row.id, position: row.position }
    })
    return json(res, { items: updated })
  }
  if (segments[1]) return json(res, { error: 'Not Found' }, 404)
  if (req.method === 'POST') {
    // A divider (kind: 'divider', migration 0064) has no content and
    // is never a sub-task; it lands last like any new row.
    const kind = body.kind ?? 'task'
    if (kind !== 'task' && kind !== 'divider') {
      return json(res, { error: 'kind must be "task" or "divider"' }, 400)
    }
    const content = kind === 'divider' ? '' : cleanTaskText(body.content, TASK_MAX_CONTENT_LENGTH)
    if (kind === 'task' && !content) {
      return json(res, { error: 'Task content is required' }, 400)
    }
    if (kind === 'divider' && (body.parentId ?? null) !== null) {
      return json(res, { error: 'A divider cannot be a sub-task' }, 400)
    }

    // A sub-task lives in its parent's project; any projectId in the
    // body is ignored, mirroring the real handler.
    const parentId = body.parentId ?? null
    const parent = parentId === null ? null : state.taskItems.find((row) => row.id === parentId)
    if (parentId !== null && !parent) return json(res, { error: 'Task not found' }, 404)

    const projectId = parent ? parent.projectId : (body.projectId ?? null)
    if (!parent && projectId !== null && !state.projects.some((row) => row.id === projectId)) {
      return json(res, { error: 'Project not found' }, 404)
    }

    const hasDue = body.dueDate !== undefined && body.dueDate !== null && body.dueDate !== ''
    if (hasDue && !isTaskCalendarDate(body.dueDate)) {
      return json(res, { error: 'dueDate must be a YYYY-MM-DD date' }, 400)
    }

    const item = {
      id: randomUUID(),
      kind,
      projectId,
      parentId,
      content,
      description: body.description ?? null,
      dueDate: hasDue ? String(body.dueDate) : null,
      // '' clears the time, as null does.
      dueTime: body.dueTime || null,
      // As the real handler: 30 minutes unless the body mentions an estimate.
      durationMinutes:
        kind === 'task' && !Object.hasOwn(body, 'durationMinutes')
          ? 30
          : (body.durationMinutes ?? null),
      timeZone: body.dueTime ? (body.timeZone ?? null) : null,
      labels: Array.isArray(body.labels) ? [...new Set(body.labels)] : [],
      priority: body.priority ?? 4,
      recurrence: body.recurrence ?? null,
      // New rows go last, as the column default does.
      position: Date.now() / 1000 + state.taskItems.length,
      // Never placed on Today until someone drags it there.
      todayPosition: null,
      completedAt: null,
      createdAt: new Date().toISOString(),
    }
    if (body.sourceCommitmentId) {
      const source = state.commitments?.find((entry) => entry.id === body.sourceCommitmentId)
      if (!source) return json(res, { error: 'Commitment not found' }, 404)
      if (
        source.status !== 'open' ||
        state.taskItems.some((task) => task.sourceCommitment?.id === source.id)
      ) {
        return json(res, { error: 'Commitment unavailable' }, 409)
      }
      item.sourceCommitment = {
        id: source.id,
        messageId: source.message.id,
        subject: source.message.subject,
      }
    }
    // Mirrors sourceDocumentId: the notes a task was suggested from,
    // which the detail read names.
    if (body.sourceDocumentId) {
      const source = (state.documents ?? []).find((doc) => doc.id === body.sourceDocumentId)
      if (!source) return json(res, { error: 'Document not found' }, 404)
      // Read each time the row is sent, as the Worker's join is, so a
      // document renamed since is named as it is today.
      Object.defineProperty(item, 'sourceDocument', {
        enumerable: true,
        get: () => {
          const current = state.documents.find((doc) => doc.id === source.id)
          return current ? { id: current.id, title: current.title } : null
        },
      })
    }
    if (kind === 'divider' && body.afterId !== undefined) {
      const rows = state.taskItems
        .filter((row) => !row.parentId && row.projectId === item.projectId)
        .sort(
          (a, b) =>
            a.position - b.position ||
            a.createdAt.localeCompare(b.createdAt) ||
            a.id.localeCompare(b.id),
        )
      const anchor = rows.findIndex((row) => row.id === body.afterId)
      if (anchor < 0) return json(res, { error: 'Anchor task not found' }, 404)
      rows.splice(anchor + 1, 0, item)
      rows.forEach((row, index) => {
        row.position = index + 1
      })
    }
    state.taskItems.push(item)
    return json(res, { item }, 201)
  }
  if (req.method === 'PATCH') {
    const item = state.taskItems.find((row) => row.id === body.id)
    if (!item) return json(res, { error: 'Task not found' }, 404)

    if (
      body.ifUnscheduled &&
      (item.completedAt ||
        item.dueTime ||
        item.recurrence ||
        item.blockedBy?.length ||
        item.dueDate !== body.ifDueDate)
    ) {
      return json(res, { error: 'Task has changed' }, 409)
    }
    const hasContent = Object.hasOwn(body, 'content')
    const hasDescription = Object.hasOwn(body, 'description')
    let hasProject = Object.hasOwn(body, 'projectId')
    const hasParent = Object.hasOwn(body, 'parentId')
    const hasDueDate = Object.hasOwn(body, 'dueDate')
    const hasTime = Object.hasOwn(body, 'dueTime') || Object.hasOwn(body, 'timeZone')
    const hasLabels = Object.hasOwn(body, 'labels')
    const hasDuration = Object.hasOwn(body, 'durationMinutes')
    const hasPriority = Object.hasOwn(body, 'priority')
    const hasRecurrence = Object.hasOwn(body, 'recurrence')
    const hasCompleted = Object.hasOwn(body, 'completed')
    if (
      !hasContent &&
      !hasDescription &&
      !hasProject &&
      !hasParent &&
      !hasDueDate &&
      !hasTime &&
      !hasLabels &&
      !hasDuration &&
      !hasPriority &&
      !hasRecurrence &&
      !hasCompleted
    ) {
      return json(res, { error: 'At least one change is required' }, 400)
    }

    // A repeating task's schedule and completion, checked before anything
    // is written, as the Worker's updateTaskItemUnlocked does: a
    // completion names the occurrence it completes, and is refused beside
    // a schedule change in the same request.
    const clearsDueDate = hasDueDate && (body.dueDate === null || body.dueDate === '')
    let recurrence = hasRecurrence ? body.recurrence || null : (item.recurrence ?? null)
    if (recurrence !== null) {
      const rule = parseTaskRecurrence(recurrence)
      if (!rule) {
        return json(
          res,
          {
            error: 'Use a repeat schedule such as every Monday, every 2nd Tuesday, or every 3 days',
          },
          400,
        )
      }
      recurrence = rule.text
    }
    if (clearsDueDate) {
      if (hasRecurrence && recurrence) {
        return json(res, { error: 'A repeat schedule requires a due date' }, 400)
      }
      recurrence = null
    }
    const advances = body.completed === true && recurrence !== null && !item.completedAt
    if (advances && (hasRecurrence || hasDueDate)) {
      return json(res, { error: 'Save schedule changes before completing the task' }, 400)
    }
    if (
      advances &&
      (!isTaskCalendarDate(body.today) || !isTaskCalendarDate(body.expectedDueDate))
    ) {
      return json(
        res,
        {
          error: 'Completing a recurring task requires today and expectedDueDate as YYYY-MM-DD',
        },
        400,
      )
    }
    if (
      body.completed === true &&
      Object.hasOwn(body, 'expectedDueDate') &&
      (recurrence === null || body.expectedDueDate !== item.dueDate)
    ) {
      return json(res, { error: 'This occurrence has already changed. Reload the tasks.' }, 409)
    }
    // The dates the schedule leads to, worked out before anything is
    // written; a schedule past the supported dates is refused.
    let scheduledDueDate
    let nextDueDate
    try {
      if (hasRecurrence && recurrence !== null) {
        const start = clearsDueDate ? null : hasDueDate ? String(body.dueDate) : item.dueDate
        scheduledDueDate = taskOccurrence(recurrence, start ?? body.today)
      }
      if (advances) nextDueDate = taskOccurrence(recurrence, item.dueDate, body.today)
    } catch {
      return json(res, { error: 'Schedule exceeds supported dates' }, 400)
    }

    if (hasContent) {
      const content = cleanTaskText(body.content, TASK_MAX_CONTENT_LENGTH)
      if (!content) return json(res, { error: 'Task content is required' }, 400)
      item.content = content
    }
    if (hasDescription) item.description = body.description ?? null
    const wasCompleted = Boolean(item.completedAt)
    if (hasParent) {
      const nextParentId = body.parentId ?? null
      if (nextParentId !== null) {
        if (nextParentId === item.id) {
          return json(res, { error: 'A task cannot be its own parent' }, 400)
        }
        const target = state.taskItems.find((row) => row.id === nextParentId)
        if (!target) return json(res, { error: 'Task not found' }, 404)
        let walk = target
        while (walk) {
          if (walk.id === item.id) {
            return json(res, { error: 'A task cannot become its own descendant' }, 400)
          }
          walk = walk.parentId ? state.taskItems.find((row) => row.id === walk.parentId) : null
        }
        item.parentId = nextParentId
        item.projectId = target.projectId ?? null
        hasProject = true
        body.projectId = item.projectId
      } else {
        item.parentId = null
      }
    }
    if (hasProject) {
      const projectId = body.projectId ?? null
      if (projectId !== null && !state.projects.some((row) => row.id === projectId)) {
        return json(res, { error: 'Project not found' }, 404)
      }
      if (!hasParent && item.parentId) {
        const parent = state.taskItems.find((row) => row.id === item.parentId)
        if (parent && (parent.projectId ?? null) !== projectId) {
          return json(res, { error: 'Move the parent task or detach this sub-task first' }, 400)
        }
      }
      item.projectId = projectId
      const queue = [item.id]
      for (let i = 0; i < queue.length; i++) {
        for (const row of state.taskItems) {
          if (row.parentId === queue[i]) {
            row.projectId = projectId
            queue.push(row.id)
          }
        }
      }
    }
    if (hasDueDate) {
      const clears = body.dueDate === null || body.dueDate === ''
      if (!clears && !isTaskCalendarDate(body.dueDate)) {
        return json(res, { error: 'dueDate must be a YYYY-MM-DD date' }, 400)
      }
      item.dueDate = clears ? null : String(body.dueDate)
      if (clears) {
        item.dueTime = null
        item.timeZone = null
        item.recurrence = null
      }
    }
    if (hasTime) {
      item.dueTime = body.dueTime || null
      item.timeZone = item.dueTime ? (body.timeZone ?? item.timeZone ?? null) : null
    }
    if (hasDuration) item.durationMinutes = body.durationMinutes
    if (hasLabels) item.labels = Array.isArray(body.labels) ? [...new Set(body.labels)] : []
    if (hasPriority) item.priority = body.priority ?? 4
    if (hasRecurrence || clearsDueDate) item.recurrence = recurrence
    // A new repeat starts on its first day on or after the task's date.
    if (scheduledDueDate) item.dueDate = scheduledDueDate
    // Completion stamps a time; it never deletes, matching the real
    // handler. A repeating task moves on to its next day instead.
    if (advances) {
      item.dueDate = nextDueDate
      item.completedAt = null
    } else if (hasCompleted) {
      item.completedAt = body.completed ? new Date().toISOString() : null
    }
    if (hasCompleted && body.completed) {
      for (const [id, condition] of state.smartSnoozes) {
        if (condition.kind !== 'task' || condition.target !== item.id) continue
        state.smartSnoozes.delete(id)
        state.schedules.set(id, new Date().toISOString())
      }
    }
    if (hasCompleted && item.sourceCommitment) {
      const source = state.commitments.find((entry) => entry.id === item.sourceCommitment.id)
      if (
        (body.completed && source.status === 'open') ||
        (!body.completed && source.completedByTask)
      ) {
        source.status = body.completed ? 'completed' : 'open'
        source.completedByTask = body.completed
      }
    }
    let changedIds
    if (body.cascade === true && hasCompleted && !advances) {
      changedIds = []
      if (body.completed) {
        if (!wasCompleted) changedIds.push(item.id)
        const stamp = item.completedAt
        const queue = [item.id]
        for (let i = 0; i < queue.length; i++) {
          for (const row of state.taskItems) {
            if (row.parentId === queue[i] && row.kind !== 'divider') {
              queue.push(row.id)
              if (!row.completedAt) {
                row.completedAt = stamp
                changedIds.push(row.id)
              }
            }
          }
        }
      } else {
        if (wasCompleted) changedIds.push(item.id)
        let parentId = item.parentId
        while (parentId) {
          const parent = state.taskItems.find((row) => row.id === parentId)
          if (!parent) break
          if (parent.completedAt) {
            parent.completedAt = null
            changedIds.push(parent.id)
          }
          parentId = parent.parentId
        }
      }
    }
    refreshTaskBlockers(state)
    return json(res, changedIds ? { item, changedIds } : { item })
  }
  if (req.method === 'DELETE') {
    const item = state.taskItems.find((row) => row.id === body.id)
    if (!item) return json(res, { error: 'Task not found' }, 404)
    // Mirrors parent_id ... ON DELETE CASCADE: sub-tasks go with it,
    // and task_comments.task_id cascades too, so their threads follow.
    const doomed = new Set(
      state.taskItems
        .filter((row) => row.id === body.id || row.parentId === body.id)
        .map((row) => row.id),
    )
    state.taskItems = state.taskItems.filter((row) => !doomed.has(row.id))
    state.taskComments = state.taskComments.filter((row) => !doomed.has(row.taskId))
    return json(res, { ok: true })
  }
  return json(res, { error: 'Method not allowed' }, 405)
}
