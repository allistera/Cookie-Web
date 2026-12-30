import { effectScope, nextTick } from 'vue'
import { setActivePinia, createPinia } from 'pinia'
import { describe, beforeEach, afterEach, it, expect, vi } from 'vitest'

import { useAppBadge } from '../useAppBadge'
import { useInboxStore } from '../../stores/inbox'
import { pauseInbox, resumeInbox } from '../../features/mail/inboxPause'

describe('useAppBadge', () => {
  let store
  let scope
  let set
  let clear
  let setLatestMail

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    scope = effectScope()
    set = vi.fn()
    clear = vi.fn()
    setLatestMail = vi.fn()
  })

  afterEach(() => {
    scope.stop()
  })

  function mount() {
    scope.run(() => useAppBadge(store, { set, clear, setLatestMail }))
  }

  it('waits for mailbox state before reporting 0, reports once loaded, and clears on sign-out', async () => {
    mount()
    expect(set).not.toHaveBeenCalled()
    expect(setLatestMail).not.toHaveBeenCalled()

    store.unreadInboxCount = 4
    store.isInboxStateLoaded = true
    await nextTick()
    expect(set).toHaveBeenCalledTimes(1)
    expect(set).toHaveBeenLastCalledWith(4)

    store.isInboxStateLoaded = false
    store.isInboxLoaded = false
    store.unreadInboxCount = 0
    await nextTick()
    expect(clear).toHaveBeenCalledTimes(1)
    expect(setLatestMail).toHaveBeenLastCalledWith(null)
  })

  it('badges immediately with the current unread count', () => {
    store.isInboxStateLoaded = true
    store.unreadInboxCount = 3
    mount()

    expect(set).toHaveBeenCalledWith(3)
  })

  it('updates the badge as the unread count changes', async () => {
    store.isInboxStateLoaded = true
    store.unreadInboxCount = 0
    mount()

    store.unreadInboxCount = 5
    await nextTick()

    expect(set).toHaveBeenLastCalledWith(5)
  })

  it('reports the newest unread inbox mail before the count that includes it', async () => {
    store.isInboxStateLoaded = true
    mount()
    expect(setLatestMail).toHaveBeenLastCalledWith(null)

    store.traditionalEmails = [
      { id: 'old', unread: true, sentAt: '2026-01-01T10:00:00Z' },
      { id: 'new', unread: true, sentAt: '2026-01-02T10:00:00Z' },
      { id: 'read', unread: false, sentAt: '2026-01-03T10:00:00Z' },
      { id: 'sent', unread: true, isSent: true, sentAt: '2026-01-04T10:00:00Z' },
    ]
    store.unreadInboxCount = 2
    await nextTick()

    expect(setLatestMail).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'new' }))
    expect(setLatestMail.mock.invocationCallOrder.at(-1)).toBeLessThan(
      set.mock.invocationCallOrder.at(-1),
    )
    expect(set).toHaveBeenLastCalledWith(2)
  })

  it('sends only Important unread mail to the desktop while paused', async () => {
    store.isInboxLoaded = true
    store.userId = 'paused-desktop'
    store.traditionalEmails = [
      { id: 'important', unread: true, isPriority: true, sentAt: '2026-01-01T10:00:00Z' },
      { id: 'ordinary', unread: true, sentAt: '2026-01-02T10:00:00Z' },
    ]
    store.unreadInboxCount = 2
    mount()
    pauseInbox(store.userId)
    await nextTick()
    expect(setLatestMail).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'important' }))
    expect(set).toHaveBeenLastCalledWith(1)
    set.mockClear()
    setLatestMail.mockClear()
    store.traditionalEmails.unshift({ id: 'later', unread: true, sentAt: '2026-01-03T10:00:00Z' })
    store.unreadInboxCount++
    await nextTick()
    expect(set).not.toHaveBeenCalled()
    expect(setLatestMail).not.toHaveBeenCalled()
    resumeInbox(store.userId)
    await nextTick()
    expect(set).toHaveBeenLastCalledWith(3)
  })

  it('reports no mail while search results fill the list', async () => {
    store.isInboxLoaded = true
    store.traditionalEmails = [{ id: 'hit', unread: true, sentAt: '2026-01-01T10:00:00Z' }]
    store.activeSearchQuery = 'invoice'
    mount()

    expect(setLatestMail).toHaveBeenLastCalledWith(null)
  })

  it('clears the badge on scope dispose', () => {
    store.unreadInboxCount = 2
    mount()

    scope.stop()

    expect(clear).toHaveBeenCalled()
  })
})
