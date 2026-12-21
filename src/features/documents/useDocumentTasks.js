import { onBeforeUnmount, onMounted } from 'vue'
import { subscribeTaskMutations } from '../tasks/taskMutationRefresh'
import { useTaskItemsStore } from '../../stores/taskItems'

// A document can contain several independent task views. Listen to the
// shared store's writes without replacing the Tasks screen's loaded list.
// Pick up changes from other clients on return and every five minutes.
export function useDocumentTasks(refresh, options) {
  const tasks = useTaskItemsStore()
  const stop = subscribeTaskMutations(tasks, refresh, options)
  let timer
  let lastRefresh = 0
  function refreshVisible() {
    // Switching tabs can send both visibilitychange and focus together.
    if (document.visibilityState !== 'visible' || Date.now() - lastRefresh < 1000) return
    lastRefresh = Date.now()
    refresh()
  }
  onMounted(() => {
    timer = setInterval(refreshVisible, 300_000)
    document.addEventListener('visibilitychange', refreshVisible)
    window.addEventListener('focus', refreshVisible)
  })
  onBeforeUnmount(() => {
    stop()
    clearInterval(timer)
    document.removeEventListener('visibilitychange', refreshVisible)
    window.removeEventListener('focus', refreshVisible)
  })
  return tasks
}
