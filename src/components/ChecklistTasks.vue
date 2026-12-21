<script setup>
import { defineAsyncComponent, onBeforeUnmount, onMounted, shallowReactive, shallowRef } from 'vue'
import { cookieLinkHref, parseCookieLink } from '../features/documents/documentLinks'
import { useDocumentTasks } from '../features/documents/useDocumentTasks'
import { useToastStore } from '../stores/toasts'

const AddTaskDialog = defineAsyncComponent(() => import('./AddTaskDialog.vue'))
const props = defineProps({
  holder: { type: HTMLElement, required: true },
  documentId: { type: String, required: true },
})
const emit = defineEmits(['checkpoint', 'changed'])
const draft = shallowRef(null)
const controls = shallowRef([])
const linked = shallowReactive(new Map())
const tasks = useDocumentTasks(refresh, {
  // A write to an unrelated task cannot change these checkboxes.
  ignore: ([, options]) => !linked.has(options?.body?.id),
})
const toasts = useToastStore()
const chip = 'Open task'
let nextKey = 0

// Only the generated link and a matching source document give a checkbox
// control of a task. Mentioning a task in a checklist stays an ordinary link.
function taskId(content) {
  for (const anchor of content.querySelectorAll('a[href]')) {
    if (anchor.textContent !== chip) continue
    const target = parseCookieLink(anchor.getAttribute('href'))
    if (target?.type === 'task') return target.id
  }
  return null
}

async function read(id) {
  const request = {}
  linked.set(id, { ...linked.get(id), request })
  try {
    const { item } = await tasks.request('GET', {
      params: '?view=detail&id=' + encodeURIComponent(id),
    })
    if (linked.get(id)?.request !== request) return
    linked.set(id, { task: item.sourceDocument?.id === props.documentId ? item : null })
  } catch (error) {
    if (linked.get(id)?.request !== request) return
    // A deleted target leaves an ordinary checkbox. On a network error,
    // offer a retry where the live control was instead of ticking locally.
    linked.set(id, error.status === 404 ? { task: null } : { failed: true })
  }
}

function refresh() {
  for (const id of linked.keys()) read(id)
}

// Editor.js serialises only the content div and its own checkbox. Keep the
// buttons outside both, including for nested items and after undo/redo.
function scan() {
  const previous = new Map(controls.value.map((row) => [row.content, row]))
  const next = []
  const active = new Set()
  for (const content of props.holder.querySelectorAll(
    '.cdx-list__checkbox + .cdx-list__item-content',
  )) {
    if (content.classList.contains('is-schedule-line')) continue
    const text = content.textContent.trim()
    if (!text) continue
    let row = previous.get(content)
    if (!row) {
      const host = document.createElement('span')
      host.className = 'checklist-control'
      host.dataset.mutationFree = 'true'
      row = { key: ++nextKey, content, host }
    }
    previous.delete(content)
    if (row.host.parentElement !== content.parentElement) content.parentElement.append(row.host)
    const id = taskId(content)
    if (id) {
      active.add(id)
      if (!linked.has(id)) read(id)
    }
    next.push({ ...row, id, text: id ? text.replace(chip, '').trim() : text })
  }
  for (const row of previous.values()) row.host.remove()
  for (const id of linked.keys()) if (!active.has(id)) linked.delete(id)
  controls.value = next
}

function convert(row) {
  draft.value = { text: row.text.slice(0, 500), documentId: props.documentId, content: row.content }
}

function link(task) {
  const content = draft.value?.content
  if (!content || !props.holder.contains(content) || taskId(content)) {
    toasts.notify('Task created, but the checklist item has changed.', 'info')
    return
  }
  emit('checkpoint')
  const anchor = document.createElement('a')
  anchor.setAttribute('href', cookieLinkHref({ type: 'task', id: task.id }))
  anchor.textContent = chip
  content.append(' ', anchor)
  linked.set(task.id, { task })
  emit('changed')
}

async function toggle(id) {
  const task = linked.get(id)?.task
  if (!task) return
  const updated = await tasks.setCompleted(id, !task.completedAt, { row: task })
  if (updated && linked.has(id)) linked.set(id, { task: updated })
}

defineExpose({ scan })
onMounted(scan)
onBeforeUnmount(() => {
  linked.clear()
  for (const row of controls.value) row.host.remove()
})
</script>

<template>
  <Teleport v-for="row in controls" :key="row.key" :to="row.host">
    <button
      v-if="!row.id"
      type="button"
      :aria-label="'Turn into task: ' + row.text"
      title="Turn into task"
      @click.stop="convert(row)"
      @keydown.stop
    >
      <span class="material-symbols-outlined" aria-hidden="true">add_task</span>
    </button>
    <button
      v-else-if="linked.get(row.id)?.failed"
      type="button"
      class="linked-task-check"
      title="Retry loading task"
      aria-label="Retry loading task"
      @click.stop="read(row.id)"
      @keydown.stop
    >
      <span class="material-symbols-outlined" aria-hidden="true">refresh</span>
    </button>
    <button
      v-else-if="linked.get(row.id)?.task || linked.get(row.id)?.request"
      class="linked-task-check"
      type="button"
      role="checkbox"
      :aria-label="row.text"
      :aria-checked="Boolean(linked.get(row.id)?.task?.completedAt)"
      :disabled="!linked.get(row.id)?.task || tasks.completingIds.includes(row.id)"
      @click.stop="toggle(row.id)"
      @keydown.stop
    >
      <span class="material-symbols-outlined" aria-hidden="true">{{
        linked.get(row.id)?.task?.completedAt ? 'check_circle' : 'circle'
      }}</span>
    </button>
  </Teleport>
  <Teleport to="body">
    <AddTaskDialog v-if="draft" :checklist="draft" @created="link" @close="draft = null" />
  </Teleport>
</template>

<style scoped>
:global(.cdx-list__item:has(> .checklist-control)) {
  grid-template-columns: auto minmax(0, 1fr) auto;
  grid-template-areas: 'checkbox content action' '. child child';
}
:global(.checklist-control) {
  grid-area: action;
  line-height: 1;
}
:global(.checklist-control:has(.linked-task-check)) {
  grid-area: checkbox;
}
:global(.cdx-list__item:has(> .checklist-control .linked-task-check) > .cdx-list__checkbox) {
  display: none;
}
:global(.cdx-list__item:has(> .checklist-control [aria-checked='true']) > .cdx-list__item-content) {
  color: var(--text-secondary);
  text-decoration: line-through;
}
/* An actual checkbox already conveys the state. Keep the link readable
   even when the checklist text has a line through it. */
:global(
  .cdx-list__item:has(> .checklist-control .linked-task-check)
    > .cdx-list__item-content
    a[href^='/tasks?task=']
) {
  display: inline-block;
  color: var(--text-blue);
  font-size: 0.88em;
}
:global(
  .cdx-list__item:has(> .checklist-control .linked-task-check)
    > .cdx-list__item-content
    a[href^='/tasks?task=']::before
) {
  content: none;
}
button {
  background: transparent;
  border: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 5px;
  min-height: 24px;
  color: var(--text-secondary);
  padding: 0 6px;
  cursor: pointer;
}
.linked-task-check {
  min-width: 24px;
  margin: 0 -2px;
  padding: 0;
  color: var(--text-blue);
}
button:hover {
  background: var(--bg-hover);
  color: var(--text-blue);
}
button:disabled {
  opacity: 0.5;
  cursor: wait;
}
.material-symbols-outlined {
  font-size: 19px;
}
</style>
