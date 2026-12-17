<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'

import { EXPIRY_TYPES, expiryLabel } from '../lib/emailExpiry'
import { useInboxStore } from '../stores/inbox'

// Says when Email Expiry will delete a message, and offers to keep it. The
// date comes with the message's body; the Worker sends none for mail that
// will not be deleted.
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
const label = computed(() => (props.starred ? '' : expiryLabel(body.value?.expiresAt, now.value)))
const typeName = computed(
  () => EXPIRY_TYPES.find((type) => type.id === body.value?.expiryType)?.name,
)

const saving = ref(false)
async function keep() {
  saving.value = true
  await store.keepMessage(props.messageId)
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
