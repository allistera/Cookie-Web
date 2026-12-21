import { defineStore } from 'pinia'
import { ref } from 'vue'

// Toast notifications for the whole app. Any feature reports through
// notify() without depending on the mail store; App.vue renders the list.
// A setup store: it is in the entry, and this form minifies smaller.
export const useToastStore = defineStore('toasts', () => {
  const toasts = ref([])
  let nextToastId = 1

  // `action` is { label, run, undo? } for a toast with a button;
  // `undo: false` marks one that undoes nothing (Open, say); `timeout` keeps
  // a toast that asks for something up longer than the usual 4 seconds.
  const notify = (message, kind = 'info', action) => {
    const id = nextToastId++
    const toast = { id, message, kind }
    if (action) toast.action = action
    toasts.value.push(toast)
    setTimeout(() => dismissToast(id), action?.timeout ?? 4000)
    return id
  }

  const dismissToast = (id) => {
    const index = toasts.value.findIndex((t) => t.id === id)
    if (index > -1) toasts.value.splice(index, 1)
  }

  const runToastAction = async (id) => {
    const toast = toasts.value.find((item) => item.id === id)
    if (!toast?.action) return
    dismissToast(id)
    await toast.action.run()
  }

  return { toasts, notify, dismissToast, runToastAction }
})
