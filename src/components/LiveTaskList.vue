<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useLocalToday } from '../composables/useLocalToday'
import { useDocumentTasks } from '../features/documents/useDocumentTasks'
import {
  filterIdOf,
  filterRoute,
  isFilterProject,
  taskMatchesFilter,
} from '../features/tasks/taskFilters'
import { PRIORITIES, priorityInfo, priorityOf } from '../features/tasks/taskPriority'
import { projectPickerRows } from '../features/tasks/taskProjectsTree'
import { isSomeday } from '../features/tasks/taskSomeday'
import { railDue } from '../features/tasks/tasksRail'
import { useProjectsStore } from '../stores/projects'
import { useTaskFiltersStore } from '../stores/taskFilters'
import { useToastStore } from '../stores/toasts'

const props = defineProps({ initial: { type: Object, required: true } })
const emit = defineEmits(['select'])
const projects = useProjectsStore()
const filters = useTaskFiltersStore()
const today = useLocalToday()
const tasks = useDocumentTasks(() => load())
const toasts = useToastStore()
const source = ref(props.initial.source)
const label = ref(props.initial.label)
const projectOptions = computed(() =>
  projectPickerRows(projects.projects).map((row) => ({
    value: row.id ?? 'inbox',
    label: row.name,
    prefix: '\u00a0\u00a0'.repeat(row.depth),
  })),
)
const choices = computed(() => [
  {
    label: 'Projects',
    options: projectOptions.value,
  },
  {
    label: 'Saved filters',
    options: filters.filters.map((filter) => ({
      value: filterRoute(filter).query.project,
      label: filter.name,
    })),
  },
])
const selected = computed(() =>
  choices.value.flatMap((group) => group.options).find((option) => option.value === source.value),
)
const activeFilter = computed(() =>
  isFilterProject(source.value)
    ? (filters.filters.find((filter) => filter.id === filterIdOf(source.value)) ?? null)
    : null,
)
const items = ref([])
const rows = computed(() =>
  items.value.map((item) => ({
    item,
    due: railDue(item, today.value),
    priorityColor: priorityInfo(priorityOf(item)).color,
  })),
)
const cursor = ref(null)
const loading = ref(false)
const failed = ref(false)
let generation = 0
let pages = 1

const adding = ref(false)
const creating = ref(false)
const addError = ref('')
const addInput = ref(null)
const addDraft = ref(emptyAddDraft())

const editingId = ref(null)
const savingEdit = ref(false)
const editError = ref('')
const editInput = ref(null)
const editDraft = ref(emptyEditDraft())

function emptyAddDraft() {
  return {
    content: '',
    dueDate: '',
    priority: 4,
    projectId: isFilterProject(source.value) ? 'inbox' : source.value || 'inbox',
  }
}

function emptyEditDraft() {
  return {
    content: '',
    description: '',
    dueDate: '',
    priority: 4,
    projectId: 'inbox',
    initialDue: '',
    initialSomeday: false,
    clearedDue: false,
  }
}

function projectName(value) {
  const id = value ?? 'inbox'
  return projectOptions.value.find((option) => option.value === id)?.label ?? 'Inbox'
}

function loadSources(force = false) {
  projects.loadProjects({ force })
  filters.loadFilters({ force })
}
loadSources()
const sourceError = computed(
  () => (!projects.isLoaded && !projects.isLoading) || (!filters.isLoaded && !filters.isLoading),
)

function select(event) {
  source.value = event.target.value
  label.value = selected.value.label
  emit('select', source.value, label.value)
}

function refresh() {
  loadSources(true)
  load()
}

async function load(after = null) {
  if (!selected.value) return
  const current = ++generation
  const params = new URLSearchParams({ project: source.value, view: 'page' })
  if (isFilterProject(source.value)) params.set('date', today.value)
  loading.value = true
  failed.value = false
  try {
    // Refresh as many pages as the reader opened. Ticking a task on a
    // later page should leave its neighbours in view.
    const visible = new Map(after ? items.value.map((item) => [item.id, item]) : [])
    let count = after ? pages : 0
    const limit = after ? pages + 1 : pages
    let next = after
    do {
      if (next) params.set('after', next)
      const page = await tasks.request('GET', { params: '?' + params })
      if (generation !== current) return
      for (const item of page.items) {
        if (!item.completedAt && item.kind !== 'divider') visible.set(item.id, item)
      }
      next = page.nextCursor
      count++
    } while (next && count < limit)
    pages = count
    items.value = [...visible.values()]
    cursor.value = next
    if (editingId.value && !visible.has(editingId.value)) cancelEdit()
  } catch {
    if (generation === current) failed.value = true
  } finally {
    if (generation === current) loading.value = false
  }
}

// Watch the stable id, since updating project counts also replaces the picker rows.
watch(
  () => selected.value?.value,
  () => {
    generation++
    pages = 1
    items.value = []
    cursor.value = null
    failed.value = false
    loading.value = false
    cancelAdd()
    cancelEdit()
    load()
  },
  { immediate: true },
)
watch(today, () => {
  if (isFilterProject(source.value)) load()
})
onBeforeUnmount(() => generation++)

function fitsCurrentSource(item) {
  if (isFilterProject(source.value)) {
    if (!activeFilter.value) return true
    return taskMatchesFilter(item, activeFilter.value, today.value, {
      projects: projects.isLoaded ? projects.projects : null,
    })
  }
  const target = source.value === 'inbox' ? null : source.value
  return (item.projectId ?? null) === target
}

async function openAdd() {
  if (!selected.value) return
  cancelEdit()
  if (!adding.value) {
    addDraft.value = emptyAddDraft()
    addError.value = ''
    adding.value = true
  }
  await nextTick()
  addInput.value?.focus()
}

function cancelAdd() {
  adding.value = false
  addError.value = ''
  addDraft.value = emptyAddDraft()
}

async function createTask() {
  if (creating.value || !selected.value) return
  const content = addDraft.value.content.trim()
  if (!content) {
    addError.value = 'Task name is required.'
    addInput.value?.focus()
    return
  }
  const targetProject = isFilterProject(source.value) ? addDraft.value.projectId : source.value
  const projectId = targetProject === 'inbox' ? null : targetProject
  const payload = { content, projectId }
  if (addDraft.value.dueDate) payload.dueDate = addDraft.value.dueDate
  if (Number(addDraft.value.priority) !== 4) payload.priority = Number(addDraft.value.priority)
  creating.value = true
  addError.value = ''
  try {
    const created = await tasks.createItem(payload)
    if (!created) {
      addError.value = 'Couldn’t add task.'
      return
    }
    if (fitsCurrentSource(created)) {
      if (!items.value.some((row) => row.id === created.id)) {
        items.value = [...items.value, created]
      }
    } else {
      toasts.notify(`Task added to ${projectName(created.projectId)}.`, 'info')
    }
    addDraft.value = emptyAddDraft()
    addDraft.value.projectId = targetProject
    await nextTick()
    addInput.value?.focus()
  } finally {
    creating.value = false
  }
}

async function startEdit(item) {
  cancelAdd()
  const someday = isSomeday(item.dueDate)
  const initialDue = item.dueDate && !someday ? item.dueDate : ''
  editingId.value = item.id
  editError.value = ''
  editDraft.value = {
    content: item.content ?? '',
    description: item.description ?? '',
    dueDate: initialDue,
    priority: priorityOf(item),
    projectId: item.projectId ?? 'inbox',
    initialDue,
    initialSomeday: someday,
    clearedDue: false,
  }
  await nextTick()
  const input = Array.isArray(editInput.value) ? editInput.value[0] : editInput.value
  input?.focus()
}

function cancelEdit() {
  editingId.value = null
  editError.value = ''
  editDraft.value = emptyEditDraft()
}

function clearEditDue() {
  editDraft.value.dueDate = ''
  editDraft.value.clearedDue = true
}

function onEditDueInput(event) {
  editDraft.value.dueDate = event.target.value
  editDraft.value.clearedDue =
    !event.target.value && (editDraft.value.initialDue !== '' || editDraft.value.initialSomeday)
}

async function saveEdit(item) {
  if (savingEdit.value) return
  const content = editDraft.value.content.trim()
  if (!content) {
    editError.value = 'Task name is required.'
    return
  }
  const patch = {}
  const body = {}
  if (content !== (item.content ?? '')) {
    patch.content = content
    body.content = content
  }
  const description = editDraft.value.description.trim()
  if (description !== (item.description ?? '').trim()) {
    patch.description = description
    body.description = description
  }
  const priority = Number(editDraft.value.priority)
  if (priority !== priorityOf(item)) {
    patch.priority = priority
    body.priority = priority
  }
  if (!item.parentId) {
    const nextProject = editDraft.value.projectId === 'inbox' ? null : editDraft.value.projectId
    if (nextProject !== (item.projectId ?? null)) {
      patch.projectId = nextProject
      body.projectId = nextProject
    }
  }
  const nextDue = editDraft.value.dueDate
  if (nextDue) {
    if (nextDue !== editDraft.value.initialDue) {
      patch.dueDate = nextDue
      body.dueDate = nextDue
    }
  } else if (editDraft.value.clearedDue || editDraft.value.initialDue !== '') {
    patch.dueDate = null
    body.dueDate = null
    if (item.recurrence) patch.recurrence = null
  }

  if (!Object.keys(body).length) {
    cancelEdit()
    return
  }

  savingEdit.value = true
  editError.value = ''
  try {
    const updated = await tasks.patchItem(item.id, patch, body, 'Couldn’t update task.', {
      detached: item,
      reload: false,
    })
    if (!updated) {
      editError.value = 'Couldn’t update task.'
      return
    }
    const merged = { ...item, ...updated }
    if (fitsCurrentSource(merged)) {
      items.value = items.value.map((row) => (row.id === item.id ? merged : row))
    } else {
      items.value = items.value.filter((row) => row.id !== item.id)
      if (Object.hasOwn(body, 'projectId')) {
        toasts.notify(`Task moved to ${projectName(merged.projectId)}.`, 'info')
      }
    }
    cancelEdit()
  } finally {
    savingEdit.value = false
  }
}

async function complete(item) {
  const updated = await tasks.setCompleted(item.id, true, { row: item })
  if (!updated?.completedAt) return
  if (editingId.value === item.id) cancelEdit()
  items.value = items.value.filter((row) => row.id !== item.id)
  toasts.notify('Task completed.', 'info', {
    label: 'Undo',
    run: () => tasks.setCompleted(item.id, false, { row: updated }),
  })
}
</script>

<template>
  <section class="live-tasks" aria-label="Live task list">
    <div class="list-header">
      <span class="material-symbols-outlined" aria-hidden="true">{{
        isFilterProject(source) ? 'filter_alt' : 'checklist'
      }}</span>
      <select :value="source" aria-label="Task list source" @change.stop="select">
        <option value="" disabled>Project or saved filter</option>
        <option v-if="source && !selected" :value="source" disabled>
          {{ label || 'Unavailable list' }}
        </option>
        <optgroup v-for="group in choices" :key="group.label" :label="group.label">
          <option v-for="option in group.options" :key="option.value" :value="option.value">
            {{ option.prefix }}{{ option.label }}
          </option>
        </optgroup>
      </select>
      <button v-if="selected" aria-label="Add task" title="Add task" type="button" @click="openAdd">
        <span class="material-symbols-outlined" aria-hidden="true">add</span>
      </button>
      <button
        aria-label="Refresh task list"
        title="Refresh task list"
        type="button"
        :disabled="loading"
        @click="refresh"
      >
        <span class="material-symbols-outlined" aria-hidden="true">refresh</span>
      </button>
      <RouterLink
        v-if="selected"
        :to="{ path: '/tasks', query: { project: source } }"
        title="Open in Tasks"
        aria-label="Open in Tasks"
      >
        <span class="material-symbols-outlined" aria-hidden="true">open_in_new</span>
      </RouterLink>
    </div>
    <form
      v-if="adding && selected"
      class="task-form add-form"
      aria-label="Add task"
      @submit.prevent="createTask"
      @keydown.escape.stop="cancelAdd"
    >
      <input
        ref="addInput"
        v-model="addDraft.content"
        type="text"
        maxlength="500"
        placeholder="New task"
        aria-label="New task name"
        :disabled="creating"
      />
      <div class="task-form-meta">
        <select
          v-if="isFilterProject(source)"
          v-model="addDraft.projectId"
          aria-label="Project"
          :disabled="creating"
        >
          <option v-for="option in projectOptions" :key="option.value" :value="option.value">
            {{ option.prefix }}{{ option.label }}
          </option>
        </select>
        <input v-model="addDraft.dueDate" type="date" aria-label="Due date" :disabled="creating" />
        <select v-model="addDraft.priority" aria-label="Priority" :disabled="creating">
          <option v-for="level in PRIORITIES" :key="level.value" :value="level.value">
            {{ level.short }}
          </option>
        </select>
        <div class="task-form-actions">
          <button type="button" class="text-btn" :disabled="creating" @click="cancelAdd">
            Cancel
          </button>
          <button type="submit" class="primary-btn" :disabled="creating">
            {{ creating ? 'Adding…' : 'Add' }}
          </button>
        </div>
      </div>
      <p v-if="addError" class="form-error" role="alert">{{ addError }}</p>
    </form>
    <p v-if="sourceError" role="alert">
      Couldn’t load all projects and filters.
      <button type="button" @click="loadSources(true)">Retry</button>
    </p>
    <p v-else-if="source && !selected && projects.isLoaded && filters.isLoaded" role="status">
      This list is unavailable. Choose another project or filter.
    </p>
    <ul v-if="rows.length" :aria-busy="loading">
      <li v-for="{ item, due, priorityColor } in rows" :key="item.id">
        <form
          v-if="editingId === item.id"
          class="task-form edit-form"
          aria-label="Edit task"
          @submit.prevent="saveEdit(item)"
          @keydown.escape.stop="cancelEdit"
        >
          <input
            ref="editInput"
            v-model="editDraft.content"
            type="text"
            maxlength="500"
            aria-label="Task name"
            :disabled="savingEdit"
          />
          <textarea
            v-model="editDraft.description"
            rows="2"
            maxlength="10000"
            placeholder="Notes"
            aria-label="Task notes"
            :disabled="savingEdit"
            @keydown.meta.enter.prevent="saveEdit(item)"
            @keydown.ctrl.enter.prevent="saveEdit(item)"
          ></textarea>
          <div class="task-form-meta">
            <span class="due-control">
              <input
                :value="editDraft.dueDate"
                type="date"
                aria-label="Due date"
                :disabled="savingEdit"
                @input="onEditDueInput"
              />
              <button
                v-if="editDraft.dueDate || (editDraft.initialSomeday && !editDraft.clearedDue)"
                type="button"
                class="clear-btn"
                aria-label="Clear due date"
                title="Clear due date"
                :disabled="savingEdit"
                @click="clearEditDue"
              >
                <span class="material-symbols-outlined" aria-hidden="true">close</span>
              </button>
            </span>
            <select v-model="editDraft.priority" aria-label="Priority" :disabled="savingEdit">
              <option v-for="level in PRIORITIES" :key="level.value" :value="level.value">
                {{ level.short }}
              </option>
            </select>
            <select
              v-model="editDraft.projectId"
              aria-label="Project"
              :disabled="savingEdit || Boolean(item.parentId)"
              :title="
                item.parentId ? 'Move the parent task to change this sub-task’s project' : undefined
              "
            >
              <option v-for="option in projectOptions" :key="option.value" :value="option.value">
                {{ option.prefix }}{{ option.label }}
              </option>
            </select>
            <div class="task-form-actions">
              <button type="button" class="text-btn" :disabled="savingEdit" @click="cancelEdit">
                Cancel
              </button>
              <button type="submit" class="primary-btn" :disabled="savingEdit">
                {{ savingEdit ? 'Saving…' : 'Save' }}
              </button>
            </div>
          </div>
          <p v-if="item.recurrence && !editDraft.dueDate && editDraft.clearedDue" class="form-hint">
            Clearing the date stops repeating.
          </p>
          <p v-if="editError" class="form-error" role="alert">{{ editError }}</p>
        </form>
        <template v-else>
          <button
            type="button"
            role="checkbox"
            aria-checked="false"
            :aria-label="'Complete ' + item.content"
            :disabled="tasks.completingIds.includes(item.id)"
            :style="priorityColor ? { color: priorityColor } : undefined"
            @click="complete(item)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">circle</span>
          </button>
          <RouterLink
            :to="{ path: '/tasks', query: { project: item.projectId ?? 'inbox', task: item.id } }"
            >{{ item.content }}</RouterLink
          >
          <span
            v-if="item.recurrence"
            class="material-symbols-outlined repeat"
            title="Repeating task"
            aria-label="Repeating task"
            >repeat</span
          >
          <small v-if="due.text" :class="{ overdue: due.overdue }">{{ due.text }}</small>
          <button
            type="button"
            class="edit-btn"
            :aria-label="'Edit ' + item.content"
            title="Edit task"
            @click="startEdit(item)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">edit</span>
          </button>
        </template>
      </li>
    </ul>
    <p v-if="failed" role="alert">
      Couldn’t refresh tasks. <button type="button" @click="load()">Retry</button>
    </p>
    <p v-else-if="loading && !rows.length" role="status">Loading tasks…</p>
    <p v-else-if="cursor">
      <button type="button" :disabled="loading" @click="load(cursor)">Load more tasks</button>
    </p>
    <p v-else-if="selected && !rows.length && !adding" role="status">No open tasks</p>
  </section>
</template>

<style scoped>
.live-tasks {
  margin: 8px 0;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  overflow: hidden;
  color: var(--text-primary);
}
.list-header,
li {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
}
.list-header {
  background: var(--bg-hover);
  padding-left: 16px;
}
select {
  flex: 1;
  min-width: 0;
  margin-right: auto;
  padding: 6px 0;
  font: inherit;
  font-size: 14px;
  font-weight: 600;
  color: inherit;
  background: transparent;
  border: 0;
  cursor: pointer;
}
option,
optgroup {
  background: var(--bg-dialog);
  color: var(--text-primary);
}
.live-tasks a {
  text-decoration: none;
  color: inherit;
}
button,
.list-header a {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  min-width: 32px;
  min-height: 32px;
}
button:hover,
.list-header a:hover {
  background: var(--bg-hover);
  color: var(--text-blue);
}
button:disabled {
  opacity: 0.5;
  cursor: wait;
}
.material-symbols-outlined {
  font-size: 19px;
  color: var(--text-secondary);
}
button .material-symbols-outlined,
.list-header a .material-symbols-outlined {
  color: inherit;
}
ul {
  list-style: none;
  padding: 0;
  margin: 0;
}
li {
  border-top: 1px solid var(--border-color);
  font-size: 15px;
  line-height: 1.4;
}
li a {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
li a:hover {
  text-decoration: underline;
}
.task-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
  padding: 10px 12px;
  box-sizing: border-box;
}
.add-form {
  border-top: 1px solid var(--border-color);
  background: var(--bg-primary);
}
.edit-form {
  padding: 6px 0;
}
.task-form input[type='text'],
.task-form textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 8px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font: inherit;
  font-size: 14px;
  line-height: 1.4;
}
.task-form textarea {
  resize: vertical;
  font-size: 13px;
}
.task-form-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.task-form-meta select,
.task-form-meta input[type='date'] {
  flex: 0 1 auto;
  margin-right: 0;
  padding: 4px 8px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  font-weight: 400;
  min-height: 30px;
}
.task-form-meta select:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.due-control {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.clear-btn {
  min-width: 28px;
  min-height: 28px;
}
.task-form-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}
.text-btn,
.primary-btn {
  padding: 0 12px;
  font: inherit;
  font-size: 13px;
  font-weight: 500;
}
.primary-btn {
  background: var(--text-blue);
  color: #fff;
}
.primary-btn:hover:not(:disabled) {
  background: var(--text-blue);
  color: #fff;
  opacity: 0.9;
}
.form-hint,
.form-error {
  padding: 0;
  font-size: 12px;
}
.form-error {
  color: var(--danger);
}
.edit-btn {
  flex-shrink: 0;
}
.edit-btn .material-symbols-outlined {
  font-size: 17px;
}
p,
small,
.repeat {
  color: var(--text-secondary);
  font-size: 13px;
}
small {
  max-width: 35%;
  text-align: right;
  padding-right: 6px;
}
.overdue {
  color: var(--danger);
}
p {
  margin: 0;
  padding: 10px 16px;
}
p button {
  color: var(--text-blue);
  font: inherit;
}
</style>
