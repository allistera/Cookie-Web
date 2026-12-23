import { afterEach, describe, expect, it, vi } from 'vitest'
import { orderedItems, readSidebarOrder } from '../sidebarOrder'

const sections = [
  { id: 'areas', label: 'Areas' },
  { id: 'boxes', label: 'Boxes' },
  { id: 'labels', label: 'Labels' },
]
const key = 'cookie-sidebar-order-email'

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.removeItem(key)
})

describe('sidebar order', () => {
  it('keeps new entries and renders each current item once using the latest data', () => {
    expect(orderedItems(sections, ['boxes', 'removed', 'boxes', 'areas'])).toEqual([
      sections[1],
      sections[0],
      sections[2],
    ])
    expect(orderedItems(sections, null)).toEqual(sections)
  })

  it('only restores lists that belong to this sidebar', () => {
    localStorage.setItem(
      key,
      JSON.stringify({ sections: ['boxes'], areas: ['feed'], boxes: 'inbox', other: [] }),
    )
    expect(readSidebarOrder(key, sections)).toEqual({ sections: ['boxes'], areas: ['feed'] })
  })

  it('uses defaults when storage is absent, malformed or blocked', () => {
    expect(readSidebarOrder(key, sections)).toEqual({})
    localStorage.setItem(key, '{')
    expect(readSidebarOrder(key, sections)).toEqual({})
    vi.stubGlobal('localStorage', {
      getItem() {
        throw new Error('unavailable')
      },
    })
    expect(readSidebarOrder(key, sections)).toEqual({})
  })
})
