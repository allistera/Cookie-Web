<script setup>
import { computed, ref } from 'vue'
import { lazyComponent } from '../router/chunkReload'
import { orderedItems, readSidebarOrder } from '../lib/sidebarOrder'

const props = defineProps({
  app: { type: String, required: true },
  sections: { type: Array, required: true },
})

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
    // The order still works for the current sidebar when storage is blocked.
  }
}
</script>

<template>
  <!-- Keep the actual DOM and keyboard order together. Sections own their
       normal visibility rules, including folders that are currently empty. -->
  <template v-for="section in orderedSections" :key="section.id">
    <slot :name="section.id" :items="orderedItems(section.items ?? [], saved[section.id])">
      <slot :section="section" />
    </slot>
  </template>

  <button
    type="button"
    class="customise-sidebar"
    aria-haspopup="dialog"
    aria-label="Customise sidebar"
    title="Customise sidebar"
    @click.stop="editing = true"
  >
    <span class="material-symbols-outlined" aria-hidden="true">sort</span>
  </button>

  <SidebarOrderDialog
    v-if="editing"
    :saved="saved"
    :sections="props.sections"
    @save="save"
    @close="editing = false"
  />
</template>

<style scoped>
.customise-sidebar {
  display: flex;
  align-items: center;
  align-self: flex-start;
  margin-top: auto;
  padding: 8px;
  background: transparent;
  border: none;
  border-radius: 6px;
  color: var(--text-secondary);
  cursor: pointer;
}
.customise-sidebar .material-symbols-outlined {
  font-size: 18px;
}
.customise-sidebar:hover {
  background: var(--bg-hover);
}
</style>
