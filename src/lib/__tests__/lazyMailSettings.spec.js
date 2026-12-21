import { afterEach, describe, expect, it, vi } from 'vitest'
import { invokeMailSettings } from '../lazyMailSettings'

function settingsStore() {
  return {
    composeOwnerSub: 'a',
    composeGeneration: 1,
    authHeaders: vi.fn().mockResolvedValue({ Authorization: 'test' }),
  }
}
afterEach(() => vi.unstubAllGlobals())

describe('lazy mail settings', () => {
  it('keeps the store context and returns the API result', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ sent: true }))
    vi.stubGlobal('fetch', fetch)
    const store = settingsStore()
    await expect(invokeMailSettings(store, 'sendNtfyTest', [])).resolves.toEqual({ sent: true })
    expect(store.authHeaders).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/ntfy/test'),
      expect.objectContaining({ method: 'POST' }),
    )
  })
  it('does not begin an action after the account changes while loading', async () => {
    const store = settingsStore()
    const pending = invokeMailSettings(store, 'sendNtfyTest', [])
    store.composeOwnerSub = 'b'
    store.composeGeneration++
    expect(await pending).toBeNull()
    expect(store.authHeaders).not.toHaveBeenCalled()
  })

  it('says a save could not happen in a tab older than the deploy, instead of reloading', async () => {
    const store = { ...settingsStore(), notify: vi.fn() }
    const gone = () =>
      Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/x.js'))
    await expect(
      invokeMailSettings(store, 'saveComposePreferences', [{}], gone),
    ).resolves.toBeNull()
    expect(store.notify).toHaveBeenCalledWith(
      'Cookie was updated, so this was not saved. Reload and save it again.',
      'error',
      expect.objectContaining({ label: 'Reload' }),
    )
    // A load is not a write: it fails as before, for the stale-chunk reload.
    await expect(invokeMailSettings(store, 'loadInterests', [], gone)).rejects.toThrow(
      /dynamically imported/,
    )
  })
})
