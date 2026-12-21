<script setup>
import { onMounted, ref } from 'vue'

import { markdownToDocumentBlocks } from '../features/documents/documentMarkdown'
import { useToastStore } from '../stores/toasts'

const emit = defineEmits(['insert', 'cancel'])
const toasts = useToastStore()
const markdownInput = ref(null)
const markdownSource = ref('')

onMounted(() => markdownInput.value.focus())

function submit() {
  if (!markdownSource.value.trim()) return
  let blocks
  try {
    blocks = markdownToDocumentBlocks(markdownSource.value)
  } catch {
    toasts.notify('Could not format this Markdown.', 'error')
    return
  }
  if (!blocks.length) {
    toasts.notify('This Markdown has no visible content to insert.', 'error')
    return
  }
  emit('insert', blocks)
}
</script>

<template>
  <form
    class="markdown-import"
    aria-label="Paste Markdown"
    @submit.prevent="submit"
    @keydown.escape.stop="emit('cancel')"
  >
    <label>
      Markdown to append
      <textarea ref="markdownInput" v-model="markdownSource" name="markdown" rows="6" required />
    </label>
    <button type="submit" class="export-button" :disabled="!markdownSource.trim()">
      Format and insert
    </button>
    <button type="button" class="export-button" @click="emit('cancel')">Cancel</button>
  </form>
</template>

<style scoped>
.markdown-import {
  max-width: 720px;
  margin: 0 auto 16px;
}

.markdown-import textarea {
  display: block;
  width: 100%;
  box-sizing: border-box;
  margin: 4px 0 8px;
  padding: 8px;
  resize: vertical;
  font: inherit;
  color: var(--text-primary);
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: 6px;
}
</style>
