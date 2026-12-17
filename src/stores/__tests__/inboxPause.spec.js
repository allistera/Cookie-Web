import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { inboxPauseOf, pauseInbox, resumeInbox } from '../../lib/inboxPause'
import { heldInboxEmails } from '../../lib/heldInboxEmails'
import { useInboxStore } from '../inbox'

const PAUSED = Date.parse('2026-12-16T12:00:00Z')
const BEFORE = '2026-12-16T11:00:00Z'
const AFTER = '2026-12-16T13:00:00Z'
const email = (id, values = {}) => ({ id, sentAt: AFTER, unread: true, labels: [], ...values })

describe('inbox pause', () => {
  let store
  const heldIds = () => heldInboxEmails(store).map(({ id }) => id)

  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    store = useInboxStore()
    store.userId = 'user-1'
    vi.useFakeTimers({ now: PAUSED })
  })
  afterEach(() => {
    resumeInbox('user-1')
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

    pauseInbox('user-1', [])
    expect(heldIds()).toEqual(['plain'])
    expect(store.visibleUnreadCount).toBe(4)

    resumeInbox('user-1')
    expect(heldIds()).toEqual([])
    expect(store.visibleUnreadCount).toBe(6)
  })

  it('counts only unread Important inbox rows, even with a larger mailbox total', () => {
    store.traditionalEmails = [
      email('old', { sentAt: BEFORE }),
      email('star', { starred: true, isPriority: true }),
      email('screened', { screeningStatus: 'held', isPriority: true }),
      email('read', { unread: false, isPriority: true }),
    ]
    store.unreadInboxCount = 47
    pauseInbox('user-1', store.traditionalEmails)
    expect(store.visibleUnreadCount).toBe(0)
    store.traditionalEmails[0].isPriority = true
    expect(store.visibleUnreadCount).toBe(1)
    store.traditionalEmails[0].unread = false
    expect(store.visibleUnreadCount).toBe(0)
    resumeInbox('user-1')
    expect(store.visibleUnreadCount).toBe(47)
  })

  it('excludes the open email from the new arrivals counter', () => {
    store.traditionalEmails = [email('open')]
    pauseInbox('user-1', [])
    store.openEmailId = 'open'
    expect(heldIds()).toEqual([])
  })

  it('keeps mail already in the inbox whose sender has a fast clock', () => {
    store.traditionalEmails = [email('early')]
    pauseInbox('user-1', store.traditionalEmails)
    store.traditionalEmails.push(email('later'))
    expect(heldIds()).toEqual(['later'])
  })

  it('keeps the unread count steady while search results replace the list', () => {
    store.traditionalEmails = [email('plain'), email('rated', { isPriority: true })]
    store.unreadInboxCount = 2
    pauseInbox('user-1', [])
    store.showSearchResults('query', [])
    expect(store.visibleUnreadCount).toBe(1)
    store.showSearchResults('another', [])
    expect(store.visibleUnreadCount).toBe(1)
  })

  it('belongs to one account', () => {
    pauseInbox('user-1', [])
    expect(inboxPauseOf('user-1').at).toBe(PAUSED)
    expect(inboxPauseOf('user-2')).toBeNull()
    expect(inboxPauseOf(null)).toBeNull()
  })

  it('follows a pause made in another tab', () => {
    localStorage.setItem(
      'cookie:inbox-pause',
      JSON.stringify({ 'user-1': { at: BEFORE, shown: [] } }),
    )
    globalThis.dispatchEvent(new StorageEvent('storage', { key: 'cookie:inbox-pause' }))
    expect(store.inboxPause.at).toBe(Date.parse(BEFORE))
  })
})
