import { defineStore, getActivePinia } from 'pinia'
import { jsonRequest } from '../lib/jsonRequest'

import { authHeaders as buildAuthHeaders } from '../lib/authHeaders'
import { TASKS_API_URL } from '../lib/apiWorkers'
import { blockedLine, dependenciesApi } from '../features/tasks/taskDependencies'
import { isNetworkError } from '../lib/connectivity'
import { createOwnerKeyedQueue } from '../lib/keyedQueue'
import { localToday } from '../lib/localDate'
import {
  offlineOwner,
  onOfflineOwnerChange,
  readOfflineCache,
  writeOfflineCache,
} from '../lib/offlineCache'
import { getOfflineDb } from '../lib/offlineDb'
import {
  acknowledgeOutboxEntry,
  stillQueued,
  enqueueOutbox,
  pendingOutboxEntries,
  registerOutboxHandler,
} from '../lib/outbox'
import {
  filterIdOf,
  isFilterProject,
  isQueryFilter,
  taskMatchesFilter,
} from '../features/tasks/taskFilters'
import { dealPositions, sortForList } from '../features/tasks/taskOrder'
import { SOMEDAY, isSomeday } from '../features/tasks/taskSomeday'
import { UPCOMING, isInUpcoming, upcomingEnd } from '../features/tasks/taskUpcoming'
import { useToastStore } from './toasts'
import { useProjectsStore } from './projects'
import { useTaskCommentsStore } from './taskComments'
import { useTaskFiltersStore } from './taskFilters'
import { useTaskLabelsStore } from './taskLabels'

// Re-arranging sends the whole order, so the requests must reach the server
// in the order they were made; one chain carries them. reorderSeq tells a
// failed older request not to roll back a newer order.
let reorderQueue = Promise.resolve()
let reorderSeq = 0
const serializeItem = createOwnerKeyedQueue()

const completesOccurrence = (edit) =>
  edit.completed === true && Object.hasOwn(edit, 'expectedDueDate')
const schedules = (edit) => Object.hasOwn(edit, 'dueDate') || Object.hasOwn(edit, 'recurrence')
const clearsDate = (edit) =>
  Object.hasOwn(edit, 'dueDate') && (edit.dueDate === null || edit.dueDate === '')
const repeats = (edit) => Boolean(edit.recurrence)

// Whether two edits to one task, made in this order, must reach the Worker
// as two requests: in one it would refuse them, where one after the other
// it takes both. A repeating task's completion names the occurrence it
// completes (expectedDueDate), and the Worker refuses it beside a new date
// or repeat ("Save schedule changes before completing the task"), or
// answers a conflict when the same request stops the repeat. Clearing the
// date refuses a repeat set in the same request.
function editsConflict(earlier, later) {
  return (
    (completesOccurrence(earlier) && schedules(later)) ||
    (schedules(earlier) && completesOccurrence(later)) ||
    (clearsDate(earlier) && repeats(later)) ||
    (repeats(earlier) && clearsDate(later))
  )
}

// An entry queued before edits that conflict were kept apart may hold both
// in one payload, which the Worker refuses every time. Split it the way the
// two edits would have been queued: a completion naming the new date was
// made after the reschedule, one naming another date before it; clearing
// the date goes before a new repeat. Null for a payload that needs no split.
/** @internal */
export function splitConflictingEdit({ id, ...payload }) {
  const pick = (keys) =>
    Object.fromEntries(Object.entries(payload).filter(([key]) => keys.includes(key)))
  const without = (keys) =>
    Object.fromEntries(Object.entries(payload).filter(([key]) => !keys.includes(key)))
  const today = Object.hasOwn(payload, 'today') ? { today: payload.today } : {}
  if (completesOccurrence(payload) && schedules(payload)) {
    const completion = ['completed', 'expectedDueDate', 'today']
    const schedule = ['dueDate', 'recurrence']
    const afterSchedule = payload.dueDate === payload.expectedDueDate
    return afterSchedule
      ? [
          { id, ...without(completion), ...today },
          { id, ...pick(completion) },
        ]
      : [
          { id, ...without(schedule) },
          { id, ...pick(schedule), ...today },
        ]
  }
  if (clearsDate(payload) && repeats(payload)) {
    const repeat = ['recurrence', 'today']
    return [
      { id, ...without(repeat) },
      { id, ...pick(repeat) },
    ]
  }
  return null
}

// Rewrites, in one transaction, each queued entry splitConflictingEdit
// splits: the entry keeps the first part and a new entry in the task's
// group takes the second. Resolves whether it wrote.
//
// The new entry's key names the revision it was split from, so it cannot be
// one already taken: an edit queued apart by this code has the key
// `${id}~${seq}`, and a tab still on the old code can join a second edit to
// the entry in front of it.
async function repairConflictingEntries(owner, entries) {
  const broken = entries.filter((entry) => splitConflictingEdit(entry.payload))
  if (!broken.length) return false
  const keys = broken.map((entry) => [owner, TASK_PATCH, entry.key])
  const written = await getOfflineDb().updateOutbox(keys, (current) =>
    broken.flatMap((entry) => {
      const stored = current.find((row) => row.seq === entry.seq)
      if (!stored || stored.revision !== entry.revision) return []
      const [first, second] = splitConflictingEdit(stored.payload)
      return [
        {
          ...stored,
          payload: first,
          revision: (stored.revision ?? 1) + 1,
          failure: null,
          retryAt: null,
        },
        {
          kind: TASK_PATCH,
          key: `${first.id}~${stored.seq}~${stored.revision ?? 1}`,
          group: first.id,
          owner,
          payload: second,
          revision: 1,
          createdAt: Date.now(),
        },
      ]
    }),
  )
  return Boolean(written)
}

// The edits still queued for one task, oldest first. Usually one outbox
// entry, which later edits coalesce into; edits that conflict (above) wait
// in entries of their own, in the task's outbox group, so replay sends them
// in order. An entry from before that holds both is split first. Null at
// once when there is no IndexedDB to ask.
function queuedTaskEdits(owner, id) {
  const lookup = getOfflineDb().outboxOfKind(owner, TASK_PATCH)
  const mine = (entries) => (entries ?? []).filter((entry) => entry.payload?.id === id)
  return (
    lookup &&
    lookup.then(async (entries) => {
      if (!(await repairConflictingEntries(owner, mine(entries)))) return mine(entries)
      return mine(await getOfflineDb().outboxOfKind(owner, TASK_PATCH))
    })
  )
}

// Resolves false when the outbox could not keep the edit. It joins the
// task's latest queued entry unless the two conflict; then it waits in an
// entry of its own behind it.
async function queueTaskPatch(id, payload, owner) {
  try {
    const last = ((await queuedTaskEdits(owner, id)) || []).at(-1)
    const key = !last ? id : editsConflict(last.payload, payload) ? `${id}~${last.seq}` : last.key
    await enqueueOutbox({ kind: TASK_PATCH, key, group: id, payload: { id, ...payload } }, owner)
    return true
  } catch (error) {
    console.error('Failed to queue the task edit for later:', error)
    return false
  }
}

// A repeating task's completion queued behind a new repeat schedule cannot
// name its occurrence: the Worker picks the first date of the new schedule.
const awaitsNewRepeat = (payload, queued) =>
  Object.hasOwn(payload, 'expectedDueDate') && queued.some((entry) => entry.payload.recurrence)

// Outbox kind for task edits made while the tasks Worker was unreachable.
// The payload is the PATCH body itself ({ id, ...fields }), so later edits
// to the same task coalesce over earlier ones, except where the Worker
// would refuse the two together (editsConflict): those wait apart, in order.
export const TASK_PATCH = 'task-patch'

// Whether a task belongs on the list for `project` ('today', 'upcoming',
// 'inbox', a 'label:<name>' list, a 'filter:<id>' list or a project id). Shared by the
// live list (which drops rows that no longer belong after an edit) and the
// offline overlay. A saved filter's rules live in the filters store, so
// here a filter list keeps every row — sub-tasks too, which a query filter
// lists in their own right; belongsToLoadedList, which can reach the store,
// is the one that applies them.
function belongsToList(item, project, items, today = localToday(), parentIds = null) {
  if (project === null) return false
  if (isFilterProject(project)) return true
  if (item.parentId) {
    return parentIds ? parentIds.has(item.parentId) : items.some((row) => row.id === item.parentId)
  }
  // Today carries overdue tasks forward, so it is "due on or before".
  if (project === 'today') return Boolean(item.dueDate) && item.dueDate <= today
  // Upcoming is the week ahead: today and the six days after it.
  if (project === UPCOMING) return isInUpcoming(item.dueDate, today)
  // A label list spans every project: membership is the label itself.
  if (project.startsWith('label:')) {
    return Boolean(item.labels?.includes(project.slice('label:'.length)))
  }
  if (project === 'inbox') return item.projectId === null
  return item.projectId === project
}

// The rows as the queued edits (outbox entries of TASK_PATCH) leave them,
// each still where it was: which list a changed row now belongs on is the
// caller's to decide. A recurring task's completion is left to the server.
export function overlayQueuedTaskChanges(items, entries) {
  if (!entries.length) return items
  // A task may have more than one entry (see queueTaskPatch); oldest first,
  // a later edit to a field wins.
  const changes = new Map()
  for (const { payload } of entries) {
    changes.set(payload.id, { ...changes.get(payload.id), ...payload })
  }
  return items.map((item) => {
    const { id, completed, today, expectedDueDate, ...fields } = changes.get(item.id) ?? {}
    if (!id) return item
    const row = { ...item }
    for (const [key, value] of Object.entries(fields)) if (key in item) row[key] = value
    const recurring = today !== undefined || expectedDueDate !== undefined
    if (completed !== undefined && !recurring) {
      row.completedAt = completed ? new Date().toISOString() : null
    }
    return row
  })
}

// Lays queued task edits over a cached list page, so an edit or completion
// made offline survives a reload that hydrates from the cache. A task
// completed or moved offline leaves the list the way the confirmed change
// would. A recurring task's completion (its payload carries the recurrence
// fields) is left to the server, which advances the due date; the row stays
// as the live list keeps it.
/** @internal */
export function applyQueuedTaskChanges(items, entries, project = null) {
  if (!entries.length) return items
  const next = overlayQueuedTaskChanges(items, entries)
  const changedIds = new Set(entries.map(({ payload }) => payload.id))
  const parentIds = new Set(next.map((row) => row.id))
  return next.filter((item) => {
    if (!changedIds.has(item.id)) return true
    if (!item.parentId && item.completedAt) return false
    return project === null || belongsToList(item, project, next, undefined, parentIds)
  })
}

// Cookie-owned tasks for the Tasks app. Shaped after stores/projects.js: the
// same auth headers, the same request helper that surfaces the server's own
// error text, and local state updated optimistically with a rollback when the
// server refuses.
export const useTaskItemsStore = defineStore('taskItems', {
  state: () => ({
    items: [],
    // Multi-select (Shift-click in the list): ids of the selected tasks.
    // Dragging any of them carries them all; switching lists clears it.
    selectedIds: [],
    nextCursor: null,
    isLoadingMore: false,
    detailLoading: {},
    detailErrors: {},
    detailCursors: {},
    detailCounts: {},
    completingIds: [],
    // Bumped whenever a link between tasks may have changed from outside
    // the panel's own section (a blocker completed, reopened or deleted),
    // so an open panel reads its lists again.
    dependencyRevision: 0,
    // Which project the loaded items belong to ('inbox' or a project id), so
    // navigating between projects refetches rather than showing the last one.
    loadedProject: null,
    // The localToday() the loaded Today list was fetched for, so a list left
    // open past midnight refetches instead of staying on yesterday.
    loadedDate: null,
    openDetailId: null,
    isLoading: false,
    loadSeq: 0,
    // Action asked for by the command palette: 'new-task' and 'add-divider'
    // (TasksView owns the list) or 'new-project' (TasksSidebar owns the
    // inline project row). The owner consumes it, on mount too if it was
    // raised from another app.
    viewActionRequest: null,
    // Creates whose POST timed out or lost the network before the answer
    // arrived. The Worker assigns ids and has no idempotency key, so a retry
    // looks the task up before posting again.
    pendingCreates: [],
  }),

  getters: {
    // The saved filter the loaded list belongs to, once the filters store
    // knows it; null for every other list.
    loadedFilter: (state) =>
      isFilterProject(state.loadedProject)
        ? (useTaskFiltersStore().byId(filterIdOf(state.loadedProject)) ?? null)
        : null,

    // A query filter lists sub-tasks as rows of their own, where every
    // other list keeps them inside their parent's panel. A sub-task loaded
    // there only for a panel is marked detailOnly, as a top-level task
    // outside the list is.
    listsSubtasks() {
      return Boolean(this.loadedFilter) && isQueryFilter(this.loadedFilter)
    },

    // The panel is addressed by URL, so it resolves its task out of whatever
    // the list has already loaded rather than fetching one by id.
    itemById: (state) => (id) => state.items.find((row) => row.id === id),
  },

  actions: {
    // Explicit external sync invalidation, separate from ordinary list reads.
    // It changes no state: subscribeTaskMutations (features/tasks/taskMutationRefresh.js)
    // observes the call and refreshes what shows the tasks.
    invalidateHistory() {},
    // Delegates so a dead session is recognised in one place: it sends the
    // person to sign in rather than letting each store report a generic
    // failure against a session that will never work again.
    authHeaders(extra = {}) {
      return buildAuthHeaders(extra)
    },

    requestViewAction(action) {
      this.viewActionRequest = { id: (this.viewActionRequest?.id ?? 0) + 1, action }
    },

    notify(message, kind = 'info') {
      useToastStore().notify(message, kind)
    },

    // Label task counts live on the labels store, straight from the server;
    // any write that can change which tasks carry a label asks for them
    // again rather than keeping a second tally here.
    refreshLabelCounts() {
      useTaskLabelsStore().loadLabels({ force: true })
    },

    refreshProjectCounts() {
      const projects = useProjectsStore()
      // The sidebar owns the initial load. Forced loads share pending requests
      // and fetch again after any request that started before this mutation.
      if (projects.isLoaded || projects.isLoading) projects.loadProjects({ force: true })
    },

    // `origin` is not read here: it tags the call for those watching it.
    async request(method, { params = '', body, owner = offlineOwner() } = {}) {
      const headers = await this.authHeaders(
        body !== undefined ? { 'Content-Type': 'application/json' } : {},
      )
      if (owner !== offlineOwner()) throw new Error('The signed-in account changed')
      const result = await jsonRequest(`${TASKS_API_URL}/task-items${params}`, {
        method,
        headers,
        body,
      })
      if (owner !== offlineOwner()) throw new Error('The signed-in account changed')
      return result
    },

    async loadItems(project, { force = false, preserveOnError = false } = {}) {
      // Today, Upcoming and a saved filter (whose date rules are relative)
      // are fetched for the caller's own date, and refetched once it moves on.
      const today =
        project === 'today' || project === UPCOMING || isFilterProject(project)
          ? localToday()
          : null
      if (this.loadedProject === project && this.loadedDate === today && !force) return
      // Clear the previous project's tasks and disown loadedProject before
      // the request goes out, so a switch never leaves the last project's
      // rows on screen under the new heading — whether the fetch is slow or
      // it fails outright. loadedProject is set back to `project` only on
      // success, so a failed load also leaves the store retryable rather
      // than stuck believing it already "loaded" nothing.
      const sameListRefresh = preserveOnError && this.loadedProject === project
      const retained = preserveOnError
        ? {
            items: [...this.items],
            nextCursor: this.nextCursor,
            loadedProject: this.loadedProject,
            loadedDate: this.loadedDate,
          }
        : null
      const seq = ++this.loadSeq
      const owner = offlineOwner()
      if (!sameListRefresh) {
        this.items = []
        this.selectedIds = []
        this.nextCursor = null
        this.loadedProject = null
      }
      this.detailLoading = {}
      this.detailErrors = {}
      this.detailCursors = {}
      this.detailCounts = {}
      this.isLoadingMore = false
      this.isLoading = true
      try {
        // Today and a filter span every project and need the caller's own
        // date; the Worker refuses the request without one.
        const date = today ? `&date=${today}` : ''
        const { items, nextCursor } =
          project === UPCOMING
            ? await this.requestUpcoming(today)
            : await this.request('GET', {
                params: `?project=${encodeURIComponent(project)}${date}&view=page`,
              })
        if (seq !== this.loadSeq) return
        this.items = items
        this.nextCursor = nextCursor ?? null
        this.loadedProject = project
        this.loadedDate = today
        writeOfflineCache(`tasks:${project}`, { items, date: today }, owner)
      } catch (error) {
        if (seq !== this.loadSeq) return
        if (retained) Object.assign(this, retained)
        else if (isNetworkError(error)) {
          if (await this.applyCachedItems(project, today, seq)) return
        }
        console.error('Failed to load tasks:', error)
        this.notify(error.userMessage || 'Failed to load tasks.', 'error')
      } finally {
        if (seq === this.loadSeq) this.isLoading = false
      }
    },

    // Upcoming has no page of its own on the Worker: it is the calendar's
    // read of every open task due inside a window, asked for the week ahead.
    // Those rows are summaries (no labels, repeat or description), so each is
    // marked for the panel to fetch in full when it opens, and sub-tasks are
    // left to their parent's panel as in every other list.
    async requestUpcoming(today) {
      const { items } = await this.request('GET', {
        params: `?view=calendar&from=${today}&to=${upcomingEnd(today)}`,
      })
      return {
        items: (Array.isArray(items) ? items : [])
          .filter((item) => !item.parentId)
          .map((item) => ({ ...item, summary: true })),
      }
    },

    // The project's cached first page, with edits queued offline laid over
    // it, in place of one the tasks Worker could not serve. Today's list is
    // only reused for the day it was fetched. Resolves true when the list
    // was filled (or the load superseded), false when nothing applies.
    async applyCachedItems(project, today, seq) {
      const cached = await readOfflineCache(`tasks:${project}`)
      if (seq !== this.loadSeq) return true
      if (!cached || cached.value.date !== today) return false
      const queued = await pendingOutboxEntries(TASK_PATCH)
      if (seq !== this.loadSeq) return true
      this.items = applyQueuedTaskChanges(cached.value.items, queued, project)
      this.nextCursor = null
      this.loadedProject = project
      this.loadedDate = today
      return true
    },

    async loadMoreItems() {
      if (!this.nextCursor || this.isLoadingMore || !this.loadedProject) return
      const seq = this.loadSeq
      const project = this.loadedProject
      this.isLoadingMore = true
      try {
        const params = new URLSearchParams({ project, view: 'page', after: this.nextCursor })
        // Later pages continue the list the first page started.
        if (this.loadedDate) params.set('date', this.loadedDate)
        const { items, nextCursor } = await this.request('GET', { params: `?${params}` })
        if (seq !== this.loadSeq) return
        const seen = new Set(this.items.map((item) => item.id))
        this.items.push(...items.filter((item) => !seen.has(item.id)))
        this.nextCursor = nextCursor ?? null
      } catch (error) {
        // A page for a list that has since been reloaded is not this list's
        // failure, and its finally must not free a newer page request.
        if (seq !== this.loadSeq) return
        this.notify(error.userMessage || 'Failed to load more tasks.', 'error')
      } finally {
        if (seq === this.loadSeq) this.isLoadingMore = false
      }
    },

    async loadDetail(id, { more = false } = {}) {
      if (this.detailLoading[id]) return
      const seq = this.loadSeq
      this.detailLoading[id] = true
      delete this.detailErrors[id]
      try {
        const params = new URLSearchParams({ view: 'detail', id })
        if (more && this.detailCursors[id]) params.set('after', this.detailCursors[id])
        const {
          item,
          subtasks = [],
          nextCursor,
          counts,
        } = await this.request('GET', { params: `?${params}` })
        if (seq !== this.loadSeq || !item) return
        if (!this.belongsToLoadedList(item)) item.detailOnly = true
        // In a query filter's list a sub-task opened in the panel is a row
        // only on its own merits, as the sub-tasks that come with it are.
        for (const row of [item, ...subtasks]) this.markSubtaskRow(row)
        const incoming = new Map([item, ...subtasks].map((row) => [row.id, row]))
        this.items = this.items.filter(
          (row) => !incoming.has(row.id) && (more || row.parentId !== id),
        )
        this.items.push(...incoming.values())
        this.items = sortForList(this.items, this.loadedProject)
        this.detailCursors[id] = nextCursor ?? null
        this.detailCounts[id] = counts
      } catch (error) {
        if (seq !== this.loadSeq) return
        this.detailErrors[id] = error.status === 404 ? 'missing' : 'failed'
        if (error.status !== 404)
          this.notify(error.userMessage || 'Failed to load the task.', 'error')
      } finally {
        if (seq === this.loadSeq) this.detailLoading[id] = false
      }
    },

    // Counts every task in the given projects, completed included, since a
    // project delete cascades to all of them regardless of completion state.
    // Read-only: used only to name what a delete is about to destroy before
    // it happens, never to populate the visible list.
    async countForProjects(ids) {
      if (!ids.length) return 0
      const params = new URLSearchParams({ view: 'count', projects: ids.join(',') })
      const { count } = await this.request('GET', { params: `?${params}` })
      return count
    },

    // Whether a task belongs in the list currently on screen. Add Task creates
    // in the Inbox from anywhere, so a new task must not appear under whatever
    // heading happens to be open. A sub-task travels with its parent: it
    // belongs wherever the parent is already listed, which also covers Today,
    // where a fresh sub-task has no due date of its own to qualify on.
    // A saved filter's list is judged by its rules or query, read from the
    // filters store; a filter that store no longer knows keeps the row
    // rather than guessing it away. In a query filter's list a sub-task
    // belongs when its parent is there (for the panel) or when it fits the
    // query itself (as a row; markSubtaskRow tells the two apart).
    belongsToLoadedList(item) {
      const project = this.loadedProject
      if (isFilterProject(project) && !item.parentId) {
        return this.loadedFilter ? this.fitsLoadedFilter(item) : true
      }
      if (item.parentId && this.listsSubtasks) {
        return this.items.some((row) => row.id === item.parentId) || this.fitsLoadedFilter(item)
      }
      return belongsToList(item, project, this.items)
    },

    // Whether the loaded filter's rules or query fit a task today. A query
    // naming a project needs the projects; until they load it keeps the task.
    fitsLoadedFilter(item) {
      const projects = useProjectsStore()
      return taskMatchesFilter(item, this.loadedFilter, localToday(), {
        projects: projects.isLoaded ? projects.projects : null,
      })
    },

    // In a query filter's list, says whether a sub-task is a row there (open
    // and fitting the query) or only kept for its parent's panel. Every
    // other list leaves sub-tasks to the panel and needs no mark.
    markSubtaskRow(item) {
      if (!item?.parentId || !this.listsSubtasks) return
      if (!item.completedAt && this.fitsLoadedFilter(item)) delete item.detailOnly
      else item.detailOnly = true
    },

    acceptCreatedItem(item) {
      if (this.belongsToLoadedList(item) && !this.items.some((row) => row.id === item.id)) {
        this.markSubtaskRow(item)
        this.items.push(item)
      }
      this.refreshProjectCounts()
      if (item.labels?.length) this.refreshLabelCounts()
      return item
    },

    rememberPendingCreate(key, body, startedAt) {
      this.pendingCreates = [
        ...this.pendingCreates.filter((entry) => entry.key !== key),
        { key, body, startedAt },
      ]
    },

    forgetPendingCreate(key) {
      this.pendingCreates = this.pendingCreates.filter((entry) => entry.key !== key)
    },

    // Lists the rows a create would land among, so a timed-out POST can be
    // matched to the task the Worker already stored. Throws when the list
    // cannot be read: posting again then could insert a second task.
    async listCreateCandidates(body) {
      if (body.parentId) {
        const items = []
        let after = null
        do {
          const params = new URLSearchParams({ view: 'detail', id: body.parentId })
          if (after) params.set('after', after)
          const page = await this.request('GET', { params: `?${params}` })
          items.push(...(page.subtasks ?? []))
          after = page.nextCursor ?? null
        } while (after)
        return items
      }
      const project = body.projectId ?? 'inbox'
      const { items } = await this.request('GET', {
        params: `?project=${encodeURIComponent(project)}`,
      })
      return Array.isArray(items) ? items : []
    },

    createdTaskMatches(item, body, startedAt) {
      if (!item || item.content !== body.content) return false
      if ((item.parentId ?? null) !== (body.parentId ?? null)) return false
      if (body.parentId == null && (item.projectId ?? null) !== (body.projectId ?? null)) {
        return false
      }
      if (
        body.sourceCommitmentId &&
        item.sourceCommitment?.id !== body.sourceCommitmentId &&
        item.sourceCommitmentId !== body.sourceCommitmentId
      ) {
        return false
      }
      const created = Date.parse(item.createdAt)
      if (!Number.isNaN(created)) return created >= startedAt - 60_000
      return !this.items.some((row) => row.id === item.id)
    },

    async findCreatedTask(body, startedAt) {
      const matches = (await this.listCreateCandidates(body)).filter((item) =>
        this.createdTaskMatches(item, body, startedAt),
      )
      matches.sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
      return matches[0] ?? null
    },

    // A sub-task sends only its parent — the server derives the project from
    // the parent row, so the two can never disagree.
    async createItem({ content, projectId = null, parentId = null, recurrence, ...fields }) {
      const body = parentId === null ? { content, projectId } : { content, parentId }
      if (recurrence?.trim()) Object.assign(body, { recurrence, today: localToday() })
      for (const key of [
        'description',
        'dueDate',
        'dueTime',
        'timeZone',
        'durationMinutes',
        'priority',
        'labels',
        'sourceDocumentId',
        'sourceCommitmentId',
      ]) {
        if (fields[key] !== undefined) body[key] = fields[key]
      }
      const pendingKey = JSON.stringify(body)
      try {
        const pending = this.pendingCreates.find((entry) => entry.key === pendingKey)
        if (pending) {
          const existing = await this.findCreatedTask(body, pending.startedAt)
          if (existing) {
            this.forgetPendingCreate(pendingKey)
            return this.acceptCreatedItem(existing)
          }
        }
        const startedAt = Date.now()
        try {
          const { item } = await this.request('POST', { body })
          this.forgetPendingCreate(pendingKey)
          return this.acceptCreatedItem(item)
        } catch (error) {
          if (!isNetworkError(error)) throw error
          this.rememberPendingCreate(pendingKey, body, startedAt)
          try {
            const existing = await this.findCreatedTask(body, startedAt)
            if (existing) {
              this.forgetPendingCreate(pendingKey)
              return this.acceptCreatedItem(existing)
            }
          } catch (lookupError) {
            console.error('Failed to reconcile the created task:', lookupError)
          }
          throw error
        }
      } catch (error) {
        console.error('Failed to create task:', error)
        this.notify(error.userMessage || 'Failed to create the task.', 'error')
        return null
      }
    },

    // The generated task starts out on Someday, as any new task does; its
    // sub-tasks carry no date of their own.
    async generateItem(text, generateSubtasks = true) {
      const { item, subtasks } = await this.request('POST', {
        params: '/generate',
        body: {
          text,
          generateSubtasks,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
          dueDate: SOMEDAY,
        },
      })
      if (this.belongsToLoadedList(item)) {
        for (const subtask of subtasks) this.markSubtaskRow(subtask)
        this.items.push(item, ...subtasks)
      }
      this.refreshProjectCounts()
      return item
    },

    async interpretItem(text) {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
      const { draft } = await this.request('POST', {
        params: '/interpret',
        body: { text, timeZone },
      })
      return draft
    },

    setDueTime(id, dueTime, timeZone) {
      return this.patchItem(
        id,
        { dueTime, timeZone },
        { dueTime, timeZone },
        'Failed to set the time.',
      )
    },

    setDuration(id, durationMinutes) {
      return this.patchItem(
        id,
        { durationMinutes },
        { durationMinutes },
        'Failed to save the estimated duration.',
      )
    },

    async setLabels(id, labels) {
      let queued = false
      const item = await this.patchItem(id, { labels }, { labels }, 'Failed to save task labels.', {
        onQueued: () => {
          queued = true
        },
      })
      if (item && !queued) this.refreshLabelCounts()
      return item
    },

    // Insert a divider after its anchor in the complete project order,
    // including tasks beyond the currently loaded page.
    async addDivider({ projectId = null, afterId }) {
      try {
        const { item } = await this.request('POST', {
          body: { kind: 'divider', projectId, afterId },
        })
        if (this.belongsToLoadedList(item)) {
          // Insertion renumbers the whole project, including rows outside this page.
          await this.loadItems(this.loadedProject, { force: true })
        }
        return item
      } catch (error) {
        console.error('Failed to add divider:', error)
        this.notify(error.userMessage || 'Failed to add the divider.', 'error')
        return null
      }
    },

    // `localPatch` is applied optimistically to the stored item, so it must
    // only ever contain real item fields (content, completedAt, ...) — never
    // a wire-only field like `completed`, or a failed rollback would leave a
    // stray key on the item forever (Object.assign can add a property but
    // never remove one). `body` is the separate, possibly different, request
    // payload the server expects. Either may be a function of the row,
    // called once the row's earlier edits have settled: an edit that builds
    // on the row's current state (adding a label) must read it then, not
    // when it was asked for.
    setOpenDetailId(id) {
      this.openDetailId = id || null
    },

    settleItemInList(row, { retainOpenDetail = true } = {}) {
      if (!row || !this.items.includes(row)) return
      // A sub-task in a query filter's list is a row while it is open and
      // fits the query; once it is neither it stays for its parent's panel
      // if the parent is here, and otherwise leaves as a top-level row would.
      if (row.parentId && this.listsSubtasks) {
        const wasRow = !row.detailOnly
        this.markSubtaskRow(row)
        if (!row.detailOnly) {
          this.items = sortForList(this.items, this.loadedProject)
          return
        }
        if (wasRow) this.deselect(row.id)
        const keep =
          this.items.some((candidate) => candidate.id === row.parentId) ||
          (retainOpenDetail && row.id === this.openDetailId && !row.completedAt)
        if (!keep) this.items = this.items.filter((candidate) => candidate.id !== row.id)
        return
      }
      const outsideList = this.loadedProject !== null && !this.belongsToLoadedList(row)
      if (!row.parentId && (row.completedAt || outsideList)) {
        if (retainOpenDetail && row.id === this.openDetailId && !row.completedAt) {
          row.detailOnly = true
          this.deselect(row.id)
          return
        }
        // Its sub-tasks go with a row that left the list. In a query
        // filter's list those that are rows of their own stay when the
        // parent merely stopped fitting, and go when it was completed, as
        // the server lists no sub-task of a finished task.
        const subtaskStays = (candidate) =>
          this.listsSubtasks
            ? outsideList && !row.completedAt && !candidate.detailOnly
            : !outsideList
        this.items = this.items.filter(
          (candidate) =>
            candidate.id !== row.id && (candidate.parentId !== row.id || subtaskStays(candidate)),
        )
        this.deselect(row.id)
        return
      }
      if (row.detailOnly) delete row.detailOnly
      if (this.loadedProject === 'today' || isFilterProject(this.loadedProject)) {
        this.items = sortForList(this.items, this.loadedProject)
      }
    },

    patchItem(
      id,
      localPatch,
      body,
      failureMessage,
      {
        reload = true,
        refreshCounts = true,
        onQueued = () => {},
        retainOpenDetail = true,
        detached = false,
        origin,
      } = {},
    ) {
      // `detached`: a task the loaded list need not hold (the calendar's).
      // The edit takes the same queue and outbox, against a stand-in row
      // that never joins the list. `origin` rides along on the request, so a
      // caller watching requests (subscribeTaskMutations) can tell its own.
      // A detached edit may name the row it was made against (setCompleted
      // does), so an edit built from the row (body as a function) reads it.
      const standIn = detached === true ? { id } : detached ? { ...detached, id } : null
      let item = this.items.find((row) => row.id === id) ?? standIn
      if (!item) {
        this.notify(failureMessage, 'error')
        return Promise.resolve(null)
      }
      const resolve = (value, row) => ({ ...(value instanceof Function ? value(row) : value) })
      // Serialize edits to the same row; a later edit snapshots the last
      // confirmed state, so an earlier response or rollback cannot undo it.
      // A row that no longer belongs on screen (completed, or moved out of
      // the loaded list) leaves it, or becomes detailOnly while its panel is open.
      const owner = offlineOwner()
      const perform = async () => {
        if (owner !== offlineOwner()) return null
        item = this.items.find((row) => row.id === id) ?? item
        const previous = { ...item }
        const patch = resolve(localPatch, item)
        let payload = resolve(body, item)
        Object.assign(item, patch)
        // Edits still queued for the task that this request has not taken.
        let queued = []
        try {
          // Edits queued for the task go first. This edit joins them in one
          // request unless the Worker would refuse the combination
          // (editsConflict); then each part is sent in turn, and an edit
          // built from the row is built again from what the last part
          // returned (a completion then names the occurrence the new
          // schedule gave). A replay waiting on this queue checks the
          // revision again.
          const lookup = queuedTaskEdits(owner, id)
          queued = (lookup && (await lookup)) || []
          if (owner !== offlineOwner()) return null
          let base = previous
          let updated
          for (;;) {
            // Built again whenever a queued edit came first: from the row it
            // leaves (overlaid) or, once it has been sent, from the Worker's
            // own reply, which says the date a new repeat starts on.
            if (queued.length || base !== previous) {
              payload = resolve(body, overlayQueuedTaskChanges([base], queued)[0])
            }
            let group = null
            let taken = 0
            for (const entry of queued) {
              if (group && editsConflict(group, entry.payload)) break
              group = { ...group, ...entry.payload }
              taken++
            }
            const joins = taken === queued.length && !(group && editsConflict(group, payload))
            const sent = queued.slice(0, taken)
            ;({ item: updated } = await this.request('PATCH', {
              body: joins ? { ...group, id, ...payload } : group,
              origin,
            }))
            await Promise.all(sent.map((entry) => acknowledgeOutboxEntry(entry)))
            queued = queued.slice(taken)
            if (owner !== offlineOwner()) return null
            if (joins) break
            // The row as the Worker now has it, keeping this edit's own
            // optimistic fields until the edit itself has been answered.
            base = { ...base, ...updated }
            const confirmed = { ...updated }
            for (const key of Object.keys(patch)) delete confirmed[key]
            Object.assign(this.items.find((row) => row.id === id) ?? item, confirmed)
          }
          item = this.items.find((row) => row.id === id) ?? item
          const wasDetailOnly = Boolean(item.detailOnly)
          Object.assign(item, updated)
          const onScreen = this.items.includes(item)
          this.settleItemInList(item, { retainOpenDetail })
          if (
            refreshCounts &&
            ['completed', 'projectId', 'parentId'].some((key) => Object.hasOwn(payload, key))
          ) {
            this.refreshProjectCounts()
          }
          const skipProjectReload =
            this.loadedProject === 'today' ||
            this.loadedProject === UPCOMING ||
            String(this.loadedProject ?? '').startsWith('label:') ||
            isFilterProject(this.loadedProject)
          if (
            reload &&
            onScreen &&
            Object.hasOwn(payload, 'projectId') &&
            this.loadedProject &&
            !skipProjectReload &&
            (this.nextCursor || wasDetailOnly)
          ) {
            await this.loadItems(this.loadedProject, { force: true, preserveOnError: true })
          }
          return item
        } catch (error) {
          // Tasks Worker unreachable: keep the edit on screen and send it on
          // reconnect (replayTaskPatch). The server's own refusals, and a
          // queue that cannot be written, roll back below.
          if (owner !== offlineOwner()) return null
          const offline = isNetworkError(error)
          // A completion that cannot name its occurrence is not kept.
          const unnamed = offline && awaitsNewRepeat(payload, queued)
          if (offline && !unnamed && (await queueTaskPatch(id, payload, owner))) {
            onQueued()
            // A stand-in has no place in the list (nor parentId or project
            // to judge one by), so only a listed row is settled.
            if (this.items.includes(item)) this.settleItemInList(item, { retainOpenDetail })
            return item
          }
          if (!unnamed) console.error('Failed to update task:', error)
          for (const key of Object.keys(patch)) {
            if (Object.hasOwn(previous, key)) item[key] = previous[key]
            else delete item[key]
          }
          this.notify(
            unnamed
              ? 'Save the new repeat schedule before completing the task.'
              : error.userMessage || failureMessage,
            'error',
          )
          return null
        }
      }
      return serializeItem(this, id, perform)
    },

    async renameItem(id, content) {
      const item = await this.patchItem(id, { content }, { content }, 'Failed to rename the task.')
      // Rows waiting on this task name it: keep the name they show current.
      if (item) {
        let renamed = false
        for (const row of this.items) {
          const blocker = row.blockedBy?.find((entry) => entry.id === id)
          if (blocker) blocker.content = item.content
          renamed ||= Boolean(blocker)
        }
        // An open panel holds its own copy of the names: have it read again.
        if (renamed) this.dependencyRevision += 1
      }
      return item
    },

    // A divider's heading; blank clears it back to a plain rule.
    setDividerText(id, content) {
      return this.patchItem(id, { content }, { content }, 'Failed to save the divider text.')
    },

    describeItem(id, description) {
      return this.patchItem(id, { description }, { description }, 'Failed to save the description.')
    },

    // `dueDate` is 'YYYY-MM-DD', or null to clear it. The server refuses
    // anything else rather than clearing the date, so a rejection here is a
    // real error worth surfacing.
    // Someday is no real day, so it drops the time and the repeat with it.
    setDueDate(id, dueDate) {
      const patch = isSomeday(dueDate)
        ? { dueDate, dueTime: null, timeZone: null, recurrence: null }
        : { dueDate }
      return this.patchItem(id, patch, patch, 'Failed to set the date.')
    },

    setRecurrence(id, recurrence) {
      return this.patchItem(
        id,
        {},
        { recurrence, today: localToday() },
        'Failed to set the repeat schedule.',
        { retainOpenDetail: false },
      )
    },

    // `priority` is an integer 1..4 (1 most urgent, 4 the default). The
    // server refuses anything else rather than clamping it, so a rejection is
    // a real error worth surfacing.
    setPriority(id, priority) {
      return this.patchItem(id, { priority }, { priority }, 'Failed to set the priority.')
    },

    // `projectId` is a project id, or null for the Inbox — which is the
    // absence of a project rather than a project of its own.
    moveItem(id, projectId) {
      return this.patchItem(id, { projectId }, { projectId }, 'Failed to move the task.')
    },

    toggleSelected(id) {
      this.selectedIds = this.selectedIds.includes(id)
        ? this.selectedIds.filter((selected) => selected !== id)
        : [...this.selectedIds, id]
    },

    clearSelection() {
      this.selectedIds = []
    },

    // Select all: every given id joins the selection, in list order after
    // those already picked.
    selectItems(ids) {
      this.selectedIds = [...new Set([...this.selectedIds, ...ids])]
    },

    // A row that leaves the list (completed, moved out, deleted) leaves the
    // selection with it, so the bar's count stays honest.
    deselect(id) {
      if (this.selectedIds.includes(id)) {
        this.selectedIds = this.selectedIds.filter((selected) => selected !== id)
      }
    },

    // One outcome message for a bulk edit: how many it reached, or how many
    // of the asked-for it reached when some were refused.
    reportBulk(verb, done, total) {
      if (done < total) {
        this.notify(`${verb} ${done} of ${total} tasks. Please try the rest again.`, 'error')
      } else {
        this.notify(`${verb} ${done} ${done === 1 ? 'task' : 'tasks'}.`)
      }
    },

    // The ids a bulk edit was given leave the selection once it is through;
    // anything picked while its requests were in flight stays selected.
    spendSelection(ids) {
      this.selectedIds = this.selectedIds.filter((selected) => !ids.includes(selected))
    },

    // Applies one edit to each task of the bulk bar's selection. `edit(id)`
    // resolves the row on success and null when the server refused it (the
    // row's own failure toast has already shown); each row keeps its own
    // rollback and offline queue through patchItem. The selection is spent
    // either way, and the outcome is summed up once at the end.
    async editItems(ids, edit, verb) {
      const results = await Promise.all(ids.map((id) => edit(id)))
      const done = results.filter(Boolean).length
      this.spendSelection(ids)
      this.reportBulk(verb, done, ids.length)
      return done
    },

    async completeItems(ids) {
      const done = await this.editItems(
        ids,
        (id) => this.setCompleted(id, true, { refreshCounts: false }),
        'Completed',
      )
      if (done) this.refreshProjectCounts()
      return done
    },

    // `dueDate` is 'YYYY-MM-DD', or null to clear it.
    rescheduleItems(ids, dueDate) {
      return this.editItems(ids, (id) => this.setDueDate(id, dueDate), 'Rescheduled')
    },

    prioritiseItems(ids, priority) {
      return this.editItems(ids, (id) => this.setPriority(id, priority), 'Updated')
    },

    // Adds `label` to each task. The server replaces a task's labels as one
    // array, so the union is taken from the row as its edit runs — after any
    // label edit already on its way (the panel's picker, say) has landed —
    // rather than from the row as it was when the bar was pressed. The label
    // counts refresh once.
    async labelItems(ids, label) {
      const withLabel = (row) => ({
        labels: row.labels?.includes(label) ? [...row.labels] : [...(row.labels ?? []), label],
      })
      const done = await this.editItems(
        ids,
        (id) => this.patchItem(id, withLabel, withLabel, 'Failed to save task labels.'),
        'Labelled',
      )
      this.refreshLabelCounts()
      return done
    },

    // Deletes several tasks concurrently, then filters the list, forgets their
    // comment threads, and refreshes counts once at the end.
    async deleteItems(ids) {
      const outcomes = await Promise.all(
        ids.map(async (id) => {
          try {
            await this.request('DELETE', { body: { id } })
            return id
          } catch (error) {
            console.error('Failed to delete task:', error)
            return null
          }
        }),
      )
      const removedIds = new Set(outcomes.filter(Boolean))
      if (removedIds.size) {
        const comments = useTaskCommentsStore()
        // Sub-tasks go with their parent, and any of them may have been
        // holding another task up.
        const cascaded = this.items
          .filter((row) => removedIds.has(row.parentId) && !removedIds.has(row.id))
          .map((row) => row.id)
        this.items = this.items.filter(
          (row) => !removedIds.has(row.id) && !removedIds.has(row.parentId),
        )
        for (const id of removedIds) {
          comments.forgetThread(id)
          this.releaseBlocker(id)
        }
        for (const id of cascaded) this.releaseBlocker(id)
        this.refreshLabelCounts()
        this.refreshProjectCounts()
      }
      this.spendSelection(ids)
      this.reportBulk('Deleted', removedIds.size, ids.length)
      return removedIds.size
    },

    // Moves several tasks (a multi-select drag, or the bulk bar) to a
    // project (null: Inbox), one request each, then reloads the list and counts
    // once rather than per task.
    async moveItems(ids, projectId) {
      let queued = false
      const results = await Promise.all(
        ids.map((id) =>
          this.patchItem(id, { projectId }, { projectId }, 'Failed to move task.', {
            reload: false,
            refreshCounts: false,
            onQueued: () => {
              queued = true
            },
          }),
        ),
      )
      const moved = results.filter(Boolean).length
      this.spendSelection(ids)
      if (moved && !queued) {
        this.refreshProjectCounts()
        const skipReload =
          !this.loadedProject ||
          this.loadedProject === 'today' ||
          this.loadedProject === UPCOMING ||
          String(this.loadedProject).startsWith('label:') ||
          isFilterProject(this.loadedProject)
        if (!skipReload) {
          await this.loadItems(this.loadedProject, { force: true, preserveOnError: true })
        }
      }
      this.reportBulk('Moved', moved, ids.length)
      return moved
    },

    // Drag-and-drop re-arranging: `ids` are the rows of one list (or, in
    // Today, of one day) in their new order — features/tasks/taskOrder's orderAfterDrop.
    // A list's rows get their existing positions dealt back out in that
    // order; a day's rows are numbered afresh in todayPosition, Today's own
    // order, so the projects they live in are untouched. Applied locally at
    // once and on the server in one statement. Requests go out one at a time
    // so two quick drags cannot land out of order, and a reply or failure
    // from an older drag never overwrites a newer one's order.
    async reorderItems(ids) {
      if (!ids?.length) return false
      const seq = ++reorderSeq
      const loadSeq = this.loadSeq
      const project = this.loadedProject
      const today = project === 'today'
      const key = today ? 'todayPosition' : 'position'
      const idSet = new Set(ids)
      const firstRow = this.items.find((row) => row.id === ids[0])
      let todayOffset = 0
      if (today && firstRow) {
        for (const row of this.items) {
          if (
            !idSet.has(row.id) &&
            row.dueDate === firstRow.dueDate &&
            Number.isFinite(row.todayPosition) &&
            row.todayPosition > todayOffset
          ) {
            todayOffset = row.todayPosition
          }
        }
      }
      const baseline = new Map(this.items.map((row) => [row.id, row[key]]))
      const next = today
        ? new Map(ids.map((id, index) => [id, todayOffset + index + 1]))
        : dealPositions(this.items, ids)
      for (const row of this.items) {
        if (next.has(row.id)) row[key] = next.get(row.id)
      }
      this.items = sortForList(this.items, this.loadedProject)

      const body = today ? { ids, view: 'today', paged: true } : { ids }
      const send = () => this.request('POST', { params: '/reorder', body })
      reorderQueue = reorderQueue.catch(() => {}).then(send)
      try {
        const result = await reorderQueue
        if (
          seq === reorderSeq &&
          this.loadSeq === loadSeq &&
          this.loadedProject === project &&
          result?.items
        ) {
          const byId = new Map(this.items.map((item) => [item.id, item]))
          for (const updated of result.items) {
            const row = byId.get(updated.id)
            if (row) Object.assign(row, updated)
          }
          this.items = sortForList(this.items, this.loadedProject)
        }
        return true
      } catch (error) {
        if (seq !== reorderSeq || this.loadSeq !== loadSeq || this.loadedProject !== project) {
          return false
        }
        console.error('Failed to re-arrange tasks:', error)
        for (const row of this.items) {
          if (baseline.has(row.id)) row[key] = baseline.get(row.id)
        }
        this.items = sortForList(this.items, this.loadedProject)
        this.notify(error.userMessage || 'Failed to re-arrange the tasks.', 'error')
        return false
      }
    },

    // Replays an edit queued while offline; see patchItem.
    // A replay the server refuses (the task deleted elsewhere, an occurrence
    // already moved on) or settles without a write of its own still changes
    // what this device should show, so it calls invalidateHistory for those
    // watching the tasks (subscribeTaskMutations) to read them again. A
    // network failure changes nothing and is left to the next attempt.
    replayTaskPatch(payload, owner = offlineOwner(), entry, acknowledge) {
      const refreshWatchers = () => {
        if (owner === offlineOwner()) this.invalidateHistory()
      }
      return serializeItem(this, payload.id, async () => {
        try {
          await this.replayQueuedPatch(payload, owner, entry, acknowledge, refreshWatchers)
        } catch (error) {
          if (!isNetworkError(error)) refreshWatchers()
          throw error
        }
      })
    },

    // replayTaskPatch's work, inside the task's queue.
    async replayQueuedPatch(payload, owner, entry, acknowledge, refreshWatchers) {
      if (entry && !(await stillQueued(entry))) return
      // An entry from before conflicting edits were kept apart: split it,
      // and the next pass sends its two parts in order. Returning without
      // the split written would have replay take the entry for delivered
      // and delete it, so that is an error, and the entry waits.
      if (entry && splitConflictingEdit(payload)) {
        if (await repairConflictingEntries(owner, [entry])) return
        throw new Error('The queued task edit could not be split')
      }
      let updated
      let wrote = true
      try {
        const result = await this.request('PATCH', { body: payload, owner })
        updated = result.item
      } catch (error) {
        // Deleted on another device: nothing kept for the task can land, and
        // its later entries (see queueTaskPatch) find the same when their
        // turn comes, so none of them waits forever.
        if (error?.status === 404 && (await this.isTaskGone(payload.id, owner))) {
          if (entry && !(await stillQueued(entry))) return
          await acknowledge?.()
          refreshWatchers()
          return
        }
        if (error?.status !== 409 || !payload.completed || !payload.expectedDueDate) throw error
        // A completion belongs to one occurrence. If another client already
        // moved it on, only the independent edits still need to be sent.
        const { id, completed: _completed, expectedDueDate, today: _today, ...edits } = payload
        const params = new URLSearchParams({ view: 'detail', id })
        const { item } = await this.request('GET', { params: `?${params}`, owner })
        if (!item || (item.recurrence && item.dueDate === expectedDueDate && !item.completedAt))
          throw error
        if (entry && !(await stillQueued(entry))) return
        if (Object.keys(edits).length) {
          updated = (await this.request('PATCH', { body: { id, ...edits }, owner })).item
        } else {
          updated = item
          wrote = false
        }
      }
      await acknowledge?.()
      if (owner !== offlineOwner()) return
      if (!wrote) refreshWatchers()
      const item = this.items.find((row) => row.id === payload.id)
      if (item) {
        Object.assign(item, updated)
        this.settleItemInList(item)
      }
      this.refreshProjectCounts()
      if (Object.hasOwn(payload, 'labels')) this.refreshLabelCounts()
    },

    // Whether the task is no longer there at all, rather than something
    // the edit names (a project, a parent) being gone. Unsure is false.
    async isTaskGone(id, owner) {
      try {
        const params = new URLSearchParams({ view: 'detail', id })
        await this.request('GET', { params: `?${params}`, owner })
        return false
      } catch (error) {
        return error?.status === 404
      }
    },

    // A task that is done, or gone, holds nothing up: take it out of what
    // every loaded row waits on, so those rows stop reading as blocked.
    releaseBlocker(id) {
      for (const row of this.items) {
        if (row.blockedBy?.some((blocker) => blocker.id === id)) {
          row.blockedBy = row.blockedBy.filter((blocker) => blocker.id !== id)
        }
      }
      const item = this.itemById(id)
      if (item) item.isBlocking = false
      this.dependencyRevision += 1
    },

    // A reopened task blocks again whatever still waits on it. Only the
    // Worker knows what that is; a failed read leaves the rows as they are
    // until the list is next loaded.
    async restoreBlocker(id) {
      try {
        const api = dependenciesApi((extra) => this.authHeaders(extra))
        const { blocking = [] } = await api.fetch(id)
        const blocker = this.itemById(id)
        if (!blocker || blocker.completedAt) return
        for (const waiting of blocking) {
          const row = this.itemById(waiting.id)
          if (!row || row.blockedBy?.some((entry) => entry.id === id)) continue
          row.blockedBy = [...(row.blockedBy ?? []), { id, content: blocker.content }]
        }
        blocker.isBlocking = blocking.some((waiting) => !waiting.completedAt)
        this.dependencyRevision += 1
      } catch (error) {
        console.error('Failed to read what the task blocks:', error)
      }
    },

    // `row`: a task the loaded list need not hold (the calendar's), given
    // with its recurrence and dueDate so it completes as a listed one would.
    // `onQueued` and `origin` are patchItem's.
    async setCompleted(id, completed, { refreshCounts = true, row = null, onQueued, origin } = {}) {
      if (this.completingIds.includes(id)) return null
      let item = this.itemById(id) ?? row
      // An Upcoming row is a summary that does not say whether the task
      // repeats, and a repeating task must move on to its next day rather
      // than close. Read the task in full first; without that answer the
      // completion is not sent.
      const repeatUnknown = (row) => Boolean(row) && !Object.hasOwn(row, 'recurrence')
      if (completed && this.loadedProject === UPCOMING && repeatUnknown(item)) {
        this.completingIds.push(id)
        try {
          await this.loadDetail(id)
        } finally {
          this.completingIds = this.completingIds.filter((pending) => pending !== id)
        }
        item = this.itemById(id) ?? row
        if (!item || repeatUnknown(item)) {
          if (item && !this.detailErrors[id]) this.notify('Failed to update the task.', 'error')
          return null
        }
      }
      // Built from the row once the task's earlier edits have settled, so a
      // repeating task names the occurrence those edits leave it on: a new
      // date queued or in flight before the tick, say.
      const recurring = (current) => completed && current?.recurrence
      const body = (current) =>
        recurring(current)
          ? { completed, today: localToday(), expectedDueDate: current.dueDate }
          : { completed }
      const localPatch = (current) =>
        recurring(current) ? {} : { completedAt: completed ? new Date().toISOString() : null }
      // Completing a blocked task is allowed; say that it was, once.
      const wasBlocked = completed ? blockedLine(item) : ''
      this.completingIds.push(id)
      try {
        const result = await this.patchItem(id, localPatch, body, 'Failed to update the task.', {
          refreshCounts,
          retainOpenDetail: false,
          detached: row ?? false,
          onQueued,
          origin,
        })
        if (result && completed) {
          this.releaseBlocker(id)
          if (wasBlocked)
            this.notify(`Completed. It was ${wasBlocked.replace('Blocked', 'blocked')}.`)
        } else if (result) {
          void this.restoreBlocker(id)
        }
        return result
      } finally {
        this.completingIds = this.completingIds.filter((pending) => pending !== id)
      }
    },

    async deleteItem(id) {
      const removed = this.items
        .map((row, index) => ({ row, index }))
        .filter(({ row }) => row.id === id || row.parentId === id)
      const removedIds = new Set(removed.map(({ row }) => row.id))
      const generation = this.loadSeq
      const project = this.loadedProject
      const selection = this.selectedIds.filter((selected) => removedIds.has(selected))
      this.items = this.items.filter((row) => !removedIds.has(row.id))
      this.selectedIds = this.selectedIds.filter((selected) => !removedIds.has(selected))
      const selectionAfterDelete = [...this.selectedIds]
      try {
        await this.request('DELETE', { body: { id } })
        useTaskCommentsStore().forgetThread(id)
        for (const removedId of removedIds) this.releaseBlocker(removedId)
        // Sub-tasks go with it and may carry labels of their own, so this
        // does not check the removed row's labels before asking.
        this.refreshLabelCounts()
        this.refreshProjectCounts()
        return true
      } catch (error) {
        console.error('Failed to delete task:', error)
        if (generation === this.loadSeq && project === this.loadedProject) {
          for (const { row, index } of removed) {
            if (!this.items.some((item) => item.id === row.id)) this.items.splice(index, 0, row)
          }
          if (JSON.stringify(this.selectedIds) === JSON.stringify(selectionAfterDelete)) {
            this.selectItems(selection)
          }
        }
        this.notify(error.userMessage || 'Failed to delete the task.', 'error')
        return false
      }
    },

    resetForAccount() {
      const nextLoadSeq = this.loadSeq + 1
      reorderSeq += 1
      reorderQueue = Promise.resolve()
      this.$reset()
      this.loadSeq = nextLoadSeq
    },
  },
})

registerOutboxHandler(TASK_PATCH, (payload, { owner, entry, acknowledge } = {}) =>
  useTaskItemsStore().replayTaskPatch(payload, owner, entry, acknowledge),
)

onOfflineOwnerChange(() => {
  const pinia = getActivePinia()
  if (pinia?.state.value.taskItems) useTaskItemsStore(pinia).resetForAccount()
})
