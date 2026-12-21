import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { api } from '../../lib/api'
import { MESSAGES_API_URL } from '../../lib/apiWorkers'
import { useToastStore } from '../../stores/toasts'

const messages = api(MESSAGES_API_URL)
const path = '/messages/read-later'

// Owned by one Feed mount, keyed to the signed-in session. Today asks only
// about its loaded issues. Read Later pages the full list, newest saves first.
export function useReadLater(props) {
  const toasts = useToastStore()
  const items = ref([])
  const loading = ref(false)
  const changing = ref(false)
  const failed = ref(false)
  const nextCursor = ref(null)
  const selection = computed(() =>
    props.savedOnly ? null : props.emails.map((email) => email.id).join(','),
  )
  const session = new AbortController()
  let read
  let refreshAfterChange = false
  onBeforeUnmount(() => {
    session.abort()
    read?.abort()
  })

  async function load(cursor = null) {
    read?.abort()
    read = new AbortController()
    const { signal } = read
    loading.value = true
    failed.value = false
    const ids = selection.value?.split(',').filter(Boolean)
    try {
      if (!ids) {
        const data = await messages.get(path, { params: { cursor }, signal })
        if (signal.aborted) return
        items.value = cursor ? [...items.value, ...data.items] : data.items
        nextCursor.value = data.nextCursor
      } else {
        const saved = []
        while (ids.length && !signal.aborted) {
          const batch = ids.splice(0, 50).join(',')
          do {
            const data = await messages.get(path, { params: { messages: batch, cursor }, signal })
            if (signal.aborted) return
            saved.push(...data.items)
            cursor = data.nextCursor
          } while (cursor)
        }
        if (!signal.aborted) items.value = saved
      }
    } catch {
      if (!signal.aborted) failed.value = true
    } finally {
      if (!signal.aborted) loading.value = false
    }
  }

  watch(
    selection,
    () => {
      items.value = []
      nextCursor.value = null
      failed.value = false
      if (changing.value) refreshAfterChange = true
      else load()
    },
    { immediate: true },
  )

  const bookmarks = computed(
    () => new Map(items.value.map((item) => [item.messageId + ':' + item.url, item])),
  )
  function saved(messageId, url = '') {
    return bookmarks.value.get(messageId + ':' + url)
  }

  async function toggle(messageId, article) {
    if (loading.value || changing.value) return
    const current = saved(messageId, article?.url)
    const { signal } = session
    changing.value = true
    try {
      if (current) {
        await messages.delete(path, { params: { id: current.id }, signal })
        items.value = items.value.filter((item) => item.id !== current.id)
      } else {
        const body = article ? { messageId, title: article.title, url: article.url } : { messageId }
        const { item } = await messages.post(path, { body, signal })
        if (!signal.aborted && !refreshAfterChange) items.value.unshift(item)
      }
    } catch {
      if (!signal.aborted)
        toasts.notify(
          current
            ? 'Could not remove from Read Later. Try again.'
            : 'Could not save to Read Later. Try again.',
          'error',
        )
    } finally {
      changing.value = false
      if (!signal.aborted && refreshAfterChange) {
        refreshAfterChange = false
        load()
      }
    }
  }

  return { items, loading, changing, failed, nextCursor, load, saved, toggle }
}
