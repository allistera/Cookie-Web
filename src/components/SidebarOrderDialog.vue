<script setup>
import { computed, onMounted, ref } from 'vue'
import { orderedItems } from '../lib/sidebarOrder'

const props = defineProps({
  sections: { type: Array, required: true },
  saved: { type: Object, required: true },
})
const emit = defineEmits(['save', 'close'])
const dialog = ref(null)
const draft = ref({ ...props.saved })
const announcement = ref('')
const dragged = ref(null)
const target = ref(null)

const groups = computed(() =>
  [
    { id: 'sections', label: 'Sections', items: props.sections },
    ...props.sections.filter((section) => section.items),
  ].filter((group) => group.items.length > 1),
)

onMounted(() => dialog.value.showModal())

function reset() {
  draft.value = {}
  announcement.value = 'Default order restored'
}

function move(group, from, to) {
  if (from === to || to < 0 || to >= group.items.length) return
  const items = orderedItems(group.items, draft.value[group.id]).slice()
  const [item] = items.splice(from, 1)
  items.splice(to, 0, item)
  draft.value[group.id] = items.map((entry) => entry.id)
  announcement.value = `${item.label}, position ${to + 1} of ${items.length}`
}

function startDrag(event, group, index) {
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', group.id)
  dragged.value = { group: group.id, index }
}

function finishDrag() {
  dragged.value = null
  target.value = null
}

function drop(group, index) {
  if (dragged.value?.group === group.id) move(group, dragged.value.index, index)
  finishDrag()
}

function save() {
  emit('save', draft.value)
  dialog.value.close()
}
</script>

<template>
  <dialog
    ref="dialog"
    @close="emit('close')"
    class="sidebar-order"
    aria-label="Customise order"
    @keydown.stop
    @click.stop
  >
    <header>
      <h2>Customise order</h2>
      <p>Drag rows or use the arrows. Changes apply in this browser.</p>
    </header>
    <div class="order-groups">
      <section v-for="group in groups" :key="group.id">
        <h3>{{ group.label }}</h3>
        <p v-if="group.hint">{{ group.hint }}</p>
        <ol>
          <li
            v-for="(item, index) in orderedItems(group.items, draft[group.id])"
            :key="item.id"
            draggable="true"
            @dragstart="startDrag($event, group, index)"
            :class="{
              'drop-target':
                dragged?.group === group.id && target === item.id && dragged.index !== index,
            }"
            @dragover.prevent="target = item.id"
            @dragend="finishDrag"
            @drop.prevent="drop(group, index)"
          >
            <span>{{ item.label }}</span>
            <button
              type="button"
              class="btn btn-icon btn-text"
              :aria-label="`Move ${item.label} up`"
              :aria-disabled="index === 0"
              @click="move(group, index, index - 1)"
            >
              <span class="material-symbols-outlined" aria-hidden="true">keyboard_arrow_up</span>
            </button>
            <button
              type="button"
              class="btn btn-icon btn-text"
              :aria-label="`Move ${item.label} down`"
              :aria-disabled="index === group.items.length - 1"
              @click="move(group, index, index + 1)"
            >
              <span class="material-symbols-outlined" aria-hidden="true">keyboard_arrow_down</span>
            </button>
          </li>
        </ol>
      </section>
    </div>
    <span role="status" class="visually-hidden">{{ announcement }}</span>
    <footer>
      <button type="button" class="btn btn-text" @click="reset">Reset order</button>
      <button type="button" class="btn btn-secondary" @click="dialog.close()">Cancel</button>
      <button type="button" class="btn btn-primary" @click="save">Save</button>
    </footer>
  </dialog>
</template>

<style scoped>
button.btn {
  min-width: var(--target-size);
  min-height: var(--target-size);
}
li:hover {
  background: var(--bg-hover);
}
.sidebar-order {
  width: min(420px, calc(100vw - 24px));
  max-height: min(680px, calc(100dvh - 32px));
  color: var(--text-primary);
  background: var(--bg-card);
  padding: 0;
  margin: auto;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  font-size: 14px;
}
.sidebar-order[open] {
  display: flex;
  flex-direction: column;
}
.sidebar-order::backdrop {
  background: var(--backdrop);
}
header,
footer {
  padding: 16px 20px;
}
h2 {
  margin: 0;
  font-size: 18px;
}
h3 {
  margin: 0;
  font-size: 14px;
}
p {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--text-secondary);
}
.order-groups {
  overflow-y: auto;
  padding: 0 20px;
}
ol {
  margin: 6px 0 16px;
  padding: 0;
}
li,
footer {
  display: flex;
  align-items: center;
  gap: 4px;
}
li {
  padding: 2px 4px 2px 10px;
  border-radius: 6px;
  cursor: grab;
  user-select: none;
}
li.drop-target {
  background: var(--accent-soft);
  box-shadow: inset 0 0 0 1px var(--accent);
}
li:active {
  cursor: grabbing;
}
li > span,
footer button:first-child {
  margin-right: auto;
}
button[aria-disabled='true'] {
  opacity: 0.35;
  cursor: default;
}
footer {
  border-top: 1px solid var(--border-color);
  flex-wrap: wrap;
}
</style>
