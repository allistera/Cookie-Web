import { AI_API_URL } from '../../lib/apiWorkers'
import { jsonRequest } from '../../lib/jsonRequest'

// Key order is not content. The Worker stores blocks as jsonb, which hands
// keys back sorted (shortest first), while Editor.js writes its own order, so
// the same list block arrives as { meta, items, style } from the server and
// { style, meta, items } from the editor.
function sortKeys(_key, value) {
  if (Object.prototype.toString.call(value) !== '[object Object]') return value
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, value[key]]),
  )
}

// Ignore Editor.js-generated IDs when checking whether the content changed.
export function documentContentKey(document) {
  if (!document) return 'null'
  return JSON.stringify(
    {
      title: document.title,
      blocks: document.blocks.map(({ type, data, tunes }) => ({ type, data, tunes })),
    },
    sortKeys,
  )
}

export async function requestDocumentChat(
  store,
  { instruction, document, history, conversationId, signal, includeFiles },
) {
  const body = { instruction, document, history, conversationId, includeFiles }
  if (new TextEncoder().encode(JSON.stringify(body)).byteLength > 1024 * 1024) {
    throw new Error('This document is too large to send to AI chat.')
  }
  const result = await jsonRequest(`${AI_API_URL}/document-chat`, {
    method: 'POST',
    headers: await store.authHeaders({ 'Content-Type': 'application/json' }),
    body,
    signal: AbortSignal.any([signal, AbortSignal.timeout(100_000)]),
    timeoutMs: 100_000,
  })
  if (
    !(result?.reply?.trim instanceof Function) ||
    (result.proposal !== null &&
      (!result.proposal ||
        !(result.proposal.title?.trim instanceof Function) ||
        !Array.isArray(result.proposal.blocks)))
  ) {
    throw new Error('AI returned an invalid response. Please try again.')
  }
  return result
}
