// Unit tests never reach the network. jsdom has no fetch of its own, so a
// call that no spec mocked went out through Node's and reached whatever it
// named, production Workers included: opening an email in a spec asked three
// of them for its notes, its document links and to mark it read, and the
// suite made some 180 such calls a run.
//
// A call no spec mocked now gets no answer. It stays pending, as a request
// does on a stalled connection, until its signal aborts it. A spec that waits
// on one times out and so names itself. One that only set it off in passing
// is left alone, and no late answer arrives to change state under the specs
// that follow. Loopback stays open for the specs that start a server of
// their own.
const networkFetch = globalThis.fetch
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

globalThis.fetch = (input, init) => {
  let hostname = 'localhost'
  try {
    hostname = new URL(String(input?.url ?? input), 'http://localhost').hostname
  } catch {
    // Not a URL at all: the real fetch refuses it in its own words.
  }
  if (LOOPBACK.has(hostname)) return networkFetch(input, init)
  const signal = init?.signal ?? input?.signal
  return new Promise((resolve, reject) => {
    if (signal?.aborted) reject(signal.reason)
    else signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
}
