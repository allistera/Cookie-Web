import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import { newerOfRowAndRecovery, offerReload } from '../appUpdated'
import { holdStaleReload } from '../../../lib/staleChunkReload'
import { useToastStore } from '../../../stores/toasts'

let toasts
let store
let location
beforeEach(() => {
  setActivePinia(createPinia())
  toasts = useToastStore()
  store = { notify: toasts.notify, pendingSend: null, isSendingEmail: false }
  location = { reload: vi.fn(), assign: vi.fn() }
  vi.stubGlobal('location', location)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const runLatest = () => toasts.runToastAction(toasts.toasts.at(-1).id)

it('saves first, then reloads to the page the message comes back on', async () => {
  const keep = vi.fn(async () => 'https://cookie.example/inbox?open=1')
  offerReload(store, 'Cookie was updated.', keep)
  expect(toasts.toasts.at(-1).action).toMatchObject({ label: 'Reload', undo: false })
  await runLatest()
  expect(keep).toHaveBeenCalledOnce()
  expect(location.assign).toHaveBeenCalledWith('https://cookie.example/inbox?open=1')
})

it('does not reload when the message could not be saved', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  offerReload(store, 'Cookie was updated.', () => Promise.reject(new Error('offline')))
  await runLatest()
  expect(location.reload).not.toHaveBeenCalled()
  expect(toasts.toasts.at(-1).message).toBe(
    'Your message could not be saved, so Cookie did not reload.',
  )
})

it('does not reload over an email counting down or being sent', async () => {
  const keep = vi.fn()
  store.pendingSend = { secondsLeft: 3 }
  offerReload(store, 'Cookie was updated.', keep)
  await runLatest()
  expect(keep).not.toHaveBeenCalled()
  expect(location.reload).not.toHaveBeenCalled()
  expect(toasts.toasts.at(-1).message).toBe(
    'An email is still being sent. Reload once it has gone.',
  )
})

it('waits for a send in flight before reloading', async () => {
  let finish
  const send = holdStaleReload(new Promise((resolve) => (finish = resolve)))
  offerReload(store, 'Cookie was updated.', async () => undefined)
  await runLatest()
  expect(location.reload).not.toHaveBeenCalled()
  finish()
  await send
  await vi.waitFor(() => expect(location.reload).toHaveBeenCalledOnce())
})

it('keeps one offer on screen: a quiet one leaves it, a new one replaces it', () => {
  offerReload(store, 'first', vi.fn())
  offerReload(store, 'quiet', vi.fn(), { quiet: true })
  expect(toasts.toasts.map((toast) => toast.message)).toEqual(['first'])
  offerReload(store, 'second', vi.fn())
  expect(toasts.toasts.map((toast) => toast.message)).toEqual(['second'])
})

it('prefers the recovery copy only when it is newer than the row', () => {
  const row = { id: 'd1', text: 'old', updatedAt: '2026-12-21T12:00:00Z' }
  const newer = { savedAt: Date.parse('2026-12-21T12:05:00Z'), snapshot: { text: 'new', id: 'x' } }
  const older = { savedAt: Date.parse('2026-12-21T11:55:00Z'), snapshot: { text: 'older' } }
  expect(newerOfRowAndRecovery(row, newer)).toMatchObject({ id: 'd1', text: 'new' })
  expect(newerOfRowAndRecovery(row, older)).toBe(row)
  expect(newerOfRowAndRecovery(row, undefined)).toBe(row)
})
