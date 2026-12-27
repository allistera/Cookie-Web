import { onScopeDispose, toValue, watch } from 'vue'

import { useBucketsStore } from '../stores/buckets'
import { useToastStore } from '../stores/toasts'

let nextToken = 0

function candidateKey(item) {
  if (!item) return ''
  const meta = item.meta
  return `${item.kind}|${item.id}|${item.title}|${meta ? JSON.stringify(meta) : ''}`
}

// Registers what the calling view has open as the thing 'b' would pin.
// `source` returns a bucket item (lib/bucketItems.js) or null; it is watched
// via a flat key so a renamed document or a closed reader updates the candidate
// without deep reactive traversal. Leaving the view clears only its own
// registration.
export function useBucketCandidate(source) {
  const store = useBucketsStore()
  const token = `candidate-${++nextToken}`
  watch(
    () => candidateKey(toValue(source)),
    () => {
      const item = toValue(source)
      if (item) store.setCandidate(token, item)
      else store.clearCandidate(token)
    },
    { immediate: true },
  )
  onScopeDispose(() => store.clearCandidate(token))
}

// Pins an item (the candidate unless one is given), or unpins it when it is
// already in the bucket, and says so in a toast whose Undo reverses it.
export function useBucketPin() {
  const store = useBucketsStore()
  const toasts = useToastStore()
  return function pin(item = store.candidate) {
    const result = store.togglePin(item)
    if (!result) return null
    const undo = { label: 'Undo', run: () => store.togglePin(item) }
    if (result === 'pinned') toasts.notify('Pinned to the bucket.', 'success', undo)
    else toasts.notify('Removed from the bucket.', 'info', undo)
    return result
  }
}
