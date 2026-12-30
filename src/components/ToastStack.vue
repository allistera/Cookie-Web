<script setup>
import { ref, watch } from 'vue'
import { useInboxStore } from '../stores/inbox'
import { useToastStore } from '../stores/toasts'

const store = useInboxStore()
const toastStore = useToastStore()

// Undo-send toast: hovering pauses the countdown and reveals the Undo button;
// leaving resumes it. Undo cancels the send and reopens the composer.
const undoSendHover = ref(false)

watch(
  () => Boolean(store.pendingSend),
  (hasPending) => {
    if (!hasPending) undoSendHover.value = false
  },
)

function onUndoSendEnter() {
  undoSendHover.value = true
  store.pausePendingSend()
}

function onUndoSendLeave() {
  undoSendHover.value = false
  store.resumePendingSend()
}

function undoSend() {
  undoSendHover.value = false
  store.undoPendingSend()
}
</script>

<template>
  <div class="toast-container" role="status" aria-live="polite">
    <Transition name="toast">
      <!-- aria-live="off": the countdown re-renders every second and would
           otherwise be read out on every tick. The Undo button stays
           mounted for the whole countdown (main.css reveals it on hover or
           focus) so it can be tabbed to. -->
      <div
        v-if="store.pendingSend"
        class="toast undo-send-toast"
        :class="{ expanded: undoSendHover }"
        aria-live="off"
        @mouseenter="onUndoSendEnter"
        @mouseleave="onUndoSendLeave"
        @focusin="onUndoSendEnter"
        @focusout="onUndoSendLeave"
      >
        <span class="toast-message">Sending in {{ store.pendingSend.secondsLeft }}</span>
        <button class="undo-send-btn" @click="undoSend">Undo</button>
      </div>
    </Transition>
    <TransitionGroup name="toast">
      <div
        v-for="toast in toastStore.toasts"
        :key="toast.id"
        class="toast"
        :class="`toast-${toast.kind}`"
        :role="toast.kind === 'error' ? 'alert' : null"
        :aria-live="toast.kind === 'error' ? 'assertive' : null"
      >
        <span class="toast-message">{{ toast.message }}</span>
        <button
          v-if="toast.action"
          class="toast-action"
          @click="toastStore.runToastAction(toast.id)"
        >
          {{ toast.action.label }}
        </button>
        <button
          class="toast-close"
          title="Dismiss"
          aria-label="Dismiss notification"
          @click="toastStore.dismissToast(toast.id)"
        >
          <span class="material-symbols-outlined">close</span>
        </button>
      </div>
    </TransitionGroup>
  </div>
</template>
