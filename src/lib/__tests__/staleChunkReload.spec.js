import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  APP_UPDATED,
  RELOAD_KEY,
  afterHeldWrites,
  holdStaleReload,
  installStaleChunkReload,
  isLeavingPage,
  isReloadingForStaleChunk,
  loadCriticalChunk,
} from '../staleChunkReload'

function makeStorage(initial = {}) {
  const data = { ...initial }
  return {
    getItem: vi.fn((key) => data[key] ?? null),
    setItem: vi.fn((key, value) => {
      data[key] = String(value)
    }),
  }
}

function preloadError() {
  const event = new Event('vite:preloadError', { cancelable: true })
  event.payload = new TypeError('Failed to fetch dynamically imported module')
  return event
}

describe('installStaleChunkReload', () => {
  let target

  beforeEach(() => {
    target = new EventTarget()
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('reloads the page once when a chunk from an old deploy fails to load', () => {
    const reload = vi.fn()
    const storage = makeStorage()
    installStaleChunkReload({ target, storage, reload })

    const event = preloadError()
    target.dispatchEvent(event)

    expect(reload).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(true)
    expect(storage.setItem).toHaveBeenCalledWith(RELOAD_KEY, '1000000')
  })

  it('does not reload again if a reload just happened, so the error surfaces', () => {
    const reload = vi.fn()
    const storage = makeStorage({ [RELOAD_KEY]: String(1_000_000 - 5_000) })
    installStaleChunkReload({ target, storage, reload })

    const event = preloadError()
    target.dispatchEvent(event)

    expect(reload).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
  })

  it('reloads again once the previous reload is old enough', () => {
    const reload = vi.fn()
    const storage = makeStorage({ [RELOAD_KEY]: String(1_000_000 - 60_000) })
    installStaleChunkReload({ target, storage, reload })

    target.dispatchEvent(preloadError())

    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('still reloads when session storage is unavailable', () => {
    const reload = vi.fn()
    const storage = {
      getItem: vi.fn(() => {
        throw new Error('blocked')
      }),
      setItem: vi.fn(() => {
        throw new Error('blocked')
      }),
    }
    installStaleChunkReload({ target, storage, reload })

    target.dispatchEvent(preloadError())

    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('returns an uninstaller', () => {
    const reload = vi.fn()
    const uninstall = installStaleChunkReload({ target, storage: makeStorage(), reload })

    uninstall()
    target.dispatchEvent(preloadError())

    expect(reload).not.toHaveBeenCalled()
  })
})

describe('installStaleChunkReload while offline', () => {
  it('leaves the error to surface rather than reloading away from the page', () => {
    const reload = vi.fn()
    const storage = makeStorage()
    const target = new EventTarget()
    installStaleChunkReload({ target, storage, reload, isOnline: () => false })
    const event = preloadError()
    target.dispatchEvent(event)

    expect(reload).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
    expect(storage.setItem).not.toHaveBeenCalled()
  })
})

// Firefox cancels the old document's loads as soon as a navigation starts, so
// a lazy chunk loading then fails like a stale one. Reloading would cancel
// the navigation and put the person back on the page they were leaving.
describe('installStaleChunkReload while the page is being left', () => {
  let target
  let uninstall
  let now

  beforeEach(() => {
    target = new EventTarget()
    now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
  })

  afterEach(() => {
    target.dispatchEvent(new Event('pageshow'))
    uninstall?.()
    vi.restoreAllMocks()
  })

  it('leaves an import that fails after beforeunload to its caller', () => {
    const reload = vi.fn()
    const storage = makeStorage()
    uninstall = installStaleChunkReload({ target, storage, reload })

    target.dispatchEvent(new Event('beforeunload'))
    now += 20
    const event = preloadError()
    target.dispatchEvent(event)

    expect(reload).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
    expect(storage.setItem).not.toHaveBeenCalled()
  })

  it('leaves it to its caller after pagehide, however long the navigation took', () => {
    const reload = vi.fn()
    uninstall = installStaleChunkReload({ target, storage: makeStorage(), reload })

    target.dispatchEvent(new Event('beforeunload'))
    target.dispatchEvent(new Event('pagehide'))
    now += 60_000
    target.dispatchEvent(preloadError())

    expect(reload).not.toHaveBeenCalled()
    expect(isLeavingPage()).toBe(true)
  })

  it('reloads again once a beforeunload that did not unload the page has passed', () => {
    const reload = vi.fn()
    uninstall = installStaleChunkReload({ target, storage: makeStorage(), reload })

    target.dispatchEvent(new Event('beforeunload'))
    now += 5_000
    target.dispatchEvent(preloadError())

    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('reloads again for a page restored from the back/forward cache', () => {
    const reload = vi.fn()
    uninstall = installStaleChunkReload({ target, storage: makeStorage(), reload })

    target.dispatchEvent(new Event('beforeunload'))
    target.dispatchEvent(new Event('pagehide'))
    target.dispatchEvent(new Event('pageshow'))
    target.dispatchEvent(preloadError())

    expect(reload).toHaveBeenCalledTimes(1)
  })
})

describe('isReloadingForStaleChunk', () => {
  it('is true only within the cooldown after a reload was started', () => {
    expect(isReloadingForStaleChunk(makeStorage(), 1_000_000)).toBe(false)
    const storage = makeStorage({ [RELOAD_KEY]: '1000000' })
    expect(isReloadingForStaleChunk(storage, 1_005_000)).toBe(true)
    expect(isReloadingForStaleChunk(storage, 1_040_000)).toBe(false)
  })

  it('is false when storage is unavailable', () => {
    const storage = {
      getItem: vi.fn(() => {
        throw new Error('blocked')
      }),
    }
    expect(isReloadingForStaleChunk(storage)).toBe(false)
    expect(isReloadingForStaleChunk(undefined)).toBe(false)
  })
})

describe('loadCriticalChunk', () => {
  let target
  let uninstall
  afterEach(() => uninstall?.())

  // Vite's preload helper: announce the failure, throw unless it was handled.
  function viteImport(failure) {
    return async () => {
      const event = new Event('vite:preloadError', { cancelable: true })
      event.payload = failure
      target.dispatchEvent(event)
      if (!event.defaultPrevented) throw failure
      return undefined
    }
  }

  it('leaves a missing chunk to its caller as APP_UPDATED instead of reloading', async () => {
    target = new EventTarget()
    const reload = vi.fn()
    uninstall = installStaleChunkReload({ target, storage: makeStorage(), reload })
    const failure = new TypeError('Failed to fetch dynamically imported module: /assets/a.js')

    const error = await loadCriticalChunk(viteImport(failure)).catch((caught) => caught)

    expect(error.code).toBe(APP_UPDATED)
    expect(error.cause).toBe(failure)
    expect(reload).not.toHaveBeenCalled()
    // Once it has settled, a lazy view still reloads as before.
    target.dispatchEvent(preloadError())
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('passes an offline failure through unchanged: nothing was updated', async () => {
    const failure = new TypeError('Failed to fetch dynamically imported module: /assets/a.js')
    await expect(
      loadCriticalChunk(
        () => Promise.reject(failure),
        () => false,
      ),
    ).rejects.toBe(failure)
  })

  it('passes other errors through unchanged and resolves the module', async () => {
    const boom = new Error('boom')
    await expect(loadCriticalChunk(() => Promise.reject(boom))).rejects.toBe(boom)
    await expect(loadCriticalChunk(async () => ({ ok: 1 }))).resolves.toEqual({ ok: 1 })
  })
})

describe('holdStaleReload', () => {
  it('reloads at once when nothing is held', () => {
    const go = vi.fn()
    afterHeldWrites(go)
    expect(go).toHaveBeenCalledTimes(1)
  })

  it('waits for a held send before a stale-chunk reload', async () => {
    let finish
    const send = holdStaleReload(new Promise((resolve) => (finish = resolve)))
    const reload = vi.fn()
    const target = new EventTarget()
    const uninstall = installStaleChunkReload({ target, storage: makeStorage(), reload })

    const event = preloadError()
    target.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(reload).not.toHaveBeenCalled()

    finish('sent')
    await send
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
    uninstall()
  })

  it('reloads anyway once the hold limit passes', () => {
    vi.useFakeTimers()
    holdStaleReload(new Promise(() => {}))
    const go = vi.fn()
    afterHeldWrites(go, 1_000)
    vi.advanceTimersByTime(999)
    expect(go).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(go).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })
})
