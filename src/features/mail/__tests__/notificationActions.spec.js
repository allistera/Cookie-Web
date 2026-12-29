import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setAuth0Client } from '../../../auth0-client'
import { useInboxStore } from '../../../stores/inbox'
import { useAppBusStore } from '../../../stores/appBus'
import {
  defaultNotificationSnoozeChoice,
  isValidNotificationAction,
  runEmailNotificationAction,
} from '../notificationActions'

describe('email notification actions', () => {
  let store
  let appBus
  let router

  beforeEach(() => {
    setActivePinia(createPinia())
    setAuth0Client({ getAccessTokenSilently: vi.fn().mockResolvedValue('token') })
    store = useInboxStore()
    store.userId = 'user-1'
    store.isInboxLoaded = true
    appBus = useAppBusStore()
    router = { push: vi.fn().mockResolvedValue() }
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    setAuth0Client(null)
  })

  it('validates supported notification actions and picks the first snooze preset', () => {
    expect(isValidNotificationAction('done')).toBe(true)
    expect(isValidNotificationAction('snooze')).toBe(true)
    expect(isValidNotificationAction('reply')).toBe(true)
    expect(isValidNotificationAction('open')).toBe(true)
    expect(isValidNotificationAction('delete')).toBe(false)

    const afternoon = new Date(2026, 6, 14, 14, 15, 0)
    expect(defaultNotificationSnoozeChoice(afternoon)).toMatchObject({
      id: 'later-today',
      label: 'Later today',
    })
    const lateNight = new Date(2026, 6, 14, 23, 59, 30)
    expect(defaultNotificationSnoozeChoice(lateNight)).toMatchObject({
      id: 'tomorrow',
      label: 'Tomorrow',
    })
  })

  it('marks a loaded email done without navigating away', async () => {
    const email = { id: 'm1', subject: 'Hello', unread: true, isArchived: false }
    store.traditionalEmails = [email]
    const archive = vi.spyOn(store, 'archiveEmail').mockReturnValue(() => {})

    const ok = await runEmailNotificationAction({
      action: 'done',
      messageId: 'm1',
      store,
      router,
      appBus,
    })

    expect(ok).toBe(true)
    expect(archive).toHaveBeenCalledExactlyOnceWith(email)
    expect(router.push).not.toHaveBeenCalled()
  })

  it('snoozes a loaded email to Later today without navigating away', async () => {
    const email = { id: 'm2', subject: 'Later', unread: true, isArchived: false }
    store.traditionalEmails = [email]
    const update = vi.spyOn(store, 'updateMessage').mockResolvedValue({})
    const now = new Date(2026, 6, 14, 10, 0, 0)

    const ok = await runEmailNotificationAction({
      action: 'snooze',
      messageId: 'm2',
      store,
      router,
      appBus,
      now,
    })

    expect(ok).toBe(true)
    expect(update).toHaveBeenCalledWith(
      'm2',
      { scheduled_for: new Date(2026, 6, 14, 13, 0, 0).toISOString() },
      false,
    )
    expect(router.push).not.toHaveBeenCalled()
  })

  it('navigates to the inbox with action=reply for Reply and open-only for Open', async () => {
    expect(
      await runEmailNotificationAction({
        action: 'reply',
        messageId: 'm3',
        store,
        router,
        appBus,
      }),
    ).toBe(true)
    expect(router.push).toHaveBeenLastCalledWith({
      path: '/inbox',
      query: { open: 'm3', action: 'reply' },
    })
    expect(appBus.emailOpenRequests).toBe(1)

    expect(
      await runEmailNotificationAction({
        action: 'open',
        messageId: 'm3',
        store,
        router,
        appBus,
      }),
    ).toBe(true)
    expect(router.push).toHaveBeenLastCalledWith({
      path: '/inbox',
      query: { open: 'm3' },
    })
    expect(appBus.emailOpenRequests).toBe(2)
  })

  it('hydrates an unloaded email by id before archiving and refreshes inbox counts', async () => {
    store.isInboxLoaded = false
    const archive = vi.spyOn(store, 'archiveEmail').mockReturnValue(() => {})
    const loadState = vi.spyOn(store, 'loadInboxState').mockResolvedValue()
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          emails: [
            {
              id: 'm4',
              subject: 'Unloaded',
              from_address: 'a@example.com',
              sent_at: '2026-07-14T10:00:00Z',
              is_unread: true,
              is_archived: false,
            },
          ],
        }),
      }),
    )

    const ok = await runEmailNotificationAction({
      action: 'done',
      messageId: 'm4',
      store,
      router,
      appBus,
    })

    expect(ok).toBe(true)
    expect(archive).toHaveBeenCalledWith(expect.objectContaining({ id: 'm4' }))
    expect(loadState).toHaveBeenCalledWith({ force: true })
  })

  it('reports an error when the target email cannot be found and ignores invalid requests', async () => {
    store.isInboxLoaded = false
    const notify = vi.spyOn(store, 'notify').mockImplementation(() => {})
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ emails: [] }) }),
    )

    expect(
      await runEmailNotificationAction({ action: 'done', messageId: 'missing', store, router }),
    ).toBe(false)
    expect(notify).toHaveBeenCalledWith('Could not find that email.', 'error')

    expect(
      await runEmailNotificationAction({ action: 'bogus', messageId: 'm1', store, router }),
    ).toBe(false)
    store.userId = null
    expect(
      await runEmailNotificationAction({ action: 'done', messageId: 'm1', store, router }),
    ).toBe(false)
  })
})
