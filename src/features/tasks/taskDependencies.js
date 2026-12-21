// Task Dependencies: a task can wait on other tasks. Each listed task carries
// `blockedBy`, the open tasks it waits on as [{ id, content }], and
// `isBlocking`; the tasks Worker's /task-dependencies reads and changes the
// links (cookie-web-tasks/src/taskDependencies.js).

import { authHeaders } from '../../lib/authHeaders'
import { TASKS_API_URL } from '../../lib/apiWorkers'
import { jsonRequest } from '../../lib/jsonRequest'

// The four calls, signed with the caller's own way of building headers
// (the task store's, which recognises a dead session in one place).
export function dependenciesApi(headersFor = authHeaders) {
  async function call(method, { params = '', body } = {}) {
    const headers = await headersFor(
      body !== undefined ? { 'Content-Type': 'application/json' } : {},
    )
    return jsonRequest(`${TASKS_API_URL}/task-dependencies${params}`, { method, headers, body })
  }
  return {
    // { blockedBy, blocking }: completed ones included, each { id, content,
    // projectId, completedAt }.
    fetch: (taskId) => call('GET', { params: `?task=${encodeURIComponent(taskId)}` }),
    // Open tasks that could be added as something `taskId` waits on.
    search: async (taskId, text) => {
      const params = new URLSearchParams({ task: taskId, search: text })
      return (await call('GET', { params: `?${params}` })).tasks ?? []
    },
    add: (taskId, blockerId) => call('POST', { body: { taskId, blockerId } }),
    remove: (taskId, blockerId) => call('DELETE', { body: { taskId, blockerId } }),
  }
}

export function isBlocked(item) {
  return Boolean(item?.blockedBy?.length)
}

// 'Blocked by “Sign the lease”', or '… and 2 more' when it waits on several.
export function blockedLine(item) {
  const blockers = item?.blockedBy ?? []
  if (!blockers.length) return ''
  const more = blockers.length - 1
  return `Blocked by “${blockers[0].content}”${more ? ` and ${more} more` : ''}`
}
