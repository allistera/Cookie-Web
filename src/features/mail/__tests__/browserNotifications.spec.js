import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  browserNotificationPermission,
  browserNotificationPreferenceKey,
  browserNotificationsEnabled,
  browserNotificationsSupported,
  EMAIL_NOTIFICATION_ACTIONS,
  requestBrowserNotificationPermission,
  saveBrowserNotificationsEnabled,
  showNewEmailNotification,
} from '../browserNotifications'

beforeEach(() => localStorage.clear())
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('browser notification preferences', () => {
  it('separates account preferences and requires an account', () => {
    expect(browserNotificationPreferenceKey(null)).toBeNull()
    saveBrowserNotificationsEnabled(null, true)
    expect(localStorage.length).toBe(0)
    expect(browserNotificationsEnabled(null)).toBe(false)
    saveBrowserNotificationsEnabled('alice', true)
    saveBrowserNotificationsEnabled('bob', false)
    expect(browserNotificationsEnabled('alice')).toBe(true)
    expect(browserNotificationsEnabled('bob')).toBe(false)
    expect(browserNotificationsEnabled('carol')).toBe(false)
  })

  it.each(['not-json', '{"enabled":"true"}', '{"enabled":false}'])(
    'rejects invalid or disabled stored preference %s',
    (value) => {
      localStorage.setItem(browserNotificationPreferenceKey('alice'), value)
      expect(browserNotificationsEnabled('alice')).toBe(false)
    },
  )

  it('tolerates unavailable storage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('Storage blocked')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Storage blocked')
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(browserNotificationsEnabled('alice')).toBe(false)
    saveBrowserNotificationsEnabled('alice', true)
    expect(console.error).toHaveBeenCalledWith(
      'Failed to save browser notification preference:',
      expect.any(Error),
    )
  })
})

describe('browser notification permission and delivery', () => {
  it('handles browsers without notification support', async () => {
    vi.stubGlobal('Notification', undefined)
    expect(browserNotificationsSupported()).toBe(false)
    expect(browserNotificationPermission()).toBe('unsupported')
    expect(await requestBrowserNotificationPermission()).toBe('unsupported')
    expect(await showNewEmailNotification({ id: 'mail' })).toBeNull()
  })

  it.each(['denied', 'granted'])(
    'returns existing %s permission without prompting',
    async (permission) => {
      const requestPermission = vi.fn()
      vi.stubGlobal('Notification', { permission, requestPermission })
      expect(browserNotificationPermission()).toBe(permission)
      expect(await requestBrowserNotificationPermission()).toBe(permission)
      expect(requestPermission).not.toHaveBeenCalled()
    },
  )

  it('requests permission only when it has not been decided', async () => {
    const requestPermission = vi.fn().mockResolvedValue('granted')
    vi.stubGlobal('Notification', { permission: 'default', requestPermission })
    expect(browserNotificationsSupported()).toBe(true)
    expect(await requestBrowserNotificationPermission()).toBe('granted')
    expect(requestPermission).toHaveBeenCalledOnce()
  })

  it.each([
    [{ id: 'mail-1', sender: 'Alice', subject: 'Meeting' }, 'New email from Alice', 'Meeting'],
    [{ id: 'mail-2' }, 'New email from Unknown sender', '(No subject)'],
  ])(
    'shows a notification for $0.id and focuses the app on click',
    async (message, title, body) => {
      const close = vi.fn()
      const Notification = vi.fn(function () {
        this.close = close
      })
      vi.stubGlobal('Notification', Notification)
      const focus = vi.spyOn(window, 'focus').mockImplementation(() => {})
      const open = vi.fn()
      const result = await showNewEmailNotification(message, open)
      expect(Notification).toHaveBeenCalledExactlyOnceWith(title, {
        body,
        icon: '/icons/icon-192.png',
        tag: `cookie-email-${message.id}`,
      })
      result.onclick()
      expect(focus).toHaveBeenCalledOnce()
      expect(close).toHaveBeenCalledOnce()
      expect(open).toHaveBeenCalledWith(`/inbox?open=${message.id}`)
    },
  )

  it('uses service worker notifications with Done, Snooze and Reply actions when active', async () => {
    const showNotification = vi.fn().mockResolvedValue()
    const Notification = vi.fn()
    vi.stubGlobal('Notification', Notification)
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn().mockResolvedValue({ active: {}, showNotification }),
      },
    })

    const result = await showNewEmailNotification({
      id: 'mail-sw',
      sender: 'Bob',
      subject: 'Project update',
    })

    expect(result).toEqual({ kind: 'service-worker', tag: 'cookie-email-mail-sw' })
    expect(showNotification).toHaveBeenCalledExactlyOnceWith('New email from Bob', {
      body: 'Project update',
      icon: '/icons/icon-192.png',
      tag: 'cookie-email-mail-sw',
      actions: EMAIL_NOTIFICATION_ACTIONS,
      data: { type: 'email', messageId: 'mail-sw' },
    })
    expect(Notification).not.toHaveBeenCalled()
    delete navigator.serviceWorker
  })

  it('falls back to the Window Notification API when showNotification fails', async () => {
    const close = vi.fn()
    const Notification = vi.fn(function () {
      this.close = close
    })
    vi.stubGlobal('Notification', Notification)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn().mockResolvedValue({
          active: {},
          showNotification: vi.fn().mockRejectedValue(new TypeError('actions unsupported')),
        }),
      },
    })

    const result = await showNewEmailNotification({ id: 'mail-fb', sender: 'Cara', subject: 'Hi' })

    expect(Notification).toHaveBeenCalledOnce()
    expect(result).not.toBeNull()
    delete navigator.serviceWorker
  })

  it('ignores missing messages and handles rejected notification construction', async () => {
    const Notification = vi.fn(function () {
      throw new Error('Permission denied')
    })
    vi.stubGlobal('Notification', Notification)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await showNewEmailNotification(null)).toBeNull()
    expect(Notification).not.toHaveBeenCalled()
    expect(await showNewEmailNotification({ id: 'mail' })).toBeNull()
    expect(console.error).toHaveBeenCalledWith(
      'Failed to show browser notification:',
      expect.any(Error),
    )
  })
})
