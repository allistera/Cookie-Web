<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import {
  EXPIRY_TYPES,
  daysUntilExpiry,
  isKept,
  keepMessage,
  refreshExpiry,
} from '../features/mail/emailExpiry'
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
  if (document.visibilityState === 'visible') now.value = Date.now()
}, 60_000)
onBeforeUnmount(() => clearInterval(timer))

const body = computed(() => store.messageBodyById(props.messageId))
// Null when the email will not be deleted; 0 when it goes today.
const days = computed(() =>
  props.starred || isKept(store, props.messageId)
    ? null
    : daysUntilExpiry(body.value?.expiresAt, now.value),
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
  <div
    v-if="days !== null"
    class="ni-expiry-notice"
    :class="{ 'ni-expiry-notice--today': days === 0 }"
  >
    <span class="material-symbols-outlined" aria-hidden="true">schedule</span>
    <div class="ni-expiry-copy">
      <strong class="ni-expiry-title">{{
        days
          ? `This email will be deleted automatically in ${days} days.`
          : 'This email will be deleted automatically today.'
      }}</strong>
      <span class="ni-expiry-detail"
        ><template v-if="typeName">{{ typeName }} · </template
        ><router-link to="/settings/email-expiry">Change in Settings</router-link></span
      >
    </div>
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
