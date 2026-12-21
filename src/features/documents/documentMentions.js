import { TASKS_API_URL } from '../../lib/apiWorkers'
import { api } from '../../lib/api'
import { UNTRACKED } from '../../lib/jsonRequest'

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
    const data = await api(TASKS_API_URL).get('/documents/links', {
      ...UNTRACKED,
      params: { type, id },
      signal,
    })
    return Array.isArray(data?.mentions) ? data.mentions : []
  } catch {
    // Best effort: mentions are a side panel, so any failure shows none.
    return []
  }
}
