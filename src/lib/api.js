import { authHeaders } from './authHeaders'
import { isRawBody, jsonRequest } from './jsonRequest'

/**
 * One Worker's API, signed with a bearer token and sent through jsonRequest,
 * so every call gets the same error shape (`status`, `body`, `userMessage`)
 * and, unless it passes UNTRACKED, request timing and offline detection.
 *
 *   const labels = api(LABELS_API_URL)
 *   const { rules } = await labels.get('/labels/rules')
 *   await labels.delete('/labels/rules', { body: { id } })
 *
 * Each method takes (path, { body, params, signal, headers, responseType,
 * timing, trackConnectivity }).
 * A plain-object body goes as JSON; FormData, Blob and other raw bodies go as
 * they are. `headersFor` builds the signed headers: a store passes its own
 * authHeaders so tests and dead-session handling see one place.
 *
 * A caller that must check something (the signed-in account, say) between
 * signing and sending builds its headers itself and calls jsonRequest.
 */
export function api(base, headersFor = authHeaders) {
  const call =
    (method) =>
    async (path, { body, headers, ...options } = {}) =>
      jsonRequest(`${base}${path}`, {
        ...options,
        method,
        body,
        headers: await headersFor(
          body !== undefined && !isRawBody(body)
            ? { 'Content-Type': 'application/json', ...headers }
            : { ...headers },
        ),
      })
  return {
    get: call('GET'),
    post: call('POST'),
    patch: call('PATCH'),
    put: call('PUT'),
    delete: call('DELETE'),
  }
}
