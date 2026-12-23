import { computed, onUnmounted, ref, watch } from 'vue'
import { TASKS_CALENDAR_ID } from '../features/calendar/taskCalendarItems'
import { subscribeTaskMutations } from '../features/tasks/taskMutationRefresh'
import { MESSAGES_API_URL } from '../lib/apiWorkers'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { useTaskItemsStore } from '../stores/taskItems'
import { calendarOwnerSession } from './calendarOwner'

// The docked calendar can stay open while the mail view changes a promise.
const revision = ref(0)
export function commitmentsChanged() {
  revision.value++
}

// Read saved promises only. Scanning mail stays with Commitments and AI Today.
export function useDatedCommitments({ enabled = () => true, refreshOnFocus = true } = {}) {
  const tasks = useTaskItemsStore()
  const rows = ref([])
  let controller

  async function refresh() {
    if (!enabled()) return
    controller?.abort()
    controller = new AbortController()
    const { signal } = controller
    try {
      const headers = await tasks.authHeaders()
      if (signal.aborted) return
      const data = await jsonRequest(`${MESSAGES_API_URL}/messages/commitments`, {
        ...UNTRACKED,
        headers,
        signal,
      })
      if (signal.aborted || !Array.isArray(data?.commitments)) return
      rows.value = data.commitments.filter(
        (item) => item.status === 'open' && item.dueOn && !item.taskId,
      )
    } catch {
      // Mail can be unavailable while tasks and events still work. Keep the
      // last successful read and retry when the window regains focus.
    }
  }

  watch(
    [enabled, calendarOwnerSession],
    () => {
      controller?.abort()
      rows.value = []
      void refresh()
    },
    { immediate: true, flush: 'sync' },
  )

  const unsubscribe = subscribeTaskMutations(tasks, refresh, {
    ignore: ([method, options]) => method !== 'DELETE' && !options?.body?.sourceCommitmentId,
  })
  watch(revision, refresh)
  if (refreshOnFocus) window.addEventListener('focus', refresh)
  onUnmounted(() => {
    controller?.abort()
    unsubscribe()
    window.removeEventListener('focus', refresh)
  })

  // dueOn already names a calendar day. Parsing it as midnight UTC could
  // put the promise on the previous day.
  const byDay = computed(() => {
    const days = new Map()
    for (const item of rows.value) {
      if (!days.has(item.dueOn)) days.set(item.dueOn, [])
      days.get(item.dueOn).push(item)
    }
    return days
  })
  const calendarCommitments = computed(() =>
    rows.value.map((commitment) => ({
      id: `commitment:${commitment.id}`,
      kind: 'commitment',
      commitment,
      title: `${commitment.message.is_sent ? 'You promised' : 'Waiting on others'} · ${commitment.quote}`,
      date: commitment.dueOn,
      calendar: TASKS_CALENDAR_ID,
      allDay: true,
      start: '00:00',
      duration: 1440,
    })),
  )

  function removeLinked(id) {
    rows.value = rows.value.filter((item) => item.id !== id)
  }

  return { byDay, calendarCommitments, refresh, removeLinked }
}
