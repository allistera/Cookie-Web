<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useLocalToday } from '../composables/useLocalToday'
import { useDocumentTasks } from '../features/documents/useDocumentTasks'
import { isFilterProject, filterRoute } from '../features/tasks/taskFilters'
import { projectPickerRows } from '../features/tasks/taskProjectsTree'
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
const choices = computed(() => [
  {
    label: 'Projects',
    options: projectPickerRows(projects.projects).map((row) => ({
      value: row.id ?? 'inbox',
      label: row.name,
      prefix: '\u00a0\u00a0'.repeat(row.depth),
    })),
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
const items = ref([])
const rows = computed(() => items.value.map((item) => ({ item, due: railDue(item, today.value) })))
const cursor = ref(null)
const loading = ref(false)
const failed = ref(false)
let generation = 0
let pages = 1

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
    load()
  },
  { immediate: true },
)
watch(today, () => {
  if (isFilterProject(source.value)) load()
})
onBeforeUnmount(() => generation++)

async function complete(item) {
  const updated = await tasks.setCompleted(item.id, true, { row: item })
  if (!updated?.completedAt) return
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
    <p v-if="sourceError" role="alert">
      Couldn’t load all projects and filters.
      <button type="button" @click="loadSources(true)">Retry</button>
    </p>
    <p v-else-if="source && !selected && projects.isLoaded && filters.isLoaded" role="status">
      This list is unavailable. Choose another project or filter.
    </p>
    <ul v-if="rows.length" :aria-busy="loading">
      <li v-for="{ item, due } in rows" :key="item.id">
        <button
          type="button"
          role="checkbox"
          aria-checked="false"
          :aria-label="'Complete ' + item.content"
          :disabled="tasks.completingIds.includes(item.id)"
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
      </li>
    </ul>
    <p v-if="failed" role="alert">
      Couldn’t refresh tasks. <button type="button" @click="load()">Retry</button>
    </p>
    <p v-else-if="loading && !rows.length" role="status">Loading tasks…</p>
    <p v-else-if="cursor">
      <button type="button" :disabled="loading" @click="load(cursor)">Load more tasks</button>
    </p>
    <p v-else-if="selected && !rows.length" role="status">No open tasks</p>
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
