<script setup>
import { onMounted, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useAuth } from '../composables/useAuth'
import { runDesktopQuickAdd } from '../features/desktop/desktopQuickAdd'
import DesktopCalendarReporter from './DesktopCalendarReporter.vue'

const { isAuthenticated } = useAuth()
const router = useRouter()

watch(isAuthenticated, (signedIn) => {
  if (!signedIn) globalThis.__cookieDesktop?.setNextEvent?.(null)
})

async function handleQuickAdd(payload) {
  const requestId = String(payload?.requestId ?? '')
  let result
  try {
    result = await runDesktopQuickAdd(payload, {
      isAuthenticated: isAuthenticated.value,
      async getTaskItemsStore() {
        const { useTaskItemsStore } = await import('../stores/taskItems')
        return useTaskItemsStore()
      },
      async getDocumentsStore() {
        const { useDocumentsStore } = await import('../stores/documents')
        return useDocumentsStore()
      },
    })
  } catch {
    result = { ok: false, error: 'Could not save right now.' }
  }
  globalThis.__cookieDesktop?.sendQuickAddResult?.({ requestId, ...result })
}

function handleOpenPath(targetPath) {
  const path = String(targetPath ?? '').trim()
  if (!path.startsWith('/') || path.startsWith('//')) return
  if (!isAuthenticated.value) return
  void router.push(path)
}

onMounted(() => {
  globalThis.__cookieDesktop?.onQuickAdd?.(handleQuickAdd)
  globalThis.__cookieDesktop?.onOpenPath?.(handleOpenPath)
})
</script>

<template>
  <DesktopCalendarReporter v-if="isAuthenticated" />
</template>
