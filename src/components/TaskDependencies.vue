<script setup>
// Task Dependencies, in the task panel: what this task is blocked by (with a
// search to add another) and what it is blocking. A blocker that is already
// done stays listed, struck through, because reopening it would block the
// task again.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'

import { dependenciesApi } from '../features/tasks/taskDependencies'
import { useTaskItemsStore } from '../stores/taskItems'

const props = defineProps({ taskId: { type: String, required: true } })
const emit = defineEmits(['open'])

const items = useTaskItemsStore()
const api = dependenciesApi((extra) => items.authHeaders(extra))
const blockedBy = ref([])
const blocking = ref([])
const error = ref('')
// False once the Worker has said it has no such route (one deployed before
// the feature): the section then shows nothing rather than a dead control.
const available = ref(true)
const addButton = ref(null)

const loadFailed = ref(false)
let loadSeq = 0
// `quiet` is the read that follows a saved change: the lists on screen are
// already right, so if it fails there is nothing to report.
async function load({ quiet = false } = {}) {
  const seq = ++loadSeq
  try {
    const result = await api.fetch(props.taskId)
    if (seq !== loadSeq) return
    blockedBy.value = result.blockedBy ?? []
    blocking.value = result.blocking ?? []
    loadFailed.value = false
  } catch (failure) {
    if (seq !== loadSeq) return
    console.error('Failed to load task dependencies:', failure)
    if (quiet) return
    if (failure?.status === 404) available.value = false
    // Offline there is no status and nothing to say: the rest of the panel
    // works from what is loaded. Only a refusal from the Worker is reported.
    else loadFailed.value = Boolean(failure?.status)
  }
}
watch(
  () => [props.taskId, items.dependencyRevision],
  () => load(),
  { immediate: true },
)

// The row in the list reads `blockedBy` (open blockers only), so it follows
// what was just changed here without another request.
function syncRow() {
  const row = items.itemById(props.taskId)
  if (!row) return
  row.blockedBy = blockedBy.value
    .filter((blocker) => !blocker.completedAt)
    .map(({ id, content }) => ({ id, content }))
}

// ---- adding ------------------------------------------------------------
const adding = ref(false)
const query = ref('')
const results = ref([])
const searching = ref(false)
const searchInput = ref(null)
const busy = ref(false)
let searchSeq = 0
let searchTimer = null

async function runSearch() {
  const seq = ++searchSeq
  searching.value = true
  try {
    const found = await api.search(props.taskId, query.value.trim())
    if (seq === searchSeq) results.value = found
  } catch (failure) {
    if (seq !== searchSeq) return
    console.error('Failed to search tasks:', failure)
    results.value = []
    error.value = 'Could not search your tasks.'
  } finally {
    if (seq === searchSeq) searching.value = false
  }
}
function onQueryInput() {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(runSearch, 200)
}
async function startAdding() {
  adding.value = true
  error.value = ''
  query.value = ''
  results.value = []
  void runSearch()
  await nextTick()
  searchInput.value?.focus()
}
// Closing the search removes the element that had focus; hand it back to
// the button that opened it instead of letting it fall to the page.
async function stopAdding() {
  adding.value = false
  clearTimeout(searchTimer)
  searchSeq += 1
  await nextTick()
  addButton.value?.focus()
}
onBeforeUnmount(() => clearTimeout(searchTimer))

const emptyNote = computed(() => {
  if (searching.value || results.value.length) return ''
  return query.value.trim() ? 'No open tasks match.' : 'No other open tasks.'
})

async function add(task) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await api.add(props.taskId, task.id)
    blockedBy.value = [
      ...blockedBy.value.filter((blocker) => blocker.id !== task.id),
      { id: task.id, content: task.content, projectId: task.projectId, completedAt: null },
    ]
    syncRow()
    const blocker = items.itemById(task.id)
    const row = items.itemById(props.taskId)
    if (blocker && !row?.completedAt) blocker.isBlocking = true
    await stopAdding()
    // A read that began before this change would put the old lists back.
    void load({ quiet: true })
  } catch (failure) {
    // A refusal the Worker put into words is an answer, not a fault.
    if (!failure?.userMessage) console.error('Failed to add a task dependency:', failure)
    error.value = failure?.userMessage || 'Could not add that task.'
  } finally {
    busy.value = false
  }
}

async function remove(blocker) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await api.remove(props.taskId, blocker.id)
    blockedBy.value = blockedBy.value.filter((entry) => entry.id !== blocker.id)
    syncRow()
    await nextTick()
    addButton.value?.focus()
    void load({ quiet: true })
    // Whether the other task still blocks anything is the Worker's to say;
    // the next load of the list settles it.
  } catch (failure) {
    // A refusal the Worker put into words is an answer, not a fault.
    if (!failure?.userMessage) console.error('Failed to remove a task dependency:', failure)
    error.value = failure?.userMessage || 'Could not remove that task.'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section
    v-if="available"
    class="task-deps"
    aria-label="Dependencies"
    data-testid="task-dependencies"
  >
    <template v-if="blockedBy.length">
      <h3 class="task-deps-title">Blocked by</h3>
      <ul class="task-deps-rows" aria-label="Blocked by">
        <li v-for="blocker in blockedBy" :key="blocker.id" class="task-dep-row">
          <span class="material-symbols-outlined task-dep-icon" aria-hidden="true">{{
            blocker.completedAt ? 'task_alt' : 'lock'
          }}</span>
          <button
            type="button"
            class="task-dep-open"
            :class="{ done: blocker.completedAt }"
            :title="`Open ${blocker.content}`"
            @click="emit('open', blocker.id)"
          >
            {{ blocker.content }}
            <span v-if="blocker.completedAt" class="task-dep-hidden">(completed)</span>
          </button>
          <button
            type="button"
            class="task-dep-remove"
            :disabled="busy"
            :title="`Stop waiting on ${blocker.content}`"
            :aria-label="`Stop waiting on ${blocker.content}`"
            @click="remove(blocker)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">close</span>
          </button>
        </li>
      </ul>
    </template>

    <div v-if="adding" class="task-dep-search" @keydown.escape.stop="stopAdding">
      <input
        ref="searchInput"
        v-model="query"
        type="search"
        placeholder="Find a task this one is waiting on"
        aria-label="Find a task this one is waiting on"
        @input="onQueryInput"
      />
      <ul v-if="results.length" class="task-dep-results" aria-label="Tasks to wait on">
        <li v-for="task in results" :key="task.id">
          <button type="button" class="task-dep-result" :disabled="busy" @click="add(task)">
            {{ task.content }}
          </button>
        </li>
      </ul>
      <p class="task-dep-note" role="status">{{ emptyNote }}</p>
      <button type="button" class="task-dep-cancel" @click="stopAdding">Cancel</button>
    </div>
    <button v-else ref="addButton" type="button" class="add-dep-btn" @click="startAdding">
      <span class="material-symbols-outlined" aria-hidden="true">lock</span>
      {{ blockedBy.length ? 'Add a task' : 'Add a task this is blocked by' }}
    </button>
    <p v-if="error" class="task-dep-error" role="alert">{{ error }}</p>
    <p v-else-if="loadFailed" class="task-dep-error" role="alert">
      Could not load what this task is blocked by.
    </p>

    <template v-if="blocking.length">
      <h3 class="task-deps-title">Blocking</h3>
      <ul class="task-deps-rows" aria-label="Blocking">
        <li v-for="waiting in blocking" :key="waiting.id" class="task-dep-row">
          <span class="material-symbols-outlined task-dep-icon" aria-hidden="true">{{
            waiting.completedAt ? 'task_alt' : 'hourglass_top'
          }}</span>
          <button
            type="button"
            class="task-dep-open"
            :class="{ done: waiting.completedAt }"
            :title="`Open ${waiting.content}`"
            @click="emit('open', waiting.id)"
          >
            {{ waiting.content }}
            <span v-if="waiting.completedAt" class="task-dep-hidden">(completed)</span>
          </button>
        </li>
      </ul>
    </template>
  </section>
</template>

<style scoped>
.task-deps {
  margin: 24px 0 0 34px;
}

.task-deps-title {
  margin: 16px 0 0;
  font-size: 15px;
  font-weight: 600;
}

.task-deps-rows,
.task-dep-results {
  list-style: none;
  margin: 0;
  padding: 0;
}

.task-dep-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 0;
  border-bottom: 1px solid var(--border-color);
}

.task-dep-icon {
  flex: 0 0 auto;
  font-size: 18px;
  color: var(--text-secondary);
}

.task-dep-open,
.task-dep-result {
  flex: 1;
  min-width: 0;
  padding: 2px 0;
  border: none;
  background: none;
  font: inherit;
  font-size: 15px;
  color: inherit;
  text-align: left;
  cursor: pointer;
  overflow-wrap: anywhere;
}

.task-dep-open:hover,
.task-dep-result:hover {
  text-decoration: underline;
}

.task-dep-open.done {
  color: var(--text-secondary);
  text-decoration: line-through;
}

.task-dep-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.task-dep-remove {
  flex: 0 0 auto;
  display: flex;
  padding: 2px;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
}

.task-dep-remove:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}

.task-dep-remove .material-symbols-outlined {
  font-size: 18px;
}

.task-dep-search {
  margin-top: 10px;
}

.task-dep-search input {
  width: 100%;
  box-sizing: border-box;
  font: inherit;
  font-size: 15px;
  color: inherit;
  background: transparent;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  padding: 8px 10px;
}

.task-dep-results {
  max-height: 220px;
  overflow-y: auto;
  margin-top: 6px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
}

.task-dep-result {
  display: block;
  width: 100%;
  padding: 8px 10px;
}

.task-dep-note:empty {
  display: none;
}

.task-dep-note,
.task-dep-error {
  margin: 8px 0 0;
  font-size: 14px;
  color: var(--text-secondary);
}

.task-dep-error {
  color: var(--danger);
}

.add-dep-btn,
.task-dep-cancel {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
  padding: 6px 0;
  border: none;
  background: none;
  color: var(--text-secondary);
  font: inherit;
  font-size: 15px;
  cursor: pointer;
}

.add-dep-btn .material-symbols-outlined {
  font-size: 20px;
  color: var(--text-blue);
}

.add-dep-btn:hover,
.task-dep-cancel:hover {
  color: var(--text-primary);
}

.task-dep-open:focus-visible,
.task-dep-result:focus-visible,
.task-dep-remove:focus-visible,
.add-dep-btn:focus-visible,
.task-dep-cancel:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: 4px;
}
</style>
