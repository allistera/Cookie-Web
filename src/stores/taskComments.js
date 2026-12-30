import { defineStore, getActivePinia } from 'pinia'

import { TASKS_API_URL } from '../lib/apiWorkers'
import { authHeaders as buildAuthHeaders } from '../lib/authHeaders'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { onOfflineOwnerChange } from '../lib/offlineCache'
import { useToastStore } from './toasts'

// The discussion thread under each task: text comments and file attachments
// served by cookie-web-tasks under /task-comments. One thread per task,
// loaded when the task panel opens and kept while the Tasks app is mounted,
// so closing and reopening a task does not refetch. Shaped after
// stores/taskItems.js: the same auth headers, the same request helper that
// surfaces the server's own error text, local state updated as the server
// confirms each write, with a rollback where the change was shown early.

const EMPTY_THREAD = Object.freeze({
  comments: [],
  nextCursor: null,
  loaded: false,
  loading: false,
  error: null,
})

function newThread() {
  return { comments: [], nextCursor: null, loaded: false, loading: false, error: null }
}

// The thread's order is the server's: by time, then id. Every merge sorts,
// so an entry added while a page was in flight, or ahead of a later page,
// sits where its stamp puts it rather than where it happened to arrive.
function sortComments(comments) {
  return [...comments].sort(
    (a, b) =>
      String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) ||
      String(a.id).localeCompare(String(b.id)),
  )
}

export const useTaskCommentsStore = defineStore('taskComments', {
  state: () => ({
    // taskId → thread
    threads: {},
    // Ids of comments with a write in flight, so the buttons on that entry
    // are disabled rather than double-submitted.
    busyIds: [],
  }),

  getters: {
    thread: (state) => (taskId) => state.threads[taskId] ?? EMPTY_THREAD,
  },

  actions: {
    authHeaders(extra = {}) {
      return buildAuthHeaders(extra)
    },

    notify(message, kind = 'info') {
      useToastStore().notify(message, kind)
    },

    async request(method, path, { body } = {}) {
      const headers = await this.authHeaders(
        body !== undefined ? { 'Content-Type': 'application/json' } : {},
      )
      return jsonRequest(`${TASKS_API_URL}/task-comments${path}`, { method, headers, body })
    },

    ensureThread(taskId) {
      if (!this.threads[taskId]) this.threads[taskId] = newThread()
      return this.threads[taskId]
    },

    // Oldest first, 100 at a time; `more` continues past the last page's
    // cursor. A loaded thread is reused unless forced; the panel forces a
    // refresh each time it opens, keeping the loaded entries on screen
    // meanwhile, so a change made in another tab is picked up.
    async loadThread(taskId, { more = false, force = false } = {}) {
      const thread = this.ensureThread(taskId)
      if (thread.loading) return
      if (thread.loaded && !more && !force) return
      if (more && !thread.nextCursor) return
      const initialIds = new Set(thread.comments.map((row) => row.id))
      thread.loading = true
      thread.error = null
      try {
        const params = new URLSearchParams({ task: taskId })
        if (more) params.set('after', thread.nextCursor)
        const { comments = [], nextCursor = null } = await this.request('GET', `?${params}`)
        // The thread may have been dropped (task deleted) while the page
        // was in flight; a reply for a thread no longer kept is discarded.
        if (this.threads[taskId] !== thread) return
        const incomingIds = new Set(comments.map((row) => row.id))
        // A later page joins what is shown. A first page (or a refresh)
        // replaces it, except for entries newer than the page's last row:
        // those were added here while the page was in flight, or belong
        // to a page not yet loaded, and the server has them either way.
        const last = comments.at(-1)
        const newerThanPage = (row) =>
          last &&
          (String(row.createdAt) > String(last.createdAt) ||
            (String(row.createdAt) === String(last.createdAt) && String(row.id) > String(last.id)))
        const kept = thread.comments.filter(
          (row) =>
            !incomingIds.has(row.id) &&
            (more || !initialIds.has(row.id) || (newerThanPage(row) && nextCursor !== null)),
        )
        thread.comments = sortComments([...kept, ...comments])
        thread.nextCursor = nextCursor
        thread.loaded = true
      } catch (error) {
        if (this.threads[taskId] !== thread) return
        console.error('Failed to load comments:', error)
        thread.error = error.userMessage || 'Failed to load comments.'
      } finally {
        thread.loading = false
      }
    },

    // One multipart request carrying the text and, when chosen, the file.
    // The entry appears once the server has it: the id, stamps and sniffed
    // type come back from the row, and a refused upload leaves the draft in
    // the composer rather than a ghost in the thread.
    async addComment(taskId, { body = '', file = null } = {}) {
      const thread = this.ensureThread(taskId)
      try {
        const form = new FormData()
        form.append('task', taskId)
        form.append('body', String(body ?? '').trim())
        if (file) form.append('file', file)
        const headers = await this.authHeaders()
        const { comment } = await jsonRequest(`${TASKS_API_URL}/task-comments`, {
          ...UNTRACKED,
          method: 'POST',
          headers,
          body: form,
        }).catch((error) => {
          // A server failure's own wording is not for the person.
          if (error.status >= 500) delete error.userMessage
          throw error
        })
        if (!thread.comments.some((row) => row.id === comment.id)) {
          thread.comments = sortComments([...thread.comments, comment])
        }
        return comment
      } catch (error) {
        console.error('Failed to add comment:', error)
        this.notify(error.userMessage || 'Failed to add the comment.', 'error')
        return null
      }
    },

    async editComment(taskId, id, body) {
      return this.patchComment(taskId, id, { body }, 'Failed to save the comment.')
    },

    // Takes the file off an entry that still has text; the entry stays.
    async removeAttachment(taskId, id) {
      return this.patchComment(taskId, id, { attachment: null }, 'Failed to remove the attachment.')
    },

    async patchComment(taskId, id, body, failureMessage) {
      if (this.busyIds.includes(id)) return null
      const thread = this.ensureThread(taskId)
      this.busyIds.push(id)
      try {
        const { comment } = await this.request('PATCH', `/${encodeURIComponent(id)}`, { body })
        const index = thread.comments.findIndex((row) => row.id === id)
        if (index >= 0) thread.comments.splice(index, 1, comment)
        return comment
      } catch (error) {
        console.error('Failed to update comment:', error)
        this.notify(error.userMessage || failureMessage, 'error')
        return null
      } finally {
        this.busyIds = this.busyIds.filter((busy) => busy !== id)
      }
    },

    // Removed from the thread at once and put back in place if the server
    // refuses, the way deleting a task works.
    async deleteComment(taskId, id) {
      if (this.busyIds.includes(id)) return false
      const thread = this.ensureThread(taskId)
      const index = thread.comments.findIndex((row) => row.id === id)
      const removed = thread.comments[index]
      if (index >= 0) thread.comments.splice(index, 1)
      this.busyIds.push(id)
      try {
        await this.request('DELETE', `/${encodeURIComponent(id)}`)
        return true
      } catch (error) {
        console.error('Failed to delete comment:', error)
        if (removed && !thread.comments.some((row) => row.id === id)) {
          thread.comments.splice(Math.min(index, thread.comments.length), 0, removed)
        }
        this.notify(error.userMessage || 'Failed to delete the comment.', 'error')
        return false
      } finally {
        this.busyIds = this.busyIds.filter((busy) => busy !== id)
      }
    },

    // The attachment route needs the bearer header, so the bytes are fetched
    // here and shown or saved through an object URL by the caller.
    async fetchAttachmentBlob(id) {
      const headers = await this.authHeaders()
      return jsonRequest(`${TASKS_API_URL}/task-comments/${encodeURIComponent(id)}/attachment`, {
        ...UNTRACKED,
        headers,
        responseType: 'blob',
      })
    },

    // A deleted task takes its thread with it on the server; forget it here
    // too so a reopened id (a stale link) does not show the old entries.
    forgetThread(taskId) {
      delete this.threads[taskId]
    },

    resetForAccount() {
      this.$reset()
    },
  },
})

onOfflineOwnerChange(() => {
  const pinia = getActivePinia()
  if (pinia?.state.value.taskComments) useTaskCommentsStore(pinia).resetForAccount()
})
