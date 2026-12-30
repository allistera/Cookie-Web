<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'
import { outlineHeadingsForTab } from '../features/documents/documentTabs'

const props = defineProps({
  headings: { type: Array, default: () => [] },
  activeHeadingId: { type: String, default: '' },
})

const emit = defineEmits(['jump-heading', 'open'])

const LINE_WIDTHS = [18, 12, 8, 5]

const anchorEl = ref(null)
const previewOpen = ref(false)
let closeTimer = null

const outline = computed(() => outlineHeadingsForTab(props.headings))

function lineWidth(depth) {
  return LINE_WIDTHS[Math.min(Math.max(0, depth), LINE_WIDTHS.length - 1)]
}

function isActive(heading, index) {
  if (props.activeHeadingId) return heading.id === props.activeHeadingId
  return index === 0
}

function cancelClose() {
  if (closeTimer !== null) {
    clearTimeout(closeTimer)
    closeTimer = null
  }
}

function openPreview() {
  cancelClose()
  previewOpen.value = true
}

function scheduleClosePreview() {
  cancelClose()
  closeTimer = setTimeout(() => {
    closeTimer = null
    previewOpen.value = false
  }, 120)
}

function onFocusOut(event) {
  if (!anchorEl.value?.contains(event.relatedTarget)) {
    cancelClose()
    previewOpen.value = false
  }
}

function closePreview() {
  cancelClose()
  previewOpen.value = false
}

function onSelectHeading(heading) {
  closePreview()
  emit('jump-heading', heading)
}

function onOpenTabs() {
  closePreview()
  emit('open')
}

onBeforeUnmount(cancelClose)
</script>

<template>
  <aside v-if="outline.length" class="doc-outline-rail" aria-label="Document outline">
    <div
      ref="anchorEl"
      class="doc-outline-anchor"
      @mouseenter="openPreview"
      @mouseleave="scheduleClosePreview"
      @focusin="openPreview"
      @focusout="onFocusOut"
      @keydown.escape="closePreview"
    >
      <button
        type="button"
        class="doc-outline-trigger"
        aria-label="Show document tabs"
        title="Show document tabs"
        :aria-expanded="previewOpen"
        @click="onOpenTabs"
      >
        <span class="doc-outline-lines" aria-hidden="true">
          <span
            v-for="(heading, index) in outline"
            :key="heading.key"
            class="doc-outline-line"
            :class="{ 'is-active': isActive(heading, index) }"
            :style="{ '--line-width': `${lineWidth(heading.depth)}px` }"
          ></span>
        </span>
      </button>

      <div v-if="previewOpen" class="doc-outline-popover" role="region" aria-label="Outline">
        <div class="doc-outline-popover-header">
          <span class="doc-outline-popover-title">Outline</span>
          <button
            type="button"
            class="doc-outline-open-btn"
            aria-label="Open document tabs"
            @click="onOpenTabs"
          >
            Tabs
          </button>
        </div>
        <ol class="doc-outline-popover-list" aria-label="Headings">
          <li
            v-for="(heading, index) in outline"
            :key="heading.key"
            class="doc-outline-popover-item"
            :style="{ '--heading-depth': heading.depth }"
          >
            <button
              type="button"
              class="doc-outline-popover-btn"
              :class="{ 'is-current': isActive(heading, index) }"
              :aria-current="isActive(heading, index) ? 'location' : undefined"
              :title="heading.text"
              @click="onSelectHeading(heading)"
            >
              {{ heading.text }}
            </button>
          </li>
        </ol>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.doc-outline-rail {
  position: sticky;
  top: 0;
  align-self: flex-start;
  height: 100%;
  width: 36px;
  flex: 0 0 36px;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  padding: 16px 0 16px 12px;
  z-index: var(--z-header);
}

.doc-outline-anchor {
  position: relative;
  display: flex;
  align-items: center;
  max-height: calc(100% - 32px);
}

.doc-outline-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: flex-start;
  min-width: 24px;
  padding: 10px 6px 10px 4px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  cursor: pointer;
  max-height: calc(100vh - 200px);
  overflow-y: auto;
  scrollbar-width: none;
}

.doc-outline-trigger::-webkit-scrollbar {
  display: none;
}

.doc-outline-trigger:focus-visible,
.doc-outline-open-btn:focus-visible,
.doc-outline-popover-btn:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

.doc-outline-lines {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}

.doc-outline-line {
  display: block;
  width: var(--line-width, 12px);
  height: 2px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text-secondary) 42%, transparent);
  transition:
    background-color 140ms ease,
    width 140ms ease;
}

.doc-outline-trigger:hover .doc-outline-line:not(.is-active) {
  background: color-mix(in srgb, var(--text-secondary) 68%, transparent);
}

.doc-outline-line.is-active {
  background: var(--text-primary);
}

.doc-outline-popover {
  position: absolute;
  left: calc(100% + 6px);
  top: 50%;
  transform: translateY(-50%);
  width: 232px;
  max-height: min(420px, calc(100vh - 180px));
  overflow-y: auto;
  scrollbar-width: none;
  padding: 8px;
  border: 1px solid var(--border-color);
  border-radius: 12px;
  background: var(--bg-dialog);
  box-shadow: var(--shadow-md);
  color: var(--text-primary);
  z-index: var(--z-popover);
}

.doc-outline-popover::-webkit-scrollbar {
  display: none;
}

/* Invisible hover bridge so moving from the lines into the popover stays open. */
.doc-outline-popover::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: -12px;
  width: 12px;
}

.doc-outline-popover-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 6px 6px;
  border-bottom: 1px solid var(--border-color);
  margin-bottom: 4px;
}

.doc-outline-popover-title {
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--text-secondary);
}

.doc-outline-open-btn {
  border: 0;
  border-radius: 6px;
  background: none;
  padding: 3px 7px;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  color: var(--heading-accent);
  cursor: pointer;
}

.doc-outline-open-btn:hover {
  background: var(--bg-hover);
}

.doc-outline-popover-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 2px;
}

.doc-outline-popover-item {
  padding-left: calc(var(--heading-depth, 0) * 10px);
}

.doc-outline-popover-btn {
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

.doc-outline-popover-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.doc-outline-popover-btn.is-current {
  color: var(--heading-accent);
  font-weight: 600;
}

@media (max-width: 760px) {
  .doc-outline-rail {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .doc-outline-line {
    transition: none;
  }
}
</style>
