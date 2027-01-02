<script setup>
import { computed, nextTick, toRef, watch } from 'vue'
import { useInlineEdit } from '../composables/useInlineEdit'
import {
  applyMarkdownFormat,
  MARKDOWN_FORMATS,
  renderTaskMarkdown,
} from '../features/tasks/taskMarkdown'
import { useTaskItemsStore } from '../stores/taskItems'

const props = defineProps({
  taskId: { type: String, required: true },
  item: { type: Object, required: true },
})
const emit = defineEmits(['complete'])
const items = useTaskItemsStore()
const item = toRef(props, 'item')

const titleEdit = useInlineEdit({
  read: () => item.value?.content ?? '',
  // An empty title is not a rename: leaving edit mode keeps the existing
  // content, which is what Enter on a cleared field should do.
  write: (content) => (content ? items.renameItem(props.taskId, content) : undefined),
})

const descriptionEdit = useInlineEdit({
  read: () => item.value?.description ?? '',
  // An emptied description is a real change: null clears the column.
  write: (description) => items.describeItem(props.taskId, description || null),
  selectAll: false,
})

// Descriptions are multi-line, so Enter makes a newline and only blur (or
// Escape, discarding) leaves the edit. The rows track the draft as a fallback
// for browsers without field-sizing, which otherwise does the growing.
const descriptionRows = computed(() =>
  Math.min(12, Math.max(3, descriptionEdit.draft.value.split('\n').length)),
)

// Read-only, the description is its markdown rendered; the editor is the
// same text with a toolbar that writes the same marks around the selection.
const descriptionHtml = computed(() => renderTaskMarkdown(item.value?.description))

const TOOLBAR = [
  { format: 'heading', text: 'H1' },
  { format: 'bold', icon: 'format_bold' },
  { format: 'italic', icon: 'format_italic' },
  { format: 'strike', icon: 'strikethrough_s' },
  { format: 'link', icon: 'link', group: true },
  { format: 'code', icon: 'code' },
  { format: 'bullet', icon: 'format_list_bulleted' },
  { format: 'numbered', icon: 'format_list_numbered' },
  { format: 'quote', icon: 'format_quote' },
]

// The toolbar's buttons take no focus (mousedown is prevented), so the
// textarea keeps it and its selection is the one the format applies to.
async function applyFormat(format) {
  const field = descriptionEdit.inputRef.value
  if (!field) return
  const next = applyMarkdownFormat(field.value, field.selectionStart, field.selectionEnd, format)
  descriptionEdit.draft.value = next.value
  await nextTick()
  field.focus()
  field.setSelectionRange(next.selectionStart, next.selectionEnd)
}

function startDescriptionEdit(event) {
  if (event?.target instanceof Element && event.target.closest('a')) return
  if (event?.type === 'keydown' && event.key === 'Enter') event.preventDefault()
  descriptionEdit.start()
}

watch(
  () => props.taskId,
  () => {
    titleEdit.editing.value = false
    descriptionEdit.editing.value = false
  },
)
</script>

<template>
  <div class="task-panel-heading">
    <button
      class="task-panel-check"
      type="button"
      :disabled="items.completingIds.includes(taskId)"
      :aria-label="`${item?.completedAt ? 'Reopen' : 'Complete'} ${item?.content ?? 'task'}`"
      :aria-pressed="Boolean(item?.completedAt)"
      @click="emit('complete')"
    >
      <span v-if="item.completedAt" class="material-symbols-outlined" aria-hidden="true"
        >check</span
      >
    </button>
    <input
      v-if="titleEdit.editing.value"
      :ref="(el) => (titleEdit.inputRef.value = el)"
      v-model="titleEdit.draft.value"
      class="task-panel-title-input"
      aria-label="Task title"
      @keydown.enter.prevent="titleEdit.submit"
      @keydown.escape.stop="titleEdit.editing.value = false"
      @blur="titleEdit.submit"
    />
    <h2 v-else class="task-panel-title" @click="titleEdit.start">
      <button type="button" class="inline-edit-trigger" title="Rename task">
        {{ item?.content }}
      </button>
    </h2>
  </div>

  <div v-if="descriptionEdit.editing.value" class="task-panel-editor">
    <div class="task-panel-toolbar" role="toolbar" aria-label="Formatting">
      <button
        v-for="tool in TOOLBAR"
        :key="tool.format"
        type="button"
        class="task-panel-tool"
        :class="{ grouped: tool.group }"
        :title="MARKDOWN_FORMATS[tool.format].label"
        :aria-label="MARKDOWN_FORMATS[tool.format].label"
        tabindex="-1"
        @mousedown.prevent
        @click="applyFormat(tool.format)"
      >
        <span v-if="tool.icon" class="material-symbols-outlined" aria-hidden="true">{{
          tool.icon
        }}</span>
        <span v-else class="task-panel-tool-text" aria-hidden="true">{{ tool.text }}</span>
      </button>
      <button
        type="button"
        class="task-panel-editor-done"
        @mousedown.prevent
        @click="descriptionEdit.submit"
      >
        Done
      </button>
    </div>
    <textarea
      :ref="(el) => (descriptionEdit.inputRef.value = el)"
      v-model="descriptionEdit.draft.value"
      class="task-panel-description-input"
      placeholder="Add a description"
      aria-label="Task description"
      :rows="descriptionRows"
      @keydown.escape.stop="descriptionEdit.editing.value = false"
      @blur="descriptionEdit.submit"
    ></textarea>
  </div>
  <div v-else class="task-panel-description-row">
    <div
      v-if="descriptionHtml"
      class="task-panel-description task-panel-description-rendered"
      role="button"
      tabindex="0"
      title="Edit description"
      @click="startDescriptionEdit"
      @keydown.enter="startDescriptionEdit"
      @keydown.space.prevent="startDescriptionEdit"
      v-html="descriptionHtml"
    ></div>
    <p
      v-else
      class="task-panel-description task-panel-description-empty"
      role="button"
      tabindex="0"
      title="Edit description"
      @click="descriptionEdit.start"
      @keydown.enter.prevent="descriptionEdit.start"
      @keydown.space.prevent="descriptionEdit.start"
    >
      Add a description
    </p>
    <button
      type="button"
      class="task-panel-format"
      title="Format description"
      @click="descriptionEdit.start"
    >
      <span class="task-panel-format-glyph" aria-hidden="true">Aa</span>
      Format
    </button>
  </div>

  <p v-if="item.sourceCommitment" class="task-panel-source">
    <span class="material-symbols-outlined" aria-hidden="true">flag</span>
    From commitment
    <router-link
      :to="{
        path: '/inbox',
        query: { linked: '1', open: item.sourceCommitment.messageId },
      }"
      >{{ item.sourceCommitment.subject || '(no subject)' }}</router-link
    >
  </p>
  <p v-if="item.sourceDocument" class="task-panel-source">
    <span class="material-symbols-outlined" aria-hidden="true">description</span>
    From notes:
    <router-link :to="`/documents/${item.sourceDocument.id}`">{{
      item.sourceDocument.title || 'Untitled'
    }}</router-link>
  </p>
</template>

<style scoped>
.task-panel-heading {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.task-panel-check {
  width: 22px;
  height: 22px;
  margin-top: 8px;
  flex: 0 0 auto;
  border: 2px solid var(--text-secondary);
  border-radius: 50%;
  background: none;
  cursor: pointer;
}

.task-panel-check[aria-pressed='true'] {
  background: var(--accent-color);
  color: white;
  border-color: var(--accent-color);
}
.task-panel-check .material-symbols-outlined {
  font-size: 16px;
  display: block;
}

.task-panel-check:hover {
  background: var(--bg-hover);
}

.task-panel-title {
  margin: 0;
  font-size: 28px;
  font-weight: 700;
  line-height: 1.35;
  cursor: text;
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
.task-panel-description:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* Editing happens in place: the field carries the same metrics as the text it
   replaces and no box of its own, so entering and leaving edit mode moves
   nothing — the caret is the only sign the field is live. */
.task-panel-title-input {
  display: block;
  width: 100%;
  font: inherit;
  font-size: 28px;
  font-weight: 700;
  line-height: 1.35;
  color: inherit;
  background: transparent;
  border: none;
  outline: none;
  padding: 0;
}

/* ---- description ----------------------------------------------------- */

.task-panel-description-row {
  display: flex;
  align-items: flex-start;
  gap: 16px;
  margin: 16px 0 0 34px;
}

.task-panel-description {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: 15px;
  line-height: 1.55;
  cursor: text;
}

.task-panel-description-empty {
  color: var(--text-secondary);
}

.task-panel-description-rendered :deep(h1),
.task-panel-description-rendered :deep(h2),
.task-panel-description-rendered :deep(h3) {
  margin: 0 0 12px;
  font-weight: 700;
  line-height: 1.3;
}

.task-panel-description-rendered :deep(h1) {
  font-size: 22px;
}

.task-panel-description-rendered :deep(h2) {
  font-size: 18px;
}

.task-panel-description-rendered :deep(h3) {
  font-size: 16px;
}

.task-panel-description-rendered :deep(p),
.task-panel-description-rendered :deep(ul),
.task-panel-description-rendered :deep(ol),
.task-panel-description-rendered :deep(blockquote) {
  margin: 0 0 12px;
}

.task-panel-description-rendered :deep(ul),
.task-panel-description-rendered :deep(ol) {
  padding-left: 24px;
}

.task-panel-description-rendered :deep(blockquote) {
  padding-left: 12px;
  border-left: 3px solid var(--border-color);
  color: var(--text-secondary);
}

.task-panel-description-rendered :deep(pre) {
  margin: 0 0 12px;
  padding: 14px 16px;
  overflow-x: auto;
  border-radius: var(--radius-control);
  background: var(--bg-input);
  font-family: var(--font-mono);
  font-size: 14px;
}

.task-panel-description-rendered :deep(code) {
  font-family: var(--font-mono);
  font-size: 0.92em;
}

.task-panel-description-rendered :deep(p code) {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bg-input);
}

.task-panel-description-rendered :deep(a) {
  color: var(--text-blue);
}

.task-panel-description-rendered :deep(> :last-child) {
  margin-bottom: 0;
}

.task-panel-format {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  padding: 6px 12px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  background: var(--bg-dialog);
  font: inherit;
  font-size: 14px;
  color: var(--text-primary);
  cursor: pointer;
}

.task-panel-format:hover {
  background: var(--bg-hover);
}

.task-panel-format-glyph {
  font-weight: 700;
}

.task-panel-editor {
  margin: 16px 0 0 34px;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  background: var(--bg-dialog);
  box-shadow: var(--shadow-sm);
}

.task-panel-toolbar {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--border-color);
}

.task-panel-tool {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--text-primary);
  cursor: pointer;
}

.task-panel-tool.grouped {
  margin-left: 10px;
}

.task-panel-tool.grouped::before {
  content: '';
  position: relative;
  left: -7px;
  width: 1px;
  height: 18px;
  background: var(--border-color);
}

.task-panel-tool:hover {
  background: var(--bg-hover);
}

.task-panel-tool .material-symbols-outlined {
  font-size: 20px;
}

.task-panel-tool-text {
  font-size: 13px;
  font-weight: 700;
}

.task-panel-editor-done {
  margin-left: auto;
  padding: 6px 14px;
  border: none;
  border-radius: var(--radius-control);
  background: var(--bg-input);
  font: inherit;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  cursor: pointer;
}

.task-panel-editor-done:hover {
  background: var(--bg-hover);
}

.task-panel-description-input {
  display: block;
  width: 100%;
  box-sizing: border-box;
  padding: 14px 16px;
  font: inherit;
  font-size: 15px;
  line-height: 1.55;
  color: inherit;
  background: transparent;
  border: none;
  outline: none;
  resize: none;
  field-sizing: content;
}

.task-panel-source {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 0 12px;
  font-size: 12px;
  color: var(--text-secondary);
}
.task-panel-source .material-symbols-outlined {
  font-size: 16px;
}
.task-panel-source a {
  min-width: 0;
  overflow: hidden;
  color: var(--accent-color);
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
