<script setup>
import { defineAsyncComponent, onMounted, onUnmounted, ref } from 'vue'

import { lazyInPlace } from '../router/chunkReload'

// Emoji toggle button + popover. Emits `select` with the chosen character; the
// host inserts it (e.g. via ComposerEditor.insertText) so the picker stays
// agnostic of where the text ends up.
//
// With `icons` (document icons only) the popover gains an Icons tab, shown
// first, whose picks emit a Material Symbols value such as `ms:rocket_launch`
// (src/features/documents/documentIcons.js). The Emoji tab behaves exactly as without it.
//
// Only the button is here. The popover, with the emoji and icon lists, and
// the icon a document shows on the button load when they are first needed,
// so a host that just shows the button (the reply box) does not carry them.
// The button sits beside text being written, so a popover that cannot be
// fetched (a tab left open across a deploy) says so and never reloads.
const EmojiPickerPanel = lazyInPlace(() => import('./EmojiPickerPanel.vue'))
const DocumentIcon = defineAsyncComponent(() => import('./DocumentIcon.vue'))

defineProps({
  disabled: { type: Boolean, default: false },
  label: { type: String, default: 'Insert emoji' },
  emoji: { type: String, default: '' },
  icons: { type: Boolean, default: false },
})
const emit = defineEmits(['select'])

const open = ref(false)
const rootRef = ref(null)

function close() {
  open.value = false
}

function select(value) {
  emit('select', value)
  close()
}

function onDocumentClick(event) {
  if (!open.value) return
  const target = event.target instanceof Node ? event.target : null
  if (target && rootRef.value?.contains(target)) return
  close()
}

onMounted(() => document.addEventListener('click', onDocumentClick))
onUnmounted(() => document.removeEventListener('click', onDocumentClick))
</script>

<template>
  <div ref="rootRef" class="composer-emoji-wrap" @keydown.esc.stop="close">
    <button
      type="button"
      class="composer-icon-btn composer-emoji-btn"
      :title="label"
      :aria-label="label"
      aria-haspopup="dialog"
      :aria-expanded="open"
      :disabled="disabled"
      @click="open = !open"
    >
      <DocumentIcon v-if="emoji" :value="emoji" />
      <span v-else class="material-symbols-outlined" aria-hidden="true">add_reaction</span>
    </button>
    <EmojiPickerPanel v-if="open" :icons="icons" @select="select" />
  </div>
</template>
