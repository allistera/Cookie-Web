// Recovers from "Failed to fetch dynamically imported module" after a deploy.
//
// Every view and several drawers are lazy chunks with content-hashed names.
// A tab opened before a deploy still runs the old entry bundle, whose chunk
// URLs no longer exist on Vercel once the new deployment is live; the SPA
// rewrite answers those URLs with index.html, so the first route the tab has
// not visited yet fails to import. Vite raises `vite:preloadError` for this
// case; index.html is served with max-age=0, so one reload picks up the
// current bundle. A chunk that fails because the page is being left is not
// stale, and reloading then would undo the navigation (isLeavingPage). A
// short cooldown in sessionStorage stops a reload loop if the chunk is
// missing for some other reason. Offline, the chunk is missing because it was
// never cached, and a reload would only lose the page the person is on: the
// error is left to surface instead.

/** @internal */
export const RELOAD_KEY = 'cookie-chunk-reload'
const RELOAD_COOLDOWN_MS = 30_000

// Chrome, Firefox and Safari word a failed dynamic import differently; Vite's
// CSS preload adds its own. When a `vite:preloadError` handler prevents the
// default, Vite's helper resolves the import with nothing instead, and
// vue-router then reports the route's component as unresolved
// (COOKIE-WEB-1K): the same stale chunk, one step later.
const CHUNK_ERROR =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|Couldn't resolve component/i

export function isChunkLoadError(error) {
  return CHUNK_ERROR.test(String(error?.message ?? error ?? ''))
}

// Whether a stale-chunk reload was started within the cooldown, here or in
// router/chunkReload. The error that triggered it is already being dealt with.
// Blocked storage reads as "no reload yet".
export function isReloadingForStaleChunk(storage = globalThis.sessionStorage, now = Date.now()) {
  try {
    return now - (Number(storage.getItem(RELOAD_KEY)) || 0) < RELOAD_COOLDOWN_MS
  } catch {
    return false
  }
}

// Chunks that a write needs (sending mail, uploading a file) are loaded
// through loadCriticalChunk. While one loads, a failure is left to its caller
// instead of reloading the page: a reload there would drop what the person
// asked for — a reply that was never sent — without a word. The caller keeps
// the message and says why it could not go (APP_UPDATED).
let criticalLoads = 0

export const APP_UPDATED = 'APP_UPDATED'

// Offline the import fails with the same words, but nothing was updated: the
// original error goes to the caller, which reports a failed send as usual.
export async function loadCriticalChunk(
  loader,
  isOnline = () => globalThis.navigator?.onLine ?? true,
) {
  criticalLoads += 1
  try {
    return await loader()
  } catch (failure) {
    // A loader may wrap the browser's error (test runners do).
    if (!isOnline() || (!isChunkLoadError(failure) && !isChunkLoadError(failure?.cause)))
      throw failure
    const error = new Error('Cookie was updated. Reload to continue.', { cause: failure })
    error.code = APP_UPDATED
    throw error
  } finally {
    criticalLoads -= 1
  }
}

// Writes that a stale-chunk reload waits for (at most HOLD_LIMIT_MS), so a
// lazy view failing elsewhere cannot cut a send off mid-flight.
const heldWrites = new Set()
const HOLD_LIMIT_MS = 30_000

export function holdStaleReload(promise) {
  heldWrites.add(promise)
  const release = () => heldWrites.delete(promise)
  promise.then(release, release)
  return promise
}

// Runs `go` (the reload) now, or once the held writes have settled.
export function afterHeldWrites(go, limitMs = HOLD_LIMIT_MS) {
  if (!heldWrites.size) return void go()
  let gone = false
  const once = () => {
    if (gone) return
    gone = true
    go()
  }
  Promise.allSettled(heldWrites).then(once)
  setTimeout(once, limitMs)
}

// A page being left is not running a stale bundle. Once a navigation starts,
// Firefox cancels the old document's pending loads, so a lazy chunk that is
// loading then — or starts to, like the inbox's idle prefetch — fails exactly
// like a chunk removed by a deploy. Reloading at that moment cancels the
// navigation the person started and puts them back on the page they were
// leaving. A leave starts at beforeunload and is certain at pagehide; a
// beforeunload that does not unload the page (a prompt about unsaved drafts
// the person stays for, a mailto: link) counts only for LEAVE_GRACE_MS, after
// which stale chunks reload again.
const LEAVE_GRACE_MS = 5_000
let leaveStartedAt = -Infinity
let pageHidden = false

export function isLeavingPage(now = Date.now()) {
  return pageHidden || now - leaveStartedAt < LEAVE_GRACE_MS
}

const onBeforeUnload = () => {
  leaveStartedAt = Date.now()
}
const onPageHide = () => {
  pageHidden = true
}
// Back from the back/forward cache: the page is current again.
const onPageShow = () => {
  pageHidden = false
  leaveStartedAt = -Infinity
}

export function recordStaleChunkReload(storage, now) {
  try {
    storage.setItem(RELOAD_KEY, String(now))
  } catch {
    // Private mode or blocked storage: reload anyway; the cooldown is best-effort.
  }
}

export function installStaleChunkReload({
  target = globalThis.window,
  storage = globalThis.sessionStorage,
  reload = () => globalThis.location.reload(),
  isOnline = () => globalThis.navigator?.onLine ?? true,
} = {}) {
  if (!target?.addEventListener) return () => {}

  const onPreloadError = (event) => {
    // During a critical load, leaving or offline, the import is left to fail:
    // its caller handles it.
    if (criticalLoads || !isOnline() || isLeavingPage()) return
    const now = Date.now()
    if (isReloadingForStaleChunk(storage, now)) return
    recordStaleChunkReload(storage, now)
    event.preventDefault()
    afterHeldWrites(reload)
  }

  const listeners = [
    ['vite:preloadError', onPreloadError],
    ['beforeunload', onBeforeUnload],
    ['pagehide', onPageHide],
    ['pageshow', onPageShow],
  ]
  for (const [type, listener] of listeners) target.addEventListener(type, listener)
  return () => {
    for (const [type, listener] of listeners) target.removeEventListener(type, listener)
  }
}
