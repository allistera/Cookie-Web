<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ProjectTreePanel from './ProjectTreePanel.vue'
import VirtualList from './VirtualList.vue'
import {
  buildProjectTree,
  canMoveProject,
  canMoveTask,
  cascadeCompleteIds,
  cascadeReopenIds,
  INBOX_PROJECT_ID,
  loadExpandedState,
  projectDestinations,
  projectKey,
  saveExpandedState,
  taskKey,
} from '../features/tasks/projectTree'
import { useInboxStore } from '../stores/inbox'
import { useProjectsStore } from '../stores/projects'
import { useTaskItemsStore } from '../stores/taskItems'
import { useToastStore } from '../stores/toasts'

const props = defineProps({
  tasks: { type: Array, required: true },
  today: { type: String, required: true },
  plannedByTaskId: { type: Map, required: true },
  loading: { type: Boolean, default: false },
  failed: { type: Boolean, default: false },
  saving: { type: String, default: '' },
  canSchedule: { type: Boolean, default: true },
})

const emit = defineEmits(['reload', 'find-time', 'see-in-week', 'tasks-updated'])

const inbox = useInboxStore()
const projectsStore = useProjectsStore()
const itemsStore = useTaskItemsStore()
const toasts = useToastStore()

const storageKey = computed(() => `cookie-project-tree-open:${inbox.userId || 'default'}`)
const expandedState = ref(loadExpandedState(storageKey.value))
watch(storageKey, (key) => {
  expandedState.value = loadExpandedState(key)
})

const hideCompleted = ref(false)
const selectedKey = ref('')
const focusedKey = ref('')
const sheetOpen = ref(false)
const narrow = ref(false)
const busy = ref('')
const announcement = ref('')
const newProjectOpen = ref(false)
const newProjectName = ref('')
const virtualList = ref(null)
const dragSource = ref(null)
const dropIndicator = ref(null)

let media
function syncNarrow() {
  narrow.value = Boolean(media?.matches)
  if (!narrow.value) sheetOpen.value = false
}
onMounted(() => {
  if (globalThis.matchMedia) {
    media = globalThis.matchMedia('(max-width: 900px)')
    syncNarrow()
    media.addEventListener?.('change', syncNarrow)
  }
})
onBeforeUnmount(() => {
  media?.removeEventListener?.('change', syncNarrow)
})

const tree = computed(() =>
  buildProjectTree({
    projects: projectsStore.projects,
    tasks: props.tasks,
    expandedState: expandedState.value,
    hideCompleted: hideCompleted.value,
    plannedByTaskId: props.plannedByTaskId,
    today: props.today,
  }),
)

const selectedRow = computed(() =>
  selectedKey.value ? (tree.value.rowsByKey.get(selectedKey.value) ?? null) : null,
)
const activeFocusKey = computed(() => {
  if (focusedKey.value && tree.value.rowsByKey.has(focusedKey.value)) return focusedKey.value
  if (selectedRow.value) return selectedRow.value.key
  return tree.value.rows[0]?.key ?? ''
})
const projectOptions = computed(() => projectDestinations(projectsStore.projects))
const parentProjectOptions = computed(() =>
  selectedRow.value?.kind === 'project'
    ? projectDestinations(projectsStore.projects, { excludeProjectId: selectedRow.value.id })
    : projectOptions.value,
)

function persistExpanded() {
  expandedState.value = {
    expanded: new Set(expandedState.value.expanded),
    collapsed: new Set(expandedState.value.collapsed),
  }
  saveExpandedState(storageKey.value, expandedState.value)
}

function setExpanded(key, open) {
  if (open) {
    expandedState.value.expanded.add(key)
    expandedState.value.collapsed.delete(key)
  } else {
    expandedState.value.collapsed.add(key)
    expandedState.value.expanded.delete(key)
  }
  persistExpanded()
}

function toggleBranch(row) {
  if (!row.hasChildren) return
  setExpanded(row.key, !row.expanded)
}

function selectRow(row) {
  selectedKey.value = row.key
  focusedKey.value = row.key
  if (narrow.value) sheetOpen.value = true
}

function closeSheet() {
  sheetOpen.value = false
  if (selectedKey.value) nextTick(() => void virtualList.value?.focusKey(selectedKey.value))
}

function focusRow(key) {
  if (!key) return
  focusedKey.value = key
  void virtualList.value?.focusKey(key)
}

function onTreeKeydown(event, row, index) {
  const rows = tree.value.rows
  switch (event.key) {
    case 'ArrowDown':
      event.preventDefault()
      if (index + 1 < rows.length) focusRow(rows[index + 1].key)
      break
    case 'ArrowUp':
      event.preventDefault()
      if (index - 1 >= 0) focusRow(rows[index - 1].key)
      break
    case 'ArrowRight':
      event.preventDefault()
      if (row.hasChildren && !row.expanded) setExpanded(row.key, true)
      else if (row.hasChildren && row.expanded && index + 1 < rows.length) {
        focusRow(rows[index + 1].key)
      }
      break
    case 'ArrowLeft':
      event.preventDefault()
      if (row.hasChildren && row.expanded) setExpanded(row.key, false)
      else if (row.parentKey) focusRow(row.parentKey)
      break
    case 'Home':
      event.preventDefault()
      if (rows.length) focusRow(rows[0].key)
      break
    case 'End':
      event.preventDefault()
      if (rows.length) focusRow(rows[rows.length - 1].key)
      break
    case 'Enter':
    case ' ':
      event.preventDefault()
      selectRow(row)
      break
  }
}

function notifyToday() {
  if (inbox.tasksLoaded) void inbox.loadTasks({ force: true })
}

function replaceTasks(nextTasks) {
  emit('tasks-updated', nextTasks)
}

async function applyUndoBatch(ids, completed) {
  if (!ids.length) return
  const stamp = completed ? new Date().toISOString() : null
  const idSet = new Set(ids)
  replaceTasks(
    props.tasks.map((item) => (idSet.has(item.id) ? { ...item, completedAt: stamp } : item)),
  )
  try {
    await itemsStore.request('POST', {
      params: '/batch-complete',
      body: { ids, completed },
    })
    announcement.value = completed ? 'Restored completed tasks.' : 'Restored open tasks.'
    notifyToday()
    emit('reload')
  } catch {
    toasts.notify('Couldn’t undo that change. Please try again.', 'error')
    emit('reload')
  }
}

// A repeating task was not completed but moved to its next date, so undoing it
// is moving it back. Only from that date: a change made since is kept.
async function undoOccurrence(task, nextDueDate) {
  replaceTasks(
    props.tasks.map((item) => (item.id === task.id ? { ...item, dueDate: task.dueDate } : item)),
  )
  try {
    await itemsStore.request('PATCH', {
      body: { id: task.id, dueDate: task.dueDate, ifDueDate: nextDueDate },
    })
    announcement.value = 'Restored the task to its earlier date.'
    notifyToday()
  } catch {
    toasts.notify('Couldn’t undo that change. Please try again.', 'error')
  }
  emit('reload')
}

async function toggleComplete(row) {
  if (busy.value || row.kind !== 'task') return
  const task = row.node
  const nextCompleted = !row.completed
  // Keep the active project open if this completion finishes its last open task.
  if (nextCompleted) {
    const pKey = projectKey(row.projectId ?? INBOX_PROJECT_ID)
    if (!expandedState.value.collapsed.has(pKey)) setExpanded(pKey, true)
  }
  busy.value = task.id
  const expectedChanged = nextCompleted
    ? cascadeCompleteIds(props.tasks, task.id)
    : cascadeReopenIds(props.tasks, task.id)
  const previousById = new Map(
    props.tasks.filter((t) => expectedChanged.includes(t.id)).map((t) => [t.id, t.completedAt]),
  )
  const stamp = nextCompleted ? new Date().toISOString() : null
  const changedSet = new Set(expectedChanged)
  replaceTasks(
    props.tasks.map((item) => (changedSet.has(item.id) ? { ...item, completedAt: stamp } : item)),
  )
  try {
    const body = { id: task.id, completed: nextCompleted, cascade: true }
    const repeats = Boolean(nextCompleted && task.recurrence && task.dueDate)
    if (repeats) {
      body.today = props.today
      body.expectedDueDate = task.dueDate
    }
    const response = await itemsStore.request('PATCH', { body })
    // Moving a repeating task on leaves its sub-tasks as they are.
    const serverChanged = repeats ? [task.id] : (response?.changedIds ?? expectedChanged)
    const count = serverChanged.length
    const label = nextCompleted
      ? count > 1
        ? `Marked ${count} tasks done.`
        : 'Task marked done.'
      : count > 1
        ? `Reopened ${count} tasks.`
        : 'Task reopened.'
    announcement.value = label
    if (serverChanged.length) {
      toasts.notify(label, 'info', {
        label: 'Undo',
        timeout: 8000,
        run: () =>
          repeats
            ? undoOccurrence(task, response.item.dueDate)
            : applyUndoBatch(serverChanged, !nextCompleted),
      })
    }
    notifyToday()
    emit('reload')
  } catch {
    replaceTasks(
      props.tasks.map((item) =>
        previousById.has(item.id) ? { ...item, completedAt: previousById.get(item.id) } : item,
      ),
    )
    toasts.notify('Couldn’t update this task. Please try again.', 'error')
  } finally {
    busy.value = ''
  }
}

async function setDueDate(taskId, dueDate) {
  if (busy.value) return
  busy.value = taskId
  const previous = props.tasks.find((item) => item.id === taskId)?.dueDate ?? null
  replaceTasks(
    props.tasks.map((item) =>
      item.id === taskId ? { ...item, dueDate, dueTime: dueDate ? item.dueTime : null } : item,
    ),
  )
  try {
    const { item } = await itemsStore.request('PATCH', { body: { id: taskId, dueDate } })
    if (item) replaceTasks(props.tasks.map((row) => (row.id === taskId ? item : row)))
    announcement.value = dueDate ? 'Due date updated.' : 'Due date cleared.'
    notifyToday()
    emit('reload')
  } catch {
    replaceTasks(
      props.tasks.map((item) => (item.id === taskId ? { ...item, dueDate: previous } : item)),
    )
    toasts.notify('Couldn’t update the due date.', 'error')
  } finally {
    busy.value = ''
  }
}

async function moveTask(taskId, { projectId, parentId }) {
  const task = tree.value.tasksById.get(taskId)
  if (!task) return false
  if (parentId !== undefined && parentId !== null) {
    if (!canMoveTask(tree.value.tasksById, taskId, parentId)) {
      toasts.notify('A task cannot be moved inside itself.', 'error')
      return false
    }
  }
  busy.value = taskId
  const nextParentId = parentId === undefined ? task.parentId : parentId
  const targetParent = nextParentId ? tree.value.tasksById.get(nextParentId) : null
  const nextProjectId = targetParent
    ? (targetParent.projectId ?? null)
    : projectId === undefined
      ? (task.projectId ?? null)
      : projectId
  const previous = props.tasks
  const descendants = new Set([taskId])
  let grew = true
  while (grew) {
    grew = false
    for (const row of props.tasks) {
      if (row.parentId && descendants.has(row.parentId) && !descendants.has(row.id)) {
        descendants.add(row.id)
        grew = true
      }
    }
  }
  replaceTasks(
    props.tasks.map((row) => {
      if (row.id === taskId) return { ...row, parentId: nextParentId, projectId: nextProjectId }
      if (descendants.has(row.id)) return { ...row, projectId: nextProjectId }
      return row
    }),
  )
  try {
    const body = { id: taskId }
    if (parentId !== undefined) body.parentId = nextParentId
    if (!nextParentId) body.projectId = nextProjectId
    await itemsStore.request('PATCH', { body })
    if (nextParentId) setExpanded(taskKey(nextParentId), true)
    else if (nextProjectId) setExpanded(projectKey(nextProjectId), true)
    announcement.value = 'Task moved.'
    notifyToday()
    emit('reload')
    return true
  } catch (error) {
    replaceTasks(previous)
    toasts.notify(error?.userMessage || 'Couldn’t move this task.', 'error')
    return false
  } finally {
    busy.value = ''
  }
}

async function moveTaskToProject(taskId, projectId) {
  await moveTask(taskId, { projectId, parentId: null })
}

async function moveProject(projectId, parentId) {
  if (!canMoveProject(tree.value.projectsById, projectId, parentId)) {
    toasts.notify('A project cannot be moved inside itself.', 'error')
    return false
  }
  busy.value = projectId
  try {
    const updated = await projectsStore.moveProject(projectId, parentId)
    if (updated) {
      if (parentId) setExpanded(projectKey(parentId), true)
      announcement.value = 'Project moved.'
      emit('reload')
      return true
    }
    return false
  } finally {
    busy.value = ''
  }
}

async function addSubtask(parentId, content) {
  if (busy.value) return
  busy.value = 'add'
  try {
    const { item } = await itemsStore.request('POST', { body: { content, parentId } })
    if (item) {
      replaceTasks([...props.tasks, item])
      setExpanded(taskKey(parentId), true)
      announcement.value = `Added subtask ${item.content}.`
      notifyToday()
      emit('reload')
    }
  } catch {
    toasts.notify('Couldn’t add this subtask.', 'error')
  } finally {
    busy.value = ''
  }
}

async function addTaskInProject(projectId, content) {
  if (busy.value) return
  busy.value = 'add'
  try {
    const body = { content }
    if (projectId) body.projectId = projectId
    const { item } = await itemsStore.request('POST', { body })
    if (item) {
      replaceTasks([...props.tasks, item])
      setExpanded(projectKey(projectId ?? INBOX_PROJECT_ID), true)
      announcement.value = `Added task ${item.content}.`
      notifyToday()
      emit('reload')
    }
  } catch {
    toasts.notify('Couldn’t add this task.', 'error')
  } finally {
    busy.value = ''
  }
}

async function createProject(parentId, name) {
  const trimmed = name.trim()
  if (!trimmed || busy.value) return
  busy.value = 'project'
  try {
    const created = await projectsStore.createProject({ name: trimmed, parentId: parentId ?? null })
    if (created) {
      if (parentId) setExpanded(projectKey(parentId), true)
      selectedKey.value = projectKey(created.id)
      focusedKey.value = projectKey(created.id)
      newProjectName.value = ''
      newProjectOpen.value = false
      announcement.value = `Created project ${created.name}.`
    }
  } finally {
    busy.value = ''
  }
}

function isDropAllowed(source, target, mode) {
  if (!source || !target || source.key === target.key) return false
  if (source.kind === 'project') {
    if (source.id === INBOX_PROJECT_ID || target.kind !== 'project') return false
    if (target.id === INBOX_PROJECT_ID) return false
    if (mode === 'inside') return canMoveProject(tree.value.projectsById, source.id, target.id)
    return canMoveProject(tree.value.projectsById, source.id, target.parentId)
  }
  if (target.kind === 'project') {
    return mode === 'inside'
  }
  if (mode === 'inside') return canMoveTask(tree.value.tasksById, source.id, target.id)
  return canMoveTask(tree.value.tasksById, source.id, target.parentId)
}

function onDragStart(event, row) {
  if (row.isInbox || busy.value) {
    event.preventDefault()
    return
  }
  dragSource.value = { key: row.key, kind: row.kind, id: row.id }
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('application/x-cookie-tree-node', JSON.stringify(dragSource.value))
}

function onDragOver(event, row) {
  const source = dragSource.value
  if (!source) return
  const rect = event.currentTarget.getBoundingClientRect()
  const ratio = rect.height ? (event.clientY - rect.top) / rect.height : 0.5
  let mode = 'inside'
  if (row.kind === source.kind) {
    if (ratio < 0.28) mode = 'before'
    else if (ratio > 0.72) mode = 'after'
  }
  if (!isDropAllowed(source, row, mode)) {
    dropIndicator.value = null
    return
  }
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
  dropIndicator.value = { key: row.key, mode }
}

function onDragEnd() {
  dragSource.value = null
  dropIndicator.value = null
}

async function reorderTaskSiblings(parentId, projectId, movedId, targetId, mode) {
  const siblings = props.tasks
    .filter(
      (row) =>
        row.kind !== 'divider' &&
        (row.parentId ?? null) === (parentId ?? null) &&
        (parentId ? true : (row.projectId ?? null) === (projectId ?? null)),
    )
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
  const ids = siblings.map((row) => row.id).filter((id) => id !== movedId)
  const targetIndex = ids.indexOf(targetId)
  if (targetIndex < 0) ids.push(movedId)
  else ids.splice(mode === 'before' ? targetIndex : targetIndex + 1, 0, movedId)
  if (ids.length < 2) return
  const orderedPos = siblings
    .map((row, idx) => Number(row.position ?? (idx + 1) * 1000))
    .sort((a, b) => a - b)
  for (let i = 1; i < orderedPos.length; i += 1) {
    if (orderedPos[i] <= orderedPos[i - 1]) orderedPos[i] = orderedPos[i - 1] + 0.001
  }
  const posMap = new Map(ids.map((id, i) => [id, orderedPos[i] ?? (i + 1) * 1000]))
  replaceTasks(
    props.tasks.map((row) => (posMap.has(row.id) ? { ...row, position: posMap.get(row.id) } : row)),
  )
  await itemsStore.request('POST', { params: '/reorder', body: { ids } })
  emit('reload')
}

async function onDrop(event, target) {
  event.preventDefault()
  const source = dragSource.value
  const indicator = dropIndicator.value
  dragSource.value = null
  dropIndicator.value = null
  if (!source || !indicator || indicator.key !== target.key) return
  const { mode } = indicator
  if (!isDropAllowed(source, target, mode)) return

  if (source.kind === 'project') {
    if (mode === 'inside') {
      await moveProject(source.id, target.id)
      return
    }
    const targetParent = target.parentId ?? null
    const srcProject = tree.value.projectsById.get(source.id)
    if ((srcProject?.parentId ?? null) !== targetParent) {
      const ok = await moveProject(source.id, targetParent)
      if (!ok) return
    }
    const siblings = (tree.value.childProjects.get(targetParent) ?? [])
      .map((p) => p.id)
      .filter((id) => id !== source.id)
    const idx = siblings.indexOf(target.id)
    if (idx < 0) siblings.push(source.id)
    else siblings.splice(mode === 'before' ? idx : idx + 1, 0, source.id)
    await projectsStore.reorderProjects(siblings)
    announcement.value = 'Project reordered.'
    return
  }

  if (target.kind === 'project') {
    await moveTask(source.id, { projectId: target.projectId, parentId: null })
    return
  }
  if (mode === 'inside') {
    await moveTask(source.id, { parentId: target.id })
    return
  }
  const srcTask = tree.value.tasksById.get(source.id)
  const needsMove =
    (srcTask?.parentId ?? null) !== (target.parentId ?? null) ||
    (!target.parentId && (srcTask?.projectId ?? null) !== (target.projectId ?? null))
  if (needsMove) {
    const ok = await moveTask(source.id, {
      parentId: target.parentId ?? null,
      projectId: target.projectId ?? null,
    })
    if (!ok) return
  }
  await reorderTaskSiblings(target.parentId, target.projectId, source.id, target.id, mode)
  announcement.value = 'Task reordered.'
}
</script>

<template>
  <div class="projects-layout" :class="{ 'has-panel': selectedRow && !narrow }">
    <section class="projects-main" aria-labelledby="projects-heading">
      <div class="projects-bar">
        <h1 id="projects-heading">Projects</h1>
        <div class="projects-controls">
          <button
            type="button"
            class="bar-btn"
            :aria-pressed="hideCompleted"
            @click="hideCompleted = !hideCompleted"
          >
            {{ hideCompleted ? 'Show completed' : 'Hide completed' }}
          </button>
          <button
            type="button"
            class="bar-btn"
            :aria-expanded="newProjectOpen"
            @click="newProjectOpen = !newProjectOpen"
          >
            New project
          </button>
        </div>
      </div>

      <form
        v-if="newProjectOpen"
        class="new-project-form"
        @submit.prevent="createProject(null, newProjectName)"
      >
        <label for="new-project-name" class="visually-hidden">Project name</label>
        <input
          id="new-project-name"
          v-model="newProjectName"
          type="text"
          placeholder="New project or space name"
          autocomplete="off"
        />
        <button type="submit" class="bar-btn primary" :disabled="!newProjectName.trim() || !!busy">
          Add
        </button>
        <button type="button" class="bar-btn" @click="newProjectOpen = false">Cancel</button>
      </form>

      <p v-if="failed" class="state-msg" role="alert">
        Couldn’t load projects and tasks.
        <button type="button" class="retry-btn" @click="emit('reload')">Try again</button>
      </p>
      <p v-else-if="loading && !tree.rows.length" class="state-msg" role="status">
        Loading projects…
      </p>
      <div v-else-if="!tree.rows.length" class="empty-tree" role="status">
        <p>No projects or tasks yet.</p>
        <button type="button" class="bar-btn primary" @click="newProjectOpen = true">
          Create your first project
        </button>
      </div>

      <div v-else role="tree" aria-label="Projects" class="tree-shell">
        <VirtualList ref="virtualList" class="tree-list" :items="tree.rows" :estimate="() => 48">
          <template #default="{ item: row }">
            <div
              class="tree-row"
              :class="[
                `kind-${row.kind}`,
                `level-${row.level}`,
                {
                  selected: selectedKey === row.key,
                  completed: row.completed,
                  'drop-before': dropIndicator?.key === row.key && dropIndicator?.mode === 'before',
                  'drop-after': dropIndicator?.key === row.key && dropIndicator?.mode === 'after',
                  'drop-inside': dropIndicator?.key === row.key && dropIndicator?.mode === 'inside',
                },
              ]"
              role="treeitem"
              :tabindex="activeFocusKey === row.key ? 0 : -1"
              :aria-level="row.level"
              :aria-setsize="row.setSize"
              :aria-posinset="row.posInSet"
              :aria-expanded="row.hasChildren ? String(row.expanded) : undefined"
              :aria-selected="selectedKey === row.key ? 'true' : 'false'"
              :style="{ '--depth': row.level - 1 }"
              :draggable="!row.isInbox && !busy"
              @click="selectRow(row)"
              @focus="focusedKey = row.key"
              @keydown="onTreeKeydown($event, row, tree.rows.indexOf(row))"
              @dragstart="onDragStart($event, row)"
              @dragover="onDragOver($event, row)"
              @dragend="onDragEnd"
              @drop="onDrop($event, row)"
            >
              <span
                v-for="guide in row.level - 1"
                :key="guide"
                class="tree-guide"
                :style="{ '--guide': guide - 1 }"
                aria-hidden="true"
              ></span>

              <button
                v-if="row.hasChildren"
                type="button"
                class="chevron-btn"
                tabindex="-1"
                :aria-label="(row.expanded ? 'Collapse ' : 'Expand ') + row.name"
                @click.stop="toggleBranch(row)"
              >
                <svg
                  viewBox="0 0 16 16"
                  width="14"
                  height="14"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path :d="row.expanded ? 'M4 6l4 4 4-4' : 'M6 4l4 4-4 4'" />
                </svg>
              </button>
              <span v-else class="chevron-spacer" aria-hidden="true"></span>

              <button
                v-if="row.kind === 'task'"
                type="button"
                class="check-btn"
                :class="{ checked: row.completed }"
                tabindex="-1"
                :aria-label="(row.completed ? 'Mark as open: ' : 'Mark as done: ') + row.name"
                :disabled="!!busy"
                @click.stop="toggleComplete(row)"
              >
                <svg
                  v-if="row.completed"
                  viewBox="0 0 16 16"
                  width="12"
                  height="12"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.4"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M3.5 8.5l3 3 6-6.5" />
                </svg>
              </button>

              <span class="row-name">{{ row.name }}</span>
              <span
                v-if="row.metaLabel"
                class="row-meta"
                :class="{ urgent: row.urgent && !row.completed }"
              >
                {{ row.metaLabel }}
              </span>
            </div>
          </template>
        </VirtualList>
      </div>

      <p class="visually-hidden" role="status" aria-live="polite">{{ announcement }}</p>
    </section>

    <ProjectTreePanel
      v-if="selectedRow && (!narrow || sheetOpen)"
      :row="selectedRow"
      :today="today"
      :project-options="projectOptions"
      :parent-project-options="parentProjectOptions"
      :busy="busy || saving"
      :can-schedule="canSchedule"
      :is-sheet="narrow"
      @close="closeSheet"
      @toggle-complete="toggleComplete"
      @find-time="emit('find-time', $event)"
      @see-in-week="emit('see-in-week', $event)"
      @set-due-date="setDueDate"
      @move-task-project="moveTaskToProject"
      @move-project="moveProject"
      @add-subtask="addSubtask"
      @add-task="addTaskInProject"
      @add-subproject="createProject"
    />
  </div>
</template>

<style scoped>
.projects-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: clamp(32px, 5vw, 72px);
  padding: var(--space-2) var(--space-4) var(--space-4);
  width: min(100%, 1552px);
  margin-inline: auto;
  min-height: 0;
  flex: 1;
}

.projects-layout.has-panel {
  grid-template-columns: minmax(0, 1fr) minmax(280px, 340px);
}

.projects-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.projects-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}

h1 {
  margin: 0;
  font-size: 32px;
  font-weight: 700;
  letter-spacing: var(--heading-tracking);
  line-height: 1.15;
}

.projects-controls {
  display: flex;
  align-items: center;
  gap: var(--space-1);
}

.bar-btn,
.retry-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: var(--target-size);
  min-height: var(--target-size);
  padding: 0 12px;
  border: 0;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}

.bar-btn:hover,
.retry-btn:hover {
  background: var(--light-sage);
}

.bar-btn.primary {
  background: var(--cookie-ink);
  color: var(--cookie-paper);
}

.bar-btn.primary:hover {
  background: var(--cookie-forest);
}

.new-project-form {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  margin-bottom: var(--space-2);
}

.new-project-form input {
  flex: 1;
  max-width: 360px;
  min-width: var(--target-size);
  min-height: var(--target-size);
  padding: 0 12px;
  font: inherit;
  color: var(--text-primary);
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
}

.state-msg,
.empty-tree {
  color: var(--text-secondary);
  padding: var(--space-3) 0;
}

.empty-tree {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-2);
}

.tree-shell {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.tree-list {
  flex: 1;
  min-height: 420px;
  max-height: calc(100dvh - 210px);
}

.tree-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 46px;
  padding: 4px 14px 4px calc(var(--depth) * 28px + 4px);
  border-radius: 10px;
  cursor: pointer;
  user-select: none;
}

.tree-row:hover {
  background: var(--light-sage);
}

.tree-row.selected {
  background: var(--sage);
}

.tree-row:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -2px;
}

.tree-row.drop-before::before,
.tree-row.drop-after::after {
  content: '';
  position: absolute;
  left: calc(var(--depth) * 28px + 8px);
  right: 8px;
  height: 2px;
  background: var(--heading-accent);
  pointer-events: none;
}

.tree-row.drop-before::before {
  top: 0;
}

.tree-row.drop-after::after {
  bottom: 0;
}

.tree-row.drop-inside {
  outline: 2px solid var(--heading-accent);
  outline-offset: -2px;
  background: var(--light-sage);
}

.tree-guide {
  position: absolute;
  top: 0;
  bottom: 0;
  left: calc(var(--guide) * 28px + 25px);
  width: 1px;
  background: var(--border-color);
  pointer-events: none;
}

.chevron-btn,
.chevron-spacer {
  flex: none;
  width: var(--target-size);
  height: var(--target-size);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.chevron-btn {
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  border-radius: var(--radius-pill);
  cursor: pointer;
}

.chevron-btn:hover {
  color: var(--text-primary);
}

.check-btn {
  flex: none;
  width: var(--target-size);
  height: var(--target-size);
  margin-inline: -10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  background: transparent;
  color: var(--cookie-paper);
  cursor: pointer;
}

.check-btn::before {
  content: '';
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 2px solid var(--heading-accent);
  background: transparent;
  transition: background-color 120ms ease;
}

.check-btn:hover::before {
  background: var(--light-sage);
}

.check-btn.checked::before {
  background: var(--heading-accent);
}

.check-btn svg {
  position: absolute;
  pointer-events: none;
}

.row-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-primary);
}

.kind-project.level-1 .row-name {
  font-size: 17px;
  font-weight: 700;
}

.kind-project:not(.level-1) .row-name {
  font-weight: 600;
}

.tree-row.completed .row-name {
  color: var(--text-secondary);
  text-decoration: line-through;
}

.row-meta {
  flex: none;
  font-size: 14px;
  color: var(--text-secondary);
  white-space: nowrap;
  margin-left: var(--space-2);
}

.row-meta.urgent {
  color: var(--urgent);
  font-weight: 600;
}

@media (max-width: 900px) {
  .projects-layout,
  .projects-layout.has-panel {
    grid-template-columns: minmax(0, 1fr);
    padding: var(--space-2);
  }
  .tree-list {
    max-height: none;
  }
}
</style>
