import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { commitmentsChanged } from '../composables/useDatedCommitments'
import { MESSAGES_API_URL } from '../lib/apiWorkers'
import { jsonRequest } from '../lib/jsonRequest'
import { useInboxStore } from './inbox'
import { useToastStore } from './toasts'

// Completing a gathered mail task deletes it, and completing a repeating
// task advances it. Hold the write until Undo expires, even across navigation.
const UNDO_MS = 6000

export const useTodayCompletion = defineStore('todayCompletion', () => {
  const inbox = useInboxStore()
  const toasts = useToastStore()
  const pending = ref(new Set())
  const handledMessages = ref(new Set())
  const version = ref(0)
  const timers = new Map()

  watch(
    () => inbox.composeGeneration,
    () => {
      for (const [toast, timer] of timers) {
        clearTimeout(timer)
        toasts.dismissToast(toast)
      }
      timers.clear()
      pending.value.clear()
      handledMessages.value.clear()
    },
    { flush: 'sync' },
  )

  watch(
    () => inbox.digest?.created_at,
    () => handledMessages.value.clear(),
  )

  async function save(row, owner) {
    if (row.task) return inbox.completeTask(row.task.id)
    if (row.item) return inbox.completeTopicItem(row.item)
    const headers = await inbox.authHeaders({ 'Content-Type': 'application/json' })
    if (owner !== inbox.composeGeneration) return
    await jsonRequest(`${MESSAGES_API_URL}/messages/commitments`, {
      method: 'PATCH',
      headers,
      body: { id: row.commitment.id, status: 'completed' },
    })
    if (owner !== inbox.composeGeneration) return
    row.commitment.status = 'completed'
    commitmentsChanged()
  }

  function complete(row) {
    if (pending.value.has(row.key)) return
    const owner = inbox.composeGeneration
    pending.value.add(row.key)
    const toast = toasts.notify('Marked as done.', 'info', {
      label: 'Undo',
      timeout: UNDO_MS,
      run() {
        clearTimeout(timers.get(toast))
        timers.delete(toast)
        pending.value.delete(row.key)
      },
    })
    timers.set(
      toast,
      setTimeout(async () => {
        timers.delete(toast)
        if (owner !== inbox.composeGeneration) return
        try {
          await save(row, owner)
          if (owner !== inbox.composeGeneration) return
          // Don't replace a completed task or promise with the same digest
          // entry. Its underlying email remains available in Mail.
          if (row.messageId) handledMessages.value.add(row.messageId)
          version.value++
        } catch {
          if (owner === inbox.composeGeneration)
            toasts.notify('Couldn’t mark this as done. Please try again.', 'error')
        } finally {
          if (owner === inbox.composeGeneration) pending.value.delete(row.key)
        }
      }, UNDO_MS),
    )
  }
  return { pending, handledMessages, version, complete }
})
