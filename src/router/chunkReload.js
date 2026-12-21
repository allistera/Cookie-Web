// Recovers lazy routes and lazy components from stale chunks after a deploy.
//
// lib/staleChunkReload covers `vite:preloadError`; a failed import that never
// reaches Vite's preload helper surfaces instead as a router navigation error
// or a defineAsyncComponent load error. Both paths here reload once — to the
// route being opened, not the one being left — and share that module's
// sessionStorage timestamp, so between them a tab reloads at most once per
// cooldown and a chunk missing for another reason cannot loop.

import { defineAsyncComponent } from 'vue'

import {
  afterHeldWrites,
  isChunkLoadError,
  isLeavingPage,
  isReloadingForStaleChunk,
  recordStaleChunkReload,
} from '../lib/staleChunkReload'

// Reloads to `href` unless a stale-chunk reload already happened within the
// cooldown. Returns whether it reloaded.
/** @internal */
export function reloadForStaleChunk(
  href,
  {
    storage = globalThis.sessionStorage,
    navigate = (url) => globalThis.location.assign(url),
    now = Date.now(),
    isOnline = () => globalThis.navigator?.onLine ?? true,
    isLeaving = isLeavingPage,
  } = {},
) {
  // Offline the chunk is missing because it was never cached; reloading
  // would only lose the page the person is on. While the page is being left
  // the chunk failed because its load was cancelled, and reloading would
  // cancel the navigation instead.
  if (!isOnline() || isLeaving(now) || isReloadingForStaleChunk(storage, now)) return false
  recordStaleChunkReload(storage, now)
  afterHeldWrites(() => navigate(href))
  return true
}

export function installRouterChunkReload(router, options) {
  router.onError((error, to) => {
    if (!isChunkLoadError(error)) return
    const href = to?.fullPath ? router.resolve(to.fullPath).href : globalThis.location.href
    reloadForStaleChunk(href, options)
  })
}

// defineAsyncComponent with one retry, then the stale-chunk reload; if that is
// on cooldown (or the error is not a chunk failure) the component fails and
// renders nothing rather than retrying forever.
export function lazyComponent(loader, options) {
  return defineAsyncComponent({
    loader,
    onError(error, retry, fail, attempts) {
      if (!isChunkLoadError(error)) return fail()
      if (attempts <= 1) return retry()
      if (!reloadForStaleChunk(globalThis.location.href, options)) fail()
    },
  })
}
