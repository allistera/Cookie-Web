import { describe, expect, it, vi } from 'vitest'

import { readTagStyles, saveTagStyle } from '../documentTagStyles'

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
})
