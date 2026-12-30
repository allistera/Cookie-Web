import { isNetworkError, noteNetworkFailure, noteNetworkSuccess } from './connectivity'
import { startTiming } from './performance'

// Bodies sent as they are rather than as JSON: uploads and binary payloads.
export function isRawBody(body) {
  return (
    body instanceof FormData ||
    body instanceof Blob ||
    body instanceof URLSearchParams ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body)
  )
}

// For calls that were never timed and never moved the online state: an
// optional or AI call failing must not mark the app offline (that disables
// Send), and new calls must not shift the existing timing percentiles.
export const UNTRACKED = Object.freeze({ timing: false, trackConnectivity: false })

// HTTP mechanics shared by every Worker call; domain state and rollback stay
// with callers. A failure at the network layer (as opposed to an HTTP error)
// marks the app offline for send availability and outbox replay; any response
// marks it back online.
//
// An HTTP failure throws an Error carrying `status` and `headers`; when the
// response has a JSON body, that body is on `error.body`, and its `error` string, if any,
// becomes both `message` and `userMessage`.
//
// `params` (an object; null and undefined values are left out) is appended to
// the URL's query. Anything else (signal, cache, redirect, keepalive) is
// passed to fetch as it is. `responseType` is 'json' (204 resolves to null),
// 'blob', 'text', 'none' for a caller that does not read the body, or
// 'response' for one that reads it itself (a stream, or after other work).
// `timing` is false for none or a name for the measurement; with
// `trackConnectivity` false the call leaves the online state alone.
// Default request timeouts so a stalled socket cannot hang the UI or hold the
// cross-tab `cookie-outbox-replay` Web Lock forever. Callers that pass their
// own `signal` control cancellation directly unless `timeoutMs` is set.
const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_UNTRACKED_TIMEOUT_MS = 180_000

export async function jsonRequest(
  url,
  {
    method = 'GET',
    body,
    headers = {},
    params,
    responseType = 'json',
    timing = true,
    trackConnectivity = true,
    timeoutMs,
    ...init
  } = {},
) {
  if (params) {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) query.set(key, value)
    }
    const search = query.toString()
    if (search) url = `${url}${url.includes('?') ? '&' : '?'}${search}`
  }
  const { pathname } = new URL(url, 'http://localhost')
  const resource = pathname.split('/')[1]
  const completeTiming =
    timing === false
      ? () => {}
      : startTiming(
          timing === true
            ? `${['documents', 'task-items'].includes(resource) ? resource : 'request'}:${method.toLowerCase()}`
            : timing,
        )
  const resolvedTimeout =
    timeoutMs !== undefined
      ? timeoutMs
      : init.signal
        ? 0
        : trackConnectivity
          ? DEFAULT_TIMEOUT_MS
          : DEFAULT_UNTRACKED_TIMEOUT_MS
  let timeoutController = null
  let timeoutId = null
  try {
    // GET is fetch's default, so it is left implicit.
    const options = method === 'GET' ? { ...init, headers } : { ...init, method, headers }
    if (body !== undefined) options.body = isRawBody(body) ? body : JSON.stringify(body)
    let fetchPromise
    if (timeoutMs !== undefined && timeoutMs > 0) {
      timeoutController = new AbortController()
      timeoutId = setTimeout(
        () =>
          timeoutController.abort(
            new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
          ),
        timeoutMs,
      )
      options.signal = options.signal
        ? AbortSignal.any([options.signal, timeoutController.signal])
        : timeoutController.signal
      fetchPromise = fetch(url, options)
    } else if (resolvedTimeout && resolvedTimeout > 0) {
      const rawFetch = fetch(url, options)
      fetchPromise = Promise.race([
        rawFetch,
        new Promise((_resolve, reject) => {
          timeoutId = setTimeout(() => {
            rawFetch.catch(() => {})
            reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
          }, resolvedTimeout)
        }),
      ])
    } else {
      fetchPromise = fetch(url, options)
    }
    let response
    try {
      response = await fetchPromise
    } catch (error) {
      if (trackConnectivity && isNetworkError(error)) noteNetworkFailure()
      throw error
    }
    if (trackConnectivity) noteNetworkSuccess()
    if (!response.ok) {
      const error = new Error(`${method} ${pathname} responded ${response.status}`)
      error.status = response.status
      error.headers = response.headers
      try {
        const data = await response.json()
        error.body = data
        const message = String(data?.error ?? '').trim()
        if (message) {
          error.message = message
          error.userMessage = message
        }
      } catch {
        // Preserve the HTTP failure when the response is not JSON.
      }
      throw error
    }
    if (responseType === 'response') return response
    if (responseType === 'none') return null
    if (responseType === 'blob') return await response.blob()
    if (responseType === 'text') return await response.text()
    return response.status === 204 ? null : await response.json()
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId)
    completeTiming()
  }
}
