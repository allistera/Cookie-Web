import { describe, expect, it, vi } from 'vitest'

import { readTagStyles, saveTagStyle, withPendingTagStyles } from '../documentTagStyles'

function fakeStore(tagStyles = {}) {
  return {
    tagStyles,
    request: vi.fn(async (method, { body }) => ({
      tag: { name: body.name, icon: body.icon ?? null, color: body.color ?? null },
    })),
    notify: vi.fn(),
  }
}

describe('readTagStyles', () => {
  it('indexes the styles the Worker lists by tag name', () => {
    expect(
      readTagStyles([
        { name: 'project', icon: 'ms:star', color: '#1a73e8' },
        { name: 'home', icon: null, color: '#e5484d' },
      ]),
    ).toEqual({
      project: { icon: 'ms:star', color: '#1a73e8' },
      home: { icon: null, color: '#e5484d' },
    })
  })

  it('reads a missing or malformed list as no styles', () => {
    expect(readTagStyles(undefined)).toEqual({})
    expect(readTagStyles(null)).toEqual({})
    expect(readTagStyles('x')).toEqual({})
    expect(readTagStyles([null, { icon: 'ms:star' }])).toEqual({})
  })
})

// A request held open until the test settles it.
function heldRequest(store) {
  const held = {}
  store.request.mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        held.resolve = (tag) => resolve({ tag })
        held.reject = () => reject(new Error('boom'))
      }),
  )
  return held
}

describe('saveTagStyle', () => {
  it('shows the new style before the Worker answers, and sends only what changed', async () => {
    const store = fakeStore({ project: { icon: 'ms:star', color: null } })
    let seenDuringRequest
    store.request.mockImplementationOnce(async (method, { body }) => {
      seenDuringRequest = structuredClone(store.tagStyles)
      return { tag: { name: body.name, icon: 'ms:star', color: body.color } }
    })

    await saveTagStyle(store, 'project', { color: '#1a73e8' })

    expect(seenDuringRequest).toEqual({ project: { icon: 'ms:star', color: '#1a73e8' } })
    expect(store.request).toHaveBeenCalledWith('PATCH', {
      body: { kind: 'tag', name: 'project', color: '#1a73e8' },
    })
    expect(store.tagStyles).toEqual({ project: { icon: 'ms:star', color: '#1a73e8' } })
  })

  it('styles a tag that had no style', async () => {
    const store = fakeStore()
    await saveTagStyle(store, 'home', { icon: '🏠' })
    expect(store.tagStyles).toEqual({ home: { icon: '🏠', color: null } })
  })

  it('forgets a style once it holds neither an icon nor a colour', async () => {
    const store = fakeStore({ project: { icon: null, color: '#1a73e8' } })
    await saveTagStyle(store, 'project', { color: null })
    expect(store.request).toHaveBeenCalledWith('PATCH', {
      body: { kind: 'tag', name: 'project', color: null },
    })
    expect(store.tagStyles).toEqual({})
  })

  it('takes the style the Worker stored over its own guess', async () => {
    const store = fakeStore()
    store.request.mockResolvedValueOnce({
      tag: { name: 'project', icon: 'ms:flag', color: '#1a73e8' },
    })
    await saveTagStyle(store, 'project', { color: '#1A73E8' })
    expect(store.tagStyles).toEqual({ project: { icon: 'ms:flag', color: '#1a73e8' } })
  })

  it('puts the previous style back and says so when the save fails', async () => {
    const store = fakeStore({ project: { icon: 'ms:star', color: null } })
    store.request.mockRejectedValueOnce(new Error('boom'))
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await saveTagStyle(store, 'project', { color: '#1a73e8' })

    expect(store.tagStyles).toEqual({ project: { icon: 'ms:star', color: null } })
    expect(store.notify).toHaveBeenCalledWith('Failed to update the tag.', 'error')
  })

  it('leaves an unstyled tag unstyled when the save fails', async () => {
    const store = fakeStore()
    store.request.mockRejectedValueOnce(new Error('boom'))
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await saveTagStyle(store, 'home', { icon: '🏠' })

    expect(store.tagStyles).toEqual({})
  })

  it('does not undo a newer change to the same tag when an older save fails', async () => {
    const store = fakeStore()
    let rejectFirst
    store.request.mockImplementationOnce(
      () => new Promise((_, reject) => (rejectFirst = () => reject(new Error('boom')))),
    )
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const first = saveTagStyle(store, 'project', { color: '#e5484d' })
    const second = saveTagStyle(store, 'project', { color: '#1a73e8' })
    await second
    rejectFirst()
    await first

    expect(store.tagStyles).toEqual({ project: { icon: null, color: '#1a73e8' } })
  })

  it('goes back to the stored style when two overlapping saves both fail', async () => {
    const store = fakeStore({ project: { icon: 'ms:star', color: null } })
    const first = heldRequest(store)
    const second = heldRequest(store)
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const saves = [
      saveTagStyle(store, 'project', { color: '#e5484d' }),
      saveTagStyle(store, 'project', { color: '#1a73e8' }),
    ]
    second.reject()
    first.reject()
    await Promise.all(saves)

    expect(store.tagStyles).toEqual({ project: { icon: 'ms:star', color: null } })
  })

  it('goes back to what an earlier save stored when only the later one fails', async () => {
    const store = fakeStore()
    const first = heldRequest(store)
    const second = heldRequest(store)
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const saves = [
      saveTagStyle(store, 'project', { color: '#e5484d' }),
      saveTagStyle(store, 'project', { color: '#1a73e8' }),
    ]
    first.resolve({ name: 'project', icon: null, color: '#e5484d' })
    await saves[0]
    second.reject()
    await saves[1]

    expect(store.tagStyles).toEqual({ project: { icon: null, color: '#e5484d' } })
  })

  it('says nothing about an older save that failed once a newer one has been stored', async () => {
    const store = fakeStore()
    const first = heldRequest(store)
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const older = saveTagStyle(store, 'project', { color: '#e5484d' })
    await saveTagStyle(store, 'project', { color: '#1a73e8' })
    first.reject()
    await older

    expect(store.notify).not.toHaveBeenCalled()
    expect(store.tagStyles).toEqual({ project: { icon: null, color: '#1a73e8' } })
  })

  it("keeps a newer stored style when an older save's answer arrives late", async () => {
    const store = fakeStore()
    const first = heldRequest(store)
    const second = heldRequest(store)
    const third = heldRequest(store)
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const older = saveTagStyle(store, 'project', { color: '#e5484d' })
    const newer = saveTagStyle(store, 'project', { color: '#1a73e8' })
    second.resolve({ name: 'project', icon: null, color: '#1a73e8' })
    await newer
    // A third save starts while the oldest is still out, then the oldest
    // answers and the third fails.
    const failing = saveTagStyle(store, 'project', { color: '#2f9e44' })
    first.resolve({ name: 'project', icon: null, color: '#e5484d' })
    await older
    third.reject()
    await failing

    expect(store.tagStyles).toEqual({ project: { icon: null, color: '#1a73e8' } })
  })

  it('shows what an earlier save stored when it answers after the latest one failed', async () => {
    const store = fakeStore()
    const first = heldRequest(store)
    const second = heldRequest(store)
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const earlier = saveTagStyle(store, 'project', { color: '#e5484d' })
    const latest = saveTagStyle(store, 'project', { color: '#1a73e8' })
    second.reject()
    await latest
    first.resolve({ name: 'project', icon: null, color: '#e5484d' })
    await earlier

    expect(store.tagStyles).toEqual({ project: { icon: null, color: '#e5484d' } })
  })

  it('hands the offline copy only styles the Worker has stored', async () => {
    const store = {
      ...fakeStore({ home: { icon: '🏠', color: null } }),
      cacheTagStyles: vi.fn(),
    }
    heldRequest(store)
    const pendingHome = saveTagStyle(store, 'home', { color: '#e5484d' })
    await saveTagStyle(store, 'project', { color: '#1a73e8' })

    expect(store.cacheTagStyles).toHaveBeenLastCalledWith({
      home: { icon: '🏠', color: null },
      project: { icon: null, color: '#1a73e8' },
    })
    void pendingHome
  })

  it('keeps the offline copy of the workspace in step with a stored style', async () => {
    const store = { ...fakeStore(), cacheTagStyles: vi.fn() }
    await saveTagStyle(store, 'home', { icon: '🏠' })
    expect(store.cacheTagStyles).toHaveBeenCalled()
  })
})

describe('withPendingTagStyles', () => {
  it("keeps a tag's new look through a workspace read that started before it was saved", async () => {
    const store = fakeStore({ project: { icon: null, color: '#e5484d' } })
    let finish
    store.request.mockImplementationOnce(
      () =>
        new Promise(
          (resolve) =>
            (finish = () => resolve({ tag: { name: 'project', icon: null, color: '#1a73e8' } })),
        ),
    )
    const save = saveTagStyle(store, 'project', { color: '#1a73e8' })

    // The read answers with what the Worker held before the save.
    const served = { project: { icon: null, color: '#e5484d' }, home: { icon: '🏠', color: null } }
    expect(withPendingTagStyles(store, served)).toEqual({
      project: { icon: null, color: '#1a73e8' },
      home: { icon: '🏠', color: null },
    })

    finish()
    await save
    // Nothing is pending now: a read is taken as it is.
    expect(withPendingTagStyles(store, served)).toEqual(served)
  })

  it('keeps a style being cleared cleared', async () => {
    const store = fakeStore({ project: { icon: null, color: '#e5484d' } })
    heldRequest(store)
    saveTagStyle(store, 'project', { color: null })
    expect(withPendingTagStyles(store, { project: { icon: null, color: '#e5484d' } })).toEqual({})
  })
})
