import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'

import { installStaleChunkReload, isChunkLoadError, RELOAD_KEY } from '../../lib/staleChunkReload'
import {
  installRouterChunkReload,
  lazyComponent,
  lazyInPlace,
  reloadForStaleChunk,
} from '../chunkReload'

function makeStorage(initial = {}) {
  const data = { ...initial }
  return {
    getItem: vi.fn((key) => data[key] ?? null),
    setItem: vi.fn((key, value) => {
      data[key] = String(value)
    }),
  }
}

const staleChunk = () => new TypeError('Failed to fetch dynamically imported module: /x.js')

describe('isChunkLoadError', () => {
  it('recognises each browser’s failed dynamic import', () => {
    expect(isChunkLoadError(staleChunk())).toBe(true)
    expect(isChunkLoadError(new TypeError('error loading dynamically imported module'))).toBe(true)
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true)
    expect(isChunkLoadError(new Error('Unable to preload CSS for /a.css'))).toBe(true)
  })

  it('recognises vue-router’s report of the import Vite swallowed after a preload error', () => {
    expect(isChunkLoadError(new Error('Couldn\'t resolve component "default" at "/tasks"'))).toBe(
      true,
    )
  })

  it('ignores other errors', () => {
    expect(isChunkLoadError(new Error('Network down'))).toBe(false)
    expect(isChunkLoadError(undefined)).toBe(false)
  })
})

describe('reloadForStaleChunk', () => {
  it('reloads once, then holds off within the cooldown', () => {
    const storage = makeStorage()
    const navigate = vi.fn()

    expect(reloadForStaleChunk('/tasks', { storage, navigate, now: 1_000_000 })).toBe(true)
    expect(navigate).toHaveBeenCalledWith('/tasks')
    expect(storage.setItem).toHaveBeenCalledWith(RELOAD_KEY, '1000000')

    expect(reloadForStaleChunk('/tasks', { storage, navigate, now: 1_010_000 })).toBe(false)
    expect(navigate).toHaveBeenCalledTimes(1)

    expect(reloadForStaleChunk('/tasks', { storage, navigate, now: 1_040_000 })).toBe(true)
    expect(navigate).toHaveBeenCalledTimes(2)
  })

  it('does not reload while the page is being left, so the navigation goes ahead', () => {
    const storage = makeStorage()
    const navigate = vi.fn()

    expect(reloadForStaleChunk('/tasks', { storage, navigate, isLeaving: () => true })).toBe(false)
    expect(navigate).not.toHaveBeenCalled()
    expect(storage.setItem).not.toHaveBeenCalled()
  })

  it('still reloads when storage is blocked', () => {
    const storage = {
      getItem: () => {
        throw new Error('blocked')
      },
    }
    const navigate = vi.fn()

    expect(reloadForStaleChunk('/', { storage, navigate })).toBe(true)
    expect(navigate).toHaveBeenCalledWith('/')
  })
})

describe('installRouterChunkReload', () => {
  function routerWith(component) {
    return createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { render: () => null } },
        { path: '/tasks', component },
      ],
    })
  }

  it('reloads onto the route being opened when its chunk fails to load', async () => {
    const router = routerWith(() => Promise.reject(staleChunk()))
    const navigate = vi.fn()
    installRouterChunkReload(router, { storage: makeStorage(), navigate })
    await router.push('/')

    await router.push('/tasks?project=p1').catch(() => {})

    expect(navigate).toHaveBeenCalledWith('/tasks?project=p1')
  })

  it('leaves other navigation errors alone', async () => {
    const router = routerWith(() => Promise.reject(new Error('Boom')))
    const navigate = vi.fn()
    installRouterChunkReload(router, { storage: makeStorage(), navigate })
    await router.push('/')

    await router.push('/tasks').catch(() => {})

    expect(navigate).not.toHaveBeenCalled()
  })
})

describe('lazyComponent', () => {
  const Loaded = { render: () => h('p', { class: 'loaded' }, 'Loaded') }
  // An async component mounted as the root has no instance to query, so host it.
  const host = (component) => ({ render: () => h(component) })

  it('retries a failed chunk once before giving up on it', async () => {
    const loader = vi.fn().mockRejectedValueOnce(staleChunk()).mockResolvedValue(Loaded)
    const navigate = vi.fn()
    const wrapper = mount(host(lazyComponent(loader, { storage: makeStorage(), navigate })))
    await flushPromises()

    expect(loader).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.loaded').exists()).toBe(true)
    expect(navigate).not.toHaveBeenCalled()
  })

  it('reloads when the retry fails too', async () => {
    const loader = vi.fn().mockRejectedValue(staleChunk())
    const navigate = vi.fn()
    mount(lazyComponent(loader, { storage: makeStorage(), navigate }))
    await flushPromises()

    expect(loader).toHaveBeenCalledTimes(2)
    expect(navigate).toHaveBeenCalledTimes(1)
  })

  it('renders nothing instead of looping when a reload already happened', async () => {
    const loader = vi.fn().mockRejectedValue(staleChunk())
    const navigate = vi.fn()
    const storage = makeStorage({ [RELOAD_KEY]: String(Date.now()) })
    const errorHandler = vi.fn()
    const wrapper = mount(host(lazyComponent(loader, { storage, navigate })), {
      global: { config: { errorHandler } },
    })
    await flushPromises()

    expect(navigate).not.toHaveBeenCalled()
    expect(wrapper.find('.loaded').exists()).toBe(false)
    expect(errorHandler).toHaveBeenCalled()
  })
})

describe('reloadForStaleChunk while offline', () => {
  it('does not navigate away: the chunk is missing because it was never cached', () => {
    const storage = { getItem: vi.fn(() => null), setItem: vi.fn() }
    const navigate = vi.fn()

    expect(
      reloadForStaleChunk('/tasks', { storage, navigate, now: 1_000_000, isOnline: () => false }),
    ).toBe(false)
    expect(navigate).not.toHaveBeenCalled()
    expect(storage.setItem).not.toHaveBeenCalled()
  })
})

describe('lazyInPlace', () => {
  const Loaded = { render: () => h('p', { class: 'loaded' }, 'Loaded') }
  const host = (component) => ({ render: () => h(component) })
  const quiet = { global: { config: { errorHandler: () => {} } } }

  it('renders the part once its chunk is here', async () => {
    const tell = vi.fn()
    const wrapper = mount(host(lazyInPlace(async () => Loaded, tell)))
    await flushPromises()

    expect(wrapper.find('.loaded').exists()).toBe(true)
    expect(tell).not.toHaveBeenCalled()
  })

  it('says Cookie was updated when the chunk is gone, and never reloads', async () => {
    const reload = vi.fn()
    const uninstall = installStaleChunkReload({ reload, storage: makeStorage() })
    // Vite announces the failed import before the loader rejects.
    const loader = vi.fn(() => {
      const event = new Event('vite:preloadError', { cancelable: true })
      event.payload = staleChunk()
      window.dispatchEvent(event)
      return Promise.reject(event.payload)
    })
    const tell = vi.fn()
    const wrapper = mount(host(lazyInPlace(loader, tell)), quiet)
    await flushPromises()

    expect(loader).toHaveBeenCalledTimes(2)
    expect(reload).not.toHaveBeenCalled()
    expect(wrapper.find('.loaded').exists()).toBe(false)
    expect(tell).toHaveBeenCalledExactlyOnceWith('Cookie was updated. Reload to continue.')
    uninstall()
  })

  it('says the part could not be loaded for any other failure', async () => {
    const tell = vi.fn()
    mount(host(lazyInPlace(() => Promise.reject(new Error('Network down')), tell)), quiet)
    await flushPromises()

    expect(tell).toHaveBeenCalledExactlyOnceWith('That could not be loaded. Try again.')
  })
})
