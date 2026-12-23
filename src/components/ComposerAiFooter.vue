<script setup>
import { ref, watch } from 'vue'

const props = defineProps({
  label: { type: String, default: 'Describe your message' },
  disabled: Boolean,
})
const open = defineModel('open', { type: Boolean, required: true })
const instruction = defineModel({ type: String, required: true })
const emit = defineEmits(['generate'])
const aiPromptRef = ref(null)
watch(aiPromptRef, (input) => input?.focus(), { flush: 'post' })

function submit(event) {
  if (!event.isComposing && !props.disabled && instruction.value.trim()) emit('generate')
}
</script>
<template>
  <div>
    <div v-if="open" class="composer-ai-inline">
      <span class="material-symbols-outlined gemini-color" aria-hidden="true">auto_fix_high</span>
      <input
        ref="aiPromptRef"
        v-model="instruction"
        class="composer-ai-inline-input"
        maxlength="1000"
        :placeholder="label"
        :aria-label="label"
        :disabled="disabled"
        @keydown.enter.prevent.stop="submit"
        @keydown.escape.stop="open = false"
      />
      <button
        type="button"
        class="composer-icon-btn composer-ai-close"
        title="Back to send options"
        aria-label="Close Cookie AI prompt"
        @click="open = false"
      >
        <span class="material-symbols-outlined">close</span>
      </button>
    </div>
    <template v-else>
      <slot />
      <div class="composer-ai-actions">
        <slot name="before-toggle" />
        <button
          type="button"
          class="composer-ai-toggle"
          title="Write with Cookie AI"
          aria-label="Write with Cookie AI"
          @click="open = true"
          :disabled="disabled"
        >
          <span class="material-symbols-outlined gemini-color" aria-hidden="true"
            >auto_fix_high</span
          >
        </button>
      </div>
    </template>
  </div>
</template>
