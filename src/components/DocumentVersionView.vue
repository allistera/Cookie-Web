<script setup>
import { computed } from 'vue'

import {
  TEXT_BLOCK_TYPES,
  blockText,
  diffDocuments,
} from '../features/documents/documentVersionDiff'

// A version shown read-only in place of the editor, with what changed from
// the older state to the newer one: added blocks highlighted, removed ones
// struck through, a word diff inside edited text blocks, and a plain
// "Changed" / "Unchanged" for rich blocks. Everything renders as text.
const props = defineProps({
  older: { type: Object, required: true },
  newer: { type: Object, required: true },
  olderLabel: { type: String, required: true },
  newerLabel: { type: String, required: true },
})

const RICH_LABELS = {
  table: 'Table',
  excalidraw: 'Drawing',
  image: 'Image',
  kanban: 'Board',
  toc: 'Contents',
  taskList: 'Live task list',
  delimiter: 'Divider',
}
const KIND_LABELS = {
  added: 'Added',
  removed: 'Removed',
  changed: 'Changed',
  unchanged: 'Unchanged',
}

const diff = computed(() => diffDocuments(props.older, props.newer))
const contentChanged = computed(
  () =>
    diff.value.blocks.some((row) => row.kind !== 'unchanged') ||
    diff.value.tabs.some((tab) => tab.kind !== 'kept' || tab.renamedFrom),
)

function isText(row) {
  return TEXT_BLOCK_TYPES.includes(row.type)
}

function richLabel(type) {
  return RICH_LABELS[type] ?? `${type.charAt(0).toUpperCase()}${type.slice(1)}`
}

function rowText(row) {
  return blockText(row.after ?? row.before)
}
</script>

<template>
  <article class="document-version-view" aria-label="Version changes">
    <header class="version-view-header">
      <h2>Changes from {{ olderLabel }} to {{ newerLabel }}</h2>
      <p class="version-view-legend">
        <span class="version-legend-added">Added</span>
        <span class="version-legend-removed">Removed</span>
      </p>
    </header>
    <h1 class="version-title">
      <template v-if="diff.title.words">
        <template v-for="(part, index) in diff.title.words" :key="index">
          <ins v-if="part.op === 'add'">{{ part.text }}</ins>
          <del v-else-if="part.op === 'del'">{{ part.text }}</del>
          <span v-else>{{ part.text }}</span>
        </template>
      </template>
      <template v-else>{{ diff.title.after || 'Untitled' }}</template>
    </h1>
    <ul v-if="diff.emojiChanged || diff.colorChanged" class="version-notes">
      <li v-if="diff.emojiChanged">Icon changed</li>
      <li v-if="diff.colorChanged">Background changed</li>
    </ul>
    <p v-if="!contentChanged" class="version-notes">No changes to the content.</p>
    <section v-for="tab in diff.tabs" :key="tab.id" class="version-tab">
      <h2 v-if="diff.tabs.length > 1" class="version-tab-title">
        <del v-if="tab.kind === 'removed'">{{ tab.title }}</del>
        <ins v-else-if="tab.kind === 'added'">{{ tab.title }}</ins>
        <template v-else>{{ tab.title }}</template>
        <span v-if="tab.kind !== 'kept'" class="version-tab-note">{{ KIND_LABELS[tab.kind] }}</span>
        <span v-else-if="tab.renamedFrom" class="version-tab-note"
          >Renamed from {{ tab.renamedFrom }}</span
        >
      </h2>
      <div class="version-blocks">
        <div
          v-for="(row, index) in tab.blocks"
          :key="index"
          class="version-block"
          :class="[`version-block-${row.kind}`, `version-block-${row.type}`]"
        >
          <template v-if="isText(row)">
            <span v-if="row.kind !== 'unchanged'" class="visually-hidden"
              >{{ KIND_LABELS[row.kind] }}:
            </span>
            <template v-if="row.words">
              <template v-for="(part, partIndex) in row.words" :key="partIndex">
                <ins v-if="part.op === 'add'">{{ part.text }}</ins>
                <del v-else-if="part.op === 'del'">{{ part.text }}</del>
                <span v-else>{{ part.text }}</span>
              </template>
            </template>
            <template v-else>{{ rowText(row) }}</template>
          </template>
          <template v-else>
            <span class="version-rich-type">{{ richLabel(row.type) }}</span>
            <span class="version-rich-status">{{ KIND_LABELS[row.kind] }}</span>
          </template>
        </div>
      </div>
    </section>
  </article>
</template>

<style scoped>
.document-version-view {
  flex: 1;
  min-width: 0;
  box-sizing: border-box;
  max-width: 820px;
  margin: 0 auto;
  padding: 24px var(--page-gutter) 64px;
  color: var(--text-primary);
}
.version-view-header {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 16px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border-color);
}
.version-view-header h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 500;
  color: var(--text-secondary);
}
.version-view-legend {
  display: flex;
  gap: 8px;
  margin: 0;
  font-size: 12px;
}
.version-legend-added,
.version-legend-removed {
  padding: 1px 6px;
  border-radius: 4px;
}
.version-legend-added,
ins {
  background: color-mix(in srgb, var(--text-green) 18%, transparent);
  color: inherit;
  text-decoration: none;
}
.version-legend-removed,
del {
  background: var(--danger-soft);
  color: inherit;
  text-decoration: line-through;
}
.version-title {
  margin: 0 0 12px;
  font-size: var(--page-title-size);
  overflow-wrap: anywhere;
}
.version-tab + .version-tab {
  margin-top: 32px;
}
.version-tab-title {
  margin: 0 0 12px;
  font-size: 18px;
  overflow-wrap: anywhere;
}
.version-tab-note {
  margin-left: 8px;
  font-size: 13px;
  font-weight: 400;
  color: var(--text-secondary);
}
.version-notes {
  margin: 0 0 12px;
  padding: 0;
  list-style: none;
  color: var(--text-secondary);
  font-size: 13px;
}
.version-block {
  margin: 0 0 6px;
  padding: 4px 8px;
  border-left: 3px solid transparent;
  border-radius: 4px;
  font-size: 15px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.version-block-header {
  font-size: 18px;
  font-weight: 600;
}
.version-block-code {
  font-family: var(--font-mono);
  font-size: 13px;
}
.version-block-added {
  border-left-color: var(--text-green);
  background: color-mix(in srgb, var(--text-green) 10%, transparent);
}
.version-block-removed {
  border-left-color: var(--danger);
  background: var(--danger-soft);
  text-decoration: line-through;
  color: var(--text-secondary);
}
.version-block-changed {
  border-left-color: var(--accent);
}
.version-rich-type {
  font-weight: 500;
}
.version-rich-status {
  margin-left: 8px;
  color: var(--text-secondary);
  font-size: 13px;
}
</style>
