<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import { EXPIRY_TYPES, expiryLabel, isKept, keepMessage, refreshExpiry } from '../lib/emailExpiry'
import { useInboxStore } from '../stores/inbox'

// Says when Email Expiry will delete a message, and offers to keep it. The
// date comes with the message's body and is asked for again whenever the
// notice is shown; the Worker sends none for mail that will not be deleted.
const props = defineProps({
  messageId: { type: String, required: true },
  // Starred mail never expires. The body still holds the date it had before.
  starred: { type: Boolean, default: false },
})

const store = useInboxStore()
const now = ref(Date.now())
const timer = setInterval(() => {
  now.value = Date.now()
}, 60_000)
onBeforeUnmount(() => clearInterval(timer))

const body = computed(() => store.messageBodyById(props.messageId))
const label = computed(() =>
  props.starred || isKept(store, props.messageId)
    ? ''
    : expiryLabel(body.value?.expiresAt, now.value),
)
watch(
  () => props.messageId,
  // A body still on its way brings its own date.
  (id) => store.messageBodyById(id) && void refreshExpiry(store, id),
  { immediate: true },
)
const typeName = computed(
  () => EXPIRY_TYPES.find((type) => type.id === body.value?.expiryType)?.name,
)

const saving = ref(false)
async function keep() {
  saving.value = true
  await keepMessage(store, props.messageId)
  saving.value = false
}
</script>

<template>
  <div v-if="label" class="ni-expiry-notice">
    <span class="material-symbols-outlined" aria-hidden="true">schedule</span>
    <span class="ni-expiry-text"
      >{{ label }}<template v-if="typeName"> · {{ typeName }}</template></span
    >
    <button
      type="button"
      class="ni-expiry-keep"
      title="Never delete this email automatically"
      :disabled="saving"
      @click="keep"
    >
      Keep
    </button>
  </div>
</template>
