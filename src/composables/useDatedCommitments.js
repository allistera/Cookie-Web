import { computed, onUnmounted, ref, toRaw, watch } from 'vue'
import { TASKS_CALENDAR_ID } from '../features/calendar/taskCalendarItems'
import { subscribeTaskMutations } from '../features/tasks/taskMutationRefresh'
import { MESSAGES_API_URL } from '../lib/apiWorkers'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { useTaskItemsStore } from '../stores/taskItems'
import { calendarOwnerSession } from './calendarOwner'

const FOCUS_STALE_MS = 60_000

// The docked calendar can stay open while the mail view changes a promise.
const revision = ref(0)
export function commitmentsChanged() {
  revision.value++
}

// Share one commitments state per Pinia taskItems store instance so mounting
// CalendarRail alongside TodayView/TasksView/CalendarView never duplicates
// GET /messages/commitments requests, while each test Pinia stays isolated.
const sharedByStore = new WeakMap()

function stateFor(tasks) {
  const key = toRaw(tasks)
  let shared = sharedByStore.get(key)
  if (!shared) {
    shared = {
      open: ref([]),
      loading: ref(false),
      loaded: ref(false),
      failed: ref(false),
      ownerSession: calendarOwnerSession.value,
      lastFetchedAt: 0,
      controller: null,
      inFlight: null,
    }
    sharedByStore.set(key, shared)
  }
  return shared
}

// Read saved promises only. Scanning mail stays with Commitments and AI Today.
export function useDatedCommitments({ enabled = () => true, refreshOnFocus = true } = {}) {
  const tasks = useTaskItemsStore()
  const shared = stateFor(tasks)
  const { open, loading, loaded, failed } = shared
  const rows = computed(() => open.value.filter((item) => item.dueOn))

  async function refresh({ force = true } = {}) {
    if (!enabled()) return
    if (shared.ownerSession !== calendarOwnerSession.value) {
      shared.ownerSession = calendarOwnerSession.value
      shared.controller?.abort()
      shared.inFlight = null
      open.value = []
      loading.value = false
      loaded.value = false
      failed.value = false
      shared.lastFetchedAt = 0
    }
    if (!force && shared.inFlight) return shared.inFlight
    if (!force && loaded.value && Date.now() - shared.lastFetchedAt < FOCUS_STALE_MS) return

    shared.controller?.abort()
    const controller = new AbortController()
    shared.controller = controller
    const { signal } = controller
    loading.value = true
    const run = (async () => {
      try {
        const headers = await tasks.authHeaders()
        if (signal.aborted) return
        const data = await jsonRequest(`${MESSAGES_API_URL}/messages/commitments`, {
          ...UNTRACKED,
          headers,
          signal,
        })
        if (signal.aborted) return
        if (!Array.isArray(data?.commitments)) throw new Error('Invalid commitments response')
        open.value = data.commitments.filter((item) => item.status === 'open' && !item.taskId)
        loaded.value = true
        failed.value = false
        shared.lastFetchedAt = Date.now()
      } catch {
        // Mail can be unavailable while tasks and events still work. Keep the
        // last successful read and retry when the window regains focus.
        if (!signal.aborted) failed.value = true
      } finally {
        if (!signal.aborted) loading.value = false
        if (shared.inFlight === run) shared.inFlight = null
      }
    })()
    shared.inFlight = run
    return run
  }

  watch(
    [enabled, calendarOwnerSession],
    ([isEnabled, session], [, prevSession]) => {
      if (session !== prevSession) {
        shared.ownerSession = session
        shared.controller?.abort()
        shared.inFlight = null
        open.value = []
        loading.value = false
        loaded.value = false
        failed.value = false
        shared.lastFetchedAt = 0
      }
      if (isEnabled) void refresh({ force: !loaded.value })
    },
    { immediate: true, flush: 'sync' },
  )

  const unsubscribe = subscribeTaskMutations(tasks, () => refresh({ force: true }), {
    ignore: ([method, options]) => method !== 'DELETE' && !options?.body?.sourceCommitmentId,
  })
  watch(revision, () => refresh({ force: true }))
  const onFocus = () => {
    void refresh({ force: false })
  }
  if (refreshOnFocus) window.addEventListener('focus', onFocus)
  onUnmounted(() => {
    unsubscribe()
    window.removeEventListener('focus', onFocus)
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
    open.value = open.value.filter((item) => item.id !== id)
  }

  return { open, loading, loaded, failed, byDay, calendarCommitments, refresh, removeLinked }
}
