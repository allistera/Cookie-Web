<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import SidebarLayout from './SidebarLayout.vue'
import AddTaskDialog from './AddTaskDialog.vue'
import AiTaskDialog from './AiTaskDialog.vue'
import TaskFilterEditor from './TaskFilterEditor.vue'
import { createCollapsedSection } from '../lib/collapsedSection'
import {
  getStoredExpandedIds,
  saveExpandedIds,
} from '../features/documents/documentsSidebarFolders'
import { localToday } from '../lib/localDate'
import { LABEL_PALETTE } from '../lib/labelPalette'
import { filterRoute } from '../features/tasks/taskFilters'
import { normalizeLabelName } from '../features/tasks/taskLabels'
import { DIVIDER_DRAG_TYPE, TASK_DRAG_TYPE, TASKS_DRAG_TYPE } from '../features/tasks/taskOrder'
import { flattenProjectTree } from '../features/tasks/taskProjectsTree'
import { useProjectsStore } from '../stores/projects'
import { useTaskFiltersStore } from '../stores/taskFilters'
import { useTaskItemsStore } from '../stores/taskItems'
import { useTaskLabelsStore } from '../stores/taskLabels'

const taskSections = [
  {
    id: 'views',
    label: 'Task views',
    items: [
      { id: 'inbox', label: 'Inbox', icon: 'inbox' },
      { id: 'today', label: 'Today', icon: 'today' },
      { id: 'upcoming', label: 'Upcoming', icon: 'calendar_month', noDrop: true },
      { id: 'habits', label: 'Habits', icon: 'repeat', to: '/tasks/habits', noDrop: true },
    ],
  },
  { id: 'favorites', label: 'Favorites' },
  { id: 'projects', label: 'My Projects' },
  { id: 'labels', label: 'Labels' },
]

const EXPANDED_KEY = 'cookie-tasks-expanded-projects'

// Add Task is reachable from any Tasks view, so its dialog lives here beside
// the button rather than in whichever view happens to be on screen.
const addingTask = ref(false)
const addingAiTask = ref(false)

async function showGeneratedTask(item) {
  addingAiTask.value = false
  await router.push({ path: '/tasks', query: { project: 'inbox', task: item.id } })
}

const route = useRoute()
const router = useRouter()
const store = useProjectsStore()
const taskItems = useTaskItemsStore()
const labelsStore = useTaskLabelsStore()
const filtersStore = useTaskFiltersStore()

// Which projects are open, persisted so a reload restores the same tree.
const expandedIds = ref(new Set(getStoredExpandedIds(EXPANDED_KEY)))
watch(expandedIds, (ids) => saveExpandedIds(EXPANDED_KEY, ids))

const favoriteProjects = computed(() =>
  store.projects
    .filter((project) => project.isFavorite)
    .sort((a, b) => a.name.localeCompare(b.name)),
)
const projectMenu = ref(null)
const projectMenuElement = ref(null)
let projectMenuTrigger = null

async function openProjectMenu(project, event) {
  if (projectMenu.value?.project.id === project.id && projectMenuTrigger === event.currentTarget) {
    closeProjectMenu()
    return
  }
  projectMenuTrigger = event.currentTarget
  const rect = projectMenuTrigger.getBoundingClientRect()
  projectMenu.value = {
    project,
    left: Math.max(8, Math.min(rect.left, window.innerWidth - 248)),
    top: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 200)),
  }
  await nextTick()
  projectMenuElement.value?.querySelector('button')?.focus()
}

function closeProjectMenu(refocus = true) {
  projectMenu.value = null
  if (refocus) projectMenuTrigger?.focus()
}

function projectMenuAction(action) {
  const project = projectMenu.value.project
  closeProjectMenu()
  action(project)
}

function onProjectMenuPointer(event) {
  if (
    !projectMenu.value ||
    projectMenuElement.value?.contains(event.target) ||
    projectMenuTrigger?.contains(event.target)
  )
    return
  closeProjectMenu(false)
}

function onProjectMenuKey(event) {
  if (event.key === 'Escape') {
    event.preventDefault()
    closeProjectMenu()
  } else if (event.key === 'Tab') {
    closeProjectMenu()
  } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault()
    const buttons = [...projectMenuElement.value.querySelectorAll('button')]
    const index = buttons.indexOf(document.activeElement)
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? buttons.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
    buttons[next]?.focus()
  }
}

onMounted(() => document.addEventListener('pointerdown', onProjectMenuPointer))
onUnmounted(() => document.removeEventListener('pointerdown', onProjectMenuPointer))
watch(
  () => route.fullPath,
  () => closeProjectMenu(false),
)

const rows = computed(() => flattenProjectTree(store.projects, expandedIds.value))

// Which row is highlighted. Today is the default view, so a bare /tasks — no
// ?project at all — selects it, matching what TasksView already renders.
const selectedProject = computed(() =>
  route.name === 'task-habits' ? 'habits' : String(route.query.project ?? 'today'),
)

onMounted(() => {
  store.loadProjects()
  labelsStore.loadLabels()
  filtersStore.loadFilters()
})

function toggle(id) {
  const next = new Set(expandedIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expandedIds.value = next
}

// Inline create row: null when hidden, '' for a root project, or a project id
// when adding a sub-project of it.
const newProjectFor = ref(null)
const newProjectName = ref('')
const newProjectInput = ref(null)

async function showNewProject(parentId) {
  newProjectFor.value = parentId ?? ''
  newProjectName.value = ''
  await nextTick()
  newProjectInput.value?.focus()
}

// The palette's "New Project" lands here; immediate so a request raised just
// before this sidebar mounted (palette on another app) still opens the row.
watch(
  () => taskItems.viewActionRequest,
  (request) => {
    if (request?.action !== 'new-project') return
    taskItems.viewActionRequest = null
    showNewProject(null)
  },
  { immediate: true },
)

async function submitNewProject() {
  // Enter submits and unmounts the input, which fires blur; the second call
  // must be a no-op or every Enter would create the project twice.
  if (newProjectFor.value === null) return
  const name = newProjectName.value.trim()
  const parentId = newProjectFor.value === '' ? null : newProjectFor.value
  newProjectFor.value = null
  if (!name) return
  const created = await store.createProject({ name, parentId })
  if (!created) return
  if (parentId) {
    expandedIds.value = new Set([
      ...expandedIds.value,
      ...store.ancestorsOf(parentId).map((row) => row.id),
    ])
  }
}

const renamingId = ref(null)
const renameName = ref('')
const renameInput = ref(null)

async function startRename(project) {
  expandedIds.value = new Set([
    ...expandedIds.value,
    ...store.ancestorsOf(project.id).map((row) => row.id),
  ])
  renamingId.value = project.id
  renameName.value = project.name
  await nextTick()
  renameInput.value?.[0]?.focus?.()
  renameInput.value?.[0]?.select?.()
}

async function submitRename(project) {
  // Same Enter-then-blur double-fire as submitNewProject.
  if (renamingId.value !== project.id) return
  const name = renameName.value.trim()
  renamingId.value = null
  if (name && name !== project.name) await store.renameProject(project.id, name)
}

// Drag a project row onto another to re-parent it, or onto the section label
// for the root. The client only blocks the obvious self-drop; the server owns
// the cycle rule, so a drop onto a descendant fails there with a message.
const dragId = ref(null)
const dropId = ref(undefined)

function onDragStart(project, event) {
  dragId.value = project.id
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', project.id)
}

function canReparentProject(sourceId, targetId) {
  if (!sourceId || sourceId === targetId) return false
  if (targetId === null) return true
  return !store.descendantIds(sourceId).includes(targetId)
}

function onDragOver(targetId, event) {
  if (onTaskDragOver(targetId, event)) return
  if (!canReparentProject(dragId.value, targetId)) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
  dropId.value = targetId
}

function onDrop(targetId, event) {
  if (onTaskDrop(targetId, event)) return
  if (canReparentProject(dragId.value, targetId)) store.moveProject(dragId.value, targetId)
  dragId.value = null
  dropId.value = undefined
}

function onDragEnd() {
  dragId.value = null
  dropId.value = undefined
}

// A task row dragged out of the list (TasksView marks it with this MIME
// type) can be dropped on Inbox or a project to move it there, or on Today
// to make it due today. Only the type is readable while dragging; the id
// comes out on drop.
const taskDropTarget = ref(null)

// The ids a task drop applies to: the whole selection when several tasks
// were dragged together, else the one task.
function draggedTaskIds(event) {
  const many = event.dataTransfer.getData(TASKS_DRAG_TYPE)
  if (many) {
    try {
      const ids = JSON.parse(many)
      if (Array.isArray(ids) && ids.length) return ids.map(String)
    } catch {
      // Fall back to the single task below.
    }
  }
  const id = event.dataTransfer.getData(TASK_DRAG_TYPE)
  return id ? [id] : []
}

function isTaskDrag(event) {
  return Array.from(event.dataTransfer?.types ?? []).includes(TASK_DRAG_TYPE)
}

function isDividerDrag(event) {
  return Array.from(event.dataTransfer?.types ?? []).includes(DIVIDER_DRAG_TYPE)
}

// `target` is 'inbox', 'today' or a project id; null is the My Projects
// label, which is a root target for project re-parenting only — a task has
// nowhere to go there. Returns whether the event was handled as a task drag,
// so the project handlers can stand aside.
function onTaskDragOver(target, event) {
  if (target === null || !isTaskDrag(event)) return false
  if (target === 'today' && isDividerDrag(event)) return true
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
  taskDropTarget.value = target
  return true
}

function onTaskDragLeave(target) {
  if (taskDropTarget.value === target) taskDropTarget.value = null
}

function onTaskDrop(target, event) {
  if (target === null) return isTaskDrag(event)
  if (!isTaskDrag(event)) return false
  taskDropTarget.value = null
  const ids = draggedTaskIds(event)
  if (!ids.length) return true
  if (target === 'today') {
    if (!isDividerDrag(event)) {
      for (const id of ids) taskItems.setDueDate(id, localToday())
      taskItems.clearSelection()
    }
  } else {
    const projectId = target === 'inbox' ? null : target
    const toMove = ids.filter((id) => {
      const task = taskItems.itemById(id)
      return !task || (task.projectId ?? null) !== projectId
    })
    if (toMove.length > 1) taskItems.moveItems(toMove, projectId)
    else if (toMove.length === 1) taskItems.moveItem(toMove[0], projectId)
  }
  return true
}

// The cascade is the one destructive edge here: the whole subtree — and
// every task in it, plus the project's own tasks — goes with the parent, and
// there is no undo endpoint. Both counts must be named before doing it: a
// project can have no sub-projects at all and still lose tasks with a single
// click, which is the part a prompt gated only on sub-project count misses
// entirely. store.descendantIds is the same walk deleteProject uses to know
// what it is about to destroy.
async function removeProject(project) {
  const descendants = store.descendantIds(project.id)
  let taskCount
  try {
    taskCount = await taskItems.countForProjects([project.id, ...descendants])
  } catch (error) {
    // Can't tell how many tasks are at stake: refuse to guess "none" and
    // silently let a destructive delete through.
    console.error('Failed to count tasks before delete:', error)
    taskItems.notify('Failed to check for tasks before deleting.', 'error')
    return
  }

  const parts = []
  if (descendants.length) {
    const plural = descendants.length === 1 ? 'sub-project' : 'sub-projects'
    parts.push(`${descendants.length} ${plural}`)
  }
  if (taskCount) {
    const plural = taskCount === 1 ? 'task' : 'tasks'
    parts.push(`${taskCount} ${plural}`)
  }
  if (parts.length && !confirm(`Delete ${project.name} and its ${parts.join(' and ')}?`)) return

  // Capture before the delete resolves: once it succeeds the route may still
  // point at a project the server has just cascaded away.
  const viewedProject = selectedProject.value
  const viewingDoomed = viewedProject === project.id || descendants.includes(viewedProject)

  const deleted = await store.deleteProject(project.id)
  if (deleted && viewingDoomed) router.push('/tasks?project=inbox')
}

// --- Filters ---
// Saved filters are rules, like Inbox and Today: each lists the tasks it
// fits across every project. They sit in Favorites beside the starred
// projects. The section's "+" and a row's edit button open the editor
// dialog (TaskFilterEditor); double-click renames in place, as a project
// does.
const renamingFilterId = ref(null)
const renameFilterName = ref('')
const renameFilterInput = ref(null)

async function startRenameFilter(filter) {
  renamingFilterId.value = filter.id
  renameFilterName.value = filter.name
  await nextTick()
  renameFilterInput.value?.[0]?.focus?.()
  renameFilterInput.value?.[0]?.select?.()
}

async function submitRenameFilter(filter) {
  // Same Enter-then-blur double fire as submitRename.
  if (renamingFilterId.value !== filter.id) return
  const name = renameFilterName.value.trim()
  renamingFilterId.value = null
  if (!name || name === filter.name) return
  const renamed = await filtersStore.renameFilter(filter.id, name)
  if (!renamed) filtersStore.notify(filtersStore.error || 'Failed to rename the filter.', 'error')
}

// Deleting removes only the definition, never a task, so it happens at
// once with an Undo that puts the filter back where it was.
async function removeFilter(filter) {
  const viewing = selectedProject.value === `filter:${filter.id}`
  const removed = await filtersStore.deleteFilter(filter.id)
  if (!removed) {
    filtersStore.notify(filtersStore.error || 'Failed to delete the filter.', 'error')
    return
  }
  if (viewing) router.push('/tasks?project=inbox')
  filtersStore.notify(`Deleted filter "${filter.name}".`, 'info', {
    label: 'Undo',
    run: async () => {
      const restored = await filtersStore.restoreFilter(removed.filter, removed.index)
      if (!restored) {
        filtersStore.notify(filtersStore.error || 'Failed to restore the filter.', 'error')
      }
    },
  })
}

// --- Labels ---
// Same shape as the projects section: an inline create row, double-click
// to rename, hover to delete. Names are normalised here so the server is
// never asked to store one it would refuse.
const newLabelOpen = ref(false)
const newLabelName = ref('')
const newLabelInput = ref(null)

// The section folds down to its heading; adding a label opens it again so
// the create row is on screen.
const labelsSection = createCollapsedSection('cookie-tasks-labels-collapsed')

async function showNewLabel() {
  labelsSection.expand()
  newLabelOpen.value = true
  newLabelName.value = ''
  await nextTick()
  newLabelInput.value?.focus()
}

async function submitNewLabel() {
  // Enter submits and unmounts the input, which fires blur; the second call
  // must be a no-op or every Enter would create the label twice.
  if (!newLabelOpen.value) return
  const name = normalizeLabelName(newLabelName.value)
  newLabelOpen.value = false
  if (!name) return
  await labelsStore.createLabel({ name })
}

const renamingLabelId = ref(null)
const renameLabelName = ref('')
const renameLabelInput = ref(null)

async function startRenameLabel(label) {
  renamingLabelId.value = label.id
  renameLabelName.value = label.name
  await nextTick()
  renameLabelInput.value?.[0]?.focus?.()
  renameLabelInput.value?.[0]?.select?.()
}

async function submitRenameLabel(label) {
  if (renamingLabelId.value !== label.id) return
  const previousName = label.name
  const name = normalizeLabelName(renameLabelName.value)
  renamingLabelId.value = null
  if (name && name !== previousName) {
    const renamed = await labelsStore.renameLabel(label.id, name)
    if (renamed && selectedProject.value === `label:${previousName}`) {
      void router.replace({ query: { ...route.query, project: `label:${renamed.name}` } })
    }
  }
}

// The dot opens a row of swatches under the label; picking one closes it.
const recolouringId = ref(null)

function toggleSwatches(label) {
  recolouringId.value = recolouringId.value === label.id ? null : label.id
}

async function pickLabelColour(label, color) {
  recolouringId.value = null
  if (color !== label.color) await labelsStore.recolourLabel(label.id, color)
}

// Deleting strips the label from every task that carries it, so the count
// is named first. A label on no task just goes.
async function removeLabel(label) {
  if (label.taskCount) {
    const plural = label.taskCount === 1 ? 'task' : 'tasks'
    if (!confirm(`Remove @${label.name} from ${label.taskCount} ${plural} and delete it?`)) return
  }
  const viewing = selectedProject.value === `label:${label.name}`
  const deleted = await labelsStore.deleteLabel(label.id)
  if (deleted && viewing) router.push('/tasks?project=inbox')
}

// A task dragged out of the list can be dropped on a label to tag it. The
// task is in the loaded list (that is where it was dragged from), so its
// current labels are known here; a divider carries no labels and is
// refused while still in the air.
function onLabelDragOver(label, event) {
  if (!isTaskDrag(event) || isDividerDrag(event)) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'link'
  taskDropTarget.value = `label:${label.name}`
}

function onLabelDrop(label, event) {
  taskDropTarget.value = null
  if (!isTaskDrag(event) || isDividerDrag(event)) return
  for (const id of draggedTaskIds(event)) {
    const task = taskItems.items.find((row) => row.id === id)
    if (!task || task.labels?.includes(label.name)) continue
    taskItems.setLabels(id, [...(task.labels ?? []), label.name])
  }
  taskItems.clearSelection()
}
</script>

<template>
  <aside class="left-sidebar tasks-sidebar" aria-label="Tasks sidebar">
    <!-- Reachable from every Tasks view, so the task it creates goes to the
       Inbox rather than to whichever project happens to be on screen. -->
    <button class="compose-btn" type="button" @click="addingTask = true">
      <span class="material-symbols-outlined" aria-hidden="true">add_task</span>
      <span>Add Task</span>
    </button>

    <button class="compose-btn ai-task-button" type="button" @click="addingAiTask = true">
      <span class="material-symbols-outlined" aria-hidden="true">auto_awesome</span>
      <span>AI Task</span>
    </button>
    <AiTaskDialog v-if="addingAiTask" @close="addingAiTask = false" @created="showGeneratedTask" />

    <AddTaskDialog v-if="addingTask" @close="addingTask = false" />

    <SidebarLayout app="tasks" :sections="taskSections">
      <template #views="{ items }">
        <nav class="sidebar-nav tasks-views-nav" aria-label="Task views">
          <!-- Upcoming takes drops on individual days only, and Habits holds no tasks. -->
          <router-link
            v-for="view in items"
            :key="view.id"
            :to="view.to ?? { path: '/tasks', query: { project: view.id } }"
            class="nav-item"
            :class="{
              active: selectedProject === view.id,
              'drop-target': taskDropTarget === view.id,
            }"
            @dragover="!view.noDrop && onTaskDragOver(view.id, $event)"
            @dragleave="onTaskDragLeave(view.id)"
            @drop.prevent="!view.noDrop && onTaskDrop(view.id, $event)"
          >
            <span
              class="material-symbols-outlined"
              :class="{ 'nav-icon-red': view.id === 'inbox' }"
              aria-hidden="true"
              >{{ view.icon }}</span
            >
            <span class="nav-text">{{ view.label }}</span>
          </router-link>
        </nav>
      </template>
      <template #favorites>
        <!-- Favorites gathers the shortcuts: saved filters first, then the
       projects starred from the tree below. A filter is a rule like Inbox
       and Today, collecting tasks from across the projects; a favorite
       project is a second way to its row in My Projects. -->
        <div class="sb-section-label tasks-projects-label">
          <span>Favorites</span>
          <button
            class="new-filter-btn"
            type="button"
            title="New filter"
            aria-label="New filter"
            @click.stop="filtersStore.openEditor()"
          >
            <span class="material-symbols-outlined" aria-hidden="true">add</span>
          </button>
        </div>
        <nav class="sidebar-nav tasks-favorites-nav" aria-label="Favorites">
          <router-link
            v-for="filter in filtersStore.filters"
            :key="filter.id"
            :to="filterRoute(filter)"
            class="nav-item project-item filter-item"
            :class="{ active: selectedProject === `filter:${filter.id}` }"
            @dblclick.prevent="startRenameFilter(filter)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">filter_alt</span>
            <input
              v-if="renamingFilterId === filter.id"
              ref="renameFilterInput"
              v-model="renameFilterName"
              class="project-rename-input"
              :aria-label="`Rename ${filter.name}`"
              maxlength="60"
              @click.prevent.stop
              @keydown.enter.prevent="submitRenameFilter(filter)"
              @keydown.escape="renamingFilterId = null"
              @blur="submitRenameFilter(filter)"
            />
            <span v-else class="nav-text">{{ filter.name }}</span>
            <span class="row-actions" @click.prevent.stop>
              <button
                class="row-action-btn"
                data-action="edit"
                :title="`Edit ${filter.name}`"
                :aria-label="`Edit filter ${filter.name}`"
                @click="filtersStore.openEditor({ filter })"
              >
                <span class="material-symbols-outlined" aria-hidden="true">edit</span>
              </button>
              <button
                class="row-action-btn"
                data-action="delete"
                :title="`Delete ${filter.name}`"
                :aria-label="`Delete filter ${filter.name}`"
                @click="removeFilter(filter)"
              >
                <span class="material-symbols-outlined" aria-hidden="true">delete</span>
              </button>
            </span>
          </router-link>
          <router-link
            v-for="project in favoriteProjects"
            :key="project.id"
            :to="{ path: '/tasks', query: { project: project.id } }"
            class="nav-item project-item"
            :class="{
              active: selectedProject === project.id,
              'drop-target': taskDropTarget === project.id,
            }"
            @dragover="onTaskDragOver(project.id, $event)"
            @dragleave="onTaskDragLeave(project.id)"
            @drop.prevent="onTaskDrop(project.id, $event)"
          >
            <span class="project-arrow-spacer" aria-hidden="true"></span>
            <span class="project-symbol" aria-hidden="true"></span>
            <span class="nav-text">{{ project.name }}</span>
            <span
              v-if="project.taskCount > 0"
              class="project-task-count"
              :aria-label="`${project.taskCount} unfinished tasks`"
              >{{ project.taskCount }}</span
            >
            <span class="row-actions" @click.prevent.stop>
              <button
                class="row-action-btn"
                type="button"
                :aria-label="`More actions for ${project.name}`"
                aria-haspopup="menu"
                :aria-expanded="projectMenu?.project.id === project.id"
                @click="openProjectMenu(project, $event)"
              >
                <span class="material-symbols-outlined" aria-hidden="true">more_horiz</span>
              </button>
            </span>
          </router-link>
          <p
            v-if="!filtersStore.filters.length && !favoriteProjects.length"
            class="tasks-favorites-empty"
          >
            No favorites yet
          </p>
        </nav>
      </template>
      <template #projects>
        <div
          class="sb-section-label tasks-projects-label"
          :class="{ 'drop-target': dropId === null }"
          @dragover="onDragOver(null, $event)"
          @dragleave="dropId = undefined"
          @drop.prevent="onDrop(null, $event)"
        >
          <span>My Projects</span>
          <button
            class="new-project-btn"
            type="button"
            title="New project"
            aria-label="New project"
            @click.stop="showNewProject(null)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">add</span>
          </button>
        </div>
        <nav class="sidebar-nav tasks-projects-nav" aria-label="My projects">
          <router-link
            v-for="row in rows"
            :key="row.item.id"
            :to="{ path: '/tasks', query: { project: row.item.id } }"
            class="nav-item project-item"
            :class="{
              active: selectedProject === row.item.id,
              dragging: dragId === row.item.id,
              'drop-target': dropId === row.item.id || taskDropTarget === row.item.id,
            }"
            :style="{ paddingLeft: `${10 + row.depth * 14}px` }"
            draggable="true"
            @dblclick.prevent="startRename(row.item)"
            @dragstart="onDragStart(row.item, $event)"
            @dragover="onDragOver(row.item.id, $event)"
            @dragleave="((dropId = undefined), onTaskDragLeave(row.item.id))"
            @drop.prevent="onDrop(row.item.id, $event)"
            @dragend="onDragEnd"
          >
            <button
              v-if="row.hasChildren"
              class="project-arrow"
              type="button"
              :aria-expanded="row.expanded"
              :aria-label="`${row.expanded ? 'Collapse' : 'Expand'} ${row.item.name}`"
              @click.prevent.stop="toggle(row.item.id)"
            >
              <span class="material-symbols-outlined" aria-hidden="true">
                {{ row.expanded ? 'keyboard_arrow_down' : 'keyboard_arrow_right' }}
              </span>
            </button>
            <span v-else class="project-arrow-spacer" aria-hidden="true"></span>
            <span class="project-symbol" aria-hidden="true"></span>
            <input
              v-if="renamingId === row.item.id"
              ref="renameInput"
              v-model="renameName"
              class="project-rename-input"
              :aria-label="`Rename ${row.item.name}`"
              @click.prevent.stop
              @keydown.enter.prevent="submitRename(row.item)"
              @keydown.escape="renamingId = null"
              @blur="submitRename(row.item)"
            />
            <span v-else class="nav-text">{{ row.item.name }}</span>
            <span
              v-if="row.item.taskCount > 0"
              class="project-task-count"
              :aria-label="`${row.item.taskCount} unfinished tasks`"
              >{{ row.item.taskCount }}</span
            >
            <span class="row-actions" @click.prevent.stop>
              <button
                class="row-action-btn"
                type="button"
                :aria-label="`More actions for ${row.item.name}`"
                aria-haspopup="menu"
                :aria-expanded="projectMenu?.project.id === row.item.id"
                @click="openProjectMenu(row.item, $event)"
              >
                <span class="material-symbols-outlined" aria-hidden="true">more_horiz</span>
              </button>
            </span>
          </router-link>
          <form
            v-if="newProjectFor !== null"
            class="new-project-row"
            @submit.prevent="submitNewProject"
          >
            <input
              ref="newProjectInput"
              v-model="newProjectName"
              class="project-rename-input"
              placeholder="Project name"
              aria-label="New project name"
              @keydown.enter.prevent="submitNewProject"
              @keydown.escape="newProjectFor = null"
              @blur="submitNewProject"
            />
          </form>
          <p v-if="!rows.length && newProjectFor === null" class="tasks-projects-empty">
            No projects yet
          </p>
        </nav>
      </template>
      <template #labels>
        <div class="sb-section-label tasks-projects-label">
          <button
            type="button"
            class="sb-section-toggle"
            :aria-expanded="!labelsSection.collapsed.value"
            aria-controls="tasks-labels-nav"
            @click="labelsSection.toggle()"
          >
            <span>Labels</span>
            <span class="material-symbols-outlined" aria-hidden="true">
              {{ labelsSection.collapsed.value ? 'keyboard_arrow_right' : 'keyboard_arrow_down' }}
            </span>
          </button>
          <button
            class="new-label-btn"
            type="button"
            title="New label"
            aria-label="New label"
            @click.stop="showNewLabel"
          >
            <span class="material-symbols-outlined" aria-hidden="true">add</span>
          </button>
        </div>
        <nav
          v-show="!labelsSection.collapsed.value"
          id="tasks-labels-nav"
          class="sidebar-nav tasks-labels-nav"
          aria-label="Labels"
        >
          <template v-for="label in labelsStore.labels" :key="label.id">
            <router-link
              :to="{ path: '/tasks', query: { project: `label:${label.name}` } }"
              class="nav-item project-item label-item"
              :class="{
                active: selectedProject === `label:${label.name}`,
                'drop-target': taskDropTarget === `label:${label.name}`,
              }"
              @dblclick.prevent="startRenameLabel(label)"
              @dragover="onLabelDragOver(label, $event)"
              @dragleave="onTaskDragLeave(`label:${label.name}`)"
              @drop.prevent="onLabelDrop(label, $event)"
            >
              <button
                type="button"
                class="label-dot"
                :style="{ backgroundColor: label.color }"
                :aria-label="`Change colour of ${label.name}`"
                :aria-expanded="recolouringId === label.id"
                @click.prevent.stop="toggleSwatches(label)"
              ></button>
              <input
                v-if="renamingLabelId === label.id"
                ref="renameLabelInput"
                v-model="renameLabelName"
                class="project-rename-input"
                :aria-label="`Rename ${label.name}`"
                @click.prevent.stop
                @keydown.enter.prevent="submitRenameLabel(label)"
                @keydown.escape="renamingLabelId = null"
                @blur="submitRenameLabel(label)"
              />
              <span v-else class="nav-text">{{ label.name }}</span>
              <span v-if="label.taskCount" class="nav-badge">{{ label.taskCount }}</span>
              <span class="row-actions" @click.prevent.stop>
                <button
                  class="row-action-btn"
                  data-action="delete"
                  :title="`Delete ${label.name}`"
                  :aria-label="`Delete label ${label.name}`"
                  @click="removeLabel(label)"
                >
                  <span class="material-symbols-outlined" aria-hidden="true">delete</span>
                </button>
              </span>
            </router-link>
            <div
              v-if="recolouringId === label.id"
              class="label-swatches"
              role="group"
              :aria-label="`Colour for ${label.name}`"
            >
              <button
                v-for="color in LABEL_PALETTE"
                :key="color"
                type="button"
                class="label-color-swatch"
                :class="{ selected: label.color === color }"
                :style="{ backgroundColor: color }"
                :title="color"
                :aria-label="`Use ${color}`"
                @click="pickLabelColour(label, color)"
              ></button>
            </div>
          </template>
          <form
            v-if="newLabelOpen"
            class="new-project-row new-label-row"
            @submit.prevent="submitNewLabel"
          >
            <input
              ref="newLabelInput"
              v-model="newLabelName"
              class="project-rename-input"
              placeholder="Label name"
              aria-label="New label name"
              @keydown.enter.prevent="submitNewLabel"
              @keydown.escape="newLabelOpen = false"
              @blur="submitNewLabel"
            />
          </form>
          <p v-if="!labelsStore.labels.length && !newLabelOpen" class="tasks-labels-empty">
            No labels yet
          </p>
        </nav>
      </template>
    </SidebarLayout>
    <TaskFilterEditor v-if="filtersStore.editor" />
    <div
      v-if="projectMenu"
      ref="projectMenuElement"
      class="project-menu"
      role="menu"
      :aria-label="`Actions for ${projectMenu.project.name}`"
      :style="{ left: `${projectMenu.left}px`, top: `${projectMenu.top}px` }"
      @keydown="onProjectMenuKey"
    >
      <button
        type="button"
        role="menuitem"
        @click="projectMenuAction((project) => store.setFavorite(project.id, !project.isFavorite))"
      >
        <span class="material-symbols-outlined" aria-hidden="true">favorite</span>
        {{ projectMenu.project.isFavorite ? 'Remove from favorites' : 'Add to favorites' }}
      </button>
      <hr />
      <button
        type="button"
        role="menuitem"
        data-action="add"
        @click="projectMenuAction((project) => showNewProject(project.id))"
      >
        <span class="material-symbols-outlined" aria-hidden="true">add</span> Add sub-project
      </button>
      <button type="button" role="menuitem" @click="projectMenuAction(startRename)">
        <span class="material-symbols-outlined" aria-hidden="true">edit</span> Rename
      </button>
      <button
        type="button"
        role="menuitem"
        class="project-menu-delete"
        data-action="delete"
        @click="projectMenuAction(removeProject)"
      >
        <span class="material-symbols-outlined" aria-hidden="true">delete</span> Delete
      </button>
    </div>
  </aside>
</template>

<style scoped>
.project-menu {
  position: fixed;
  z-index: var(--z-popover);
  width: 240px;
  padding: 6px;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  background: var(--bg-primary);
  box-shadow: 0 8px 28px #0002;
}
.project-menu button {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 9px 10px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.project-menu button:hover,
.project-menu button:focus-visible {
  background: var(--bg-hover);
}
.project-menu .material-symbols-outlined {
  font-size: 18px;
}
.project-menu hr {
  border: 0;
  border-top: 1px solid var(--border-color);
  margin: 4px 0;
}
.project-menu .project-menu-delete {
  color: var(--accent-red, #dc2626);
}
@media (hover: none) {
  .project-item .row-actions {
    opacity: 1;
  }
}
.ai-task-button {
  margin-bottom: 12px;
}
/* Long project names truncate so a badge never overflows the sidebar. */
.tasks-sidebar .nav-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* A filter row's icon lines up with the # of the project rows below it. */
.filter-item .material-symbols-outlined {
  font-size: 16px;
  margin-left: 1px;
}

/* A text marker rather than an icon: projects carry no colour or emoji, the
   same idea the documents sidebar uses for its tag rows. Here it is rendered
   as generated content rather than a text node, so a row's rendered text
   stays just its project name. */
.project-symbol {
  width: 18px;
  flex: 0 0 auto;
  color: var(--text-secondary);
  font-size: 15px;
  text-align: center;
}

.project-symbol::before {
  content: '#';
}

.project-arrow,
.project-arrow-spacer {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex: 0 0 auto;
  margin-left: -4px;
  border: none;
  background: none;
  padding: 0;
  color: inherit;
  cursor: pointer;
}

.project-arrow .material-symbols-outlined {
  font-size: 16px;
}

.tasks-favorites-empty,
.tasks-projects-empty,
.tasks-labels-empty {
  margin: 0;
  padding: 2px 8px;
  font-size: 13px;
  color: var(--text-secondary);
}

.tasks-projects-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.new-project-btn,
.new-filter-btn,
.new-label-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  margin: -5px -4px -5px 0;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-secondary);
  padding: 0;
  cursor: pointer;
}

.new-project-btn:hover,
.new-project-btn:focus-visible,
.new-filter-btn:hover,
.new-filter-btn:focus-visible,
.new-label-btn:hover,
.new-label-btn:focus-visible {
  background-color: var(--bg-hover);
  color: var(--text-primary);
  outline: none;
}

/* Hidden by opacity, not display: display-none rows became unreachable to
   assistive tech and to WebKit hit testing in the documents sidebar. */
/* Out of flow, so a project name gets the row's whole width instead of
   permanently losing 42px to controls that are invisible until you hover —
   which is what was clipping nested names like "Home Dashboard" to
   "Home Das…". The fade masks the end of a long name while the controls
   are showing. */
.project-item .row-actions {
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  gap: 2px;
  padding-left: 28px;
  background: linear-gradient(to right, transparent, var(--bg-hover) 28px);
  opacity: 0;
}

.project-task-count {
  order: 1;
  flex-shrink: 0;
  margin-left: auto;
  color: var(--text-secondary);
  opacity: 0.6;
  font-size: 12px;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}

/* Reserve the menu's space so it never overlaps the count or shifts it. */
.project-item:has(.project-task-count) .row-actions {
  position: static;
  transform: none;
  flex-shrink: 0;
  padding-left: 0;
  background: none;
}

.project-item:hover .row-actions,
.project-item:focus-within .row-actions {
  opacity: 1;
}

.row-action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  overflow: hidden;
  flex-shrink: 0;
  border: none;
  background: none;
  padding: 1px;
  cursor: pointer;
  color: inherit;
  opacity: 0.65;
  border-radius: 4px;
}

.row-action-btn:hover {
  opacity: 1;
}

.row-action-btn .material-symbols-outlined {
  font-size: 15px;
}

.new-project-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
}

.project-rename-input {
  flex: 1;
  min-width: 0;
  font: inherit;
  color: inherit;
  background: transparent;
  border: 1px solid currentColor;
  border-radius: 4px;
  padding: 1px 4px;
}

.project-item.dragging {
  opacity: 0.5;
}

.drop-target {
  outline: 1.5px dashed currentColor;
  outline-offset: -1.5px;
  border-radius: 6px;
}

.tasks-labels-nav {
  margin-top: 2px;
}

.label-dot {
  width: 10px;
  height: 10px;
  flex: 0 0 auto;
  margin: 0 4px;
  border: none;
  border-radius: 50%;
  padding: 0;
  cursor: pointer;
}

.label-dot:focus-visible {
  outline: 2px solid var(--text-secondary);
  outline-offset: 2px;
}

.label-swatches {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 4px 10px 8px 28px;
}

.label-color-swatch {
  width: 18px;
  height: 18px;
  border: 2px solid transparent;
  border-radius: 50%;
  padding: 0;
  cursor: pointer;
}

.label-color-swatch.selected {
  border-color: var(--text-primary);
}
</style>
