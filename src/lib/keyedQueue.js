// Runs async work for the same key strictly in order while allowing different
// keys to run concurrently. A rejected call never blocks later calls for the
// same key; the caller still receives its own promise's rejection.
export function createKeyedQueue() {
  const queues = new Map()
  return function enqueue(key, perform) {
    const prior = queues.get(key)
    const pending = prior ? prior.then(perform, perform) : perform()
    queues.set(key, pending)
    pending
      .finally(() => {
        if (queues.get(key) === pending) queues.delete(key)
      })
      .catch(() => {})
    return pending
  }
}

// Same contract as createKeyedQueue, isolated per owner object (such as a
// Pinia store instance) via a WeakMap so recreated stores never share queues.
export function createOwnerKeyedQueue() {
  const byOwner = new WeakMap()
  return function enqueue(owner, key, perform) {
    let queue = byOwner.get(owner)
    if (!queue) {
      queue = createKeyedQueue()
      byOwner.set(owner, queue)
    }
    return queue(key, perform)
  }
}
