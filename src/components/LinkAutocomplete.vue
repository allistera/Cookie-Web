<script setup>
// The `[[` link popup. Focus stays in the document, so the editor forwards
// its keydowns here through handleKey(); rows keep the caret where it is by
// cancelling mousedown.
import { computed, nextTick, ref, watch } from 'vue'

const props = defineProps({
  items: { type: Array, default: () => [] },
  loading: { type: Boolean, default: false },
  // Viewport coordinates of the caret: { left, top, bottom }.
  anchorRect: { type: Object, default: null },
})
const emit = defineEmits(['pick', 'close'])

const GROUPS = [
  { type: 'document', heading: 'Documents', icon: 'description' },
  { type: 'email', heading: 'Emails', icon: 'mail' },
  { type: 'task', heading: 'Tasks', icon: 'task_alt' },
  { type: 'event', heading: 'Events', icon: 'calendar_month' },
  { type: 'file', heading: 'Files', icon: 'attach_file' },
]

const root = ref(null)
const active = ref(0)
watch(
  () => props.items,
  () => {
    active.value = 0
  },
)
// Keep the highlighted row in view as the arrows move through a long list.
watch(active, async () => {
  await nextTick()
  root.value?.querySelector('.link-autocomplete-row.active')?.scrollIntoView?.({ block: 'nearest' })
})

// Items arrive grouped; each row keeps its index in `items` for the keys.
const groups = computed(() =>
  GROUPS.map((group) => ({
    ...group,
    rows: props.items
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => item.type === group.type),
  })).filter((group) => group.rows.length),
)

const style = computed(() =>
  props.anchorRect
    ? { left: `${Math.max(8, props.anchorRect.left)}px`, top: `${props.anchorRect.bottom + 4}px` }
    : undefined,
)

// Returns true when the key belonged to the popup.
function handleKey(event) {
  if (event.isComposing) return false
  const count = props.items.length
  switch (event.key) {
    case 'ArrowDown':
    case 'ArrowUp':
      // With nothing listed the caret keeps its arrows.
      if (!count) return false
      active.value = (active.value + (event.key === 'ArrowDown' ? 1 : count - 1)) % count
      return true
    case 'Enter':
    case 'Tab':
      if (!count) return false
      emit('pick', props.items[active.value])
      return true
    case 'Escape':
      emit('close')
      return true
    default:
      return false
  }
}

defineExpose({ handleKey })
</script>

<template>
  <div
    ref="root"
    class="link-autocomplete"
    role="listbox"
    aria-label="Link to"
    :style="style"
    @mousedown.prevent
  >
    <p v-if="loading && !items.length" class="link-autocomplete-status">Searching…</p>
    <p v-else-if="!items.length" class="link-autocomplete-status">No matches</p>
    <section v-for="group in groups" :key="group.type" class="link-autocomplete-group">
      <h3 class="link-autocomplete-heading">{{ group.heading }}</h3>
      <button
        v-for="{ item, index } in group.rows"
        :key="`${item.type}:${item.id}`"
        type="button"
        role="option"
        class="link-autocomplete-row"
        :class="{ active: index === active }"
        :aria-selected="index === active"
        @mouseenter="active = index"
        @click="emit('pick', item)"
      >
        <span class="material-symbols-outlined link-autocomplete-icon" aria-hidden="true">
          {{ group.icon }}
        </span>
        <span class="link-autocomplete-title">{{ item.title }}</span>
        <span v-if="item.hint" class="link-autocomplete-hint">{{ item.hint }}</span>
      </button>
    </section>
  </div>
</template>

<style scoped>
.link-autocomplete {
  position: fixed;
  z-index: var(--z-popover);
  width: min(360px, calc(100vw - 16px));
  max-height: 320px;
  overflow-y: auto;
  padding: 4px;
  background: var(--bg-dialog);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  box-shadow: var(--shadow-lg);
  color: var(--text-primary);
  font-size: 14px;
}

.link-autocomplete-status {
  margin: 0;
  padding: 8px 10px;
  color: var(--text-secondary);
}

.link-autocomplete-heading {
  margin: 6px 10px 2px;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-secondary);
}

.link-autocomplete-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 10px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.link-autocomplete-row.active {
  background: var(--bg-hover);
}

.link-autocomplete-icon {
  flex: none;
  font-size: 18px;
  color: var(--text-secondary);
}

.link-autocomplete-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.link-autocomplete-hint {
  flex: none;
  max-width: 45%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--text-secondary);
}
</style>
