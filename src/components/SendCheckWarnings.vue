<script setup>
import { onMounted, ref } from 'vue'

defineProps({
  warnings: { type: Array, required: true },
  sendLabel: { type: String, default: 'Send anyway' },
  disabled: Boolean,
  // The questions a reply leaves open can be shown in the email it answers.
  showsQuestions: Boolean,
})
const emit = defineEmits(['send', 'dismiss', 'show'])

// Focus lands on the safe choice, so a second Enter does not send.
const keepEditingRef = ref(null)
onMounted(() => keepEditingRef.value?.focus())
</script>

<template>
  <section
    class="send-checks"
    role="alert"
    aria-label="Check before sending"
    @keydown.esc.stop="emit('dismiss')"
  >
    <strong>Check before sending</strong>
    <ul>
      <li v-for="warning in warnings" :key="warning.text" :data-kind="warning.kind">
        <button
          v-if="showsQuestions && warning.kind === 'question'"
          type="button"
          class="send-checks-question"
          title="Show in the email"
          @click="emit('show', warning.index)"
        >
          {{ warning.text }}
        </button>
        <template v-else>{{ warning.text }}</template>
      </li>
    </ul>
    <div class="send-checks-actions">
      <button ref="keepEditingRef" type="button" class="btn btn-primary" @click="emit('dismiss')">
        Keep editing
      </button>
      <button type="button" class="btn btn-text" :disabled="disabled" @click="emit('send')">
        {{ sendLabel }}
      </button>
    </div>
  </section>
</template>

<style scoped>
.send-checks {
  padding: 12px;
  border: 1px solid var(--schedule-line);
  border-radius: var(--radius-control);
  background: var(--bg-card);
  color: var(--text-primary);
  font-size: 13px;
}

.send-checks ul {
  max-height: 160px;
  margin: 6px 0 10px;
  padding-left: 18px;
  overflow-y: auto;
}

.send-checks li {
  margin: 4px 0;
  overflow-wrap: anywhere;
}

.send-checks-question {
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  text-decoration: underline dotted;
  text-underline-offset: 3px;
  cursor: pointer;
}

.send-checks-question:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 2px;
  border-radius: 2px;
}

.send-checks-actions {
  display: flex;
  gap: 8px;
}
</style>
