import { describe, expect, it } from 'vitest'
import { createKeyedQueue, createOwnerKeyedQueue } from '../keyedQueue'

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('createKeyedQueue', () => {
  it('serializes calls for the same key while running different keys concurrently', async () => {
    const enqueue = createKeyedQueue()
    const first = deferred()
    const log = []

    const a1 = enqueue('a', async () => {
      log.push('a1-start')
      await first.promise
      log.push('a1-end')
      return 1
    })
    const a2 = enqueue('a', async () => {
      log.push('a2-start')
      return 2
    })
    const b1 = enqueue('b', async () => {
      log.push('b1-start')
      return 3
    })

    expect(log).toEqual(['a1-start', 'b1-start'])
    first.resolve()
    expect(await Promise.all([a1, a2, b1])).toEqual([1, 2, 3])
    expect(log).toEqual(['a1-start', 'b1-start', 'a1-end', 'a2-start'])
  })

  it('continues running queued calls after a rejection for the same key', async () => {
    const enqueue = createKeyedQueue()
    const first = enqueue('a', async () => {
      throw new Error('boom')
    })
    const second = enqueue('a', async () => 'recovered')

    await expect(first).rejects.toThrow('boom')
    await expect(second).resolves.toBe('recovered')
  })
})

describe('createOwnerKeyedQueue', () => {
  it('isolates queues by owner object', async () => {
    const enqueue = createOwnerKeyedQueue()
    const owner1 = {}
    const owner2 = {}
    const first = deferred()
    const log = []

    const p1 = enqueue(owner1, 'same-id', async () => {
      log.push('o1-start')
      await first.promise
    })
    const p2 = enqueue(owner2, 'same-id', async () => {
      log.push('o2-start')
    })

    expect(log).toEqual(['o1-start', 'o2-start'])
    first.resolve()
    await Promise.all([p1, p2])
  })
})
