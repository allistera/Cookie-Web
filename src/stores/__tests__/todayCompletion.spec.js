import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { useTodayCompletion } from '../todayCompletion'
import { useInboxStore } from '../inbox'
import { useToastStore } from '../toasts'

describe('Today completion', () => {
  let inbox, completion, notifications
  const row = { key: 'task:a', task: { id: 'a' }, messageId: 'm' }

  beforeEach(() => {
    vi.useFakeTimers()
    setActivePinia(createPinia())
    inbox = useInboxStore()
    vi.spyOn(inbox, 'authHeaders').mockResolvedValue({})
    vi.spyOn(inbox, 'completeTask').mockResolvedValue({ ok: true })
    vi.spyOn(inbox, 'completeTopicItem').mockResolvedValue()
    completion = useTodayCompletion()
    notifications = useToastStore()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('undoes the most recent row and commits an earlier one only once', async () => {
    completion.complete(row)
    completion.complete(row)
    completion.complete({ key: 'mail:b', item: { message_id: 'b' } })
    expect(notifications.toasts).toHaveLength(2)
    expect(await inbox.undoLatestAction()).toBe(true)
    expect([...completion.pending]).toEqual(['task:a'])
    await vi.advanceTimersByTimeAsync(5999)
    expect(inbox.completeTask).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(inbox.completeTask).toHaveBeenCalledExactlyOnceWith('a')
    expect(inbox.completeTopicItem).not.toHaveBeenCalled()
    expect(completion.handledMessages.has('m')).toBe(true)
    expect(completion.pending.size).toBe(0)
  })

  it('restores a failed row and reports the failure', async () => {
    inbox.completeTask.mockRejectedValueOnce(new Error('Offline'))
    completion.complete(row)
    await vi.advanceTimersByTimeAsync(6000)
    expect(completion.pending.size).toBe(0)
    expect(completion.handledMessages.size).toBe(0)
    expect(notifications.toasts[0].kind).toBe('error')
  })

  it('uses the existing mail and commitment actions after Undo expires', async () => {
    const fetch = vi.fn(async () => Response.json({ ok: true }))
    vi.stubGlobal('fetch', fetch)
    const item = { message_id: 'b' }
    const commitment = { id: 'c', status: 'open' }
    completion.complete({ key: 'mail:b', item })
    completion.complete({ key: 'commitment:c', commitment })
    await vi.advanceTimersByTimeAsync(6000)
    expect(inbox.completeTopicItem).toHaveBeenCalledWith(item)
    expect(fetch).toHaveBeenCalledOnce()
    const [url, options] = fetch.mock.calls[0]
    expect(String(url)).toContain('/messages/commitments')
    expect(options.method).toBe('PATCH')
    expect(JSON.parse(options.body)).toEqual({ id: 'c', status: 'completed' })
    expect(commitment.status).toBe('completed')
  })

  it('drops pending work on account change', async () => {
    completion.complete(row)
    inbox.composeGeneration++
    await vi.advanceTimersByTimeAsync(6000)
    expect(inbox.completeTask).not.toHaveBeenCalled()
    expect(completion.pending.size).toBe(0)
    expect(notifications.toasts).toHaveLength(0)
  })
})
