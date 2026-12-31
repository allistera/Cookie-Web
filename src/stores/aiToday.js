import { TASKS_API_URL } from '../lib/apiWorkers'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { localToday } from '../lib/localDate'
import { matchingEmailCopies } from './mailboxModel'
import {
  captureListPositions,
  isInboxRow,
  removeFromCapturedLists,
  trackInboxRemoval,
} from './messageUpdates'

let tasksLoadSeq = 0

export function resetAiToday() {
  tasksLoadSeq++
}

export function aiTodayState() {
  return {
    // AI dashboard "Needs attention" tasks (built-in Tasks-app items due
    // today/overdue + email action items), loaded lazily when the AI view
    // opens.
    tasks: [],
    tasksLoaded: false,
    isTasksLoading: false,
    // Message shown by AI Today when the day could not be prepared.
    tasksError: null,

    // AI Today's three-tier email triage: Reply Needed and Review groups plus
    // summarized Noise, or null. The legacy API field name remains `digest`.
    digest: null,

    // AI Today's news round-up, { created_at, sections } or null. Also
    // arrives with tasks.
    news: null,

    // Live right-now signals arriving with GET /tasks: fresh OTP verification
    // codes and urgent/due live inbox mail.
    liveCodes: [],
    liveMail: [],
  }
}

export const aiTodayActions = {
  // Loads gathered tasks for the AI dashboard. Best-effort and cached: a
  // failure just leaves the "Needs attention" list empty. AI Today's refresh
  // control passes force to re-read past the cache.
  async loadTasks({ force = false } = {}) {
    if (this.tasksLoaded && !force) return
    const generation = this.composeGeneration
    const seq = ++tasksLoadSeq
    this.isTasksLoading = true
    this.tasksError = null
    try {
      const headers = await this.authHeaders()
      if (generation !== this.composeGeneration || seq !== tasksLoadSeq) return
      const { tasks, digest, news, live } = await jsonRequest(`${TASKS_API_URL}/tasks`, {
        ...UNTRACKED,
        headers,
        params: { date: localToday() },
      })
      if (generation !== this.composeGeneration || seq !== tasksLoadSeq) return
      this.tasks = tasks
      this.digest = digest ?? null
      this.news = news ?? null
      this.liveCodes = Array.isArray(live?.codes) ? live.codes : []
      this.liveMail = Array.isArray(live?.mail) ? live.mail : []
      this.tasksLoaded = true
    } catch (error) {
      if (generation !== this.composeGeneration || seq !== tasksLoadSeq) return
      console.error('Failed to load tasks:', error)
      this.tasksError = 'Could not load your day.'
    } finally {
      if (generation === this.composeGeneration && seq === tasksLoadSeq) {
        this.isTasksLoading = false
      }
    }
  },

  // Mark the referenced email Done. Apply local state after persistence so
  // failed updates can restore the view without repairing cached mail.
  async completeTopicItem(item) {
    const generation = this.composeGeneration
    const email = this.emailById(item.message_id)
    const positions = email
      ? captureListPositions(email, [
          this.traditionalEmails,
          this.starredEmails,
          this.labelEmails,
          this.snoozedEmails,
          this.spamEmails,
        ])
      : []
    const wasUnreadInbox = email
      ? positions[0].index > -1 && email.unread && isInboxRow(this, email)
      : Boolean(item?.unread)
    const addToDone =
      email &&
      this.isDoneLoaded &&
      this.donePageIndex === 0 &&
      !this.doneEmails.some((candidate) => candidate.id === email.id)
    const persistence = this.updateMessage(item.message_id, {
      is_archived: true,
      is_unread: false,
    })
    trackInboxRemoval(item.message_id, persistence)
    await persistence
    if (generation !== this.composeGeneration) return
    item.unread = false
    item.done = true
    this.liveCodes = this.liveCodes.filter((code) => code.message_id !== item.message_id)
    this.liveMail = this.liveMail.filter((mail) => mail.message_id !== item.message_id)
    if (email) {
      removeFromCapturedLists(email, positions)
      for (const copy of matchingEmailCopies(this, email)) {
        copy.unread = false
        copy.isArchived = true
      }
      if (addToDone && !this.doneEmails.some((candidate) => candidate.id === email.id)) {
        this.doneEmails.unshift(email)
      }
    }
    if (wasUnreadInbox) this.unreadInboxCount = Math.max(0, this.unreadInboxCount - 1)
  },

  // Complete read and unread emails independently so failures remain actionable.
  async markTopicDone(topic) {
    const items = (topic?.items || []).filter((item) => !item.done)
    const results = await Promise.allSettled(items.map((item) => this.completeTopicItem(item)))
    return results.filter((result) => result.status === 'fulfilled').length
  },

  // Marks a gathered task done (POST /api/tasks). A built-in task is marked
  // completed in the Tasks app server-side. Throws on a non-2xx so the
  // caller can roll back its optimistic UI; on success the task is dropped
  // from the local list.
  async completeTask(id) {
    const generation = this.composeGeneration
    const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
    if (generation !== this.composeGeneration) return null
    const data = await jsonRequest(`${TASKS_API_URL}/tasks`, {
      ...UNTRACKED,
      method: 'POST',
      headers,
      // The person's own date: completing a recurring task schedules its
      // next occurrence from today, and the Worker's clock is UTC.
      body: { id, action: 'complete', today: localToday() },
    }).catch((error) => {
      if (generation === this.composeGeneration) throw error
    })
    if (generation !== this.composeGeneration) return null
    this.tasks = this.tasks.filter((t) => t.id !== id)
    return data
  },

  // Reschedules a gathered task to another day (POST /api/tasks). A
  // built-in task has its due date set in the Tasks app server-side first.
  // Throws on a non-2xx so the caller can roll back its optimistic UI; on
  // success the task's due_date is updated in place - whether it should
  // still be visible today is the caller's call, since a reschedule to
  // later today keeps it there.
  async rescheduleTask(id, dueDate) {
    const generation = this.composeGeneration
    const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
    if (generation !== this.composeGeneration) return null
    const data = await jsonRequest(`${TASKS_API_URL}/tasks`, {
      ...UNTRACKED,
      method: 'POST',
      headers,
      body: { id, action: 'reschedule', due_date: dueDate },
    }).catch((error) => {
      if (generation === this.composeGeneration) throw error
    })
    if (generation !== this.composeGeneration) return null
    const task = this.tasks.find((t) => t.id === id)
    if (task) task.due_date = dueDate
    return data
  },

  // Reschedules a triage item's underlying message so it drops off today's
  // digest and reappears in a later one. Digest items carry only a message_id.
  // Throws on failure so the caller can roll back its optimistic UI.
  async rescheduleDigestItem(item, scheduledFor) {
    await this.updateMessage(item.message_id, { scheduled_for: scheduledFor })
    this.liveMail = this.liveMail.filter((mail) => mail.message_id !== item.message_id)
  },
}
