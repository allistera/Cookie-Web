import { toRaw } from 'vue'
import { CACHE_STORE, getOfflineDb } from './offlineDb'

// Unwrap Vue reactive proxies and drop non-cloneable function/undefined
// fields without the full JSON.parse(JSON.stringify(...)) round-trip.
export function toPlain(value) {
  const raw = toRaw(value)
  if (raw === null || raw !== Object(raw)) return raw
  if (raw instanceof Date) return raw.toISOString()
  if (Array.isArray(raw)) return raw.map((item) => toPlain(item))
  const out = {}
  for (const [key, entry] of Object.entries(raw)) {
    if (entry === undefined || entry instanceof Function) continue
    out[key] = toPlain(entry)
  }
  return out
}

// The last good server response for each list a store shows, so a request
// that fails at the network layer can fall back to what the person last saw
// instead of an empty view. Entries are keyed by the signed-in account's
// Auth0 subject, so a different account on the same browser never reads
// another's mail; logout clears the lot (clearOfflineData).
let owner = null

// Run when the signed-in account changes. Stores that load with their app
// (the Documents store and its files and templates stores, and the search
// page's) register here to drop the previous account's state, so the entry
// need not import them.
const ownerChangeHandlers = new Set()
export function onOfflineOwnerChange(handler) {
  ownerChangeHandlers.add(handler)
}

export function setOfflineOwner(sub) {
  const next = sub ? String(sub) : null
  if (next === owner) return
  owner = next
  for (const handler of ownerChangeHandlers) handler()
}

export function offlineOwner() {
  return owner ?? 'local'
}

function cacheKey(name, owner) {
  return `${owner}:${name}`
}

// Resolves { value, savedAt } or null when nothing is cached (or storage is
// unavailable).
export async function readOfflineCache(name, owner = offlineOwner()) {
  const entry = await getOfflineDb().get(CACHE_STORE, cacheKey(name, owner))
  return entry?.value === undefined ? null : entry
}

// Values are round-tripped through JSON: the stores hand over the server's
// own response objects, but anything reactive or carrying functions would
// fail IndexedDB's structured clone, and a cache write must never fail a
// load that has already succeeded.
//
// `owner` is the account the response belongs to. Loaders capture it before
// their request goes out (offlineOwner() at that moment), so a response that
// lands after the account changed is still filed under the account that
// asked for it, never under the one now signed in.
export async function writeOfflineCache(name, value, owner = offlineOwner(), requestedAt) {
  try {
    const plain = toPlain(value)
    if (
      requestedAt !== undefined &&
      ['inbox:page', 'folder:snoozed:', 'inbox:state'].includes(name)
    ) {
      // A PATCH in this or another tab may have completed during the fetch.
      await getOfflineDb().mutate(CACHE_STORE, cacheKey(name, owner), (entry) => {
        if (entry?.scheduleChangedAt >= requestedAt) return
        return { value: plain, savedAt: Date.now(), scheduleChangedAt: entry?.scheduleChangedAt }
      })
      return
    }
    if (name.startsWith('document:')) {
      await getOfflineDb().mutate(CACHE_STORE, cacheKey(name, owner), (entry) =>
        mergeCachedDocument(entry, plain),
      )
      return
    }
    await getOfflineDb().put(
      CACHE_STORE,
      { value: plain, savedAt: Date.now() },
      cacheKey(name, owner),
    )
  } catch (error) {
    console.error('Failed to cache for offline use:', error)
  }
}

// Move the cached row with the message. After a refresh, Undo can still
// recover the original row from Snoozed even if it has left the inbox page.
export async function cacheMailSchedule(id, message, owner, wasWaiting) {
  const inbox = 'inbox:page'
  const snoozed = 'folder:snoozed:'
  const waiting =
    message.smart_snooze !== null &&
    (Boolean(message.smart_snooze) || Date.parse(message.scheduled_for) > Date.now())
  const keys = [inbox, snoozed, 'inbox:state'].map((name) => cacheKey(name, owner))
  return getOfflineDb().mutateMany(CACHE_STORE, keys, ([page = {}, folder = {}, state = {}]) => {
    if (owner !== offlineOwner()) return
    const changedAt = Date.now()
    const [source, destination] = waiting ? [page, folder] : [folder, page]
    // Never present an individual change as a full page when that folder
    // has not been loaded. Keep the row for Undo until its next fetch.
    const rows = (entry) => entry.value?.emails ?? (entry.pending ??= [])
    const from = rows(source)
    const to = rows(destination)
    const index = from.findIndex((item) => item.id === id)
    const moved = index < 0 ? null : from.splice(index, 1)[0]
    const existing = to.find((item) => item.id === id)
    const row = existing ?? moved
    if (row) {
      row.scheduled_for = message.scheduled_for
      row.smart_snooze = message.smart_snooze ?? null
      if (!existing) to.unshift(row)
    }
    const delta =
      moved || (!existing && wasWaiting !== undefined && wasWaiting !== waiting)
        ? waiting
          ? 1
          : -1
        : 0
    for (const entry of [page, folder, state]) {
      entry.scheduleChangedAt = changedAt
      if (Number.isFinite(entry.value?.snoozedCount)) {
        entry.value.snoozedCount = Math.max(0, entry.value.snoozedCount + delta)
      }
    }
    return [page, folder, state]
  })
}

// PATCH returns metadata even for a content save. A later star or move
// can arrive first, so track the last confirmed body separately. A full
// document GET supplies both versions. Compare and write in one transaction
// so interleaved responses (including other tabs) cannot undo each other.
// `latestOwnVersion` maps a body's version to the one this browser's own
// later writes gave it: a star on top of the cached body leaves it current,
// while a star on top of someone else's edit must not make it look so.
export function cacheDocumentUpdate(id, update, owner, latestOwnVersion) {
  return getOfflineDb().mutate(CACHE_STORE, cacheKey(`document:${id}`, owner), (entry) => {
    if (!entry?.value || owner !== offlineOwner() || !update.updated_at) return
    return mergeCachedDocument(entry, toPlain(update), latestOwnVersion)
  })
}

// Both full reads and partial writes can arrive out of order. A full read
// confirms its blocks at the returned version, just like a body PATCH.
function mergeCachedDocument(entry, update, latestOwnVersion = (version) => version) {
  const { blocks, tabs, ...metadata } = update
  const previous = entry?.value ?? {}
  const blocksUpdatedAt = entry?.blocksUpdatedAt ?? previous.updated_at
  const takeMetadata = !previous.updated_at || update.updated_at >= previous.updated_at
  const takeBlocks = blocks && (!blocksUpdatedAt || update.updated_at >= blocksUpdatedAt)
  const confirmedAt = latestOwnVersion(takeBlocks ? update.updated_at : blocksUpdatedAt)
  if (!takeMetadata && !takeBlocks && confirmedAt === blocksUpdatedAt) return
  const value = { ...previous }
  if (takeMetadata) Object.assign(value, metadata)
  if (takeBlocks) {
    value.blocks = blocks
    if (tabs) value.tabs = tabs
  }
  return {
    value,
    blocksUpdatedAt: confirmedAt,
    savedAt: Date.now(),
  }
}

/** @internal */
export function removeOfflineCache(name, owner = offlineOwner()) {
  return getOfflineDb().delete(CACHE_STORE, cacheKey(name, owner))
}

// Serialize recent-index updates per (owner, indexName) so concurrent writes
// never overwrite each other's LRU list and orphan evicted keys.
const recentChains = new Map()

// Caches `value` under `name` and records it in the `indexName` list, which
// keeps at most `max` names: the oldest beyond that are deleted. Used for
// per-item caches (opened documents) that would otherwise grow without bound.
export async function writeRecentOfflineCache(indexName, name, value, max, owner = offlineOwner()) {
  await writeOfflineCache(name, value, owner)
  const lockKey = cacheKey(indexName, owner)
  const previous = recentChains.get(lockKey) ?? Promise.resolve()
  const next = previous
    .catch(() => {})
    .then(async () => {
      const recent = ((await readOfflineCache(indexName, owner))?.value ?? []).filter(
        (item) => item !== name,
      )
      recent.push(name)
      const evicted = recent.splice(0, Math.max(0, recent.length - max))
      await Promise.all(evicted.map((item) => removeOfflineCache(item, owner)))
      await writeOfflineCache(indexName, recent, owner)
    })
  const settled = next.finally(() => {
    if (recentChains.get(lockKey) === settled) recentChains.delete(lockKey)
  })
  recentChains.set(lockKey, settled)
  return settled
}

export async function clearOfflineData() {
  try {
    await getOfflineDb().clearAll()
  } catch (error) {
    console.error('Failed to clear offline data:', error)
  }
}
