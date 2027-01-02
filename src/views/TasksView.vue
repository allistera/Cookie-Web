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
import TaskBulkBar from '../components/TaskBulkBar.vue'
import TaskGroups from '../components/TaskGroups.vue'
import { useTaskPagination } from '../composables/useTaskPagination'
import { isDivider } from '../features/tasks/taskRows'
import { SOMEDAY } from '../features/tasks/taskSomeday'
import { UPCOMING } from '../features/tasks/taskUpcoming'
import {
  describeRule,
  filterIdOf,
  isFilterProject,
  isQueryFilter,
} from '../features/tasks/taskFilters'
import { useInlineEdit } from '../composables/useInlineEdit'
import { useLocalToday } from '../composables/useLocalToday'
import { labelChipStyle } from '../features/tasks/taskLabels'
import { useProjectsStore } from '../stores/projects'
import { useTaskFiltersStore } from '../stores/taskFilters'
import { useTaskLabelsStore } from '../stores/taskLabels'
import { useTaskItemsStore } from '../stores/taskItems'

const TaskDetailPanel = defineAsyncComponent(() => import('../components/TaskDetailPanel.vue'))
const TaskTemplates = defineAsyncComponent(() => import('../components/TaskTemplates.vue'))
const TaskHabits = defineAsyncComponent(() => import('../components/TaskHabits.vue'))
const templateSelection = ref(null)
const historyOpen = ref(false)
const route = useRoute()
const router = useRouter()
const projects = useProjectsStore()
const items = useTaskItemsStore()
const today = useLocalToday()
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

const {
  topLevelItems,
  visibleItems,
  taskOffset,
  nextTaskPage,
  capacityTasks,
  selectedIdSet,
  selectableItems,
  allSelected,
  selectAll,
} = useTaskPagination(project)
watch(project, () => {
  composing.value = false
  titleEdit.editing.value = false
  descriptionEdit.editing.value = false
})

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

    <TaskBulkBar
      :project="project"
      :today="today"
      :all-selected="allSelected"
      @select-all="selectAll"
      @capture-selection="captureSelection"
    />

    <TaskGroups
      :project="project"
      :today="today"
      :is-today="isToday"
      :is-upcoming="isUpcoming"
      :is-filter="isFilter"
      :task-layout="taskLayout"
      :grouping="grouping"
      :visible-items="visibleItems"
      :top-level-items="topLevelItems"
      :capacity-tasks="capacityTasks"
      :selected-id-set="selectedIdSet"
      :commitments="commitments"
      :can-add-dividers="canAddDividers"
      :adding-divider="addingDivider"
      @open="open"
      @remove="removeItem"
      @add-divider="addDividerAfter"
      @linked="removeLinked"
      @refresh="refreshCommitments"
    />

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

:deep(.task-column-title) {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin: 0 0 12px;
  font-size: 14px;
  overflow-wrap: anywhere;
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

.tasks-title-label {
  display: inline-block;
  padding: 2px 12px;
  border-radius: 999px;
  font-size: 0.85em;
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
