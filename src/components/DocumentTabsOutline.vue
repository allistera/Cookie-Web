<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  buildTabTree,
  flattenTabTree,
  MAX_DOCUMENT_TABS,
  MAX_TAB_DEPTH,
  outlineHeadingsForTab,
  tabAncestorIds,
} from '../features/documents/documentTabs'

const props = defineProps({
  tabs: { type: Array, required: true },
  activeTabId: { type: String, required: true },
  headings: { type: Array, default: () => [] },
  activeHeadingId: { type: String, default: '' },
})

const emit = defineEmits([
  'select-tab',
  'add-tab',
  'add-subtab',
  'rename-tab',
  'delete-tab',
  'jump-heading',
  'close',
])

const collapsed = ref(new Set())
const menuTabId = ref(null)
const renamingTabId = ref(null)
const renameDraft = ref('')
const renameInput = ref(null)
const mapEl = ref(null)

const tree = computed(() => buildTabTree(props.tabs))
const visibleTabs = computed(() => flattenTabTree(tree.value, collapsed.value))
const activeOutline = computed(() => outlineHeadingsForTab(props.headings))
const canAddMoreTabs = computed(() => props.tabs.length < MAX_DOCUMENT_TABS)
const canDeleteTab = computed(() => props.tabs.length > 1)

// Always reveal ancestors of the currently active tab so a selected subtab is
// never hidden inside a collapsed parent.
watch(
  () => [props.activeTabId, props.tabs],
  () => {
    const ancestors = tabAncestorIds(props.tabs, props.activeTabId)
    if (ancestors.some((id) => collapsed.value.has(id))) {
      const next = new Set(collapsed.value)
      for (const id of ancestors) next.delete(id)
      collapsed.value = next
    }
  },
  { immediate: true },
)

function toggleExpand(tabId) {
  const next = new Set(collapsed.value)
  if (next.has(tabId)) next.delete(tabId)
  else next.add(tabId)
  collapsed.value = next
}

function toggleMenu(tabId) {
  menuTabId.value = menuTabId.value === tabId ? null : tabId
}

function closeMenu() {
  menuTabId.value = null
}

function onDocumentClick(event) {
  if (!menuTabId.value) return
  if (!mapEl.value?.contains(event.target)) menuTabId.value = null
}

onMounted(() => document.addEventListener('click', onDocumentClick))
onBeforeUnmount(() => document.removeEventListener('click', onDocumentClick))

async function beginRename(tab) {
  menuTabId.value = null
  renamingTabId.value = tab.id
  renameDraft.value = tab.title
  await nextTick()
  const input = Array.isArray(renameInput.value) ? renameInput.value[0] : renameInput.value
  input?.focus()
  input?.select()
}

function commitRename(tab) {
  if (renamingTabId.value !== tab.id) return
  const nextTitle = renameDraft.value.trim()
  renamingTabId.value = null
  if (nextTitle && nextTitle !== tab.title) {
    emit('rename-tab', { id: tab.id, title: nextTitle })
  }
}

function cancelRename() {
  renamingTabId.value = null
}

function requestAddSubtab(tab) {
  menuTabId.value = null
  if (collapsed.value.has(tab.id)) {
    const next = new Set(collapsed.value)
    next.delete(tab.id)
    collapsed.value = next
  }
  emit('add-subtab', tab.id)
}

function requestDelete(tab) {
  menuTabId.value = null
  if (!canDeleteTab.value) return
  emit('delete-tab', tab.id)
}
</script>

<template>
  <aside ref="mapEl" class="doc-tabs-map" aria-label="Document tabs">
    <header class="doc-tabs-header">
      <h2 class="doc-tabs-heading">Document tabs</h2>
      <div class="doc-tabs-header-actions">
        <button
          type="button"
          class="doc-tabs-icon-btn"
          aria-label="Add tab"
          title="Add tab"
          :disabled="!canAddMoreTabs"
          @click="emit('add-tab')"
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
        <button
          type="button"
          class="doc-tabs-icon-btn"
          aria-label="Hide document tabs"
          title="Hide document tabs"
          @click="emit('close')"
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </button>
      </div>
    </header>

    <nav aria-label="Tabs and outline">
      <ul class="doc-tabs-list">
        <li
          v-for="tab in visibleTabs"
          :key="tab.id"
          class="doc-tab-item"
          :class="{ 'is-active': tab.id === activeTabId }"
        >
          <div class="doc-tab-row" :style="{ '--tab-depth': tab.depth }">
            <button
              v-if="tab.children.length"
              type="button"
              class="doc-tab-chevron"
              :aria-expanded="!collapsed.has(tab.id)"
              :aria-label="
                collapsed.has(tab.id)
                  ? `Expand subtabs of ${tab.title}`
                  : `Collapse subtabs of ${tab.title}`
              "
              @click.stop="toggleExpand(tab.id)"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                :class="{ collapsed: collapsed.has(tab.id) }"
                aria-hidden="true"
              >
                <path d="M6 8l4 4 4-4" />
              </svg>
            </button>
            <span v-else class="doc-tab-chevron-spacer" aria-hidden="true"></span>

            <input
              v-if="renamingTabId === tab.id"
              ref="renameInput"
              v-model="renameDraft"
              type="text"
              class="doc-tab-rename-input"
              maxlength="120"
              :aria-label="`Rename ${tab.title}`"
              @keydown.enter.prevent="commitRename(tab)"
              @keydown.escape.prevent="cancelRename"
              @blur="commitRename(tab)"
            />
            <button
              v-else
              type="button"
              class="doc-tab-button"
              :aria-current="tab.id === activeTabId ? 'page' : undefined"
              :title="tab.title"
              @click="emit('select-tab', tab.id)"
              @dblclick="beginRename(tab)"
            >
              <svg
                class="doc-tab-glyph"
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <path d="M14 2v6h6" />
              </svg>
              <span class="doc-tab-title">{{ tab.title }}</span>
            </button>

            <div class="doc-tab-menu-wrap">
              <button
                type="button"
                class="doc-tab-more"
                :aria-label="`Options for ${tab.title}`"
                :aria-expanded="menuTabId === tab.id"
                aria-haspopup="menu"
                @click.stop="toggleMenu(tab.id)"
              >
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <circle cx="10" cy="4.5" r="1.4" />
                  <circle cx="10" cy="10" r="1.4" />
                  <circle cx="10" cy="15.5" r="1.4" />
                </svg>
              </button>
              <div
                v-if="menuTabId === tab.id"
                class="doc-tab-menu"
                role="menu"
                @keydown.escape.stop="closeMenu"
              >
                <button
                  v-if="tab.depth + 1 < MAX_TAB_DEPTH && canAddMoreTabs"
                  type="button"
                  role="menuitem"
                  @click="requestAddSubtab(tab)"
                >
                  Add subtab
                </button>
                <button type="button" role="menuitem" @click="beginRename(tab)">Rename</button>
                <button
                  v-if="canDeleteTab"
                  type="button"
                  role="menuitem"
                  class="danger"
                  @click="requestDelete(tab)"
                >
                  Delete
                </button>
              </div>
            </div>
          </div>

          <ol
            v-if="tab.id === activeTabId && activeOutline.length"
            class="doc-tabs-headings"
            :style="{ '--tab-depth': tab.depth }"
            aria-label="Headings"
          >
            <li
              v-for="heading in activeOutline"
              :key="heading.key"
              class="doc-tabs-heading-item"
              :style="{ '--heading-depth': heading.depth }"
            >
              <button
                type="button"
                class="doc-tabs-heading-btn"
                :class="{ 'is-current': activeHeadingId && heading.id === activeHeadingId }"
                :aria-current="
                  activeHeadingId && heading.id === activeHeadingId ? 'location' : undefined
                "
                :title="heading.text"
                @click="emit('jump-heading', heading)"
              >
                {{ heading.text }}
              </button>
            </li>
          </ol>
        </li>
      </ul>
    </nav>
  </aside>
</template>

<style scoped>
.doc-tabs-map {
  position: sticky;
  top: 0;
  align-self: flex-start;
  width: 240px;
  flex-shrink: 0;
  min-height: 100%;
  max-height: 100%;
  overflow-y: auto;
  scrollbar-width: none;
  padding: 16px 12px 32px;
  border-right: 1px solid var(--border-color);
  background: var(--bg-card);
  color: var(--text-primary);
}

.doc-tabs-map::-webkit-scrollbar {
  display: none;
}

.doc-tabs-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 4px 10px 8px;
}

.doc-tabs-heading {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--text-secondary);
}

.doc-tabs-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.doc-tabs-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 8px;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
}

.doc-tabs-icon-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.doc-tabs-icon-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.doc-tabs-icon-btn:focus-visible,
.doc-tab-button:focus-visible,
.doc-tab-chevron:focus-visible,
.doc-tab-more:focus-visible,
.doc-tabs-heading-btn:focus-visible,
.doc-tab-menu button:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

.doc-tabs-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 2px;
}

.doc-tab-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 2px;
  padding-left: calc(var(--tab-depth, 0) * 14px);
  border-radius: 10px;
}

.doc-tab-item.is-active > .doc-tab-row {
  background: var(--light-sage);
}

.doc-tab-row:hover {
  background: var(--bg-hover);
}

.doc-tab-item.is-active > .doc-tab-row:hover {
  background: var(--sage);
}

.doc-tab-chevron,
.doc-tab-chevron-spacer {
  width: 20px;
  height: 28px;
  flex-shrink: 0;
}

.doc-tab-chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
}

.doc-tab-chevron svg {
  transition: transform var(--transition-fast);
}

.doc-tab-chevron svg.collapsed {
  transform: rotate(-90deg);
}

.doc-tab-button {
  flex: 1;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 34px;
  padding: 6px 4px;
  border: 0;
  background: none;
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
}

.doc-tab-item.is-active > .doc-tab-row .doc-tab-button {
  font-weight: 600;
  color: var(--cookie-ink);
}

.doc-tab-glyph {
  flex-shrink: 0;
  color: var(--text-secondary);
}

.doc-tab-item.is-active > .doc-tab-row .doc-tab-glyph {
  color: var(--heading-accent);
}

.doc-tab-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.doc-tab-rename-input {
  flex: 1;
  min-width: 0;
  height: 28px;
  margin: 3px 4px;
  padding: 0 6px;
  border: 1px solid var(--focus-ring);
  border-radius: 6px;
  background: var(--bg-card);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
}

.doc-tab-menu-wrap {
  position: relative;
  flex-shrink: 0;
}

.doc-tab-more {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  margin-right: 2px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text-secondary);
  opacity: 0;
  cursor: pointer;
}

.doc-tab-row:hover .doc-tab-more,
.doc-tab-row:focus-within .doc-tab-more,
.doc-tab-item.is-active > .doc-tab-row .doc-tab-more,
.doc-tab-more[aria-expanded='true'] {
  opacity: 1;
}

.doc-tab-more:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.doc-tab-menu {
  position: absolute;
  top: 100%;
  right: 0;
  z-index: var(--z-popover);
  min-width: 132px;
  margin-top: 4px;
  padding: 4px;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  background: var(--bg-dialog);
  box-shadow: var(--shadow-md);
  display: grid;
  gap: 2px;
}

.doc-tab-menu button {
  border: 0;
  border-radius: 6px;
  background: none;
  padding: 7px 10px;
  text-align: left;
  font: inherit;
  font-size: 13px;
  color: var(--text-primary);
  cursor: pointer;
}

.doc-tab-menu button:hover {
  background: var(--bg-hover);
}

.doc-tab-menu button.danger {
  color: var(--danger);
}

.doc-tabs-headings {
  list-style: none;
  margin: 4px 0 8px calc(22px + var(--tab-depth, 0) * 14px);
  padding: 0 0 0 10px;
  border-left: 1px solid var(--border-color);
  display: grid;
  gap: 2px;
}

.doc-tabs-heading-item {
  padding-left: calc(var(--heading-depth, 0) * 10px);
}

.doc-tabs-heading-btn {
  display: block;
  width: 100%;
  padding: 5px 8px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text-secondary);
  font: inherit;
  font-size: 12.5px;
  line-height: 1.35;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.doc-tabs-heading-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.doc-tabs-heading-btn.is-current {
  color: var(--heading-accent);
  font-weight: 600;
}

@media (max-width: 1024px) {
  .doc-tabs-map {
    position: static;
    width: 100%;
    max-height: none;
    border-right: 0;
    border-bottom: 1px solid var(--border-color);
    padding: 12px 16px 16px;
  }
  .doc-tab-more {
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .doc-tab-chevron svg {
    transition: none;
  }
}
</style>
