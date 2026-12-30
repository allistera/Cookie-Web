<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { dueLabel } from '../features/mail/today'
import { plannedLabel, progressText } from '../features/tasks/projectTree'
import { blockedLine, isBlocked } from '../features/tasks/taskDependencies'

const props = defineProps({
  row: { type: Object, required: true },
  today: { type: String, required: true },
  projectOptions: { type: Array, required: true },
  parentProjectOptions: { type: Array, required: true },
  busy: { type: String, default: '' },
  canSchedule: { type: Boolean, default: true },
  isSheet: { type: Boolean, default: false },
})

const emit = defineEmits([
  'close',
  'toggle-complete',
  'find-time',
  'see-in-week',
  'set-due-date',
  'move-task-project',
  'move-project',
  'add-subtask',
  'add-task',
  'add-subproject',
])

const addText = ref('')
const subprojectText = ref('')
const addingSubproject = ref(false)
const panel = ref(null)

watch(
  () => props.row.key,
  () => {
    addText.value = ''
    subprojectText.value = ''
    addingSubproject.value = false
  },
)

watch(
  () => props.isSheet,
  (sheet) => {
    if (sheet) nextTick(() => panel.value?.focus({ preventScroll: true }))
  },
  { immediate: true },
)

const isTask = computed(() => props.row.kind === 'task')
const blocked = computed(() => isTask.value && isBlocked(props.row.node))
const summary = computed(() => {
  const parts = []
  if (isTask.value && props.row.due) parts.push(`${dueLabel(props.row.due, props.today)}.`)
  if (isTask.value && props.row.planned) {
    const label = plannedLabel(props.row.planned, props.today)
    if (label) parts.push(`${label}.`)
  }
  const progress = progressText(props.row.progress)
  if (progress) parts.push(`${progress}.`)
  return parts.join(' ')
})

function submitAdd() {
  const value = addText.value.trim()
  if (!value || props.busy) return
  if (isTask.value) emit('add-subtask', props.row.id, value)
  else emit('add-task', props.row.projectId, value)
  addText.value = ''
}

function submitSubproject() {
  const value = subprojectText.value.trim()
  if (!value || props.busy) return
  emit('add-subproject', props.row.projectId, value)
  subprojectText.value = ''
  addingSubproject.value = false
}

function onKeydown(event) {
  if (event.key === 'Escape' && props.isSheet) {
    event.preventDefault()
    emit('close')
  }
}

onMounted(() => {
  if (props.isSheet) panel.value?.focus({ preventScroll: true })
  document.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <div
    :class="isSheet ? 'panel-sheet-backdrop' : 'panel-aside-wrap'"
    @click.self="isSheet && emit('close')"
  >
    <aside
      ref="panel"
      class="project-panel"
      :class="{ 'is-sheet': isSheet }"
      :role="isSheet ? 'dialog' : 'complementary'"
      :aria-modal="isSheet ? 'true' : undefined"
      aria-labelledby="project-panel-title"
      tabindex="-1"
    >
      <div class="panel-top">
        <p v-if="row.path" class="panel-path">{{ row.path }}</p>
        <p v-else class="panel-path">{{ isTask ? 'Inbox' : 'Top level' }}</p>
        <button
          v-if="isSheet"
          type="button"
          class="panel-close"
          aria-label="Close details"
          @click="emit('close')"
        >
          ×
        </button>
      </div>

      <h2 id="project-panel-title" class="panel-title">{{ row.name }}</h2>
      <p v-if="summary" class="panel-summary">{{ summary }}</p>
      <p v-if="blocked" class="panel-blocked">{{ blockedLine(row.node) }}</p>

      <div v-if="isTask" class="panel-actions">
        <button
          type="button"
          class="panel-primary"
          :disabled="!!busy"
          @click="emit('toggle-complete', row)"
        >
          {{ row.completed ? 'Mark as open' : 'Mark as done' }}
        </button>
        <button
          v-if="row.planned"
          type="button"
          class="panel-link"
          @click="emit('see-in-week', row.planned.date)"
        >
          See in week
        </button>
        <button
          v-else-if="!row.completed && !blocked"
          type="button"
          class="panel-link"
          :disabled="!!busy || !canSchedule"
          @click="emit('find-time', row.id)"
        >
          {{ busy === row.id ? 'Checking…' : 'Find a time' }}
        </button>
      </div>

      <div v-if="isTask" class="panel-field">
        <label for="panel-due-date">Due date</label>
        <div class="panel-row">
          <input
            id="panel-due-date"
            type="date"
            :value="row.due || ''"
            :disabled="!!busy"
            @change="emit('set-due-date', row.id, $event.target.value || null)"
          />
          <button
            v-if="row.due"
            type="button"
            class="panel-secondary"
            :disabled="!!busy"
            @click="emit('set-due-date', row.id, null)"
          >
            Clear
          </button>
        </div>
      </div>

      <div v-if="isTask" class="panel-field">
        <label for="panel-project">Project</label>
        <select
          id="panel-project"
          :value="row.projectId ?? ''"
          :disabled="!!busy"
          @change="emit('move-task-project', row.id, $event.target.value || null)"
        >
          <option value="">Inbox</option>
          <option v-for="option in projectOptions" :key="option.id" :value="option.id">
            {{ option.label }}
          </option>
        </select>
      </div>

      <div v-else-if="!row.isInbox" class="panel-field">
        <label for="panel-parent-project">Project</label>
        <select
          id="panel-parent-project"
          :value="row.parentId ?? ''"
          :disabled="!!busy"
          @change="emit('move-project', row.id, $event.target.value || null)"
        >
          <option value="">Top level</option>
          <option
            v-for="option in parentProjectOptions"
            :key="option.id"
            :value="option.id"
            :disabled="option.disabled"
          >
            {{ option.label }}
          </option>
        </select>
      </div>

      <form class="panel-field" @submit.prevent="submitAdd">
        <label for="panel-add-input">{{ isTask ? 'Add a subtask' : 'Add a task' }}</label>
        <div class="panel-row">
          <input
            id="panel-add-input"
            v-model="addText"
            type="text"
            autocomplete="off"
            :disabled="!!busy"
          />
          <button type="submit" class="panel-add-btn" :disabled="!!busy || !addText.trim()">
            Add
          </button>
        </div>
      </form>

      <div v-if="!isTask && !row.isInbox" class="panel-subproject">
        <button
          v-if="!addingSubproject"
          type="button"
          class="panel-link"
          @click="addingSubproject = true"
        >
          Add a project inside {{ row.name }}
        </button>
        <form v-else class="panel-field" @submit.prevent="submitSubproject">
          <label for="panel-subproject-input">New project name</label>
          <div class="panel-row">
            <input
              id="panel-subproject-input"
              v-model="subprojectText"
              type="text"
              autocomplete="off"
              :disabled="!!busy"
            />
            <button
              type="submit"
              class="panel-add-btn"
              :disabled="!!busy || !subprojectText.trim()"
            >
              Add
            </button>
          </div>
        </form>
      </div>
    </aside>
  </div>
</template>

<style scoped>
.panel-aside-wrap {
  position: sticky;
  top: var(--space-3);
  align-self: start;
}

.panel-sheet-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal, 200);
  background: color-mix(in srgb, var(--cookie-ink) 36%, transparent);
  display: flex;
  align-items: flex-end;
  justify-content: center;
}

.project-panel {
  background: var(--sage);
  color: var(--text-primary);
  border-radius: 20px;
  padding: var(--space-3);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
}

.project-panel:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

.project-panel.is-sheet {
  width: min(100%, 540px);
  max-height: 85dvh;
  overflow-y: auto;
  border-radius: 20px 20px 0 0;
  padding: var(--space-3) var(--space-3) calc(var(--space-3) + env(safe-area-inset-bottom, 0px));
}

.panel-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-1);
}

.panel-path {
  margin: 0;
  font-size: 14px;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.panel-close {
  flex: none;
  min-width: var(--target-size);
  min-height: var(--target-size);
  border: 0;
  background: transparent;
  color: var(--text-primary);
  font-size: 24px;
  line-height: 1;
  border-radius: var(--radius-pill);
  cursor: pointer;
}

.panel-close:hover {
  background: var(--light-sage);
}

.panel-title {
  margin: 0;
  font-size: 24px;
  font-weight: 700;
  letter-spacing: var(--heading-tracking);
  line-height: 1.2;
  overflow-wrap: anywhere;
}

.panel-summary,
.panel-blocked {
  margin: 0;
  font-size: 15px;
  line-height: 1.45;
  color: var(--text-secondary);
}

.panel-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  margin-block: 4px;
}

.panel-primary,
.panel-link,
.panel-add-btn,
.panel-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: var(--target-size);
  min-height: var(--target-size);
  font: inherit;
  font-size: 15px;
  font-weight: 600;
  border: 0;
  border-radius: 10px;
  cursor: pointer;
}

.panel-primary {
  background: var(--cookie-ink);
  color: var(--cookie-paper);
  padding: 0 18px;
}

.panel-primary:hover:not(:disabled) {
  background: var(--cookie-forest);
}

.panel-link,
.panel-add-btn,
.panel-secondary {
  background: transparent;
  color: var(--text-primary);
  padding: 0 10px;
}

.panel-link:hover:not(:disabled),
.panel-add-btn:hover:not(:disabled),
.panel-secondary:hover:not(:disabled) {
  text-decoration: underline;
  text-underline-offset: 4px;
}

button:disabled {
  opacity: 0.55;
  cursor: default;
}

.panel-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.panel-field label {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.panel-row {
  display: flex;
  align-items: center;
  gap: var(--space-1);
}

.panel-field select,
.panel-field input {
  flex: 1;
  min-width: var(--target-size);
  min-height: var(--target-size);
  padding: 0 12px;
  font: inherit;
  font-size: 15px;
  color: var(--text-primary);
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: 10px;
}

.panel-field select {
  padding-right: 28px;
}

.panel-field select:focus-visible,
.panel-field input:focus-visible,
button:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

.panel-subproject {
  margin-top: 4px;
}
</style>
