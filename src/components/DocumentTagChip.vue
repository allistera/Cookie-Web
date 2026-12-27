<script setup>
import { nextTick, onMounted, onUnmounted, ref } from 'vue'

import ColorSwatches from './ColorSwatches.vue'
import DocumentIcon from './DocumentIcon.vue'
import EmojiPicker from './EmojiPicker.vue'

// One of a document's tags, in the Properties panel. The chip shows the
// tag's own icon and colour; its menu changes them. A tag's look belongs to
// the tag, so a change here shows wherever the tag does.
defineProps({
  tag: { type: String, required: true },
  // { icon, color } when the tag has been styled.
  tagStyle: { type: Object, default: undefined },
})
// `style` carries only what changed: { icon } or { color }; null clears.
const emit = defineEmits(['remove', 'style'])

const open = ref(false)
const rootRef = ref(null)

function onDocumentClick(event) {
  if (!open.value) return
  const target = event.target instanceof Node ? event.target : null
  if (target && rootRef.value?.contains(target)) return
  open.value = false
}

async function toggle() {
  open.value = !open.value
  if (!open.value) return
  await nextTick()
  rootRef.value?.querySelector('.doc-tag-menu button')?.focus()
}

// Escape closes the menu and goes back to the tag. It is kept from reaching
// the page, where Escape closes other things.
function onEscape(event) {
  if (!open.value) return
  event.stopPropagation()
  open.value = false
  rootRef.value?.querySelector('.doc-tag-main')?.focus()
}

function remove() {
  open.value = false
  emit('remove')
}

onMounted(() => document.addEventListener('click', onDocumentClick))
onUnmounted(() => document.removeEventListener('click', onDocumentClick))
</script>

<template>
  <span
    ref="rootRef"
    class="doc-tag"
    :class="{ colored: tagStyle?.color }"
    :style="tagStyle?.color ? { '--tag-color': tagStyle.color } : undefined"
    @keydown.esc="onEscape"
  >
    <button
      type="button"
      class="doc-tag-main"
      aria-haspopup="dialog"
      :aria-expanded="open"
      :aria-label="`Change the icon or colour of #${tag}`"
      :title="`Change the icon or colour of #${tag}`"
      @click="toggle"
    >
      <DocumentIcon v-if="tagStyle?.icon" class="doc-tag-icon" :value="tagStyle.icon" />
      <span v-else class="doc-tag-hash" aria-hidden="true">#</span>
      <span class="doc-tag-name">{{ tag }}</span>
    </button>
    <button
      type="button"
      class="doc-tag-remove"
      :aria-label="`Remove #${tag}`"
      :title="`Remove #${tag}`"
      @click="remove"
    >
      <span class="material-symbols-outlined" aria-hidden="true">close</span>
    </button>
    <div v-if="open" class="doc-tag-menu" role="dialog" :aria-label="`#${tag}`">
      <div class="doc-tag-menu-row">
        <span class="doc-tag-menu-label">Icon</span>
        <EmojiPicker
          class="doc-tag-icon-picker"
          label="Change tag icon"
          :emoji="tagStyle?.icon || ''"
          icons
          @select="emit('style', { icon: $event })"
        />
        <button
          v-if="tagStyle?.icon"
          type="button"
          class="doc-tag-menu-link"
          @click="emit('style', { icon: null })"
        >
          Remove icon
        </button>
      </div>
      <div class="doc-tag-menu-row">
        <span class="doc-tag-menu-label">Colour</span>
        <ColorSwatches
          :model-value="tagStyle?.color ?? null"
          :label="`Colour of #${tag}`"
          @update:model-value="emit('style', { color: $event })"
        />
      </div>
      <p class="doc-tag-menu-note">Applies to #{{ tag }} on every document.</p>
      <button type="button" class="doc-tag-menu-remove" @click="remove">
        Remove from this document
      </button>
    </div>
  </span>
</template>

<style scoped>
.doc-tag {
  position: relative;
  display: inline-flex;
  align-items: center;
  height: 24px;
  border-radius: 6px;
  background: var(--bg-input);
  color: var(--text-secondary);
  font-size: 12px;
}

/* A styled tag is tinted with its colour, mixed into the theme's own
   surface and text so it stays readable in light and dark. */
.doc-tag.colored {
  background: color-mix(in srgb, var(--tag-color) 16%, var(--bg-card));
  color: color-mix(in srgb, var(--tag-color) 72%, var(--text-primary));
}

.doc-tag-main,
.doc-tag-remove {
  display: inline-flex;
  align-items: center;
  height: 100%;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.doc-tag-main {
  gap: 4px;
  padding: 0 2px 0 8px;
  border-radius: 6px 0 0 6px;
}

.doc-tag-hash {
  opacity: 0.6;
}

.doc-tag-icon {
  font-size: 12px;
  line-height: 1;
}

.doc-tag-remove {
  padding: 0 5px 0 2px;
  border-radius: 0 6px 6px 0;
  opacity: 0.55;
}

.doc-tag-remove .material-symbols-outlined {
  font-size: 13px;
}

.doc-tag-main:hover,
.doc-tag-remove:hover {
  color: var(--text-primary);
  opacity: 1;
}

.doc-tag-main:focus-visible,
.doc-tag-remove:focus-visible,
.doc-tag-menu-link:focus-visible,
.doc-tag-menu-remove:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.doc-tag-menu {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: var(--z-popover);
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: max-content;
  max-width: min(300px, calc(100vw - 48px));
  padding: 12px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background: var(--bg-dialog);
  box-shadow: var(--shadow-md);
  color: var(--text-primary);
  font-size: 13px;
}

.doc-tag-menu-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 26px;
}

.doc-tag-menu-label {
  width: 52px;
  flex-shrink: 0;
  color: var(--text-secondary);
}

.doc-tag-icon-picker :deep(.composer-emoji-btn) {
  width: 28px;
  height: 28px;
  padding: 0;
  border-radius: 6px;
  background: var(--bg-input);
  font-size: 15px;
}

.doc-tag-icon-picker :deep(.composer-emoji-popover) {
  top: calc(100% + 6px);
  bottom: auto;
  left: 0;
  right: auto;
  width: min(320px, calc(100vw - 64px));
}

.doc-tag-menu-link,
.doc-tag-menu-remove {
  border: 0;
  background: none;
  font: inherit;
  cursor: pointer;
}

.doc-tag-menu-link {
  padding: 2px 4px;
  border-radius: 4px;
  color: var(--text-secondary);
  font-size: 12px;
}

.doc-tag-menu-link:hover {
  color: var(--text-primary);
}

.doc-tag-menu-note {
  margin: 0;
  color: var(--text-secondary);
  font-size: 12px;
}

.doc-tag-menu-remove {
  align-self: stretch;
  margin: 0 -6px -4px;
  padding: 6px;
  border-top: 1px solid var(--border-color);
  border-radius: 0 0 6px 6px;
  color: var(--danger);
  text-align: left;
}

.doc-tag-menu-remove:hover {
  background: var(--danger-soft);
}
</style>
