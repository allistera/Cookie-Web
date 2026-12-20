import { TASKS_API_URL } from './apiWorkers'
import { authHeaders } from './authHeaders'

/**
 * The owner's documents that link to an email, task or calendar event
 * occurrence (GET /documents/links), newest first. A panel that only
 * decorates the item it sits on has nothing useful to say about a failure, so
 * any error, including an abort, gives an empty list.
 *
 * @param {'document' | 'email' | 'task' | 'event'} type
 * @param {string} id
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<Array<{ documentId: string, title: string, emoji: string, updatedAt: string }>>}
 */
export async function fetchMentions(type, id, { signal } = {}) {
  try {
    const headers = await authHeaders()
    const response = await fetch(
      `${TASKS_API_URL}/documents/links?type=${encodeURIComponent(type)}&id=${encodeURIComponent(id)}`,
      { headers, signal },
    )
    if (!response.ok) return []
    const data = await response.json()
    return Array.isArray(data?.mentions) ? data.mentions : []
  } catch {
    return []
  }
}
