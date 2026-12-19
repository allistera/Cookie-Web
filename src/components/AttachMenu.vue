<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { lazyComponent } from '../router/chunkReload'

// The Attach button of a message being written (the composer and the reply
// under an open email) and its two sources: a file from this device, or
// something already in Cookie. It only collects: `files` carries the files
// picked from the device, `cookie` what was chosen in the Cookie picker, and
// the message that owns the button attaches them.
// The picker reads Documents, which the mail views otherwise never load.
const AttachFromCookieDialog = lazyComponent(() => import('./AttachFromCookieDialog.vue'))

const props = defineProps({
  // The button's own class, which its styles and the views' tests hang on.
  buttonClass: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
  // Files are uploading: the button says so.
  busy: { type: Boolean, default: false },
  // What the message already carries, for the picker's limits.
  attached: { type: Array, default: () => [] },
})
const emit = defineEmits(['files', 'cookie'])

const root = ref(null)
const trigger = ref(null)
const input = ref(null)
const menu = ref(null)
const menuOpen = ref(false)
const pickerOpen = ref(false)

const menuItems = () => Array.from(menu.value?.querySelectorAll('[role="menuitem"]') ?? [])

async function toggleMenu() {
  menuOpen.value = !menuOpen.value
  if (!menuOpen.value) return
  await nextTick()
  menuItems()[0]?.focus()
}

function closeMenu({ focus = false } = {}) {
  if (!menuOpen.value) return
  menuOpen.value = false
  if (focus) trigger.value?.focus()
}

function onMenuKeydown(event) {
  if (event.key === 'Escape') {
    // The menu's own Escape: the composer or reader around it stays open.
    event.preventDefault()
    event.stopPropagation()
    closeMenu({ focus: true })
    return
  }
  if (event.key === 'Tab') {
    closeMenu()
    return
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  event.preventDefault()
  const items = menuItems()
  const at = items.indexOf(document.activeElement)
  const step = event.key === 'ArrowDown' ? 1 : -1
  items[(at + step + items.length) % items.length]?.focus()
}

function onDocumentClick(event) {
  if (!menuOpen.value || event.composedPath().includes(root.value)) return
  closeMenu()
}

function pickFromDevice() {
  closeMenu()
  input.value?.click()
}

function onFiles(event) {
  // Copied before the input is cleared: its FileList empties with it.
  emit('files', Array.from(event.target.files ?? []))
  event.target.value = ''
}

function openPicker() {
  closeMenu()
  pickerOpen.value = true
}

async function closePicker() {
  pickerOpen.value = false
  await nextTick()
  trigger.value?.focus()
}

watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) closeMenu()
  },
)

onMounted(() => document.addEventListener('click', onDocumentClick))
onBeforeUnmount(() => document.removeEventListener('click', onDocumentClick))
</script>

<template>
  <div ref="root" class="attach-menu">
    <!-- The real controls are the menu's items; the input only opens the picker. -->
    <input
      ref="input"
      type="file"
      class="composer-attach-input"
      multiple
      tabindex="-1"
      aria-hidden="true"
      @change="onFiles"
    />
    <button
      ref="trigger"
      type="button"
      class="btn btn-text"
      :class="buttonClass"
      :disabled="disabled"
      :aria-busy="busy"
      aria-haspopup="menu"
      :aria-expanded="menuOpen"
      title="Attach files"
      @click="toggleMenu"
    >
      <span class="material-symbols-outlined" aria-hidden="true">attach_file</span>
      <span>{{ busy ? 'Uploading…' : 'Attach' }}</span>
    </button>
    <div
      v-if="menuOpen"
      ref="menu"
      class="ni-schedule-menu attach-menu-list"
      role="menu"
      aria-label="Attach"
      @keydown="onMenuKeydown"
    >
      <button type="button" role="menuitem" @click="pickFromDevice">
        <span>From this device</span>
        <span class="material-symbols-outlined" aria-hidden="true">upload_file</span>
      </button>
      <button type="button" role="menuitem" @click="openPicker">
        <span>From Cookie</span>
        <span class="material-symbols-outlined" aria-hidden="true">folder</span>
      </button>
    </div>
    <AttachFromCookieDialog
      v-if="pickerOpen"
      :attached="attached"
      @attach="emit('cookie', $event)"
      @close="closePicker"
    />
  </div>
</template>
