import { readonly, ref, watch } from 'vue'

import { isDeadSession } from './authHeaders'
import { isNetworkError, noteNetworkFailure, noteNetworkSuccess, onReconnect } from './connectivity'
import { offlineOwner } from './offlineCache'
import { OUTBOX_STORE, getOfflineDb } from './offlineDb'

// Changes made while a Worker was unreachable, kept in IndexedDB until they
// have been sent. A store enqueues when its request fails at the network
// layer (the optimistic change stays on screen), and registers a handler per
// `kind` that performs the request again on replay. Replay runs in the order
// the changes were made, on reconnect, when the tab becomes visible, and
// once at boot.
//
// Entries for the same kind and key (one message, one task, one document)
// coalesce: the later payload is merged over the earlier one, so two star
// toggles become one request and a title edit and a body edit of the same
// document travel together. Payloads are therefore flat objects of the
// request's own fields. Each merge bumps the entry's revision, which is how
// replay tells that an entry changed while its request was in flight.
//
// A store that must keep two changes to one resource apart (the server
// refuses them in one request) gives the second its own key and the same
// `group`, the resource's key. Replay sends a group's entries one after
// another in the order they were queued, and holds the rest of a group back
// while an earlier entry of it is still waiting. Without a group an entry is
// a group of its own (its key), so the default is unchanged.
const handlers = new Map()
const pending = ref(0)
let flushing = null
let flushingOwner = null
let refreshSeq = 0

export const outboxPending = readonly(pending)

export function registerOutboxHandler(kind, handler) {
  handlers.set(kind, handler)
}

async function ownEntries(owner = offlineOwner()) {
  return getOfflineDb().outboxBy('owner', owner)
}

export async function refreshOutboxPending() {
  const owner = offlineOwner()
  const seq = ++refreshSeq
  const count = await getOfflineDb().outboxCount(owner)
  if (seq === refreshSeq && owner === offlineOwner()) pending.value = count
  return pending.value
}

// Rejects when the change could not be stored (IndexedDB missing, blocked
// or out of space): the caller must then treat the change as failed rather
// than as saved on this device, since nothing would ever send it.
export async function enqueueOutbox(entry, owner = offlineOwner()) {
  return enqueueOutboxBatch([entry], owner)
}

// Stores a batch in one readwrite transaction. This prevents a partial offline
// batch from being replayed after the caller has rolled back its optimistic UI.
export async function enqueueOutboxBatch(entries, owner = offlineOwner()) {
  if (!entries.length) return
  const db = getOfflineDb()
  if (owner !== offlineOwner()) throw new Error('The signed-in account changed')
  const keys = entries.map(({ kind, key }) => [owner, kind, key])
  const stored = await db.updateOutbox(keys, (current) => {
    if (owner !== offlineOwner()) throw new Error('The signed-in account changed')
    const byKey = new Map(
      current
        .filter((entry) => entry.owner === owner)
        .map((entry) => [`${entry.kind}\0${entry.key}`, entry]),
    )
    const writes = new Map()
    for (const { kind, key, group, payload, baseBlocks, baseTabs } of entries) {
      const compoundKey = `${kind}\0${key}`
      const existing = writes.get(compoundKey) ?? byKey.get(compoundKey)
      const revision = existing ? (existing.revision ?? 1) + 1 : 1
      writes.set(
        compoundKey,
        existing
          ? {
              ...existing,
              ...(baseBlocks && !existing.payload.blocks && { baseBlocks }),
              ...(baseTabs && !existing.payload.tabs && { baseTabs }),
              payload: { ...existing.payload, ...payload },
              revision,
              // A new read can repeat the same value. A coalesced star,
              // for example, leaves the earlier read's revision alone.
              ...(payload.is_unread !== undefined && { readRevision: revision }),
              updatedAt: Date.now(),
              failure: null,
              retryAt: null,
            }
          : {
              kind,
              key,
              owner,
              payload,
              ...(group !== undefined && group !== key && { group }),
              ...(baseBlocks && { baseBlocks }),
              ...(baseTabs && { baseTabs }),
              revision: 1,
              createdAt: Date.now(),
            },
      )
    }
    return [...writes.values()]
  })
  await refreshOutboxPending()
  if (stored === null) throw new Error('Offline storage is unavailable; the changes were not kept')
}

// Queued changes of one kind, oldest first, so a store hydrating from its
// offline cache can lay them over the cached rows.
export async function pendingOutboxEntries(kind) {
  return getOfflineDb().outboxBy('kind', [offlineOwner(), kind])
}

// A live write may overtake a replay snapshot. Check the revision inside the
// resource's mutation queue, after any earlier writer has finished.
export async function stillQueued(entry) {
  const current = await getOfflineDb().get(OUTBOX_STORE, entry.seq)
  return current?.owner === entry.owner && current.revision === entry.revision
}

// Compare and delete in the same transaction. A revision written during
// delivery must survive the acknowledgement of its predecessor.
function removeRevision(entry) {
  return getOfflineDb().mutate(OUTBOX_STORE, entry.seq, (current) =>
    current?.owner === entry.owner && (current.revision ?? 1) === (entry.revision ?? 1)
      ? null
      : undefined,
  )
}

export async function acknowledgeOutboxEntry(entry) {
  if (await removeRevision(entry)) await refreshOutboxPending()
}

// Resolves { replayed, dropped, remaining }. Only acknowledged changes are
// removed. Refused writes cool down without blocking other edits. An entry whose
// handler is not registered yet (its store module has not loaded) is kept
// and skipped; see syncOutbox. An entry edited while its request was in
// flight (its revision moved on) is kept too, and sent in a further pass.
/** @internal */
export function flushOutbox() {
  const owner = offlineOwner()
  if (flushing && flushingOwner === owner) return flushing
  const previous = flushing
  const next = (previous ? previous.catch(() => {}) : Promise.resolve())
    .then(() => withReplayLock(replay))
    .finally(() => {
      if (flushing === next) {
        flushing = null
        flushingOwner = null
      }
    })
  flushing = next
  flushingOwner = owner
  return next
}

// Two tabs of one browser share the outbox. Where the browser offers Web
// Locks, one tab replays at a time, so neither sends a later entry of a
// group while the other is still sending the one before it.
function withReplayLock(run) {
  const locks = globalThis.navigator?.locks
  return locks?.request ? locks.request('cookie-outbox-replay', run) : run()
}

// Bounds the passes a stream of edits during replay can cause; whatever is
// still queued after that goes out on the next sync.
const MAX_REPLAY_PASSES = 5
const REFUSAL_DELAY = 60 * 60 * 1000

const groupOf = (entry) => `${entry.kind}\0${entry.group ?? entry.key}`

async function replay() {
  const result = { replayed: 0, dropped: 0, remaining: 0 }
  for (let pass = 0; pass < MAX_REPLAY_PASSES; pass++) {
    const { stopped, revised } = await replayPass(result)
    if (stopped || !revised) break
  }
  await refreshOutboxPending()
  return result
}

async function replayPass(result) {
  const db = getOfflineDb()
  const owner = offlineOwner()
  const entries = await ownEntries(owner)
  result.remaining = 0
  const unavailable = new Set()
  // Groups with an entry still waiting: their later entries wait behind it.
  const held = new Set()
  let revised = 0
  for (const [index, entry] of entries.entries()) {
    if (owner !== offlineOwner()) {
      result.remaining += entries.length - index
      return { stopped: true, revised }
    }
    const handler = handlers.get(entry.kind)
    const group = groupOf(entry)
    // Older blocked entries have no retry time. Give them another chance
    // now that replay can resolve conflicts without user intervention.
    if (!handler || unavailable.has(entry.kind) || held.has(group) || entry.retryAt > Date.now()) {
      held.add(group)
      result.remaining++
      continue
    }
    try {
      // Serialized handlers acknowledge before releasing their mutation
      // queue so the next edit cannot include an already delivered action.
      let acknowledgement
      const acknowledge = () => {
        if (owner !== offlineOwner()) return
        acknowledgement ??= removeRevision(entry)
        return acknowledgement
      }
      await handler(entry.payload, { owner, entry, acknowledge })
      const deleted = await acknowledge()
      if (owner !== offlineOwner()) return { stopped: true, revised }
      noteNetworkSuccess()
      result.replayed++
      if (!deleted) {
        revised++
        held.add(group)
      }
    } catch (error) {
      held.add(group)
      const network = isNetworkError(error)
      if (network) noteNetworkFailure()
      const authentication = isDeadSession(error) || error?.status === 401
      const permanent = [400, 403, 404, 405, 410, 413, 415, 422].includes(error?.status)
      const failure = authentication ? 'authentication' : permanent ? 'blocked' : 'retry'
      await db.mutate(OUTBOX_STORE, entry.seq, (current) => {
        if (
          owner !== offlineOwner() ||
          !current ||
          current.owner !== owner ||
          current.revision !== entry.revision
        )
          return undefined
        return { ...current, failure, retryAt: permanent ? Date.now() + REFUSAL_DELAY : null }
      })
      if (authentication) {
        result.remaining += entries.length - index
        return { stopped: true, revised }
      }
      // A failed service must not hold up changes to independent resources.
      if (!permanent && error?.status !== 409) unavailable.add(entry.kind)
      result.remaining++
    }
  }
  result.remaining += revised
  return { stopped: false, revised }
}

// Replays whatever is queued, after `prepare` has had the chance to load
// the store modules that register the handlers. The stores live in lazy
// view chunks, so a session that has not opened Tasks or Documents has not
// registered theirs; loading them only when something is queued keeps the
// entry bundle small.
export async function syncOutbox({ prepare = async () => {} } = {}) {
  if (!(await refreshOutboxPending())) return { replayed: 0, dropped: 0, remaining: 0 }
  await prepare()
  return flushOutbox()
}

// Wires replay to the signals that mean the Workers may be reachable again.
// `onSynced` runs after every reconnect (lists hydrated from the offline
// cache are stale whether or not anything was queued) and after a visible
// tab's replay that sent or dropped something, so the caller can refetch.
export function installOutboxSync({
  target = globalThis.document,
  prepare,
  onSynced = async () => {},
  onError = (error) => console.error('Outbox sync failed:', error),
} = {}) {
  // A successful GET during refresh can signal a reconnect even while a
  // different Worker still rejects PATCHes. Never start another pass from
  // our own replay or refresh. Retry even if there are no new events.
  const initialDelay = 5000
  let delay = initialDelay
  let timer
  let running = false
  let runningAlways = false
  let pendingAlwaysSync = false
  let stopped = false
  function schedule() {
    clearTimeout(timer)
    if (!pending.value) delay = initialDelay
    else if (!stopped && !running) {
      timer = setTimeout(() => sync(false), delay)
    }
  }
  const sync = async (always) => {
    if (stopped) return
    if (running) {
      if (always && !runningAlways) pendingAlwaysSync = true
      return
    }
    running = true
    runningAlways = Boolean(always)
    clearTimeout(timer)
    try {
      const result = await syncOutbox({ prepare })
      if (!stopped && (always || result.replayed || result.dropped)) await onSynced(result)
    } catch (error) {
      // Event listeners do not await this promise. Keep queued changes intact
      // and report the failure; the next reconnect/visibility event can retry.
      onError(error)
    } finally {
      running = false
      runningAlways = false
      if (!stopped && pendingAlwaysSync) {
        pendingAlwaysSync = false
        void sync(true)
      } else {
        delay = Math.min(delay * 2, 300000)
        schedule()
      }
    }
  }
  const stopPending = watch(pending, schedule, { immediate: true })
  const stopReconnect = onReconnect((source) => {
    if (source === 'browser' || delay === initialDelay) sync(true)
  })
  const onVisible = () => {
    if (target.visibilityState === 'visible') sync(false)
  }
  target?.addEventListener?.('visibilitychange', onVisible)
  return () => {
    stopped = true
    clearTimeout(timer)
    stopPending()
    stopReconnect()
    target?.removeEventListener?.('visibilitychange', onVisible)
  }
}

/** @internal */
export function resetOutboxForTests() {
  handlers.clear()
  pending.value = 0
  flushing = null
  flushingOwner = null
  refreshSeq = 0
}
