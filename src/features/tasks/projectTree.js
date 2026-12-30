import { dueLabel } from '../mail/today'
import { addDays, dateFromIso } from './taskSchedule'
import { isSomeday } from './taskSomeday'

const dayMonth = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' })
const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long' })

export const INBOX_PROJECT_ID = 'inbox'

export const projectKey = (id) => `project:${id}`
export const taskKey = (id) => `task:${id}`

function sortProjects(list) {
  return [...list].sort(
    (a, b) => (a.position ?? 0) - (b.position ?? 0) || String(a.name).localeCompare(String(b.name)),
  )
}

function sortTasks(list) {
  return [...list].sort(
    (a, b) =>
      (a.position ?? 0) - (b.position ?? 0) ||
      String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) ||
      String(a.id).localeCompare(String(b.id)),
  )
}

function realDueDate(value) {
  if (!value || isSomeday(value)) return null
  const iso = String(value).slice(0, 10)
  return dateFromIso(iso) ? iso : null
}

export function plannedLabel(planned, today) {
  if (!planned?.date) return ''
  const date = dateFromIso(planned.date)
  if (!date) return ''
  let day
  if (planned.date === today) day = 'today'
  else if (planned.date > today && planned.date <= addDays(today, 6)) day = weekday.format(date)
  else {
    const year = planned.date.slice(0, 4) === today.slice(0, 4) ? '' : ` ${date.getFullYear()}`
    day = `${dayMonth.format(date)}${year}`
  }
  return planned.start ? `Planned for ${day} at ${planned.start}` : `Planned for ${day}`
}

export function progressText(progress) {
  if (!progress || !progress.total) return ''
  return `${progress.done} of ${progress.total} done`
}

export function canMoveProject(projectsById, sourceId, targetParentId) {
  if (!sourceId || sourceId === INBOX_PROJECT_ID) return false
  if (targetParentId === null || targetParentId === undefined) return true
  if (targetParentId === INBOX_PROJECT_ID || sourceId === targetParentId) return false
  let current = projectsById.get(targetParentId)
  const seen = new Set()
  while (current && !seen.has(current.id)) {
    if (current.id === sourceId) return false
    seen.add(current.id)
    current = current.parentId ? projectsById.get(current.parentId) : null
  }
  return true
}

export function canMoveTask(tasksById, sourceId, targetParentId) {
  if (!sourceId) return false
  if (targetParentId === null || targetParentId === undefined) return true
  if (sourceId === targetParentId) return false
  let current = tasksById.get(targetParentId)
  const seen = new Set()
  while (current && !seen.has(current.id)) {
    if (current.id === sourceId) return false
    seen.add(current.id)
    current = current.parentId ? tasksById.get(current.parentId) : null
  }
  return true
}

export function cascadeCompleteIds(tasks, rootId) {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const root = byId.get(rootId)
  if (!root) return []
  const byParent = new Map()
  for (const task of tasks) {
    if (!task.parentId || task.kind === 'divider') continue
    let list = byParent.get(task.parentId)
    if (!list) {
      list = []
      byParent.set(task.parentId, list)
    }
    list.push(task)
  }
  const changed = []
  if (!root.completedAt) changed.push(root.id)
  const queue = [root.id]
  const seen = new Set([root.id])
  for (let head = 0; head < queue.length; head += 1) {
    for (const child of byParent.get(queue[head]) ?? []) {
      if (seen.has(child.id)) continue
      seen.add(child.id)
      queue.push(child.id)
      if (!child.completedAt) changed.push(child.id)
    }
  }
  return changed
}

export function cascadeReopenIds(tasks, taskId) {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const start = byId.get(taskId)
  if (!start) return []
  const changed = []
  let current = start
  const seen = new Set()
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    if (current.completedAt) changed.push(current.id)
    current = current.parentId ? byId.get(current.parentId) : null
  }
  return changed
}

export function projectDestinations(projects, { excludeProjectId = null } = {}) {
  const byId = new Map(projects.map((p) => [p.id, p]))
  const byParent = new Map()
  for (const project of projects) {
    const parent = project.parentId && byId.has(project.parentId) ? project.parentId : null
    let list = byParent.get(parent)
    if (!list) {
      list = []
      byParent.set(parent, list)
    }
    list.push(project)
  }
  const options = []
  function walk(parentId, prefix) {
    for (const project of sortProjects(byParent.get(parentId) ?? [])) {
      const disabled = excludeProjectId
        ? !canMoveProject(byId, excludeProjectId, project.id)
        : false
      const label = prefix ? `${prefix} / ${project.name}` : project.name
      options.push({ id: project.id, label, disabled })
      walk(project.id, label)
    }
  }
  walk(null, '')
  return options
}

export function buildProjectTree({
  projects = [],
  tasks = [],
  expandedState = null,
  hideCompleted = false,
  plannedByTaskId = new Map(),
  today = '',
}) {
  const projectsById = new Map(projects.map((p) => [p.id, p]))
  const cleanTasks = tasks.filter((t) => t.kind !== 'divider')
  const tasksById = new Map(cleanTasks.map((t) => [t.id, t]))

  const childProjects = new Map()
  for (const project of projects) {
    const parent = project.parentId && projectsById.has(project.parentId) ? project.parentId : null
    let list = childProjects.get(parent)
    if (!list) {
      list = []
      childProjects.set(parent, list)
    }
    list.push(project)
  }
  for (const [key, list] of childProjects) childProjects.set(key, sortProjects(list))

  const childTasks = new Map()
  const projectTopTasks = new Map()
  for (const task of cleanTasks) {
    if (task.parentId && tasksById.has(task.parentId)) {
      let list = childTasks.get(task.parentId)
      if (!list) {
        list = []
        childTasks.set(task.parentId, list)
      }
      list.push(task)
    } else {
      const pid =
        task.projectId && projectsById.has(task.projectId) ? task.projectId : INBOX_PROJECT_ID
      let list = projectTopTasks.get(pid)
      if (!list) {
        list = []
        projectTopTasks.set(pid, list)
      }
      list.push(task)
    }
  }
  for (const [key, list] of childTasks) childTasks.set(key, sortTasks(list))
  for (const [key, list] of projectTopTasks) projectTopTasks.set(key, sortTasks(list))

  // Compute recursive task subtree progress (subtasks only, excluding self).
  const taskProgress = new Map()
  const visitingTask = new Set()
  function computeTaskSubtree(taskId) {
    if (taskProgress.has(taskId)) return taskProgress.get(taskId)
    if (visitingTask.has(taskId)) return { done: 0, total: 0 }
    visitingTask.add(taskId)
    let done = 0
    let total = 0
    for (const child of childTasks.get(taskId) ?? []) {
      total += 1
      if (child.completedAt) done += 1
      const sub = computeTaskSubtree(child.id)
      done += sub.done
      total += sub.total
    }
    visitingTask.delete(taskId)
    const result = { done, total }
    taskProgress.set(taskId, result)
    return result
  }
  for (const task of cleanTasks) computeTaskSubtree(task.id)

  // Compute recursive project progress (all tasks & subtasks in this project and child projects).
  const projectProgress = new Map()
  const visitingProject = new Set()
  function computeProjectProgress(projectId) {
    if (projectProgress.has(projectId)) return projectProgress.get(projectId)
    if (visitingProject.has(projectId)) return { done: 0, total: 0 }
    visitingProject.add(projectId)
    let done = 0
    let total = 0
    for (const task of projectTopTasks.get(projectId) ?? []) {
      total += 1
      if (task.completedAt) done += 1
      const sub = taskProgress.get(task.id) ?? { done: 0, total: 0 }
      done += sub.done
      total += sub.total
    }
    for (const subProject of childProjects.get(projectId) ?? []) {
      const sub = computeProjectProgress(subProject.id)
      done += sub.done
      total += sub.total
    }
    visitingProject.delete(projectId)
    const result = { done, total }
    projectProgress.set(projectId, result)
    return result
  }
  for (const project of projects) computeProjectProgress(project.id)
  if ((projectTopTasks.get(INBOX_PROJECT_ID) ?? []).length) computeProjectProgress(INBOX_PROJECT_ID)

  const expandedSet = expandedState?.expanded ?? null
  const collapsedSet = expandedState?.collapsed ?? null
  function isExpanded(key, defaultOpen) {
    if (expandedSet?.has(key)) return true
    if (collapsedSet?.has(key)) return false
    return defaultOpen
  }

  const visibleTasks = (list) => (hideCompleted ? list.filter((t) => !t.completedAt) : list)

  const rows = []
  const rowsByKey = new Map()

  function emitTask(task, { level, setSize, posInSet, parentKey, pathParts }) {
    const key = taskKey(task.id)
    const allSubs = childTasks.get(task.id) ?? []
    const shownSubs = visibleTasks(allSubs)
    const hasChildren = shownSubs.length > 0
    const progress = taskProgress.get(task.id) ?? { done: 0, total: 0 }
    const defaultOpen = false
    const expanded = hasChildren ? isExpanded(key, defaultOpen) : false
    const due = realDueDate(task.dueDate)
    const planned = plannedByTaskId.get(task.id) ?? null
    const metaLabel = due ? dueLabel(due, today) : progress.total > 0 ? progressText(progress) : ''
    const row = {
      key,
      kind: 'task',
      id: task.id,
      name: task.content,
      level,
      setSize,
      posInSet,
      parentKey,
      hasChildren,
      expanded,
      completed: Boolean(task.completedAt),
      due,
      urgent: Boolean(due && today && due <= addDays(today, 2)),
      metaLabel,
      progress,
      planned,
      path: pathParts.join(' / '),
      projectId: task.projectId && projectsById.has(task.projectId) ? task.projectId : null,
      parentId: task.parentId && tasksById.has(task.parentId) ? task.parentId : null,
      node: task,
    }
    rows.push(row)
    rowsByKey.set(key, row)
    if (hasChildren && expanded) {
      const nextPath = [...pathParts, task.content]
      shownSubs.forEach((sub, idx) =>
        emitTask(sub, {
          level: level + 1,
          setSize: shownSubs.length,
          posInSet: idx + 1,
          parentKey: key,
          pathParts: nextPath,
        }),
      )
    }
  }

  function emitProject(project, { level, setSize, posInSet, parentKey, pathParts }) {
    const key = projectKey(project.id)
    const subProjects = project.id === INBOX_PROJECT_ID ? [] : (childProjects.get(project.id) ?? [])
    const directTasks = visibleTasks(projectTopTasks.get(project.id) ?? [])
    const totalChildren = subProjects.length + directTasks.length
    const hasChildren = totalChildren > 0
    const progress = projectProgress.get(project.id) ?? { done: 0, total: 0 }
    const allDone = progress.total > 0 && progress.done === progress.total
    const defaultOpen = level === 1 || (!allDone && directTasks.length > 0)
    const expanded = hasChildren ? isExpanded(key, defaultOpen) : false
    const showProgress = progress.total > 0 && (level > 1 || directTasks.length > 0 || !expanded)
    const row = {
      key,
      kind: 'project',
      id: project.id,
      name: project.name,
      level,
      setSize,
      posInSet,
      parentKey,
      hasChildren,
      expanded,
      completed: false,
      due: null,
      urgent: false,
      metaLabel: showProgress ? progressText(progress) : '',
      progress,
      planned: null,
      path: pathParts.join(' / '),
      projectId: project.id === INBOX_PROJECT_ID ? null : project.id,
      parentId: project.parentId ?? null,
      isInbox: project.id === INBOX_PROJECT_ID,
      node: project,
    }
    rows.push(row)
    rowsByKey.set(key, row)
    if (hasChildren && expanded) {
      const nextPath = [...pathParts, project.name]
      let pos = 0
      for (const sub of subProjects) {
        pos += 1
        emitProject(sub, {
          level: level + 1,
          setSize: totalChildren,
          posInSet: pos,
          parentKey: key,
          pathParts: nextPath,
        })
      }
      for (const task of directTasks) {
        pos += 1
        emitTask(task, {
          level: level + 1,
          setSize: totalChildren,
          posInSet: pos,
          parentKey: key,
          pathParts: nextPath,
        })
      }
    }
  }

  const rootProjects = [...(childProjects.get(null) ?? [])]
  const inboxTasks = visibleTasks(projectTopTasks.get(INBOX_PROJECT_ID) ?? [])
  if (inboxTasks.length || (projectTopTasks.get(INBOX_PROJECT_ID) ?? []).length) {
    if (!hideCompleted || inboxTasks.length) {
      rootProjects.push({ id: INBOX_PROJECT_ID, parentId: null, name: 'Inbox' })
    }
  }
  rootProjects.forEach((project, idx) =>
    emitProject(project, {
      level: 1,
      setSize: rootProjects.length,
      posInSet: idx + 1,
      parentKey: null,
      pathParts: [],
    }),
  )

  return {
    rows,
    rowsByKey,
    projectsById,
    tasksById,
    projectProgress,
    taskProgress,
    childProjects,
    childTasks,
    projectTopTasks,
  }
}

export function loadExpandedState(storageKey) {
  try {
    const raw = globalThis.localStorage?.getItem(storageKey)
    if (!raw) return { expanded: new Set(), collapsed: new Set() }
    const parsed = JSON.parse(raw)
    return {
      expanded: new Set(Array.isArray(parsed?.expanded) ? parsed.expanded : []),
      collapsed: new Set(Array.isArray(parsed?.collapsed) ? parsed.collapsed : []),
    }
  } catch {
    return { expanded: new Set(), collapsed: new Set() }
  }
}

export function saveExpandedState(storageKey, state) {
  try {
    globalThis.localStorage?.setItem(
      storageKey,
      JSON.stringify({
        expanded: [...state.expanded],
        collapsed: [...state.collapsed],
      }),
    )
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}
