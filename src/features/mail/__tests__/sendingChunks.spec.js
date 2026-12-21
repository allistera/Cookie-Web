import { afterEach, expect, it, vi } from 'vitest'

import { loadMailSending, replaceChunkLoader } from '../sendingChunks'
import { APP_UPDATED } from '../../../lib/staleChunkReload'

let restore
afterEach(() => {
  restore?.()
  vi.restoreAllMocks()
})

it('loads the send code once and shares it', async () => {
  const first = loadMailSending()
  expect(loadMailSending()).toBe(first)
  const mailSending = await first
  expect(mailSending.sendMail).toBeInstanceOf(Function)
})

it('forgets a failed load, so the next press fetches again', async () => {
  const load = vi
    .fn()
    .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module: /a.js'))
    .mockResolvedValue({ sendMail: 'module' })
  restore = replaceChunkLoader('mailSending', load)

  await expect(loadMailSending()).rejects.toMatchObject({ code: APP_UPDATED })
  await expect(loadMailSending()).resolves.toEqual({ sendMail: 'module' })
  await expect(loadMailSending()).resolves.toEqual({ sendMail: 'module' })
  expect(load).toHaveBeenCalledTimes(2)
})
