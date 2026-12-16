import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { inboxPausedAt, setInboxPaused } from '../../lib/inboxPause'
import { useInboxStore } from '../inbox'

const PAUSED = Date.parse('2026-12-16T12:00:00Z')
const BEFORE = '2026-12-16T11:00:00Z'
const AFTER = '2026-12-16T13:00:00Z'
const email = (id, values = {}) => ({ id, sentAt: AFTER, unread: true, labels: [], ...values })

describe('inbox pause', () => {
  let store
  const heldIds = () => store.heldEmails.map(({ id }) => id)

  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    store = useInboxStore()
    store.userId = 'user-1'
    vi.useFakeTimers({ now: PAUSED })
  })
  afterEach(() => {
    setInboxPaused('user-1', false)
    vi.useRealTimers()
  })

  it('holds only unimportant mail sent since the pause, until it is resumed', () => {
    store.categories = [{ id: 'vip', name: 'Important' }]
    store.traditionalEmails = [
      email('plain'),
      email('old', { sentAt: BEFORE }),
      email('rated', { isPriority: true }),
      email('category', { category: { id: 'vip' } }),
      email('reminder', { followUpAt: BEFORE }),
      email('due', { scheduledFor: BEFORE }),
    ]
    store.unreadInboxCount = 6
    expect(heldIds()).toEqual([])

    setInboxPaused('user-1', true)
    expect(heldIds()).toEqual(['plain'])
    expect(store.visibleUnreadCount).toBe(5)

    setInboxPaused('user-1', false)
    expect(heldIds()).toEqual([])
    expect(store.visibleUnreadCount).toBe(6)
  })

  it('never holds the open email, so the reader stays open', () => {
    store.traditionalEmails = [email('open')]
    setInboxPaused('user-1', true)
    store.openEmailId = 'open'
    expect(heldIds()).toEqual([])
  })

  it('belongs to one account', () => {
    setInboxPaused('user-1', true)
    expect(inboxPausedAt('user-1')).toBe(PAUSED)
    expect(inboxPausedAt('user-2')).toBeNull()
    expect(inboxPausedAt(null)).toBeNull()
  })

  it('follows a pause made in another tab', () => {
    localStorage.setItem('cookie:inbox-paused-at', JSON.stringify({ 'user-1': BEFORE }))
    globalThis.dispatchEvent(new StorageEvent('storage', { key: 'cookie:inbox-paused-at' }))
    expect(store.inboxPausedAt).toBe(Date.parse(BEFORE))
  })
})
