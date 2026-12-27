<script setup>
import { ref } from 'vue'

import { lazyComponent } from '../router/chunkReload'

// The dialog and everything behind it load when the button is first pressed.
const SaveToDocumentsDialog = lazyComponent(() => import('./SaveToDocumentsDialog.vue'))

// Save to Documents, beside an email attachment: opens the folder picker for
// that attachment.
defineProps({
  attachment: { type: Object, required: true },
})
const open = ref(false)
</script>

<template>
  <button
    type="button"
    class="save-documents-button"
    :aria-label="`Save ${attachment.filename || 'Attachment'} to Documents`"
    title="Save to Documents"
    @click="open = true"
  >
    <span class="material-symbols-outlined" aria-hidden="true">drive_file_move</span>
  </button>
  <SaveToDocumentsDialog v-if="open" :attachment="attachment" @close="open = false" />
</template>

<style scoped>
.save-documents-button {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: none;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}
.save-documents-button:hover,
.save-documents-button:focus-visible {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.save-documents-button .material-symbols-outlined {
  font-size: 20px;
}
</style>
