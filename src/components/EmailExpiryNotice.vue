<script setup>
import { ref, watch } from 'vue'

const props = defineProps({
  expiresAt: { type: String, required: true },
  email: { type: Object, default: null },
})
const day = 86400000
const notice = ref('')
watch(
  () => props.expiresAt,
  (value, _, onCleanup) => {
    const deadline = Date.parse(value)
    let timer
    function refresh() {
      const remaining = deadline - Date.now()
      if (!Number.isFinite(remaining)) {
        notice.value = ''
        return
      }
      if (remaining <= 0) {
        notice.value = 'Will be deleted shortly'
        return
      }
      const days = Math.ceil(remaining / day)
      notice.value = `Will be deleted in ${days} ${days === 1 ? 'day' : 'days'}`
      timer = setTimeout(refresh, remaining - (days - 1) * day)
    }
    refresh()
    onCleanup(() => clearTimeout(timer))
  },
  { immediate: true },
)
</script>

<template>
  <p
    v-if="notice && !email?.starred && !email?.isArchived && !email?.isSpam"
    class="expiry-notice"
    role="status"
  >
    <span class="material-symbols-outlined" aria-hidden="true">schedule</span>
    <time :datetime="expiresAt" :title="new Date(expiresAt).toLocaleString()">{{ notice }}</time>
  </p>
</template>

<style scoped>
.expiry-notice {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 8px 0 16px;
  padding: 9px 12px;
  background: var(--accent-soft);
  border-radius: 8px;
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 500;
}
.material-symbols-outlined {
  font-size: 18px;
  color: var(--text-blue);
}
</style>
