import { computed, ref, shallowRef, watch } from 'vue'

import { MESSAGES_API_URL } from '../lib/apiWorkers'
import { useInboxStore } from '../stores/inbox'
import { isWithheld } from '../stores/messageUpdates'

// Recorded marks are kept by thread id, apart from the cached bodies: a body
// requested before its conversation was marked lands with the old mark, and
// would otherwise bring read messages back as new.
const marksByStore = new WeakMap()

// What arrived in the open conversation since its owner last read it. The
// Worker keeps how far they have read (threads.read_through_at) as the arrival
// time of the newest message shown to them. Opening a conversation takes that
// mark as it stood and then moves it on, so the changes stay put until the
// reader moves to another email. `onOpen` gets the changed messages then,
// latest first.
//
// Arrival times are UTC text of one fixed width with microseconds, which a
// Date would round away, so they are compared as text.
export function useThreadChanges({ onOpen }) {
  const store = useInboxStore()
  if (!marksByStore.has(store)) marksByStore.set(store, new Map())
  const marks = marksByStore.get(store)
  const readThrough = ({ threadId, threadReadThrough = '' }) => {
    const recorded = marks.get(threadId) ?? ''
    return recorded > threadReadThrough ? recorded : threadReadThrough
  }
  // { id, since } of the open email once its conversation has loaded.
  const opened = shallowRef(null)
  const changesOnly = ref(true)

  // Nothing is new in a conversation read for the first time, and what the
  // owner sent themselves is not news to them.
  const changedMessages = computed(() => {
    const since = opened.value?.since
    if (!since) return []
    return store.openEmailConversation.filter(
      (message) => !message.is_sent && message.received_at > since,
    )
  })

  async function markRead(id, body) {
    // Only as far as was loaded: a reply that lands while the conversation is
    // open is still new next time. An older Worker sends no arrival times.
    const through = (body.thread ?? []).reduce(
      (latest, { received_at }) => (received_at > latest ? received_at : latest),
      '',
    )
    if (through <= readThrough(body)) return
    const generation = store.composeGeneration
    try {
      const headers = await store.authHeaders({ 'Content-Type': 'application/json' })
      if (generation !== store.composeGeneration) return
      const response = await fetch(`${MESSAGES_API_URL}/messages`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ id, action: 'read_thread', read_through: through }),
      })
      if (!response.ok) throw new Error(`POST /messages responded ${response.status}`)
      // Responses can land out of order; the mark only moves forward.
      if (through > (marks.get(body.threadId) ?? '')) marks.set(body.threadId, through)
    } catch (error) {
      // The same changes show again next time, which needs no interruption.
      if (generation === store.composeGeneration)
        console.error('Failed to record the conversation as read:', error)
    }
  }

  watch(
    () => [store.openEmailId, store.messageBodies.get(store.openEmailId)],
    ([id, body]) => {
      if (opened.value && opened.value.id === id) return
      opened.value = null
      changesOnly.value = true
      if (!id || !body?.threadId || isWithheld(store.openEmail)) return
      opened.value = { id, since: readThrough(body) }
      onOpen(changedMessages.value)
      void markRead(id, body)
    },
    { immediate: true },
  )

  return { changedMessages, changesOnly }
}
