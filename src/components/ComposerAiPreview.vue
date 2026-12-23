<script setup>
defineProps({
  preview: { type: String, default: '' },
  loading: Boolean,
  highlighted: Boolean,
  disabled: Boolean,
})
defineEmits(['close', 'insert'])
</script>
<template>
  <aside class="composer-ai-sidebar active" aria-label="Cookie AI">
    <div class="gemini-draft-header">
      <div class="gemini-badge">
        <span class="material-symbols-outlined gemini-color font-sm">auto_awesome</span>
        <span>Cookie AI</span>
      </div>
      <button
        class="composer-icon-btn"
        title="Close Cookie AI"
        aria-label="Close Cookie AI"
        type="button"
        @click="$emit('close')"
      >
        <span class="material-symbols-outlined">close</span>
      </button>
    </div>
    <div
      class="gemini-draft-preview"
      role="status"
      :aria-busy="loading"
      :class="{ 'typing-cursor': loading }"
    >
      {{ loading ? 'Drafting…' : preview || 'Your generated draft will appear here for review.' }}
    </div>
    <div class="gemini-draft-actions">
      <button
        class="btn btn-primary composer-send-btn"
        :class="{ highlighted }"
        type="button"
        :disabled="disabled || loading || !preview"
        @click="$emit('insert')"
      >
        Insert
      </button>
    </div>
  </aside>
</template>
