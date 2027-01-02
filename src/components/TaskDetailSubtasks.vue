<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { SUBTASK_ORDERS, sortSubtasks } from '../features/tasks/taskDetail'
import { useTaskItemsStore } from '../stores/taskItems'

const props = defineProps({
  taskId: { type: String, required: true },
  subtasks: { type: Array, required: true },
})
const emit = defineEmits(['open'])
const subtaskOrder = defineModel('order', { type: String, required: true })
const hideCompleted = defineModel('hideCompleted', { type: Boolean, required: true })
const items = useTaskItemsStore()
const subtaskOffset = ref(0)
// Pages are cut from the list in its own order, and only then sorted or
// filtered: the server hands sub-tasks over a page at a time, so a sort over
// the part already loaded would shuffle rows across the page boundary and
// a later page would repeat some and skip others.
const subtaskPage = computed(() =>
  props.subtasks.slice(subtaskOffset.value, subtaskOffset.value + 100),
)
const visibleSubtasks = computed(() =>
  sortSubtasks(
    hideCompleted.value ? subtaskPage.value.filter((row) => !row.completedAt) : subtaskPage.value,
    subtaskOrder.value,
  ),
)
async function nextSubtaskPage() {
  if (subtaskOffset.value + 100 >= props.subtasks.length)
    await items.loadDetail(props.taskId, { more: true })
  if (subtaskOffset.value + 100 < props.subtasks.length) subtaskOffset.value += 100
}
const doneCount = computed(() => props.subtasks.filter((row) => row.completedAt).length)
const donePercent = computed(() =>
  props.subtasks.length ? Math.round((doneCount.value / props.subtasks.length) * 100) : 0,
)

const addingSubtask = ref(false)
const subtaskDraft = ref('')
const subtaskInput = ref(null)

async function startAddSubtask() {
  subtaskDraft.value = ''
  addingSubtask.value = true
  await nextTick()
  subtaskInput.value?.focus()
}

async function submitSubtask() {
  // Same Enter-then-blur double fire as the title and description edits.
  if (!addingSubtask.value) return
  const content = subtaskDraft.value.trim()
  addingSubtask.value = false
  if (!content) return
  await items.createItem({ content, parentId: props.taskId })
}

watch(
  () => props.taskId,
  () => {
    subtaskOffset.value = 0
    addingSubtask.value = false
    subtaskDraft.value = ''
  },
)
</script>

<template>
  <section class="task-subtasks" aria-label="Sub-tasks">
    <header v-if="subtasks.length" class="task-subtasks-header">
      <span class="task-subtasks-title">Sub-tasks</span>
      <span class="task-subtasks-count">{{ doneCount }}/{{ subtasks.length }}</span>
      <span
        class="task-subtasks-progress"
        role="progressbar"
        aria-label="Sub-tasks completed"
        :aria-valuenow="donePercent"
        aria-valuemin="0"
        aria-valuemax="100"
      >
        <span class="task-subtasks-progress-bar" :style="{ width: `${donePercent}%` }"></span>
      </span>
      <span v-if="items.detailCursors[taskId]" class="task-subtasks-loaded">
        loaded ({{ items.detailCounts[taskId]?.total }} total)
      </span>
      <label class="task-subtasks-sort">
        <span class="material-symbols-outlined" aria-hidden="true">sort</span>
        <span class="task-subtasks-sort-text">Sort</span>
        <select v-model="subtaskOrder" aria-label="Sort sub-tasks">
          <option v-for="order in SUBTASK_ORDERS" :key="order.value" :value="order.value">
            {{ order.label }}
          </option>
        </select>
      </label>
      <button
        type="button"
        class="task-subtasks-hide"
        :aria-pressed="hideCompleted ? 'true' : 'false'"
        @click="hideCompleted = !hideCompleted"
      >
        {{ hideCompleted ? 'Show completed' : 'Hide completed' }}
      </button>
    </header>

    <ul v-if="visibleSubtasks.length" class="subtask-rows">
      <li v-for="sub in visibleSubtasks" :key="sub.id" class="subtask-row">
        <button
          class="subtask-check"
          :class="{ done: sub.completedAt }"
          type="button"
          :aria-label="`${sub.completedAt ? 'Reopen' : 'Complete'} ${sub.content}`"
          @click="items.setCompleted(sub.id, !sub.completedAt)"
        >
          <span v-if="sub.completedAt" class="material-symbols-outlined" aria-hidden="true"
            >check</span
          >
        </button>
        <span class="subtask-content" :class="{ done: sub.completedAt }">
          {{ sub.content }}
        </span>
        <button
          type="button"
          class="subtask-open"
          :title="`Open ${sub.content}`"
          :aria-label="`Open ${sub.content}`"
          @click="emit('open', sub.id)"
        >
          <span class="material-symbols-outlined" aria-hidden="true">keyboard_arrow_right</span>
        </button>
      </li>
    </ul>
    <p v-else-if="subtasks.length" class="task-subtasks-empty">
      {{
        doneCount === subtasks.length
          ? 'All sub-tasks are completed.'
          : 'No open sub-tasks on this page.'
      }}
    </p>

    <button v-if="subtaskOffset > 0" class="subtask-page-btn" @click="subtaskOffset -= 100">
      Previous sub-tasks
    </button>
    <button
      v-if="items.detailCursors[taskId] || subtaskOffset + 100 < subtasks.length"
      class="subtask-page-btn"
      :disabled="items.detailLoading[taskId]"
      @click="nextSubtaskPage"
    >
      More sub-tasks
    </button>
    <form v-if="addingSubtask" class="add-subtask-row" @submit.prevent="submitSubtask">
      <input
        ref="subtaskInput"
        v-model="subtaskDraft"
        placeholder="Sub-task name"
        aria-label="Sub-task name"
        @keydown.enter.prevent="submitSubtask"
        @keydown.escape.stop="addingSubtask = false"
        @blur="submitSubtask"
      />
    </form>
    <button v-else class="add-subtask-btn" type="button" @click="startAddSubtask">
      <span class="material-symbols-outlined" aria-hidden="true">add</span>
      Add sub-task
    </button>
  </section>
</template>

<style scoped>
.task-subtasks {
  margin: 36px 0 0 34px;
}

.task-subtasks-header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border-color);
  font-size: 15px;
}

.task-subtasks-title {
  font-weight: 700;
}

.task-subtasks-count,
.task-subtasks-loaded {
  color: var(--text-secondary);
}

.task-subtasks-progress {
  display: block;
  width: 120px;
  height: 4px;
  border-radius: 2px;
  background: var(--border-color);
  overflow: hidden;
}

.task-subtasks-progress-bar {
  display: block;
  height: 100%;
  background: var(--accent);
}

.task-subtasks-sort {
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  color: var(--text-secondary);
  cursor: pointer;
}

.task-subtasks-sort .material-symbols-outlined {
  font-size: 18px;
}

.task-subtasks-sort select {
  position: absolute;
  inset: 0;
  width: 100%;
  opacity: 0;
  cursor: pointer;
}

.task-subtasks-sort:hover,
.task-subtasks-hide:hover {
  color: var(--text-primary);
}

.task-subtasks-sort:focus-within {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: 2px;
}

.task-subtasks-hide {
  margin-left: 20px;
  padding: 0;
  border: none;
  background: none;
  font: inherit;
  color: var(--text-secondary);
  cursor: pointer;
}

.subtask-rows {
  list-style: none;
  margin: 0;
  padding: 0;
}

.subtask-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 0;
  border-bottom: 1px solid var(--border-color);
}

.subtask-check {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  flex: 0 0 auto;
  border: 1.5px solid var(--text-secondary);
  border-radius: 50%;
  background: none;
  cursor: pointer;
}

.subtask-check:hover {
  background: var(--bg-hover);
}

.subtask-check.done {
  background: var(--text-secondary);
  border-color: var(--text-secondary);
  color: var(--bg-dialog);
}

.subtask-check .material-symbols-outlined {
  font-size: 14px;
}

.subtask-content {
  flex: 1;
  font-size: 15px;
  min-width: 0;
}

.subtask-content.done {
  color: var(--text-secondary);
  text-decoration: line-through;
}

.subtask-open {
  display: flex;
  padding: 2px;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
}

.subtask-open:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.subtask-open .material-symbols-outlined {
  font-size: 20px;
}

.task-subtasks-empty {
  margin: 12px 0 0;
  font-size: 14px;
  color: var(--text-secondary);
}

.add-subtask-btn,
.subtask-page-btn {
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

.add-subtask-btn .material-symbols-outlined {
  font-size: 22px;
  color: var(--text-blue);
}

.add-subtask-btn:hover,
.subtask-page-btn:hover {
  color: var(--text-primary);
}

.add-subtask-row {
  display: flex;
  margin-top: 10px;
}

.add-subtask-row input {
  flex: 1;
  font: inherit;
  font-size: 15px;
  color: inherit;
  background: transparent;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  padding: 8px 10px;
}
</style>
