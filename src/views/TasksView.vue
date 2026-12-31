<script setup>
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue'
import { useRoute, useRouter } from 'vue-router'

import CommitmentRow from '../components/CommitmentRow.vue'
import { useDatedCommitments } from '../composables/useDatedCommitments'
import DailyCapacity from '../components/DailyCapacity.vue'
import TaskActivity from '../components/TaskActivity.vue'
import TaskDisplay from '../components/TaskDisplay.vue'
const TaskDetailPanel = defineAsyncComponent(() => import('../components/TaskDetailPanel.vue'))
import {
  addDays,
  describeRule,
  filterIdOf,
  isFilterProject,
  isQueryFilter,
} from '../features/tasks/taskFilters'
import {
  DIVIDER_DRAG_TYPE,
  TASK_DRAG_TYPE,
  TASKS_DRAG_TYPE,
  orderAfterDrop,
} from '../features/tasks/taskOrder'
import { blockedLine, isBlocked } from '../features/tasks/taskDependencies'
import { PRIORITIES, priorityOf } from '../features/tasks/taskPriority'
import { SOMEDAY, isSomeday } from '../features/tasks/taskSomeday'
import { UPCOMING, upcomingDayAfterStep, upcomingGroups } from '../features/tasks/taskUpcoming'
import { useInlineEdit } from '../composables/useInlineEdit'
import { useLocalToday } from '../composables/useLocalToday'
import { labelChipStyle } from '../features/tasks/taskLabels'
import { useProjectsStore } from '../stores/projects'
import { useTaskFiltersStore } from '../stores/taskFilters'
import { useTaskLabelsStore } from '../stores/taskLabels'
import { useTaskItemsStore } from '../stores/taskItems'

const TaskTemplates = defineAsyncComponent(() => import('../components/TaskTemplates.vue'))
const TaskHabits = defineAsyncComponent(() => import('../components/TaskHabits.vue'))
const templateSelection = ref(null)
const historyOpen = ref(false)
const route = useRoute()
const router = useRouter()
const projects = useProjectsStore()
const items = useTaskItemsStore()
const today = useLocalToday()
// Daily Capacity: the day's tasks against the calendar's free time, above
// Today and under each day of Upcoming.
const taskLayout = computed(() => (route.query.layout === 'board' ? 'board' : 'list'))
const grouping = computed(() => (route.query.group === 'labels' ? 'labels' : 'priority'))
function setLayout(layout) {
  router.replace({ query: { ...route.query, layout } })
}
function setGrouping(group) {
  router.replace({ query: { ...route.query, group } })
}
function resetDisplay() {
  const query = { ...route.query }
  delete query.layout
  delete query.group
  router.replace({ query })
}

// 'inbox' is a filter, not a project id — the Inbox is the tasks that belong
// to no project, so there is no row to look up.
const project = computed(() => String(route.query.project ?? 'today'))
const isInbox = computed(() => project.value === 'inbox')
// Today, like Inbox, is a rule rather than a project: nothing to rename,
// describe or nest, and no single project a new task would belong to.
const isToday = computed(() => project.value === 'today')
// Upcoming is a rule as well: the week ahead, a group per day, from every
// project. Its rows are ordered by day and time, so a drag there does not
// re-arrange them; it moves a task to another day.
const isUpcoming = computed(() => project.value === UPCOMING)
const {
  byDay: commitments,
  refresh: refreshCommitments,
  removeLinked,
} = useDatedCommitments({ enabled: () => isToday.value || isUpcoming.value })
// A label view is a rule too: it lists every task carrying the label,
// across projects, so there is nothing to rename or describe and no single
// project a divider could belong to.
const isLabel = computed(() => project.value.startsWith('label:'))
const labelName = computed(() => (isLabel.value ? project.value.slice('label:'.length) : ''))
const labels = useTaskLabelsStore()
const labelStyle = computed(() => labelChipStyle(labels.byName.get(labelName.value)?.color))
// A saved filter is the broadest rule: whatever its rules gather, from
// every project. Its name and rules come from the filters store; the rows
// come back by due date, so there is nothing to re-arrange and nowhere for
// a divider or a new task to go.
const isFilter = computed(() => isFilterProject(project.value))
const filters = useTaskFiltersStore()
const currentFilter = computed(() =>
  isFilter.value ? filters.byId(filterIdOf(project.value)) : undefined,
)
// A filter written as a query shows the query itself; one built from rules
// shows them as chips.
const filterQuery = computed(() =>
  currentFilter.value && isQueryFilter(currentFilter.value) ? currentFilter.value.query : '',
)
const filterRules = computed(() =>
  (currentFilter.value?.rules ?? []).map((rule) =>
    describeRule(rule, { projects: projects.projects }),
  ),
)
const filterMissing = computed(() => isFilter.value && filters.isLoaded && !currentFilter.value)
const isRule = computed(
  () => isInbox.value || isToday.value || isUpcoming.value || isLabel.value || isFilter.value,
)
const current = computed(() =>
  isRule.value ? null : (projects.projectsById.get(project.value) ?? null),
)
const ancestors = computed(() =>
  isRule.value ? [] : projects.ancestorsOf(project.value).slice(0, -1),
)
const title = computed(() => {
  if (isToday.value) return 'Today'
  if (isUpcoming.value) return 'Upcoming'
  if (isLabel.value) return `@${labelName.value}`
  if (isFilter.value) return currentFilter.value?.name ?? 'Filter'
  return isInbox.value ? 'Inbox' : (current.value?.name ?? '')
})
const crumb = computed(() => {
  if (isLabel.value) return 'Labels'
  return isFilter.value ? 'Favorites' : 'My Projects'
})
// Today and Upcoming have no compose row (a new task needs a home), and
// neither does a filter: its rows are whatever the rules gather, not a list
// to add to.
const canCompose = computed(() => !isToday.value && !isUpcoming.value && !isFilter.value)

// Today's rows come from across the tree, so each says where it lives.
function homeOf(item) {
  if (!item.projectId) return 'Inbox'
  return projects.projectsById.get(item.projectId)?.name ?? 'Inbox'
}

// Which task the panel is showing, if any. Keeping it in the URL makes a task
// linkable and survive a reload.
const openTaskId = computed(() => {
  const id = route.query.task
  return id ? String(id) : ''
})

// Deleting cascades to any sub-tasks and there is no undo endpoint, so it
// confirms first and names what it is about to remove — the same bargain the
// detail panel's delete makes. A divider holds nothing, so it just goes.
async function removeItem(item) {
  if (!isDivider(item) && !confirm(`Delete "${item.content}"?`)) return
  const open = items.itemById(openTaskId.value)
  const closesPanel = openTaskId.value === item.id || open?.parentId === item.id
  if (await items.deleteItem(item.id)) {
    if (closesPanel) {
      const query = { ...route.query }
      delete query.task
      router.replace({ query })
    }
  }
}

// --- Dividers ---
// A rule between rows to group them (kind: 'divider'). The line under each
// row grows a plus when the pointer rests on it; the plus adds a divider
// there. Today spans every project, so it has no list to put one in, and a
// search shows rows out of context, so neither offers the plus.
function isDivider(item) {
  return item.kind === 'divider'
}

// A divider's heading sits on the rule's midpoint and edits in place. Only
// one edits at a time; Enter or blur saves, Escape discards, and a cleared
// heading returns the divider to a plain rule.
const editingDividerId = ref(null)
const dividerDraft = ref('')
const dividerInput = ref(null)

async function startDividerEdit(item) {
  editingDividerId.value = item.id
  dividerDraft.value = item.content ?? ''
  await nextTick()
  dividerInput.value?.[0]?.focus?.()
  dividerInput.value?.[0]?.select?.()
}

async function submitDividerEdit(item) {
  // Same Enter-then-blur double fire as the title edit: the second call
  // must be a no-op.
  if (editingDividerId.value !== item.id) return
  const content = dividerDraft.value.trim()
  editingDividerId.value = null
  if (content !== (item.content ?? '')) await items.setDividerText(item.id, content)
}

const canAddDividers = computed(
  () =>
    taskLayout.value === 'list' &&
    !isToday.value &&
    !isUpcoming.value &&
    !isLabel.value &&
    !isFilter.value,
)
// One at a time: a second click while the first is still on its way would
// put two rules side by side.
const addingDivider = ref(false)

// No plus on either side of a divider: two rules in a row say nothing.
function offersDividerAfter(index) {
  if (!canAddDividers.value) return false
  const next = visibleItems.value[index + 1]
  return !isDivider(visibleItems.value[index]) && !(next && isDivider(next))
}

async function addDividerAfter(item) {
  if (addingDivider.value) return
  addingDivider.value = true
  try {
    await items.addDivider({ projectId: isInbox.value ? null : project.value, afterId: item.id })
  } finally {
    addingDivider.value = false
  }
}

function open(id) {
  router.push({ path: '/tasks', query: { ...route.query, task: id } })
}

function closeTask() {
  const query = { ...route.query }
  delete query.task
  router.push({ path: '/tasks', query })
}

function labelOf(item) {
  return isDivider(item) ? item.content || 'divider' : item.content
}

function labelStyleOf(name) {
  return labelChipStyle(labels.byName.get(name)?.color)
}

const DUE_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]

// due_date is a plain calendar date with no zone, so it is formatted from its
// own parts rather than through a Date: constructing one and formatting it in
// the local zone moves the chip a day for anyone west of Greenwich. Intl is
// avoided for a second reason — en-GB's short September is 'Sep' on some ICU
// versions and 'Sept' on others, which would pass locally and fail in CI.
// Today carries overdue tasks forward, so its rows no longer share one date.
// A row due today needs no chip — the heading already says so — but anything
// late does, and says it plainly.
function isOverdue(item) {
  return Boolean(item.dueDate) && item.dueDate < today.value
}

// Nor does a row in Upcoming, which sits under its day's heading.
function showsDue(item) {
  if (isUpcoming.value) return false
  return Boolean(item.dueDate) && (!isToday.value || isOverdue(item))
}

function formatDue(dueDate) {
  if (isSomeday(dueDate)) return 'Someday'
  const [, month, day] = dueDate.split('-')
  return `${Number(day)} ${DUE_MONTHS[Number(month) - 1]}`
}

function formatTime(dueTime) {
  const [hourText, minute] = dueTime.split(':')
  const hour = Number(hourText)
  return `${hour % 12 || 12}:${minute} ${hour < 12 ? 'AM' : 'PM'}`
}

function formatDueLine(item) {
  const parts = []
  if (showsDue(item)) parts.push(formatDue(item.dueDate))
  if (item.dueTime) parts.push(formatTime(item.dueTime))
  return parts.join(' · ')
}

onMounted(() => {
  projects.loadProjects()
  items.loadItems(project.value)
  if (isFilter.value) filters.loadFilters()
})

watch(project, (next) => {
  items.loadItems(next)
  if (isFilterProject(next)) filters.loadFilters()
})

// Today, Upcoming and filters list what is due as of a date, so a list left open
// past midnight is read again. loadItems skips a list already on the right day:
// the second try is for a laptop that wakes before its network does.
function loadNewDay() {
  if (items.loadedProject === project.value)
    void items.loadItems(project.value, { preserveOnError: true })
}
watch(today, loadNewDay)
onMounted(() => window.addEventListener('online', loadNewDay))
onBeforeUnmount(() => window.removeEventListener('online', loadNewDay))

const titleEdit = useInlineEdit({
  read: () => current.value?.name ?? '',
  // An empty title is not a rename: leaving edit mode keeps the existing name,
  // which is what Enter on a cleared field should do.
  write: (name) => (name ? projects.renameProject(project.value, name) : undefined),
  canEdit: () => !isRule.value,
})

const descriptionEdit = useInlineEdit({
  read: () => current.value?.description ?? '',
  write: (description) => projects.describeProject(project.value, description),
  canEdit: () => !isRule.value,
  selectAll: false,
})

// Descriptions are multi-line, so Enter makes a newline and only blur (or
// Escape, discarding) leaves the edit. The rows track the draft as a fallback
// for browsers without field-sizing, which otherwise does the growing.
const descriptionRows = computed(() =>
  Math.min(8, Math.max(2, descriptionEdit.draft.value.split('\n').length)),
)

// Sub-tasks live inside their parent's panel, not in the list; the store
// still loads them so the panel can resolve them from the same list. A
// query filter is the exception: it lists the sub-tasks it fits as rows of
// their own (`subtask` asks for exactly those), and the store marks the
// ones only there for a panel as detailOnly.
const topLevelItems = computed(() =>
  items.items.filter((item) => (!item.parentId || items.listsSubtasks) && !item.detailOnly),
)

const taskOffset = ref(0)
watch(project, () => {
  taskOffset.value = 0
  composing.value = false
  editingDividerId.value = null
  bulkMenu.value = null
  titleEdit.editing.value = false
  descriptionEdit.editing.value = false
})
const visibleItems = computed(() =>
  topLevelItems.value.slice(taskOffset.value, taskOffset.value + 100),
)
// A later page emptied by a bulk delete (or completion) falls back to the
// last page that still has rows, rather than showing nothing.
watch(
  () => topLevelItems.value.length,
  (count) => {
    if (taskOffset.value && taskOffset.value >= count) {
      taskOffset.value = Math.max(0, Math.floor((count - 1) / 100) * 100)
    }
  },
)
async function nextTaskPage() {
  if (taskOffset.value + 100 >= topLevelItems.value.length) {
    // A project switch mid-load resets the offset for the new project; don't
    // skip its first page by advancing it with this project's result.
    const scope = project.value
    await items.loadMoreItems()
    if (project.value !== scope) return
  }
  if (taskOffset.value + 100 < topLevelItems.value.length) taskOffset.value += 100
}

// What a day is asked to hold: every task listed for it, whichever page of
// the list is showing.
const capacityTasks = computed(() => topLevelItems.value.filter((item) => !isDivider(item)))
const capacityTasksByDay = computed(() => {
  const byDay = new Map()
  for (const item of capacityTasks.value) {
    if (!byDay.has(item.dueDate)) byDay.set(item.dueDate, [])
    byDay.get(item.dueDate).push(item)
  }
  return byDay
})

const selectedIdSet = computed(() => new Set(items.selectedIds))

// Upcoming is grouped by day in either layout: day sections down the list,
// or a column per day on the board.
const taskGroups = computed(() => {
  if (isUpcoming.value) {
    return upcomingGroups(
      visibleItems.value.filter((item) => !isDivider(item)),
      today.value,
    )
  }
  if (taskLayout.value === 'list') return [{ id: 'list', items: visibleItems.value }]
  const tasks = visibleItems.value.filter((item) => !isDivider(item))
  if (grouping.value === 'priority') {
    const byPriority = new Map(PRIORITIES.map((priority) => [priority.value, []]))
    for (const item of tasks) {
      byPriority.get(priorityOf(item))?.push(item)
    }
    return PRIORITIES.map((priority) => ({
      id: priority.value,
      name: priority.label,
      items: byPriority.get(priority.value) ?? [],
    }))
  }
  const byLabel = new Map()
  const unlabelled = []
  for (const item of tasks) {
    if (!item.labels?.length) {
      unlabelled.push(item)
      continue
    }
    for (const label of item.labels) {
      let bucket = byLabel.get(label)
      if (!bucket) {
        bucket = []
        byLabel.set(label, bucket)
      }
      bucket.push(item)
    }
  }
  const labelNames = [...byLabel.keys()].sort((a, b) => a.localeCompare(b))
  return [
    ...labelNames.map((label) => ({
      id: `label:${label}`,
      name: label,
      style: labelStyleOf(label),
      items: byLabel.get(label),
    })),
    { id: 'unlabelled', name: 'No label', items: unlabelled },
  ]
})

// --- Drag and drop ---
// A row is dragged by the grip that appears at its left edge. Dropped on
// another row it re-arranges the list; dropped on the sidebar (Inbox, Today,
// or a project) it moves — TasksSidebar handles those drops, reading the id
// back from this MIME type. Today is ordered by due date, so there a row can
// only be re-arranged among the rows due the same day.
const dragTaskId = ref(null)
// More than one task in the air: only the sidebar takes the drop.
const draggingMany = ref(false)
const dropRowId = ref(null)
const dropPlace = ref('after')
const draggedItem = computed(() =>
  dragTaskId.value ? items.itemById(dragTaskId.value) : undefined,
)

function canDropOn(item) {
  if (isUpcoming.value) return false
  if (taskLayout.value === 'board' || draggingMany.value || isFilter.value) return false
  if (!draggedItem.value || draggedItem.value.id === item.id) return false
  return !isToday.value || draggedItem.value.dueDate === item.dueDate
}

// The rows a drop re-arranges: the whole list, or in Today the dragged
// row's day.
function reorderGroup() {
  if (!isToday.value) return visibleItems.value
  const { dueDate } = draggedItem.value
  return visibleItems.value.filter((row) => row.dueDate === dueDate)
}

function onTaskDragStart(item, event) {
  dragTaskId.value = item.id
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData(TASK_DRAG_TYPE, item.id)
  // Dragging one of the selected tasks takes the whole selection along;
  // an unselected one moves on its own as before.
  const selected = items.selectedIds
  draggingMany.value = selected.length > 1 && selected.includes(item.id)
  if (draggingMany.value) event.dataTransfer.setData(TASKS_DRAG_TYPE, JSON.stringify(selected))
  if (isDivider(item)) event.dataTransfer.setData(DIVIDER_DRAG_TYPE, item.id)
  event.dataTransfer.setData('text/plain', item.id)
}

// A divider is not dropped beside another: two rules in a row say nothing.
function dividerWouldTouch(item, place) {
  if (!isDivider(draggedItem.value)) return false
  if (isDivider(item)) return true
  const list = topLevelItems.value
  const index = list.indexOf(item)
  const neighbour = place === 'before' ? list[index - 1] : list[index + 1]
  return Boolean(neighbour) && neighbour.id !== draggedItem.value.id && isDivider(neighbour)
}

// The upper half of a row means "before it", the lower half "after".
function onTaskDragOver(item, event) {
  if (!canDropOn(item)) return
  const rect = event.currentTarget.getBoundingClientRect()
  const place = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
  if (dividerWouldTouch(item, place)) {
    if (dropRowId.value === item.id) dropRowId.value = null
    return
  }
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
  dropRowId.value = item.id
  dropPlace.value = place
}

function onTaskDragLeave(item) {
  if (dropRowId.value === item.id) dropRowId.value = null
}

function clearTaskDrag() {
  dragTaskId.value = null
  dropRowId.value = null
  dropDay.value = null
  draggingMany.value = false
}

// --- Rescheduling by drag (Upcoming) ---
// Each day of Upcoming takes a drop: the task, or the whole selection when
// several were dragged together, becomes due that day. The ids are read back
// from the drag itself, as the sidebar does, since the row's own drop
// handler has already cleared the drag state by the time the day hears it.
const dropDay = ref(null)

function isTaskDrag(event) {
  const types = Array.from(event.dataTransfer?.types ?? [])
  return types.includes(TASK_DRAG_TYPE) && !types.includes(DIVIDER_DRAG_TYPE)
}

function onDayDragOver(group, event) {
  if (!group.date || !isTaskDrag(event)) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
  dropDay.value = group.date
}

// Leaving for a row inside the same day is not leaving the day.
function onDayDragLeave(group, event) {
  if (event.currentTarget.contains(event.relatedTarget)) return
  if (dropDay.value === group.date) dropDay.value = null
}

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

function onDayDrop(group, event) {
  dropDay.value = null
  if (!group.date || !isTaskDrag(event)) return
  event.preventDefault()
  const many = draggedTaskIds(event)
  // Tasks already due that day have nowhere to go.
  const ids = many.filter((id) => items.itemById(id)?.dueDate !== group.date)
  clearTaskDrag()
  if (many.length > 1) {
    if (ids.length) items.rescheduleItems(ids, group.date)
    items.clearSelection()
  } else if (ids.length) {
    items.setDueDate(ids[0], group.date)
  }
}

async function focusGrip(id) {
  await nextTick()
  const grips = document.querySelectorAll('.task-grip')
  Array.from(grips)
    .find((grip) => grip.dataset.itemId === id)
    ?.focus()
}

// Multi-select: Shift-click (or Shift+Enter/Space on the row from the
// keyboard) selects a task (and starts selecting); while
// any are selected a plain click adds or removes one instead of opening it.
function onTaskClick(item, event) {
  if (event.shiftKey || items.selectedIds.length) {
    items.toggleSelected(item.id)
    return
  }
  open(item.id)
}

// Select all gathers the tasks on screen — not the dividers, which none of
// the bulk actions apply to. A selection made before More tasks was pressed
// stays part of the count, so "all" means every row on this page is in.
const selectableItems = computed(() => visibleItems.value.filter((item) => !isDivider(item)))
const allSelected = computed(
  () =>
    selectableItems.value.length > 0 &&
    selectableItems.value.every((item) => selectedIdSet.value.has(item.id)),
)

function selectAll() {
  items.selectItems(selectableItems.value.map((item) => item.id))
}

function captureSelection() {
  // Keep the list's order even if tasks were selected across pages.
  templateSelection.value = topLevelItems.value
    .filter((item) => !isDivider(item) && selectedIdSet.value.has(item.id))
    .map((item) => item.id)
}

function createdFromTemplate({ count, projectId }) {
  templateSelection.value = null
  items.clearSelection()
  items.refreshProjectCounts()
  items.refreshLabelCounts()
  items.notify(`Created ${count} ${count === 1 ? 'task' : 'tasks'} from the template.`)
  const target = projectId ?? 'inbox'
  if (target === project.value) items.loadItems(target, { force: true, preserveOnError: true })
  else router.push({ path: '/tasks', query: { project: target } })
}

// --- Bulk bar ---
// The same floating bar the inbox shows over checked emails, with the
// edits a task takes, plus saving the selection as a reusable template.
// One menu opens at a time; a click anywhere outside it, or Escape, closes
// it, and Escape with no menu open drops the selection.
const bulkMenu = ref(null)

function toggleBulkMenu(name) {
  bulkMenu.value = bulkMenu.value === name ? null : name
  // The sidebar has usually loaded the labels already; this covers a view
  // reached before it did.
  if (bulkMenu.value === 'label') labels.loadLabels()
}

function onSelectionKeydown(event) {
  if (event.key !== 'Escape') return
  if (document.querySelector('dialog[open], [role="dialog"], .cp-overlay.open')) return
  if (bulkMenu.value) bulkMenu.value = null
  else if (items.selectedIds.length) items.clearSelection()
}

// composedPath, not target.closest: a menu item is removed as the menu
// closes, before this document listener runs.
function onDocumentClick(event) {
  const inMenu = event.composedPath().some((node) => node?.classList?.contains('ni-schedule-wrap'))
  if (!inMenu) bulkMenu.value = null
}

onMounted(() => {
  document.addEventListener('keydown', onSelectionKeydown)
  document.addEventListener('click', onDocumentClick)
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onSelectionKeydown)
  document.removeEventListener('click', onDocumentClick)
  items.clearSelection()
})

// Where Move can send the selection: the Inbox and every project, each
// named with its ancestors, less the list already on screen.
const moveTargets = computed(() => {
  const targets = [{ id: null, name: 'Inbox', detail: '' }]
  for (const row of projects.projects) {
    const path = projects.ancestorsOf(row.id).map((ancestor) => ancestor.name)
    targets.push({ id: row.id, name: row.name, detail: path.slice(0, -1).join(' / ') })
  }
  return targets.filter((target) => (target.id ?? 'inbox') !== project.value)
})

const dueChoices = computed(() => {
  const currentToday = today.value
  return [
    { id: 'today', label: 'Today', dueDate: currentToday },
    { id: 'tomorrow', label: 'Tomorrow', dueDate: addDays(currentToday, 1) },
    { id: 'next-week', label: 'Next week', dueDate: addDays(currentToday, 7) },
    { id: 'someday', label: 'Someday', dueDate: SOMEDAY },
    { id: 'none', label: 'No date', dueDate: null },
  ]
})

function completeSelected() {
  items.completeItems([...items.selectedIds])
}

function moveSelected(projectId) {
  bulkMenu.value = null
  items.moveItems([...items.selectedIds], projectId)
}

function rescheduleSelected(choice) {
  bulkMenu.value = null
  items.rescheduleItems([...items.selectedIds], choice.dueDate)
}

function prioritiseSelected(priority) {
  bulkMenu.value = null
  items.prioritiseItems([...items.selectedIds], priority.value)
}

function labelSelected(label) {
  bulkMenu.value = null
  items.labelItems([...items.selectedIds], label.name)
}

// The same bargain as the row's delete: it cascades to sub-tasks and has no
// undo, so it confirms first and names what it is about to remove.
function deleteSelected() {
  const ids = [...items.selectedIds]
  const only = ids.length === 1 ? items.itemById(ids[0]) : undefined
  const what = only ? `"${only.content}"` : `${ids.length} tasks`
  if (!confirm(`Delete ${what}?`)) return
  items.deleteItems(ids)
}

// A drop counts only on the row the last dragover accepted.
function onTaskDrop(item) {
  const draggedId = dragTaskId.value
  const place = dropPlace.value
  const allowed = dropRowId.value === item.id && canDropOn(item) && !dividerWouldTouch(item, place)
  const ids = allowed ? reorderGroup().map((row) => row.id) : []
  clearTaskDrag()
  if (!allowed) return
  const order = orderAfterDrop(ids, draggedId, item.id, place)
  if (order) items.reorderItems(order)
}

// The keyboard twin of a drop: Alt+ArrowUp/Down on the grip moves the row
// one place within the rows a drag could re-arrange, under the same rules,
// then keeps focus on the grip so the move can be repeated. In Upcoming it
// moves the task a day earlier or later instead, within the week on screen.
async function onGripKeydown(item, step) {
  if (isFilter.value) return
  if (isUpcoming.value) {
    const dueDate = upcomingDayAfterStep(item.dueDate, step, today.value)
    if (!dueDate) return
    items.setDueDate(item.id, dueDate)
    await focusGrip(item.id)
    return
  }
  const group = isToday.value
    ? visibleItems.value.filter((row) => row.dueDate === item.dueDate)
    : visibleItems.value
  const ids = group.map((row) => row.id)
  const target = group[ids.indexOf(item.id) + step]
  if (!target) return
  const order = orderAfterDrop(ids, item.id, target.id, step < 0 ? 'before' : 'after')
  if (!order) return
  // Like a drop, a divider is not moved beside another.
  if (isDivider(item)) {
    const at = order.indexOf(item.id)
    const besideDivider = [order[at - 1], order[at + 1]].some((id) => {
      const row = group.find((candidate) => candidate.id === id)
      return Boolean(row) && isDivider(row)
    })
    if (besideDivider) return
  }
  items.reorderItems(order)
  await focusGrip(item.id)
}

const composing = ref(false)
const draft = ref('')
const draftInput = ref(null)

async function startCompose() {
  draft.value = ''
  composing.value = true
  await nextTick()
  draftInput.value?.focus()
}

// Today has no compose row or dividers (a new task needs a home), so the
// palette sends the person to the Inbox first; by the time this fires the
// project is set.
watch(
  () => items.viewActionRequest,
  (request) => {
    const action = request?.action
    if (action !== 'new-task' && action !== 'add-divider') return
    items.viewActionRequest = null
    if (action === 'new-task') {
      if (canCompose.value) startCompose()
      return
    }
    // A divider goes under the last row; two in a row would say nothing.
    const last = visibleItems.value.at(-1)
    if (!canAddDividers.value || !last || isDivider(last)) {
      items.notify('Add a task first, then a divider can go under it.')
      return
    }
    addDividerAfter(last)
  },
  { immediate: true },
)

async function submitDraft() {
  // Same Enter-then-blur double fire as the title and description edits.
  if (!composing.value) return
  const content = draft.value.trim()
  composing.value = false
  if (!content) return
  // Named with no day, the task starts out on Someday. A label view has no
  // project of its own, so tasks added there land in Inbox with the label.
  const payload = {
    content,
    projectId: isInbox.value || isLabel.value ? null : project.value,
    dueDate: SOMEDAY,
  }
  if (isLabel.value && labelName.value) payload.labels = [labelName.value]
  await items.createItem(payload)
}
</script>

<template>
  <div class="view-panel active tasks-view" :class="{ 'tasks-board-view': taskLayout === 'board' }">
    <div class="tasks-header">
      <div class="tasks-heading">
        <input
          v-if="titleEdit.editing.value"
          :ref="(el) => (titleEdit.inputRef.value = el)"
          v-model="titleEdit.draft.value"
          class="page-title tasks-title-input"
          aria-label="Project name"
          @keydown.enter.prevent="titleEdit.submit"
          @keydown.escape.stop="titleEdit.editing.value = false"
          @blur="titleEdit.submit"
        />
        <h1 v-else-if="isLabel" class="page-title tasks-title">
          <span class="tasks-title-label" :style="labelStyle">{{ title }}</span>
        </h1>
        <h1 v-else class="page-title tasks-title" @click="titleEdit.start">
          <button v-if="!isRule" type="button" class="inline-edit-trigger" title="Rename project">
            {{ title }}
          </button>
          <template v-else>{{ title }}</template>
        </h1>
        <nav class="tasks-breadcrumb" aria-label="Breadcrumb">
          <span>{{ crumb }}</span>
          <template v-for="ancestor in ancestors" :key="ancestor.id">
            <span aria-hidden="true">/</span>
            <router-link :to="{ path: '/tasks', query: { project: ancestor.id } }">
              {{ ancestor.name }}
            </router-link>
          </template>
        </nav>
        <DailyCapacity
          v-if="isToday"
          :date="today"
          :today="today"
          :more="Boolean(items.nextCursor)"
          :tasks="capacityTasks"
        />
      </div>
      <button
        type="button"
        class="btn btn-secondary"
        aria-haspopup="dialog"
        @click="templateSelection = []"
      >
        Templates
      </button>
      <button
        type="button"
        class="btn btn-secondary tasks-history-button"
        :aria-expanded="historyOpen"
        aria-controls="task-history"
        @click="historyOpen = !historyOpen"
      >
        History
      </button>
      <button
        v-if="selectableItems.length && !items.selectedIds.length"
        type="button"
        class="btn btn-secondary tasks-select-all"
        @click="selectAll"
      >
        Select all
      </button>
      <TaskDisplay
        :layout="taskLayout"
        :grouping="grouping"
        @layout="setLayout"
        @grouping="setGrouping"
        @reset="resetDisplay"
      />
    </div>

    <TaskTemplates
      v-if="templateSelection !== null"
      :selection="templateSelection"
      :project-id="isRule ? null : project"
      @close="templateSelection = null"
      @created="createdFromTemplate"
    />
    <div v-if="historyOpen" id="task-history"><TaskActivity /></div>
    <TaskHabits v-if="isToday" :today="today" />
    <section v-if="isToday && commitments.has(today)" aria-label="Commitments">
      <h2 class="task-column-title">Commitments</h2>
      <CommitmentRow
        v-for="item in commitments.get(today)"
        :key="item.id"
        :item="item"
        @linked="removeLinked"
        @refresh="refreshCommitments"
      />
    </section>

    <textarea
      v-if="descriptionEdit.editing.value"
      :ref="(el) => (descriptionEdit.inputRef.value = el)"
      v-model="descriptionEdit.draft.value"
      class="tasks-description-input"
      placeholder="Add a description"
      aria-label="Project description"
      :rows="descriptionRows"
      @keydown.escape.stop="descriptionEdit.editing.value = false"
      @blur="descriptionEdit.submit"
    ></textarea>
    <p
      v-else-if="!isRule"
      class="tasks-description"
      role="button"
      tabindex="0"
      title="Edit description"
      @click="descriptionEdit.start"
      @keydown.enter.prevent="descriptionEdit.start"
      @keydown.space.prevent="descriptionEdit.start"
    >
      {{ current?.description || 'Add a description' }}
    </p>

    <!-- A filter's rules in words, so the heading says what the rows have
       in common, and the way to change them. -->
    <div v-if="isFilter" class="tasks-filter-summary">
      <template v-if="currentFilter">
        <code v-if="filterQuery" class="tasks-filter-query">{{ filterQuery }}</code>
        <span v-if="!filterQuery" class="tasks-filter-match">
          {{ currentFilter.match === 'any' ? 'Any of' : 'All of' }}
        </span>
        <span
          v-for="(rule, index) in filterRules"
          :key="index"
          class="tasks-filter-chip"
          :class="{ 'tasks-filter-chip-not': rule.negate }"
        >
          <span class="tasks-filter-chip-field"
            >{{ rule.field }} {{ rule.negate ? 'is not' : 'is' }}</span
          >
          {{ rule.value }}
        </span>
        <button
          type="button"
          class="tasks-filter-edit"
          @click="filters.openEditor({ filter: currentFilter })"
        >
          <span class="material-symbols-outlined" aria-hidden="true">edit</span>
          Edit filter
        </button>
      </template>
      <p v-else-if="filterMissing" class="tasks-filter-missing">This filter no longer exists.</p>
    </div>

    <!-- Bulk action bar: floats over the list while any task is selected.
       The selection can still be dragged onto the sidebar; the bar offers
       the same moves without the drag, and the edits that have no target. -->
    <Transition name="ni-bulk">
      <div
        v-if="items.selectedIds.length"
        class="ni-bulk-bar"
        role="toolbar"
        aria-label="Selected tasks"
      >
        <button
          type="button"
          class="ni-bulk-icon"
          title="Clear selection (Esc)"
          aria-label="Clear selection"
          @click="items.clearSelection()"
        >
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
        <span class="ni-bulk-count">{{ items.selectedIds.length }} selected</span>
        <span class="ni-bulk-divider" aria-hidden="true"></span>
        <button v-if="!allSelected" type="button" class="ni-bulk-pill" @click="selectAll">
          <span class="material-symbols-outlined" aria-hidden="true">done_all</span>
          <span>Select all</span>
        </button>
        <button
          type="button"
          class="ni-bulk-pill ni-bulk-pill--primary"
          title="Mark as done"
          @click="completeSelected"
        >
          <span class="material-symbols-outlined" aria-hidden="true">check</span>
          <span>Done</span>
        </button>
        <button
          type="button"
          class="ni-bulk-pill"
          title="Save as template"
          aria-haspopup="dialog"
          @click="captureSelection"
        >
          <span class="material-symbols-outlined" aria-hidden="true">checklist</span>
          <span>Save as template</span>
        </button>
        <div class="ni-schedule-wrap ni-schedule-wrap-bulk">
          <button
            type="button"
            class="ni-bulk-pill"
            title="Move to a project"
            aria-haspopup="menu"
            :aria-expanded="bulkMenu === 'move'"
            @click="toggleBulkMenu('move')"
          >
            <span class="material-symbols-outlined" aria-hidden="true">drive_file_move</span>
            <span>Move</span>
          </button>
          <div v-if="bulkMenu === 'move'" class="ni-schedule-menu" role="menu">
            <button
              v-for="target in moveTargets"
              :key="target.id ?? 'inbox'"
              type="button"
              role="menuitem"
              @click="moveSelected(target.id)"
            >
              <span>{{ target.name }}</span>
              <span>{{ target.detail }}</span>
            </button>
          </div>
        </div>
        <div class="ni-schedule-wrap ni-schedule-wrap-bulk">
          <button
            type="button"
            class="ni-bulk-pill"
            title="Set the due date"
            aria-haspopup="menu"
            :aria-expanded="bulkMenu === 'due'"
            @click="toggleBulkMenu('due')"
          >
            <span class="material-symbols-outlined" aria-hidden="true">schedule</span>
            <span>Reschedule</span>
          </button>
          <div v-if="bulkMenu === 'due'" class="ni-schedule-menu" role="menu">
            <button
              v-for="choice in dueChoices"
              :key="choice.id"
              type="button"
              role="menuitem"
              @click="rescheduleSelected(choice)"
            >
              <span>{{ choice.label }}</span>
              <span>{{
                choice.dueDate && !isSomeday(choice.dueDate) ? formatDue(choice.dueDate) : ''
              }}</span>
            </button>
          </div>
        </div>
        <div class="ni-schedule-wrap ni-schedule-wrap-bulk">
          <button
            type="button"
            class="ni-bulk-pill"
            title="Set the priority"
            aria-haspopup="menu"
            :aria-expanded="bulkMenu === 'priority'"
            @click="toggleBulkMenu('priority')"
          >
            <span class="material-symbols-outlined" aria-hidden="true">flag</span>
            <span>Priority</span>
          </button>
          <div v-if="bulkMenu === 'priority'" class="ni-schedule-menu" role="menu">
            <button
              v-for="priority in PRIORITIES"
              :key="priority.value"
              type="button"
              role="menuitem"
              @click="prioritiseSelected(priority)"
            >
              <span>{{ priority.label }}</span>
              <span
                class="material-symbols-outlined"
                :style="priority.color ? { color: priority.color } : undefined"
                aria-hidden="true"
                >flag</span
              >
            </button>
          </div>
        </div>
        <div class="ni-schedule-wrap ni-schedule-wrap-bulk">
          <button
            type="button"
            class="ni-bulk-pill"
            title="Add a label"
            aria-haspopup="menu"
            :aria-expanded="bulkMenu === 'label'"
            @click="toggleBulkMenu('label')"
          >
            <span class="material-symbols-outlined" aria-hidden="true">sell</span>
            <span>Label</span>
          </button>
          <div v-if="bulkMenu === 'label'" class="ni-schedule-menu" role="menu">
            <button
              v-for="label in labels.labels"
              :key="label.id"
              type="button"
              role="menuitem"
              @click="labelSelected(label)"
            >
              <span>@{{ label.name }}</span>
              <span
                class="ni-label-dot"
                :style="{ background: labelChipStyle(label.color).color }"
              ></span>
            </button>
            <span v-if="!labels.labels.length" class="ni-schedule-menu-empty">No labels yet</span>
          </div>
        </div>
        <span class="ni-bulk-divider" aria-hidden="true"></span>
        <button
          type="button"
          class="ni-bulk-pill ni-bulk-pill--icon ni-bulk-pill--danger"
          title="Delete"
          @click="deleteSelected"
        >
          <span class="material-symbols-outlined" aria-hidden="true">delete</span>
          <span class="visually-hidden">Delete</span>
        </button>
      </div>
    </Transition>

    <!-- The store clears items.items before a switch goes out, so this only
       ever shows while genuinely waiting on the newly-selected project —
       never the previous project's rows. -->
    <div
      v-if="items.isLoading && !items.items.length"
      class="tasks-loading loading-state"
      role="status"
    >
      <div class="spinner" aria-hidden="true"></div>
      <span class="visually-hidden">Loading tasks…</span>
    </div>
    <p
      v-else-if="isFilter && taskLayout === 'list' && !topLevelItems.length"
      class="tasks-empty empty-state"
    >
      No tasks match this filter.
    </p>
    <p
      v-else-if="
        isToday && taskLayout === 'list' && !topLevelItems.length && !commitments.has(today)
      "
      class="tasks-empty empty-state"
    >
      No tasks due today.
    </p>
    <div v-else :class="{ 'task-board': taskLayout === 'board' }">
      <!-- In Upcoming each group is a day, and a task dropped anywhere on it
           becomes due that day. -->
      <section
        v-for="group in taskGroups"
        :key="group.id"
        :class="{
          'task-column': taskLayout === 'board',
          'task-day': isUpcoming,
          'drop-day': isUpcoming && dropDay === group.date,
        }"
        :aria-label="group.name"
        @dragover="onDayDragOver(group, $event)"
        @dragleave="onDayDragLeave(group, $event)"
        @drop="onDayDrop(group, $event)"
      >
        <h2 v-if="taskLayout === 'board' || isUpcoming" class="task-column-title">
          <span
            v-if="group.style"
            class="task-column-dot"
            :style="{ backgroundColor: group.style.color }"
            aria-hidden="true"
          ></span>
          {{ group.name }}
          <span>{{
            group.items.length + (isUpcoming ? (commitments.get(group.date)?.length ?? 0) : 0)
          }}</span>
        </h2>
        <DailyCapacity
          v-if="isUpcoming && group.items.length"
          :date="group.date"
          :today="today"
          :more="Boolean(items.nextCursor)"
          :tasks="capacityTasksByDay.get(group.date) ?? group.items"
        />
        <template v-if="isUpcoming && commitments.has(group.date)">
          <CommitmentRow
            v-for="item in commitments.get(group.date)"
            :key="item.id"
            :item="item"
            @linked="removeLinked"
            @refresh="refreshCommitments"
          />
        </template>
        <p
          v-else-if="(taskLayout === 'board' || isUpcoming) && !group.items.length"
          class="tasks-empty"
        >
          No tasks
        </p>
        <ul class="task-rows">
          <template v-for="(item, index) in group.items" :key="item.id">
            <li
              class="task-row"
              :class="{
                'task-divider': isDivider(item),
                blocked: isBlocked(item),
                dragging: dragTaskId === item.id || (draggingMany && selectedIdSet.has(item.id)),
                selected: selectedIdSet.has(item.id),
                'drop-before': dropRowId === item.id && dropPlace === 'before',
                'drop-after': dropRowId === item.id && dropPlace === 'after',
              }"
              @dragover="onTaskDragOver(item, $event)"
              @dragleave="onTaskDragLeave(item)"
              @drop.prevent="onTaskDrop(item)"
            >
              <!-- The grip is the drag source, not the row: text in the title can
             still be selected, and the affordance says what dragging does. -->
              <button
                v-if="taskLayout === 'list' || isUpcoming"
                class="task-grip"
                type="button"
                draggable="true"
                :data-item-id="item.id"
                :title="
                  isUpcoming
                    ? 'Drag to another day to reschedule (Alt+Up or Alt+Down moves it a day)'
                    : 'Drag to re-arrange or move (Alt+Up or Alt+Down moves it one place)'
                "
                :aria-label="`Drag ${labelOf(item)}`"
                :aria-description="
                  isUpcoming
                    ? 'Alt+Up or Alt+Down moves it a day earlier or later'
                    : 'Alt+Up or Alt+Down moves it one place'
                "
                aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                @keydown.alt.up.prevent="onGripKeydown(item, -1)"
                @keydown.alt.down.prevent="onGripKeydown(item, 1)"
                @dragstart="onTaskDragStart(item, $event)"
                @dragend="clearTaskDrag"
                @click.prevent
              >
                <span class="material-symbols-outlined" aria-hidden="true">drag_indicator</span>
              </button>
              <template v-if="isDivider(item)">
                <!-- A rule with an optional heading on its midpoint and its
               delete at the right end, shown when the pointer rests on it.
               Nothing to confirm on delete: a divider holds only its text. -->
                <span class="divider-line" aria-hidden="true"></span>
                <input
                  v-if="editingDividerId === item.id"
                  ref="dividerInput"
                  v-model="dividerDraft"
                  class="divider-text-input"
                  aria-label="Divider text"
                  maxlength="120"
                  @keydown.enter.prevent="submitDividerEdit(item)"
                  @keydown.escape.stop="editingDividerId = null"
                  @blur="submitDividerEdit(item)"
                />
                <button
                  v-else
                  type="button"
                  class="divider-text"
                  :class="{ 'divider-text-empty': !item.content }"
                  :title="item.content ? 'Edit divider text' : 'Add divider text'"
                  @click="startDividerEdit(item)"
                >
                  {{ item.content || 'Add text' }}
                </button>
                <span class="divider-line" aria-hidden="true"></span>
                <button
                  class="divider-delete"
                  type="button"
                  title="Delete divider"
                  aria-label="Delete divider"
                  @click="removeItem(item)"
                >
                  <span class="material-symbols-outlined" aria-hidden="true">delete</span>
                </button>
              </template>
              <template v-else>
                <!-- The circle takes the priority's colour, the way Todoist's list
               does, so an urgent task stands out without another chip. -->
                <button
                  class="task-check"
                  :class="`priority-${priorityOf(item)}`"
                  type="button"
                  :disabled="items.completingIds.includes(item.id)"
                  :aria-label="`Complete ${item.content}`"
                  @click="items.setCompleted(item.id, true)"
                ></button>
                <button
                  class="task-open"
                  type="button"
                  :aria-pressed="items.selectedIds.length ? selectedIdSet.has(item.id) : undefined"
                  @mousedown="$event.shiftKey && $event.preventDefault()"
                  @click="onTaskClick(item, $event)"
                  @keydown.shift.enter.prevent="onTaskClick(item, $event)"
                  @keydown.shift.space.prevent="onTaskClick(item, $event)"
                >
                  <span class="task-content">{{ item.content }}</span>
                  <span v-if="item.description" class="task-description">{{
                    item.description
                  }}</span>
                  <span
                    v-if="showsDue(item) || item.dueTime"
                    class="task-due"
                    :class="{ overdue: isOverdue(item) }"
                  >
                    {{ formatDueLine(item) }}
                  </span>
                  <span v-if="item.labels?.length" class="task-labels" aria-label="Labels">
                    <span
                      v-for="label in item.labels"
                      :key="label"
                      class="task-label"
                      :style="labelStyleOf(label)"
                    >
                      @{{ label }}
                    </span>
                  </span>
                  <span
                    v-if="item.recurrence"
                    class="task-home"
                    :aria-label="`Repeats ${item.recurrence}`"
                  >
                    ↻ {{ item.recurrence }}
                  </span>
                  <span v-if="isToday || isUpcoming || isFilter" class="task-home">{{
                    homeOf(item)
                  }}</span>
                </button>
                <!-- Its own button, beside the title rather than inside it: it
               opens the task this one is waiting on, not this one. -->
                <button
                  v-if="isBlocked(item)"
                  class="task-blocked"
                  type="button"
                  :title="`${blockedLine(item)}. Open that task.`"
                  @click="open(item.blockedBy[0].id)"
                >
                  <span class="material-symbols-outlined" aria-hidden="true">lock</span>
                  <span class="task-blocked-text">{{ blockedLine(item) }}</span>
                </button>
                <button
                  class="task-delete"
                  type="button"
                  title="Delete task"
                  :aria-label="`Delete ${item.content}`"
                  @click="removeItem(item)"
                >
                  <span class="material-symbols-outlined" aria-hidden="true">delete</span>
                </button>
              </template>
            </li>
            <!-- A zero-height row straddling the line under the one above: the
           plus appears while the pointer is on the line, and adds a divider
           there. -->
            <li v-if="offersDividerAfter(index)" class="task-insert">
              <button
                class="task-insert-btn"
                type="button"
                title="Add divider"
                :aria-label="`Add divider after ${labelOf(item)}`"
                :disabled="addingDivider"
                @click="addDividerAfter(item)"
              >
                <span class="material-symbols-outlined" aria-hidden="true">add</span>
              </button>
            </li>
          </template>
        </ul>
      </section>
    </div>

    <form v-if="composing && canCompose" class="add-task-row" @submit.prevent="submitDraft">
      <input
        ref="draftInput"
        v-model="draft"
        placeholder="Task name"
        aria-label="Task name"
        @keydown.enter.prevent="submitDraft"
        @keydown.escape.stop="composing = false"
        @blur="submitDraft"
      />
    </form>
    <button v-else-if="canCompose" class="add-task-btn" type="button" @click="startCompose">
      <span aria-hidden="true">+</span>
      <span>Add task</span>
    </button>

    <div class="task-pagination">
      <button v-if="taskOffset > 0" class="btn btn-secondary" @click="taskOffset -= 100">
        Previous tasks
      </button>
      <button
        v-if="items.nextCursor || taskOffset + 100 < topLevelItems.length"
        class="btn btn-secondary"
        :disabled="items.isLoadingMore"
        @click="nextTaskPage"
      >
        More tasks
      </button>
    </div>
    <TaskDetailPanel
      v-if="openTaskId"
      :key="openTaskId"
      :task-id="openTaskId"
      @open="open"
      @close="closeTask"
    />
  </div>
</template>

<style scoped>
#task-history {
  margin-bottom: 24px;
}
#task-history :deep(.task-activity) {
  margin-left: 0;
}

/* The column starts at the same left gutter as every other page and is capped
   to a readable measure. It states its width so that it fills that measure
   however narrow its widest row is. */
.tasks-view {
  width: 100%;
  max-width: 900px;
  padding: var(--page-top) var(--page-gutter) 32px;
}

.tasks-board-view {
  max-width: 1400px;
  min-width: 0;
}
.task-board {
  display: flex;
  gap: 16px;
  overflow-x: auto;
  padding-bottom: 16px;
}
.task-column {
  flex: 1 0 240px;
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
}
.task-column-title {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin: 0 0 12px;
  font-size: 14px;
  overflow-wrap: anywhere;
}
.task-column-title span {
  color: var(--text-secondary);
  font-weight: 400;
}
.task-column .task-row {
  padding: 12px 0;
  gap: 8px;
}
.task-column .task-content {
  overflow-wrap: anywhere;
}
@media (max-width: 600px) {
  .task-column {
    flex-basis: 210px;
  }
}

/* Upcoming: a day per section in the list, a day per column on the board.
   The day under a dragged task is outlined rather than filled, so nothing
   shifts while the pointer moves. */
.task-day:not(.task-column) {
  margin-top: 20px;
}
.task-day:not(.task-column) .task-column-title {
  margin-bottom: 4px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border-color);
}
.task-day.drop-day {
  border-radius: var(--radius-control);
  outline: 2px dashed var(--accent-color, #4f7c6b);
  outline-offset: 4px;
}
.task-column.task-day.drop-day {
  outline-offset: -2px;
}
/* The grip hangs in the list's gutter; a column has none to spare. */
.task-column .task-grip {
  margin-left: -6px;
  margin-right: -4px;
}

.tasks-header {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 20px;
}

.tasks-header .btn,
.tasks-header .task-display {
  flex-shrink: 0;
}
.tasks-heading {
  flex: 1;
  min-width: 0;
}
@media (max-width: 760px) {
  .tasks-header {
    flex-wrap: wrap;
    gap: 10px;
  }
  .tasks-heading {
    flex-basis: 100%;
  }
}
.tasks-breadcrumb {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
  font-size: 14px;
  line-height: 1.5;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.tasks-breadcrumb a {
  color: inherit;
  text-decoration: none;
}

.tasks-breadcrumb a:hover {
  color: var(--text-primary);
}

.tasks-title {
  overflow-wrap: anywhere;
}

.tasks-description {
  margin: 0 0 24px;
  color: var(--text-secondary);
  font-size: 14px;
  cursor: text;
  white-space: pre-wrap;
}

/* The filter's rules as chips under its title, each reading as a sentence
   ("Due is Today"); an excluding rule gets a dashed border so the "not" is
   seen before it is read. */
.tasks-filter-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin: 0 0 24px;
  font-size: 13px;
}

.tasks-filter-match,
.tasks-filter-missing {
  margin: 0;
  color: var(--text-secondary);
}

.tasks-filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 9px;
  border: 1px solid var(--border-color);
  border-radius: 999px;
  background: var(--bg-input);
  color: var(--text-primary);
}

.tasks-filter-query {
  padding: 2px 9px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-input);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.tasks-filter-chip-field {
  color: var(--text-secondary);
}

.tasks-filter-chip-not {
  border-style: dashed;
}

.tasks-filter-edit {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: 4px;
  padding: 3px 8px 3px 5px;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.tasks-filter-edit:hover,
.tasks-filter-edit:focus-visible {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.tasks-filter-edit .material-symbols-outlined {
  font-size: 16px;
}

/* The title's click-to-edit is a real button for keyboard reach, stripped
   back so it reads as the heading text it sits in. */
.inline-edit-trigger {
  padding: 0;
  border: none;
  background: none;
  font: inherit;
  color: inherit;
  text-align: inherit;
  cursor: text;
}

.inline-edit-trigger:focus-visible,
.tasks-description:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* Editing happens in place: the field carries the same metrics as the text it
   replaces and no box of its own, so entering and leaving edit mode moves
   nothing — the caret is the only sign the field is live. */
.tasks-title-input,
.tasks-description-input {
  display: block;
  width: 100%;
  font: inherit;
  color: inherit;
  background: transparent;
  border: none;
  outline: none;
  padding: 0;
}

.tasks-title-input {
  font-size: var(--page-title-size);
  font-weight: 600;
  line-height: 1.25;
}

.tasks-description-input {
  margin: 0 0 24px;
  font-size: 14px;
  resize: none;
  field-sizing: content;
}

.tasks-empty:not(.empty-state) {
  margin: 0;
  padding: 10px 0;
  color: var(--text-secondary);
  font-size: 14px;
}

.task-rows {
  list-style: none;
  margin: 0;
  padding: 0;
}

.task-row {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--border-color);
}

.task-row.blocked .task-open,
.task-row.blocked .task-check {
  opacity: 0.7;
}

.task-blocked {
  flex: 0 1 auto;
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: 45%;
  padding: 1px 6px;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.task-blocked:hover {
  color: var(--text-primary);
  text-decoration: underline;
}

.task-blocked:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.task-blocked .material-symbols-outlined {
  flex: 0 0 auto;
  font-size: 15px;
}

.task-blocked-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.task-row.dragging {
  opacity: 0.5;
}

.task-row.selected {
  background: var(--accent-soft);
  box-shadow: inset 3px 0 0 var(--accent);
}

/* A divider: the grip, then a rule where a task's circle and title would be,
   its heading on the rule's midpoint and the delete at the right end. */
.task-row.task-divider {
  position: relative;
  align-items: center;
  padding: 12px 0;
  border-bottom: none;
}

.divider-text,
.divider-text-input {
  flex: 0 1 auto;
  max-width: 60%;
  margin: 0 4px;
  padding: 1px 10px;
  border: none;
  border-radius: 999px;
  background: var(--bg-card);
  color: var(--text-secondary);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0.3px;
  text-align: center;
}

.divider-text {
  cursor: text;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.divider-text:hover,
.divider-text:focus-visible {
  color: var(--text-primary);
}

/* The "Add text" prompt stays out of the line until the pointer rests on
   the row, so an empty divider reads as one unbroken rule. */
.divider-text-empty {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  font-style: italic;
  font-weight: 400;
  opacity: 0;
  transition: opacity var(--transition-fast) ease;
}

.task-divider:hover .divider-text-empty,
.divider-text-empty:focus-visible {
  opacity: 1;
}

.divider-text-input {
  min-width: 140px;
  outline: 1px solid var(--border-color);
}

.divider-line {
  flex: 1;
  height: 2px;
  border-radius: 1px;
  background: var(--text-secondary);
  opacity: 0.5;
  transition: opacity var(--transition-fast) ease;
}

.task-divider:hover .divider-line {
  opacity: 1;
}

.divider-delete {
  flex: 0 0 auto;
  margin-left: 8px;
  display: flex;
  align-items: center;
  padding: 2px;
  border: 1px solid var(--border-color);
  border-radius: 50%;
  background: var(--bg-card);
  color: var(--text-secondary);
  cursor: pointer;
  opacity: 0;
  transition: opacity var(--transition-fast) ease;
}

.task-divider:hover .divider-delete,
.divider-delete:focus-visible {
  opacity: 1;
}

.divider-delete:hover {
  color: var(--text-primary);
}

.divider-delete .material-symbols-outlined {
  font-size: 16px;
}

/* The line under a row, made hoverable: a 14px band straddling the border
   above it (the negative margins pull it over the neighbouring rows, and
   the z-index paints it above them). On the band the line darkens and a
   plus appears at its midpoint. */
.task-insert {
  position: relative;
  z-index: 1;
  height: 14px;
  margin: -7px 0;
}

.task-insert::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: 6px;
  height: 2px;
  background: var(--accent);
  opacity: 0;
  transition: opacity var(--transition-fast) ease;
}

.task-insert-btn {
  position: absolute;
  /* Above the line, which is drawn after it. */
  z-index: 1;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  display: flex;
  align-items: center;
  padding: 1px;
  border: none;
  border-radius: 50%;
  background: var(--accent);
  color: #fff;
  cursor: pointer;
  opacity: 0;
  transition: opacity var(--transition-fast) ease;
}

/* Keyboard focus reveals it too — but only focus-visible, or the plus would
   stay lit after a click, which leaves the button focused. */
.task-insert:hover::after,
.task-insert:hover .task-insert-btn,
.task-insert:has(.task-insert-btn:focus-visible)::after,
.task-insert-btn:focus-visible {
  opacity: 1;
}

.task-insert-btn .material-symbols-outlined {
  font-size: 16px;
}

@media (hover: none) {
  /* Without a pointer to rest on the line, the plus has to be visible. */
  .task-insert-btn,
  .divider-delete {
    opacity: 1;
  }
}

/* Sits in the gutter left of the row (the view's side padding), revealed on
   hover like the delete control, and always present for keyboard and touch.
   The margins cancel its width and the row gap so the circle stays put. */
.task-grip {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  width: 20px;
  margin: 1px -8px 0 -24px;
  padding: 2px 0;
  border: none;
  background: none;
  color: var(--text-secondary);
  cursor: grab;
  opacity: 0;
  transition: opacity var(--transition-fast) ease;
}

.task-row:hover .task-grip,
.task-grip:focus-visible {
  opacity: 1;
}

.task-grip:active {
  cursor: grabbing;
}

.task-grip .material-symbols-outlined {
  font-size: 18px;
}

@media (hover: none) {
  .task-grip {
    opacity: 1;
  }
}

/* The insertion line: drawn inside the row's edge so it never shifts layout
   while the pointer moves. */
.task-row.drop-before {
  box-shadow: inset 0 2px 0 0 var(--accent-color, #4f7c6b);
}

.task-row.drop-after {
  box-shadow: inset 0 -2px 0 0 var(--accent-color, #4f7c6b);
}

/* Revealed on hover, but always present for keyboard and touch: a control
   that only exists on hover cannot be reached without a pointer. */
.task-delete {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  /* The row is top-aligned, so this sits level with the circle and the first
     line of the title rather than drifting down beside a long description. */
  margin-top: 1px;
  padding: 2px;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
  opacity: 0;
  transition: opacity var(--transition-fast) ease;
}

.task-row:hover .task-delete,
.task-delete:focus-visible {
  opacity: 1;
}

.task-delete:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.task-delete .material-symbols-outlined {
  font-size: 18px;
}

@media (hover: none) {
  /* No hover to reveal it on a touch screen. */
  .task-delete {
    opacity: 1;
  }
}

.task-open {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  flex: 1;
  min-width: 0;
  padding: 0;
  border: none;
  background: none;
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.task-due.overdue {
  color: var(--danger);
}

.task-due,
.task-home {
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-secondary);
}

.task-labels {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 4px;
}

.task-label {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
}

.tasks-title-label {
  display: inline-block;
  padding: 2px 12px;
  border-radius: 999px;
  font-size: 0.85em;
}

.task-column-dot {
  display: inline-block;
  width: 9px;
  height: 9px;
  margin-right: 6px;
  border-radius: 50%;
  vertical-align: middle;
}

.task-check {
  width: 18px;
  height: 18px;
  margin-top: 2px;
  flex: 0 0 auto;
  border: 1.5px solid var(--text-secondary);
  border-radius: 50%;
  background: none;
  cursor: pointer;
}

.task-check:hover {
  border-color: var(--text-primary);
}

/* Todoist's colours, shared with the detail panel's flags (features/tasks/taskPriority).
   P4 keeps the plain circle. */
.task-check.priority-1 {
  border-color: var(--priority-1);
  background: color-mix(in srgb, var(--priority-1) 12%, transparent);
}

.task-check.priority-2 {
  border-color: var(--priority-2);
  background: color-mix(in srgb, var(--priority-2) 12%, transparent);
}

.task-check.priority-3 {
  border-color: var(--priority-3);
  background: color-mix(in srgb, var(--priority-3) 12%, transparent);
}

.task-content {
  font-size: 14px;
}

.task-description {
  font-size: 13px;
  color: var(--text-secondary);
}

.add-task-row {
  display: flex;
  padding: 10px 0;
}

.add-task-row input {
  flex: 1;
  font: inherit;
  color: inherit;
  background: transparent;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 4px 8px;
}

.add-task-btn {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 10px 0;
  border: none;
  background: none;
  color: var(--text-secondary);
  font: inherit;
  cursor: pointer;
}

.add-task-btn:hover {
  color: var(--text-primary);
}
</style>
