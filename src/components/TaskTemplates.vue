<script setup>
import { computed, nextTick, onMounted, ref } from 'vue'
import { localToday } from '../lib/localDate'
import { addDays } from '../features/tasks/taskFilters'
import { PRIORITIES } from '../features/tasks/taskPriority'
import { flattenProjectTree } from '../features/tasks/taskProjectsTree'
import {
  MAX_DEPTH,
  MAX_STEPS,
  editableStep,
  moveStep,
  sibling,
  subtreeEnd,
  templatePayload,
  templateRequest,
} from '../features/tasks/taskTemplates'
import { useProjectsStore } from '../stores/projects'

const props = defineProps({
  projectId: { type: String, default: null },
  selection: { type: Array, default: () => [] },
})
const emit = defineEmits(['close', 'created'])
const projects = useProjectsStore()
const options = computed(() =>
  flattenProjectTree(projects.projects, new Set(projects.projects.map((p) => p.id))),
)
const dialog = ref(null)
const titleInput = ref(null)
const mode = ref('library')
const busy = ref(false)
const error = ref('')
const library = ref([])
const current = ref(null)
const name = ref('')
const rows = ref([])
const expanded = ref(null)
const destination = ref(props.projectId)
const start = ref(localToday())
const dated = computed(() => current.value?.steps.some((step) => step.dayOffset !== null))
const heading = computed(() => {
  if (mode.value === 'library') return 'Task templates'
  if (mode.value === 'edit') return current.value ? 'Edit template' : 'New template'
  if (mode.value === 'delete') return 'Delete template?'
  return current.value.name
})

function close() {
  if (busy.value) return
  dialog.value.close()
  emit('close')
}
async function run(action) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await action()
  } catch (e) {
    error.value = e.userMessage || 'Could not reach task templates. Please try again.'
  } finally {
    busy.value = false
  }
}
function browse() {
  mode.value = 'library'
  current.value = null
  return run(async () => {
    library.value = (await templateRequest()).templates
  })
}
function preview(template) {
  current.value = template
  mode.value = 'preview'
  error.value = ''
}
function open(id) {
  run(async () => preview((await templateRequest('/' + id)).template))
}
async function edit(steps = current.value?.steps ?? [{}]) {
  name.value = current.value?.name ?? ''
  rows.value = steps.map(editableStep)
  expanded.value = null
  error.value = ''
  mode.value = 'edit'
  await nextTick()
  titleInput.value?.focus()
}
function cancelEdit() {
  if (current.value) preview(current.value)
  else if (props.selection.length) close()
  else browse()
}
async function insert(after, nested = false) {
  if (rows.value.length >= MAX_STEPS) return
  const index = after === undefined ? rows.value.length : subtreeEnd(rows.value, after)
  const depth = after === undefined ? 0 : rows.value[after].depth + Number(nested)
  const row = editableStep({ depth })
  rows.value.splice(index, 0, row)
  await nextTick()
  dialog.value.querySelector('[data-step="' + row.key + '"]')?.focus()
}
function remove(index) {
  const count = subtreeEnd(rows.value, index) - index
  if (count > 1 && !window.confirm('Remove this task and its subtasks from the template?')) return
  rows.value.splice(index, count)
}
function save() {
  run(async () => {
    const body = templatePayload(name.value, rows.value)
    const saved = current.value
      ? await templateRequest('/' + current.value.id, 'PATCH', {
          ...body,
          revision: current.value.revision,
        })
      : await templateRequest('', 'POST', body)
    preview(saved.template)
  })
}
async function destroy() {
  await run(async () => {
    await templateRequest('/' + current.value.id, 'DELETE', { revision: current.value.revision })
  })
  if (!error.value) browse()
}
function apply() {
  run(async () => {
    const { count } = await templateRequest('/' + current.value.id + '/apply', 'POST', {
      revision: current.value.revision,
      projectId: destination.value,
      ...(dated.value && { startDate: start.value }),
    })
    dialog.value.close()
    emit('created', { count, projectId: destination.value })
  })
}
function countText(n) {
  return n + (n === 1 ? ' task' : ' tasks')
}
function due(step) {
  if (!start.value || step.dayOffset === null) return ''
  return addDays(start.value, step.dayOffset)
}
onMounted(async () => {
  dialog.value.showModal()
  if (!props.selection.length) return browse()
  await run(async () => {
    const { steps } = await templateRequest('/capture', 'POST', { ids: props.selection })
    await edit(steps)
  })
  if (mode.value === 'edit') titleInput.value?.focus()
})
</script>
<template>
  <dialog
    ref="dialog"
    class="templates"
    aria-labelledby="template-heading"
    @click.stop
    @keydown.stop
    @cancel.prevent="close"
  >
    <header>
      <button
        v-if="mode === 'preview'"
        type="button"
        class="icon"
        aria-label="All templates"
        :disabled="busy"
        @click="browse"
      >
        <span class="material-symbols-outlined" aria-hidden="true">arrow_back</span>
      </button>
      <h2 id="template-heading">{{ heading }}</h2>
      <button
        type="button"
        class="icon"
        aria-label="Close templates"
        :disabled="busy"
        @click="close"
      >
        <span class="material-symbols-outlined" aria-hidden="true">close</span>
      </button>
    </header>
    <div v-if="mode === 'library'" class="body">
      <p v-if="busy" role="status">Loading tasks…</p>
      <div v-else-if="!library.length && !error" class="empty">
        <span class="material-symbols-outlined" aria-hidden="true">checklist</span>
        <h3>Save a process you repeat</h3>
        <p>
          Start with a blank template, or select tasks in a list and choose
          <strong>Save as template</strong> to include their subtasks.
        </p>
      </div>
      <button
        v-for="entry in library"
        :key="entry.id"
        class="entry"
        :disabled="busy"
        @click="open(entry.id)"
      >
        <span class="material-symbols-outlined" aria-hidden="true">checklist</span>
        <strong>{{ entry.name }}</strong>
        <span>{{ countText(entry.count) }}</span>
        <span class="material-symbols-outlined" aria-hidden="true">keyboard_arrow_right</span>
      </button>
    </div>
    <form v-else-if="mode === 'edit'" id="template-form" class="body" @submit.prevent="save">
      <fieldset :disabled="busy">
        <label
          >Template name
          <input
            ref="titleInput"
            v-model="name"
            required
            maxlength="100"
            placeholder="e.g. Monthly close"
          />
        </label>
        <p v-if="selection.length && !current" class="hint">
          Includes completed subtasks. Dates, repeats and completion are reset.
        </p>
        <div class="section">
          <h3>Tasks</h3>
          <span>{{ rows.length }} / {{ MAX_STEPS }}</span>
        </div>
        <div v-for="(row, i) in rows" :key="row.key" class="step" :style="{ '--depth': row.depth }">
          <div class="line">
            <span v-if="row.depth" class="branch" aria-hidden="true"></span>
            <input
              v-model="row.content"
              :data-step="row.key"
              :aria-label="(row.depth ? 'Subtask ' : 'Task ') + (i + 1)"
              required
              maxlength="500"
              :placeholder="row.depth ? 'Subtask name' : 'Task name'"
              @keydown.enter.prevent="insert(i)"
            />
            <button
              type="button"
              class="icon"
              :aria-expanded="expanded === row.key"
              :aria-label="'Details for task ' + (i + 1)"
              title="Task details and order"
              @click="expanded = expanded === row.key ? null : row.key"
            >
              <span class="material-symbols-outlined" aria-hidden="true">more_horiz</span>
            </button>
            <button
              type="button"
              class="icon"
              :aria-label="'Remove task ' + (i + 1)"
              title="Remove from template"
              @click="remove(i)"
            >
              <span class="material-symbols-outlined" aria-hidden="true">close</span>
            </button>
          </div>
          <div v-if="expanded === row.key" class="details">
            <label
              >Description<textarea v-model="row.description" maxlength="10000" rows="2"></textarea>
            </label>
            <div class="fields">
              <label
                >Priority<select v-model="row.priority">
                  <option v-for="p in PRIORITIES" :key="p.value" :value="p.value">
                    {{ p.label }}
                  </option>
                </select></label
              >
              <label
                >Minutes<input
                  v-model.number="row.durationMinutes"
                  type="number"
                  min="1"
                  max="1440"
                  placeholder="No estimate"
              /></label>
              <label
                >Days after start<input
                  v-model.number="row.dayOffset"
                  type="number"
                  min="0"
                  max="3650"
                  placeholder="No due date"
              /></label>
            </div>
            <label
              >Labels<input v-model="row.labels" placeholder="Separate labels with commas"
            /></label>
            <div class="move">
              <button
                type="button"
                :disabled="sibling(rows, i, -1) < 0"
                @click="moveStep(rows, i, -1)"
              >
                Move up
              </button>
              <button
                type="button"
                :disabled="sibling(rows, i, 1) < 0"
                @click="moveStep(rows, i, 1)"
              >
                Move down
              </button>
            </div>
          </div>
          <div class="step-links">
            <button
              v-if="row.depth < MAX_DEPTH"
              type="button"
              :disabled="rows.length >= MAX_STEPS"
              :aria-label="'Add subtask to task ' + (i + 1)"
              @click="insert(i, true)"
            >
              + Subtask
            </button>
            <span v-if="row.priority < 4">P{{ row.priority }}</span>
            <span v-if="row.dayOffset !== ''">{{
              row.dayOffset === 0 ? 'Start day' : '+' + row.dayOffset + 'd'
            }}</span>
          </div>
        </div>
        <button
          type="button"
          class="btn btn-text"
          :disabled="rows.length >= MAX_STEPS"
          @click="insert()"
        >
          <span class="material-symbols-outlined" aria-hidden="true">add</span>Add task
        </button>
      </fieldset>
    </form>
    <div v-else-if="mode === 'delete'" class="body">
      <p>
        Delete “{{ current.name }}”? Tasks already created from this template will stay in their
        projects.
      </p>
    </div>
    <form v-else class="body" id="template-apply" @submit.prevent="apply">
      <fieldset :disabled="busy">
        <div class="fields">
          <label
            >Destination
            <select v-model="destination">
              <option :value="null">Inbox</option>
              <option v-for="{ item, depth } in options" :key="item.id" :value="item.id">
                {{ '  '.repeat(depth) + item.name }}
              </option>
            </select>
          </label>
          <label v-if="dated"
            >Start date<input
              v-model="start"
              type="date"
              min="0001-01-01"
              max="9999-12-30"
              required
          /></label>
        </div>
        <div class="section">
          <h3>Preview</h3>
          <span>{{ countText(current.steps.length) }}</span>
        </div>
        <ol>
          <li v-for="(step, i) in current.steps" :key="i" :style="{ '--depth': step.depth }">
            <span
              class="circle"
              :style="{ 'border-color': PRIORITIES[step.priority - 1].color }"
            ></span>
            <div>
              <strong>{{ step.content }}</strong>
              <p v-if="step.description">{{ step.description }}</p>
              <small v-if="step.labels.length || step.priority < 4 || step.durationMinutes">{{
                [
                  step.priority < 4 ? 'P' + step.priority : '',
                  ...step.labels.map((label) => '@' + label),
                  step.durationMinutes ? step.durationMinutes + ' min' : '',
                ]
                  .filter(Boolean)
                  .join(' · ')
              }}</small>
            </div>
            <time v-if="due(step)" :datetime="due(step)">{{ due(step) }}</time>
          </li>
        </ol>
      </fieldset>
    </form>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <footer>
      <template v-if="mode === 'library'">
        <button v-if="error" class="btn btn-secondary" :disabled="busy" @click="browse">
          Reload
        </button>
        <button class="btn btn-primary" :disabled="busy" @click="edit()">New template</button>
      </template>
      <template v-else-if="mode === 'edit'">
        <button class="btn btn-secondary" :disabled="busy" @click="cancelEdit">Cancel</button>
        <button
          class="btn btn-primary"
          type="submit"
          form="template-form"
          :disabled="busy || !rows.length || !name.trim() || rows.some((r) => !r.content.trim())"
        >
          Save template
        </button>
      </template>
      <template v-else-if="mode === 'delete'">
        <button class="btn btn-secondary" :disabled="busy" @click="preview(current)">Cancel</button>
        <button class="btn btn-danger" :disabled="busy" @click="destroy">Delete template</button>
      </template>
      <template v-else>
        <button
          class="btn btn-text btn-danger"
          :disabled="busy"
          @click="
            mode = 'delete';
            error = ''
          "
        >
          Delete
        </button>
        <button class="btn btn-secondary" :disabled="busy" @click="edit()">Edit</button>
        <button class="btn btn-primary" type="submit" form="template-apply" :disabled="busy">
          Create {{ countText(current.steps.length) }}
        </button>
      </template>
    </footer>
  </dialog>
</template>

<style scoped>
.templates {
  width: min(590px, calc(100vw - 24px));
  max-height: calc(100dvh - 40px);
  margin: auto;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--border-color);
  border-radius: 14px;
  color: var(--text-primary);
  background: var(--bg-dialog);
  box-shadow: 0 16px 52px rgb(0 0 0 / 18%);
  font-size: 14px;
}
.templates[open] {
  display: flex;
  flex-direction: column;
}
.templates::backdrop {
  background: var(--backdrop);
}
header,
footer,
.section,
.line,
.entry,
.step-links,
.move,
li {
  display: flex;
  align-items: center;
  gap: 8px;
}
header,
footer {
  padding: 14px 20px;
  flex-shrink: 0;
}
header {
  border-bottom: 1px solid var(--border-color);
}
h2 {
  flex: 1;
  font-size: 19px;
  line-height: 1.35;
  overflow-wrap: anywhere;
}
h3 {
  font-size: 15px;
}
.body {
  padding: 20px;
  overflow: auto;
  overflow-wrap: anywhere;
  min-height: 0;
}
fieldset {
  padding: 0;
  border: 0;
  min-width: 0;
}
button {
  font: inherit;
  cursor: pointer;
}
button:disabled,
fieldset:disabled button {
  opacity: 0.5;
  cursor: default;
}
button:focus-visible,
input:focus-visible,
textarea:focus-visible,
select:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.icon,
.entry,
.move button,
.step-links button {
  background: none;
  color: var(--text-secondary);
  border: 0;
  border-radius: 6px;
}
.icon {
  width: 32px;
  height: 32px;
  flex: none;
  display: grid;
  place-items: center;
}
.icon:hover,
.icon[aria-expanded='true'],
.entry:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.material-symbols-outlined {
  font-size: 20px;
}
.empty {
  max-width: 340px;
  margin: 12px auto;
  text-align: center;
}
.empty .material-symbols-outlined,
.entry .material-symbols-outlined:first-child {
  color: var(--text-blue);
  background: var(--accent-soft);
  padding: 7px;
  border-radius: var(--radius-control);
}
.empty .material-symbols-outlined {
  font-size: 28px;
  margin-bottom: 12px;
}
.empty p,
.hint,
.error {
  margin-top: 8px;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.55;
}
.entry {
  width: 100%;
  text-align: left;
  padding: 10px;
  gap: 12px;
  font-size: 13px;
}
.entry strong {
  flex: 1;
  color: var(--text-primary);
  font-size: 14px;
}
.section {
  margin: 20px 0 10px;
  justify-content: space-between;
}
.section span,
small,
time,
.step-links {
  color: var(--text-secondary);
  font-size: 12px;
}
label {
  display: grid;
  gap: 6px;
  font-size: 13px;
  font-weight: 500;
  min-width: 0;
}
input,
select,
textarea {
  font: inherit;
  font-size: 14px;
  font-weight: 400;
  background: var(--bg-input);
  color: var(--text-primary);
  border: 1px solid var(--border-color);
  border-radius: 7px;
  padding: 9px 10px;
  min-width: 0;
  width: 100%;
  box-sizing: border-box;
}
textarea {
  resize: vertical;
}
.fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(126px, 100%), 1fr));
  gap: 10px;
}
.step,
li {
  margin-left: calc(var(--depth) * 22px);
}
.line {
  gap: 3px;
}
.step:not(:first-child) {
  margin-top: 8px;
}
.branch {
  flex: 0 0 13px;
  height: 14px;
  margin: 0 4px 8px 0;
  border: solid var(--border-color);
  border-width: 0 0 1px 1px;
  border-bottom-left-radius: 5px;
}
.step-links {
  margin: 2px 0 0 6px;
}
.step-links button,
.move button {
  color: var(--text-blue);
  font-size: 13px;
  padding: 4px;
}
.step-links button:hover,
.move button:hover {
  text-decoration: underline;
}
.details {
  margin: 9px 0;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  padding: 12px;
  display: grid;
  gap: 10px;
}
li {
  border-top: 1px solid var(--border-color);
  padding: 11px 0;
  align-items: flex-start;
}
li div {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 3px;
}
li strong {
  font-weight: 500;
}
li p {
  color: var(--text-secondary);
  font-size: 13px;
  white-space: pre-wrap;
}
.circle {
  width: 15px;
  height: 15px;
  border: 1.5px solid var(--text-secondary);
  border-radius: 50%;
  margin-top: 2px;
  flex: none;
}
time {
  margin-top: 3px;
}
.error {
  color: var(--danger);
  padding: 0 20px 12px;
}
footer {
  justify-content: flex-end;
  border-top: 1px solid var(--border-color);
  flex-wrap: wrap;
}
footer .btn {
  font-size: 13px;
  font-weight: 500;
}
footer .btn-danger {
  margin-right: auto;
}
footer .btn-danger:not(.btn-text) {
  background: var(--danger-fill);
  color: white;
  margin: 0;
}
@media (max-width: 540px) {
  header,
  footer,
  .body {
    padding: 13px;
  }
  .step,
  li {
    margin-left: calc(var(--depth) * 11px);
  }
  .line .icon {
    width: 29px;
  }
  .entry {
    gap: 6px;
    padding: 8px 0;
  }
  footer .btn {
    padding: 8px 10px;
  }
}
</style>
