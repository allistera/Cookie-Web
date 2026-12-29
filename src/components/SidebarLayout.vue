<script setup>
import { computed, ref, useId, watch } from 'vue'
import { useSidebarWidth } from '../composables/useSidebarWidth'
import { lazyComponent } from '../router/chunkReload'
import { orderedItems, readSidebarOrder } from '../lib/sidebarOrder'

const props = defineProps({
  app: { type: String, required: true },
  sections: { type: Array, required: true },
  reveal: Boolean,
})

const SidebarResizer = lazyComponent(() => import('./SidebarResizer.vue'))
const labels = {
  email: 'Folders and labels',
  documents: 'Folders and tags',
  tasks: 'Projects and filters',
  calendar: 'Calendars',
  automations: 'Automation options',
}
const id = useId()
const expanded = ref(false)
const trigger = ref(null)
const { width } = useSidebarWidth()
// Document folders have three actions. Leave room for the title alongside them.
const defaultWidth = props.app === 'documents' ? 304 : 256

// A request from Search can open an inline project or folder editor.
watch(
  () => props.reveal,
  (reveal) => {
    if (reveal) expanded.value = true
  },
  { immediate: true },
)

function collapse() {
  expanded.value = false
  trigger.value?.focus()
}

function dismissTools(event) {
  if (event.defaultPrevented || event.target.closest('input, [role=menu]')) return
  collapse()
}

function followLink(event) {
  if (event.target.closest('a[href]') && window.innerWidth <= 760) collapse()
}

// Keep existing section and item order preferences.
const storageKey = `cookie-sidebar-order-${props.app}`
const saved = ref(readSidebarOrder(storageKey, props.sections))
const editing = ref(false)
const orderedSections = computed(() => orderedItems(props.sections, saved.value.sections))
const SidebarOrderDialog = lazyComponent(() => import('./SidebarOrderDialog.vue'))

function save(order) {
  saved.value = order
  try {
    if (Object.keys(saved.value).length) {
      localStorage.setItem(storageKey, JSON.stringify(saved.value))
    } else {
      localStorage.removeItem(storageKey)
    }
  } catch {
    // The order still works for the current view when storage is blocked.
  }
}
</script>

<template>
  <button
    ref="trigger"
    type="button"
    class="tools-toggle"
    :aria-expanded="expanded"
    :aria-controls="id"
    @click="expanded = !expanded"
    @keydown.esc.stop="collapse"
  >
    {{ labels[app] }}
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      aria-hidden="true"
    >
      <path d="m3 6 5 5 5-5" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  </button>

  <div
    v-show="expanded"
    :id="id"
    class="tools-grid"
    :style="{ '--tool-width': (width ?? defaultWidth) + 'px' }"
    @click="followLink"
    @keydown.esc.stop="dismissTools"
  >
    <div v-for="section in orderedSections" :key="section.id" class="tools-group">
      <slot :name="section.id" :items="orderedItems(section.items ?? [], saved[section.id])">
        <slot :section="section" />
      </slot>
    </div>
    <SidebarResizer v-if="expanded" :default-width="defaultWidth" />
    <button
      type="button"
      class="customise-tools"
      aria-haspopup="dialog"
      @click.stop="editing = true"
    >
      Customise order
    </button>
  </div>

  <SidebarOrderDialog
    v-if="editing"
    :saved="saved"
    :sections="props.sections"
    @save="save"
    @close="editing = false"
  />
</template>

<style scoped>
.tools-toggle[aria-expanded='true'] {
  background: var(--sage);
}
.tools-toggle[aria-expanded='true'] svg {
  transform: rotate(180deg);
}
.tools-grid {
  position: relative;
  flex: 0 0 100%;
  display: grid;
  grid-template-columns: repeat(auto-fill, var(--tool-width));
  gap: var(--space-2) 48px;
  align-items: start;
  --tools-max-height: 38dvh;
  max-height: var(--tools-max-height);
  overflow-y: auto;
  padding-block: var(--space-1);
  border-bottom: 1px solid var(--border-color);
}
.tools-group {
  min-width: 0;
}
.tools-group:not(:has(> *)) {
  display: none;
}
.customise-tools {
  justify-self: start;
  color: var(--heading-accent);
}
@media (max-width: 760px) {
  .tools-grid {
    grid-template-columns: 1fr;
  }
}
</style>
