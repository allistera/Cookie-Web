import { onBeforeUnmount, ref, watch } from 'vue'
import { useToastStore } from '../../stores/toasts'
import { fetchFeedItems, startOfTodayIso, updateFeedItem } from './rssFeeds'

// Owned by one Feed mount, like useReadLater. Loads today's posts from
// followed RSS/Atom feeds while Today is visible, and marks individual posts
// done without touching email state.
export function useRssFeedItems(props) {
  const toasts = useToastStore()
  const items = ref([])
  const loading = ref(false)
  const failed = ref(false)
  const pending = ref(new Set())
  const session = new AbortController()
  let read = null

  onBeforeUnmount(() => {
    session.abort()
    read?.abort()
  })

  async function load() {
    read?.abort()
    if (props.savedOnly) {
      loading.value = false
      failed.value = false
      return
    }
    read = new AbortController()
    const { signal } = read
    loading.value = true
    failed.value = false
    try {
      const next = await fetchFeedItems({ since: startOfTodayIso(), signal })
      if (!signal.aborted) items.value = next
    } catch {
      if (!signal.aborted) failed.value = true
    } finally {
      if (!signal.aborted) loading.value = false
    }
  }

  watch(
    () => props.savedOnly,
    () => {
      void load()
    },
    { immediate: true },
  )

  async function markDone(item) {
    if (!item || item.isDone || pending.value.has(item.id)) return
    const nextPending = new Set(pending.value)
    nextPending.add(item.id)
    pending.value = nextPending
    const previous = { isDone: item.isDone, isRead: item.isRead }
    items.value = items.value.map((candidate) =>
      candidate.id === item.id ? { ...candidate, isDone: true, isRead: true } : candidate,
    )
    try {
      const updated = await updateFeedItem(item.id, { isDone: true }, session.signal)
      if (updated && !session.signal.aborted) {
        items.value = items.value.map((candidate) =>
          candidate.id === item.id ? updated : candidate,
        )
      }
    } catch {
      if (!session.signal.aborted) {
        items.value = items.value.map((candidate) =>
          candidate.id === item.id ? { ...candidate, ...previous } : candidate,
        )
        toasts.notify('Could not mark this post done. Try again.', 'error')
      }
    } finally {
      const after = new Set(pending.value)
      after.delete(item.id)
      pending.value = after
    }
  }

  return { items, loading, failed, pending, load, markDone }
}
