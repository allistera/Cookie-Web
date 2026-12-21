import { afterEach, expect, it, vi } from 'vitest'

import { loadMailSending, notifyAppUpdated, warmSending } from '../sendingChunks'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('loads the send code once and shares it', async () => {
  const first = loadMailSending()
  expect(loadMailSending()).toBe(first)
  const mailSending = await first
  expect(mailSending.sendMail).toBeInstanceOf(Function)
  await expect(warmSending()).resolves.toBeNull()
})

it('does not reload when saving the message first fails', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const reload = vi.fn()
  vi.stubGlobal('location', { reload })
  const notify = vi.fn()
  notifyAppUpdated({ notify }, 'Cookie was updated.', () => Promise.reject(new Error('offline')))
  await notify.mock.calls[0][2].run()

  expect(reload).not.toHaveBeenCalled()
  expect(notify).toHaveBeenLastCalledWith(
    'Your message could not be saved, so Cookie did not reload.',
    'error',
  )
})
