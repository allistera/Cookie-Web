import { toRaw } from 'vue'

import { deepEqual } from '../../lib/deepEqual'
import { isNetworkError } from '../../lib/connectivity'
import { cacheDocumentUpdate, offlineOwner, readOfflineCache } from '../../lib/offlineCache'
import { enqueueOutbox } from '../../lib/outbox'
// One queue per store/session. Failed payloads remain owned by this queue until
// acknowledged or explicitly saved as a copy; navigation cannot discard them.
// A save the tasks Worker cannot be reached for moves to the persistent
// outbox instead (saveState 'offline'): it survives a reload and goes out on
// reconnect through the store's replayDocumentPatch.
const DOCUMENT_PATCH = 'document-patch'
const queues = new WeakMap()
// What the editor saves through this queue. `properties` and `color` are the
// Properties panel's; they ride with the title and body so one debounce, one
// conflict check and one offline queue cover them all.
export const CONTENT_FIELDS = ['title', 'blocks', 'tabs', 'tags', 'emoji', 'properties', 'color']
function queueFor(store) {
  store = toRaw(store)
  const owner = offlineOwner()
  if (queues.get(store)?.owner !== owner) {
    clearTimeout(queues.get(store)?.timer)
    queues.set(store, {
      owner,
      pending: new Map(),
      timer: null,
      inFlight: null,
      deleted: new Set(),
    })
  }
  return queues.get(store)
}

export function scheduleContentSave(id, patch) {
  const queue = queueFor(this)
  const content = Object.fromEntries(
    CONTENT_FIELDS.filter((key) => patch[key] !== undefined).map((key) => [key, patch[key]]),
  )
  // An applied AI suggestion says so, for Version history's labels. It rides
  // with the queued entry (and an offline outbox payload) until that is sent;
  // edits merged into the same entry before then go out under it too, so
  // typing within the debounce after an apply (or kept from a failed AI save)
  // is labelled "AI suggestion". Accepted: the AI callers flush right after
  // scheduling, so the window is one request long.
  const source = patch.source === 'ai' ? { source: 'ai' } : {}
  queue.pending.set(id, { ...queue.pending.get(id), ...content, ...source })
  const row = this.documents.find((doc) => doc.id === id)
  const previous = row && { ...row }
  if (row) {
    if (content.title !== undefined) row.title = content.title
    if (content.tags !== undefined) row.tags = content.tags
    if (content.emoji !== undefined) row.emoji = content.emoji
    // The browser tints a note's entry from its list row.
    if (content.color !== undefined) row.color = content.color
  }
  if (row) this.syncDocumentPages(row, previous)
  if (this.openDoc?.id === id) Object.assign(this.openDoc, content)
  this.saveState = 'saving'
  clearTimeout(queue.timer)
  queue.timer = setTimeout(() => this.flushPendingSave(), 800)
}

export async function flushPendingSave() {
  const queue = queueFor(this)
  clearTimeout(queue.timer)
  if (queue.inFlight) return queue.inFlight
  const operation = (async () => {
    let queuedOffline = false
    while (queue.pending.size) {
      if (queue.owner !== offlineOwner()) return false
      const [id, content] = queue.pending.entries().next().value
      queue.pending.delete(id)
      const row = this.documents.find((doc) => doc.id === id)
      const updatedAt =
        this.openDoc?.id === id ? this.openDoc.updated_at || row?.updated_at : row?.updated_at
      try {
        const body = { id, ...content }
        if (updatedAt) body.updatedAt = updatedAt
        const { document } = await this.request('PATCH', { body })
        if (queue.owner !== offlineOwner()) return false
        const update = { ...document }
        const newer = queue.pending.get(id)
        for (const key of CONTENT_FIELDS) if (newer?.[key] !== undefined) delete update[key]
        // A newer metadata response can arrive before this content save.
        if (row && !(row.updated_at > document.updated_at)) {
          const previous = { ...row }
          Object.assign(row, update)
          this.syncDocumentPages(row, previous)
        }
        if (this.openDoc?.id === id && !(this.openDoc.updated_at > document.updated_at))
          Object.assign(this.openDoc, update)
        if (
          this.openDoc?.id === id &&
          content.blocks &&
          !(this.openBlocksUpdatedAt > document.updated_at)
        )
          this.openBlocksUpdatedAt = document.updated_at
        this.saveConflict = false
        // The Worker returns metadata only. Cache the acknowledged content,
        // never a newer optimistic edit that arrived during the PATCH.
        const { source: _source, ...saved } = content
        await cacheDocumentUpdate(id, { ...saved, ...document }, queue.owner)
      } catch (error) {
        // A PATCH that was in flight when its document was deleted: the edit
        // has nowhere to go, and re-queuing it would fail every later flush.
        if (queue.owner !== offlineOwner()) return false
        if (queue.deleted.has(id)) continue
        if (
          isNetworkError(error) &&
          (await queueOfflineSave(id, content, updatedAt, queue.owner))
        ) {
          queuedOffline = true
          continue
        }
        // Refused by the server, or offline with a queue that cannot be
        // written: the edit stays here, with Retry save and Save a copy.
        queue.pending.set(id, { ...content, ...queue.pending.get(id) })
        this.saveState = 'error'
        this.saveConflict = error?.status === 409
        return false
      }
    }
    if (queue.owner !== offlineOwner()) return false
    this.saveState = queuedOffline ? 'offline' : 'saved'
    return true
  })()
  queue.inFlight = operation
  try {
    return await operation
  } finally {
    if (queue.inFlight === operation) queue.inFlight = null
  }
}

// Removes a document's queued-but-unsent content (a draft acknowledged via
// saveConflictAsCopy, or an edit dropped because its row is being deleted).
// Returns what was dropped — null when nothing was pending — so a caller can
// hand the edit back to the queue if the delete that prompted this fails.
export function discardPendingSave(id) {
  const queue = queueFor(this)
  const content = queue.pending.get(id) ?? null
  queue.pending.delete(id)
  return content
}

// Hands content taken by discardPendingSave back to the queue (the delete
// that dropped it failed). Anything edited since stays on top of it.
export function restorePendingSave(id, content) {
  if (!content) return
  const queue = queueFor(this)
  queue.pending.set(id, { ...content, ...queue.pending.get(id) })
  this.saveState = 'saving'
  clearTimeout(queue.timer)
  queue.timer = setTimeout(() => this.flushPendingSave(), 800)
}

// A deleted document: drop its queued edit, and any PATCH already in flight
// for it that fails is dropped too rather than re-queued.
export function forgetDeletedDocument(id) {
  const queue = queueFor(this)
  queue.deleted.add(id)
  queue.pending.delete(id)
}

// Reopening offline overlays the queued fields on the last confirmed
// document. Leave that version intact for conflict resolution.
async function queueOfflineSave(id, content, updatedAt, owner) {
  const payload = { id, ...content }
  if (updatedAt) payload.updatedAt = updatedAt
  const cached = await readOfflineCache(`document:${id}`, owner)
  // Keep the last common version for three-way merges, separate from the
  // PATCH body. Later offline edits must not replace this baseline.
  const baseBlocks =
    content.blocks && cached?.value.updated_at === updatedAt ? cached?.value.blocks : undefined
  try {
    await enqueueOutbox({ kind: DOCUMENT_PATCH, key: id, payload, baseBlocks }, owner)
  } catch (error) {
    console.error('Failed to queue the document edit for later:', error)
    return false
  }
  return true
}

// Local block order and edits win ties. Take a remote update or deletion
// when the local block is unchanged, and keep remote additions by their
// nearest preceding shared block. Legacy documents may have no stable IDs.
export function mergeDocumentBlocks(base, local, remote) {
  const index = (blocks) => new Map(blocks.map((block) => [block.id, block]))
  if (
    ![base, local, remote].every(
      (blocks) =>
        Array.isArray(blocks) &&
        blocks.every((block) => block.id) &&
        index(blocks).size === blocks.length,
    )
  )
    return local
  const original = index(base)
  const ours = index(local)
  const theirs = index(remote)
  const additions = new Map()
  let anchor = null
  for (const block of remote) {
    if (ours.has(block.id)) anchor = block.id
    else if (!deepEqual(block, original.get(block.id))) {
      if (!additions.has(anchor)) additions.set(anchor, [])
      additions.get(anchor).push(block)
    }
  }
  const merged = [...(additions.get(null) ?? [])]
  for (const block of local) {
    const selected = deepEqual(block, original.get(block.id)) ? theirs.get(block.id) : block
    if (selected) merged.push(selected)
    merged.push(...(additions.get(block.id) ?? []))
  }
  return merged
}
