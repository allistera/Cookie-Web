<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useTaskItemsStore } from '../stores/taskItems'

const emit = defineEmits(['close', 'created', 'manual'])
const items = useTaskItemsStore()
const dialog = ref(null)
const input = ref(null)
const text = ref('')
const generateSubtasks = ref(true)
const saving = ref(false)
const error = ref('')
const showHint = ref(true)
let hintTimeout
let previousFocus

function close() {
  if (!saving.value) emit('close')
}

function openManual() {
  if (!saving.value) emit('manual')
}

async function submit() {
  if (saving.value || !text.value.trim()) return
  saving.value = true
  error.value = ''
  try {
    const item = await items.generateItem(text.value.trim(), generateSubtasks.value)
    emit('created', item)
  } catch (failure) {
    error.value = failure.userMessage || 'Could not create your task. Please try again.'
  } finally {
    saving.value = false
    // A disabled input cannot take focus until Vue re-enables it.
    await nextTick()
    input.value?.focus()
  }
}

onMounted(() => {
  previousFocus = document.activeElement
  dialog.value.showModal()
  input.value.focus()
  hintTimeout = setTimeout(() => {
    showHint.value = false
  }, 5000)
})
onBeforeUnmount(() => {
  clearTimeout(hintTimeout)
  dialog.value?.close()
  previousFocus?.focus?.()
})
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="ai-task-dialog"
      aria-label="AI Task"
      :aria-busy="saving"
      @cancel.prevent="close"
      @click="$event.target === dialog && close()"
    >
      <form class="ai-task-form" @submit.prevent="submit">
        <div class="ai-task-prompt">
          <span class="material-symbols-outlined" aria-hidden="true">auto_awesome</span>
          <input
            ref="input"
            v-model="text"
            aria-label="Describe your task"
            :aria-describedby="saving || showHint ? 'ai-task-status' : undefined"
            placeholder="Plan day trip to London"
            maxlength="1000"
            autocomplete="off"
            data-1p-ignore
            :disabled="saving"
            @keydown.enter="($event.isComposing || saving) && $event.preventDefault()"
          />
          <label class="ai-task-subtasks">
            <input v-model="generateSubtasks" type="checkbox" :disabled="saving" />
            Generate Sub-Tasks
          </label>
          <button v-if="text.trim()" type="submit" aria-label="Create AI task" :disabled="saving">
            <span class="material-symbols-outlined" aria-hidden="true">arrow_upward</span>
          </button>
          <button type="button" aria-label="Close AI Task" :disabled="saving" @click="close">
            <span class="material-symbols-outlined" aria-hidden="true">close</span>
          </button>
        </div>
        <p v-if="saving || showHint" id="ai-task-status" class="ai-task-status" role="status">
          <template v-if="saving">
            {{ generateSubtasks ? 'Creating your task and subtasks' : 'Creating your task'
            }}<span class="ai-task-dots" aria-hidden="true"
              ><span>.</span><span>.</span><span>.</span></span
            >
          </template>
          <template v-else>Describe a task. Press Enter to create it in Inbox.</template>
        </p>
        <p v-if="error" class="ai-task-error" role="alert">{{ error }}</p>
        <button type="button" class="ai-task-manual" :disabled="saving" @click="openManual">
          Manual
        </button>
      </form>
    </dialog>
  </Teleport>
</template>

<style scoped>
.ai-task-dialog {
  width: min(760px, calc(100vw - 40px));
  max-width: none;
  margin: auto;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  overflow: visible;
}
.ai-task-dialog::backdrop {
  background: rgb(30 35 45 / 18%);
  -webkit-backdrop-filter: blur(8px);
  backdrop-filter: blur(8px);
}
.ai-task-prompt {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 18px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--bg-dialog) 88%, #a9c1ed);
  box-shadow: 0 12px 50px rgb(0 0 0 / 12%);
}
.ai-task-prompt > span {
  font-size: 24px;
  color: var(--text-secondary);
}
.ai-task-prompt > input {
  flex: 1;
  min-width: 0;
  padding: 6px 0;
  border: 0;
  outline: none;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 15px;
}
.ai-task-prompt:focus-within {
  outline: 2px solid var(--accent);
  outline-offset: 3px;
}
.ai-task-prompt > input::placeholder {
  color: var(--text-secondary);
}
.ai-task-subtasks {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex-shrink: 0;
  padding: 6px 0;
  color: var(--text-secondary);
  font-size: 13px;
  cursor: pointer;
}
.ai-task-subtasks input {
  margin: 0;
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
  cursor: inherit;
}
.ai-task-subtasks:has(:disabled) {
  opacity: 0.6;
  cursor: wait;
}
.ai-task-prompt button {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}
.ai-task-prompt button:hover:not(:disabled) {
  background: var(--bg-hover);
}
.ai-task-prompt button:disabled {
  opacity: 0.4;
  cursor: wait;
}
.ai-task-status,
.ai-task-error {
  width: fit-content;
  max-width: 100%;
  box-sizing: border-box;
  margin: 10px auto 0;
  padding: 8px 14px;
  border-radius: var(--radius-card);
  background: var(--bg-dialog);
  font-size: 14px;
  text-align: center;
}
.ai-task-error {
  color: var(--danger);
}
.ai-task-manual {
  display: block;
  margin: 10px auto 0;
  padding: 6px 14px;
  border: 0;
  border-radius: var(--radius-card);
  background: var(--bg-dialog);
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}
.ai-task-manual:hover:not(:disabled) {
  color: var(--text-primary);
}
.ai-task-manual:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.ai-task-manual:disabled {
  opacity: 0.4;
  cursor: wait;
}
.ai-task-dots span {
  animation: ai-task-dot 1.2s infinite both;
}
.ai-task-dots span:nth-child(2) {
  animation-delay: 0.2s;
}
.ai-task-dots span:nth-child(3) {
  animation-delay: 0.4s;
}
@keyframes ai-task-dot {
  0%,
  80%,
  100% {
    opacity: 0.2;
  }
  40% {
    opacity: 1;
  }
}
@media (prefers-reduced-motion: reduce) {
  .ai-task-dots span {
    animation: none;
  }
}
@media (max-width: 600px) {
  .ai-task-prompt {
    flex-wrap: wrap;
    gap: 8px;
    padding: 10px 12px;
    border-radius: 24px;
  }
  .ai-task-subtasks {
    order: 1;
    flex-basis: 100%;
    padding-left: 32px;
  }
}
</style>
