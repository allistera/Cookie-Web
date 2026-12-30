// Promise wrapper over the one IndexedDB database the offline features
// share: a `cache` store of the last server responses the stores hydrate
// from when a request fails at the network layer (offlineCache.js), and an
// `outbox` store of changes made while offline, replayed in order once the
// app is back (outbox.js). Every operation resolves null instead of
// throwing when IndexedDB is missing, blocked (private browsing in some
// browsers) or refuses a transaction, so a store can never be broken by its
// own offline cache.
const DB_NAME = 'cookie-offline'
const DB_VERSION = 2
export const CACHE_STORE = 'cache'
export const OUTBOX_STORE = 'outbox'

/** @internal */
export function createOfflineDb({ indexedDB = globalThis.indexedDB ?? null, name = DB_NAME } = {}) {
  let opening = null

  function open() {
    if (!indexedDB) return Promise.resolve(null)
    opening ??= new Promise((resolve) => {
      let request
      try {
        request = indexedDB.open(name, DB_VERSION)
      } catch (error) {
        console.error('Offline storage is unavailable:', error)
        opening = null
        resolve(null)
        return
      }
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(CACHE_STORE)) db.createObjectStore(CACHE_STORE)
        if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
          db.createObjectStore(OUTBOX_STORE, { keyPath: 'seq', autoIncrement: true })
        }
        const outbox = request.transaction.objectStore(OUTBOX_STORE)
        if (!outbox.indexNames.contains('owner')) outbox.createIndex('owner', 'owner')
        if (!outbox.indexNames.contains('resource')) {
          outbox.createIndex('resource', ['owner', 'kind', 'key'], { unique: true })
        }
        if (!outbox.indexNames.contains('kind')) outbox.createIndex('kind', ['owner', 'kind'])
        if (!outbox.indexNames.contains('failure')) {
          outbox.createIndex('failure', ['owner', 'failure'])
        }
      }
      request.onsuccess = () => {
        const db = request.result
        // Another tab upgrading (or deleting) the database, or the browser
        // closing the connection under memory/storage pressure: drop this
        // handle so the next operation reopens cleanly.
        db.onversionchange = () => {
          db.close()
          opening = null
        }
        db.onclose = () => {
          opening = null
        }
        resolve(db)
      }
      request.onerror = () => {
        console.error('Offline storage failed to open:', request.error)
        opening = null
        resolve(null)
      }
      request.onblocked = () => {
        opening = null
        resolve(null)
      }
    })
    return opening
  }

  async function run(storeName, mode, operate) {
    const db = await open()
    if (!db) return null
    return new Promise((resolve) => {
      let transaction
      try {
        transaction = db.transaction(storeName, mode)
      } catch (error) {
        console.error('Offline storage transaction failed:', error)
        resolve(null)
        return
      }
      let result = null
      let request
      try {
        request = operate(transaction.objectStore(storeName))
      } catch (error) {
        console.error('Offline storage operation failed:', error)
        try {
          transaction.abort()
        } catch {
          // Ignore abort errors on already-inactive transactions.
        }
        resolve(null)
        return
      }
      request.onsuccess = () => {
        result = request.result ?? null
      }
      transaction.oncomplete = () => resolve(result)
      transaction.onerror = () => {
        console.error('Offline storage write failed:', transaction.error)
        resolve(null)
      }
      transaction.onabort = () => resolve(null)
    })
  }

  const clear = (storeName) => run(storeName, 'readwrite', (store) => store.clear())

  // Issue all indexed reads within the write transaction. The last callback
  // applies the batch synchronously, including repeated edits to the same key.
  async function updateOutbox(keys, update) {
    const storeName = OUTBOX_STORE
    const db = await open()
    if (!db) return null
    return new Promise((resolve) => {
      let transaction
      try {
        transaction = db.transaction(storeName, 'readwrite')
      } catch (error) {
        console.error('Offline storage transaction failed:', error)
        resolve(null)
        return
      }
      const store = transaction.objectStore(storeName)
      const current = []
      let remaining = keys.length
      const index = store.index('resource')
      for (const key of keys) {
        const request = index.get(key)
        request.onsuccess = () => {
          if (request.result) current.push(request.result)
          if (--remaining) return
          try {
            for (const value of update(current)) store.put(value)
          } catch (error) {
            console.error('Offline storage write failed:', error)
            transaction.abort()
          }
        }
      }
      transaction.oncomplete = () => resolve(true)
      transaction.onerror = () => {
        console.error('Offline storage write failed:', transaction.error)
        resolve(null)
      }
      transaction.onabort = () => resolve(null)
    })
  }

  // A read/modify/write in one transaction. Returning undefined keeps the
  // current value; null deletes it. Used when an acknowledgement must not
  // remove a newer local edit that arrived while its request was in flight.
  function mutate(storeName, key, update) {
    return mutateMany(storeName, [key], ([value]) => [update(value)])
  }

  // Read all keys in the same transaction before moving data between them.
  async function mutateMany(storeName, keys, update) {
    const db = await open()
    if (!db) return null
    return new Promise((resolve) => {
      let transaction
      try {
        transaction = db.transaction(storeName, 'readwrite')
      } catch {
        resolve(null)
        return
      }
      const store = transaction.objectStore(storeName)
      let changed = false
      const requests = keys.map((key) => store.get(key))
      // IndexedDB processes reads in request order.
      requests.at(-1).onsuccess = () => {
        try {
          const values = update(requests.map((request) => request.result))
          values?.forEach((next, index) => {
            if (next === undefined) return
            if (next === null) store.delete(keys[index])
            else if (store.keyPath) store.put(next)
            else store.put(next, keys[index])
            changed = true
          })
        } catch {
          transaction.abort()
        }
      }
      transaction.oncomplete = () => resolve(changed)
      transaction.onerror = () => resolve(null)
      transaction.onabort = () => resolve(null)
    })
  }

  return {
    get: (storeName, key) => run(storeName, 'readonly', (store) => store.get(key)),
    getAll: async (storeName) =>
      (await run(storeName, 'readonly', (store) => store.getAll())) ?? [],
    // Returns the stored key (the generated one for the outbox).
    put: (storeName, value, key) =>
      run(storeName, 'readwrite', (store) =>
        key === undefined ? store.put(value) : store.put(value, key),
      ),
    updateOutbox,
    outboxBy: async (index, key) =>
      (await run(OUTBOX_STORE, 'readonly', (store) => store.index(index).getAll(key))) ?? [],
    outboxCount: async (owner) =>
      (await run(OUTBOX_STORE, 'readonly', (store) => store.index('owner').count(owner))) ?? 0,
    outboxEntry: (owner, kind, key) =>
      indexedDB &&
      run(OUTBOX_STORE, 'readonly', (store) => store.index('resource').get([owner, kind, key])),
    // Like outboxEntry, false at once without IndexedDB, so a caller that
    // finds nothing queued does not wait a turn to learn it.
    outboxOfKind: (owner, kind) =>
      indexedDB &&
      run(OUTBOX_STORE, 'readonly', (store) => store.index('kind').getAll([owner, kind])),
    mutate,
    mutateMany,
    delete: (storeName, key) => run(storeName, 'readwrite', (store) => store.delete(key)),
    clear,
    clearAll: () => Promise.all([clear(CACHE_STORE), clear(OUTBOX_STORE)]),
  }
}

let instance = null

export function getOfflineDb() {
  instance ??= createOfflineDb()
  return instance
}

// Tests hand in a database over fake-indexeddb here rather than mocking the
// module; null restores the lazily created default.
/** @internal */
export function setOfflineDb(db) {
  instance = db
}
