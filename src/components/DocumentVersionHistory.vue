<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue'

import {
  SOURCE_LABELS,
  getVersion,
  listVersions,
  renameVersion,
} from '../features/documents/documentVersions'
import { useDocumentsStore } from '../stores/documents'

// The Version history side panel: "Current version", then the document's
// saved versions newest first. Selecting one asks the parent to show it
// read-only against the current document (or against another version with
// Compare with…); restoring and naming the current state go through the
// parent, which flushes the editor's pending save first.
const props = defineProps({
  documentId: { type: String, required: true },
  // The open document as the editor has it: { title, emoji, color, blocks, tabs, updated_at }.
  current: { type: Object, required: true },
  // The parent's last restore or naming failure, shown with the panel's own.
  error: { type: String, default: '' },
  // A restore or naming the parent is running.
  busy: { type: Boolean, default: false },
})
const emit = defineEmits(['view', 'restore', 'name', 'close'])

const store = useDocumentsStore()
const CURRENT = 'current'
const DATE_FMT = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' })

const heading = ref(null)
const nameInput = ref(null)
const versions = ref([])
const loading = ref(true)
const loadError = ref('')
const actionError = ref('')
const selectedId = ref(CURRENT)
const compareId = ref('')
const naming = ref(false)
const nameDraft = ref('')
const savingName = ref(false)
const full = new Map()
let loadSerial = 0
// The latest selection; a slower fetch for an earlier one is dropped.
let viewSerial = 0

const selected = computed(() => versions.value.find((version) => version.id === selectedId.value))
const compareOptions = computed(() => [
  { id: CURRENT, label: 'Current version' },
  ...versions.value
    .filter((version) => version.id !== selectedId.value)
    .map((version) => ({ id: version.id, label: optionLabel(version) })),
])

function formatDate(value) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : DATE_FMT.format(date)
}

function versionLabel(version) {
  return version.name || formatDate(version.edited_at)
}

function optionLabel(version) {
  return version.name
    ? `${version.name} · ${formatDate(version.edited_at)}`
    : formatDate(version.edited_at)
}

// The current document in a version's shape, newest of all.
function currentState() {
  const { title, emoji, color, blocks, tabs, updated_at } = props.current
  return { id: CURRENT, title, emoji, color, blocks, tabs, edited_at: updated_at, current: true }
}

async function reload() {
  const serial = ++loadSerial
  loading.value = true
  loadError.value = ''
  try {
    const rows = await listVersions(store, props.documentId)
    if (serial !== loadSerial) return
    versions.value = rows
    if (selectedId.value !== CURRENT && !rows.some((row) => row.id === selectedId.value))
      selectedId.value = CURRENT
  } catch (error) {
    if (serial !== loadSerial) return
    console.error('Failed to load version history:', error)
    loadError.value = 'Could not load the version history.'
  } finally {
    if (serial === loadSerial) loading.value = false
  }
}

async function fullVersion(id) {
  if (id === CURRENT) return currentState()
  if (!full.has(id)) full.set(id, await getVersion(store, id))
  return full.get(id)
}

function labelOf(version) {
  return version.current ? 'Current version' : versionLabel(version)
}

async function showPair(firstId, secondId) {
  const serial = ++viewSerial
  actionError.value = ''
  try {
    const [first, second] = await Promise.all([fullVersion(firstId), fullVersion(secondId)])
    if (serial !== viewSerial) return
    // Always older → newer; the current document is the newest.
    const newestFirst = (version) =>
      version.current ? Number.POSITIVE_INFINITY : new Date(version.edited_at).getTime()
    const [older, newer] =
      newestFirst(first) <= newestFirst(second) ? [first, second] : [second, first]
    emit('view', { older, newer, olderLabel: labelOf(older), newerLabel: labelOf(newer) })
  } catch (error) {
    if (serial !== viewSerial) return
    console.error('Failed to load the version:', error)
    actionError.value = 'Could not load this version.'
  }
}

function select(id) {
  naming.value = false
  compareId.value = ''
  selectedId.value = id
  if (id === CURRENT) {
    viewSerial++
    actionError.value = ''
    emit('view', null)
    return
  }
  return showPair(id, CURRENT)
}

function onCompare() {
  if (!compareId.value || selectedId.value === CURRENT) return
  return showPair(selectedId.value, compareId.value)
}

async function startNaming() {
  nameDraft.value = selected.value?.name ?? ''
  naming.value = true
  await nextTick()
  nameInput.value?.focus()
}

function cancelNaming(event) {
  event.preventDefault()
  naming.value = false
}

async function submitName() {
  const name = nameDraft.value.trim()
  if (selectedId.value === CURRENT) {
    if (!name) return
    naming.value = false
    emit('name', name)
    return
  }
  if (savingName.value) return
  savingName.value = true
  actionError.value = ''
  try {
    const updated = await renameVersion(store, selectedId.value, name || null)
    const row = versions.value.find((version) => version.id === updated.id)
    if (row) Object.assign(row, updated)
    if (full.has(updated.id)) Object.assign(full.get(updated.id), updated)
    naming.value = false
  } catch (error) {
    console.error('Failed to name the version:', error)
    actionError.value = error.userMessage || 'Could not name this version.'
  } finally {
    savingName.value = false
  }
}

watch(
  () => props.documentId,
  () => {
    full.clear()
    selectedId.value = CURRENT
    void reload()
  },
)
// Opening the panel moves focus to it; it loads asynchronously, so it takes
// focus itself rather than waiting on the parent.
onMounted(() => {
  heading.value?.focus()
  void reload()
})
defineExpose({ reload })
</script>

<template>
  <aside id="document-versions-panel" class="document-versions-panel" aria-label="Version history">
    <header class="document-versions-header">
      <h2 ref="heading" tabindex="-1">Version history</h2>
      <button type="button" aria-label="Close version history" @click="emit('close')">
        <span class="material-symbols-outlined" aria-hidden="true">close</span>
      </button>
    </header>
    <div class="document-versions-body">
      <p v-if="error" class="document-versions-error" role="alert">{{ error }}</p>
      <p v-if="loadError" class="document-versions-error" role="alert">{{ loadError }}</p>
      <p v-if="actionError" class="document-versions-error" role="alert">{{ actionError }}</p>
      <ul class="document-versions-list">
        <li>
          <button
            type="button"
            class="version-row version-row-current"
            :aria-current="selectedId === CURRENT ? 'true' : undefined"
            @click="select(CURRENT)"
          >
            <span class="version-row-title">Current version</span>
            <span class="version-row-meta">{{ formatDate(current.updated_at) }}</span>
          </button>
        </li>
        <li v-for="version in versions" :key="version.id">
          <button
            type="button"
            class="version-row"
            :data-version-id="version.id"
            :aria-current="selectedId === version.id ? 'true' : undefined"
            @click="select(version.id)"
          >
            <span class="version-row-title">{{ versionLabel(version) }}</span>
            <span class="version-row-meta">
              <template v-if="version.name">{{ formatDate(version.edited_at) }} · </template
              >{{ SOURCE_LABELS[version.source] ?? SOURCE_LABELS.you }}
            </span>
          </button>
        </li>
      </ul>
      <p v-if="loading && !versions.length" class="document-versions-note" role="status">
        Loading versions…
      </p>
      <p v-else-if="!loadError && !versions.length" class="document-versions-note">
        No earlier versions yet.
      </p>
    </div>
    <footer class="document-versions-actions">
      <input
        v-if="naming"
        ref="nameInput"
        v-model="nameDraft"
        class="version-name-input"
        aria-label="Version name"
        maxlength="100"
        :placeholder="selectedId === CURRENT ? 'Name this version' : 'No name'"
        :disabled="savingName"
        @keydown.enter.prevent="submitName"
        @keydown.esc="cancelNaming"
      />
      <template v-if="selected">
        <select
          v-model="compareId"
          class="version-compare"
          aria-label="Compare with"
          @change="onCompare"
        >
          <option value="" disabled>Compare with…</option>
          <option v-for="option in compareOptions" :key="option.id" :value="option.id">
            {{ option.label }}
          </option>
        </select>
        <div class="document-versions-buttons">
          <button
            type="button"
            class="btn btn-primary"
            :disabled="busy"
            @click="emit('restore', selected)"
          >
            Restore this version
          </button>
          <button
            type="button"
            class="btn btn-secondary"
            :disabled="savingName"
            @click="startNaming"
          >
            Name this version
          </button>
        </div>
      </template>
      <div v-else class="document-versions-buttons">
        <button type="button" class="btn btn-secondary" :disabled="busy" @click="startNaming">
          Name current version
        </button>
      </div>
    </footer>
  </aside>
</template>

<style scoped>
.document-versions-panel {
  display: flex;
  flex-direction: column;
  position: fixed;
  top: var(--top-bar-height);
  right: 0;
  bottom: 0;
  width: min(340px, 100vw);
  box-sizing: border-box;
  z-index: var(--z-drawer);
  background: var(--bg-card);
  color: var(--text-primary);
  border-left: 1px solid var(--border-color);
  box-shadow: -8px 0 24px rgb(0 0 0 / 8%);
  overflow: hidden;
}
.document-versions-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--border-color);
}
.document-versions-header h2 {
  margin: 0;
  font-size: var(--section-title-size);
}
.document-versions-header h2:focus {
  outline: none;
}
.document-versions-header button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 6px;
  padding: 4px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}
.document-versions-header button:hover {
  background: var(--bg-hover);
}
.document-versions-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 8px 12px 16px;
  font-size: 13px;
}
.document-versions-list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.version-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: var(--radius-control);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.version-row:hover {
  background: var(--bg-hover);
}
.version-row:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.version-row[aria-current='true'] {
  background: var(--accent-soft);
}
.version-row-title {
  font-weight: 500;
  overflow-wrap: anywhere;
}
.version-row-meta {
  color: var(--text-secondary);
  font-size: 12px;
}
.document-versions-note {
  margin: 12px 10px;
  color: var(--text-secondary);
}
.document-versions-error {
  margin: 8px 10px;
  color: var(--danger);
}
.document-versions-actions {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 16px 16px;
  border-top: 1px solid var(--border-color);
}
.document-versions-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.version-name-input,
.version-compare {
  box-sizing: border-box;
  width: 100%;
  padding: 6px 8px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  background: var(--bg-input);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
}
</style>
