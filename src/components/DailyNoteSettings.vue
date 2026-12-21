<script setup>
import { computed, onMounted, ref } from 'vue'

import { lazyComponent } from '../router/chunkReload'
import {
  DEFAULT_DAILY_NOTE_SEED_BLOCKS,
  useDocumentTemplatesStore,
} from '../stores/documentTemplates'

// Kept out of the Settings route chunk: Editor.js loads with this pane only.
const DocumentEditor = lazyComponent(() => import('./DocumentEditor.vue'))

const store = useDocumentTemplatesStore()

const draft = ref(null)
const isSaving = ref(false)
const editorComponent = ref(null)
// DocumentEditor only reloads its Editor.js instance when doc.id changes
// (see its own watch(() => props.doc.id, ...)); resetDraft() after
// resetToDefault() needs to force that reload even though the id is
// otherwise constant here, so it's suffixed with this counter and used as
// the element :key too, as a second guarantee of a fresh mount.
const editorGeneration = ref(0)

// A failed load leaves the editor empty and Save disabled: showing the
// built-in default instead would let one click overwrite the person's own
// template with it.
const loading = ref(false)
const loadFailed = ref(false)
async function load() {
  loading.value = true
  loadFailed.value = false
  try {
    if (await store.loadDailyNoteSeed()) resetDraft()
    else loadFailed.value = true
  } finally {
    loading.value = false
  }
}
onMounted(load)

// The editor always shows what a new daily note actually looks like today,
// whether that's the built-in default or a prior customization.
function resetDraft() {
  const blocks = store.dailyNoteSeed.length ? store.dailyNoteSeed : DEFAULT_DAILY_NOTE_SEED_BLOCKS
  editorGeneration.value += 1
  // `title` only exists because DocumentEditor's compact mode still renders a
  // title field — it is never sent to the backend, only draft.blocks is.
  // JSON round-trip (not structuredClone) matches DocumentEditor.vue's own
  // block-cloning approach: Editor.js block data isn't always
  // structuredClone-safe.
  draft.value = {
    id: `daily-note-seed-${editorGeneration.value}`,
    title: 'Today',
    blocks: JSON.parse(JSON.stringify(blocks)),
  }
}

function updateDraft(patch) {
  // An unmounting editor still flushes its last blocks; after a reset they
  // belong to the previous generation's draft, not this one.
  if (!draft.value || (patch.id !== undefined && patch.id !== draft.value.id)) return
  if (patch.blocks !== undefined) draft.value.blocks = patch.blocks
}

const isCustomized = computed(() => store.dailyNoteSeed.length > 0)

async function save() {
  if (isSaving.value || !draft.value || !store.dailyNoteSeedLoaded) return
  isSaving.value = true
  try {
    if (editorComponent.value) {
      try {
        updateDraft(await editorComponent.value.snapshot())
      } catch (error) {
        console.error('Reading the daily note default failed:', error)
        store.notify('The editor has not loaded, so nothing was saved. Try again.', 'error')
        return
      }
    }
    if (await store.saveDailyNoteSeed(draft.value.blocks ?? [])) {
      store.notify('Daily note default saved.')
    }
  } finally {
    isSaving.value = false
  }
}

async function resetToDefault() {
  if (isSaving.value) return
  isSaving.value = true
  try {
    if (await store.saveDailyNoteSeed([])) {
      resetDraft()
      store.notify('Daily note default reset.')
    }
  } finally {
    isSaving.value = false
  }
}
</script>

<template>
  <div class="daily-note-settings">
    <div class="daily-note-settings-heading">
      <div>
        <h3 class="settings-section-title">Daily note default</h3>
        <p class="settings-section-hint">
          New daily notes (the Documents sidebar's "Today" shortcut) start from this content.
        </p>
      </div>
      <button
        v-if="isCustomized"
        type="button"
        class="btn btn-secondary"
        :disabled="isSaving"
        @click="resetToDefault"
      >
        Reset to default
      </button>
    </div>

    <div v-if="draft" class="daily-note-editor-surface">
      <DocumentEditor
        :key="editorGeneration"
        ref="editorComponent"
        :doc="draft"
        compact
        @save="updateDraft"
      />
    </div>

    <template v-if="loadFailed">
      <p class="settings-error" role="alert">
        Could not load your daily note default. Please retry before editing it.
      </p>
      <button
        type="button"
        class="btn btn-secondary"
        data-testid="retry-daily-note"
        :disabled="loading"
        @click="load"
      >
        Retry
      </button>
    </template>
    <div class="daily-note-settings-actions">
      <button
        type="button"
        class="btn btn-primary"
        :disabled="isSaving || loading || !draft || !store.dailyNoteSeedLoaded"
        @click="save"
      >
        {{ isSaving ? 'Saving…' : 'Save' }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.daily-note-settings {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.daily-note-settings-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
}

.daily-note-settings-heading .settings-section-title {
  margin-bottom: 4px;
}

.daily-note-settings-heading .settings-section-hint {
  margin: 0;
}

.daily-note-editor-surface {
  min-height: 290px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background: var(--bg-input);
}

.daily-note-settings-actions {
  display: flex;
  justify-content: flex-end;
}

@media (max-width: 760px) {
  .daily-note-settings-heading {
    flex-direction: column;
  }
}
</style>
