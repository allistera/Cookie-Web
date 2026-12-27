<script setup>
import { ref, watch } from 'vue'

const emit = defineEmits(['pdf', 'markdown'])
const root = ref(null)
const trigger = ref(null)
const open = ref(false)

function enter(event) {
  if (event.pointerType === 'mouse') open.value = true
}

function leave(event) {
  if (event.pointerType === 'mouse' && !root.value.querySelector('.formats :focus')) {
    open.value = false
  }
}

function dismiss(event) {
  if (!root.value.contains(event.target)) open.value = false
}

function escape(event) {
  if (event.key !== 'Escape') return
  if (root.value.contains(document.activeElement)) trigger.value.focus()
  open.value = false
}

watch(open, (visible, _, onCleanup) => {
  if (!visible) return
  document.addEventListener('pointerdown', dismiss)
  document.addEventListener('focusin', dismiss)
  document.addEventListener('keydown', escape)
  onCleanup(() => {
    document.removeEventListener('pointerdown', dismiss)
    document.removeEventListener('focusin', dismiss)
    document.removeEventListener('keydown', escape)
  })
})

function choose(format) {
  trigger.value.focus()
  open.value = false
  emit(format)
}
</script>

<template>
  <div ref="root" class="export-dropdown" @pointerenter="enter" @pointerleave="leave">
    <button
      ref="trigger"
      class="export-trigger"
      type="button"
      title="Export"
      aria-label="Export"
      aria-controls="document-export-formats"
      :aria-expanded="open"
      @click="open = !open"
    >
      <span class="material-symbols-outlined" aria-hidden="true">download</span>
    </button>
    <div v-show="open" id="document-export-formats" class="formats">
      <button type="button" aria-label="Export to PDF" @click="choose('pdf')">PDF</button>
      <button type="button" aria-label="Export to Markdown" @click="choose('markdown')">
        Markdown (.md)
      </button>
    </div>
  </div>
</template>

<style scoped>
.export-dropdown {
  position: relative;
  display: flex;
}
button {
  background: transparent;
  color: var(--text-secondary);
  border: 0;
  border-radius: 6px;
  cursor: pointer;
}
button:hover,
.export-trigger[aria-expanded='true'] {
  background: var(--bg-hover);
}
.export-trigger {
  display: inline-flex;
  align-items: center;
  padding: 4px;
}
.material-symbols-outlined {
  font-size: 18px;
}
.formats {
  position: absolute;
  top: 100%;
  right: 0;
  padding: 4px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  background: var(--bg-card);
  box-shadow: 0 4px 12px rgb(0 0 0 / 12%);
}
.formats button {
  width: 100%;
  padding: 6px 10px;
  white-space: nowrap;
  text-align: start;
  font: inherit;
  font-size: 13px;
}
</style>
