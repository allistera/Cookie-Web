import { onUnmounted, ref } from 'vue'

import { TASKS_API_URL } from '../lib/apiWorkers'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { pendingOutboxEntries } from '../lib/outbox'
import { taskCalendarWindows, taskToCalendarItems } from '../features/calendar/taskCalendarItems'
import { subscribeTaskMutations } from '../features/tasks/taskMutationRefresh'
import { SOMEDAY } from '../features/tasks/taskSomeday'
import { useInboxStore } from '../stores/inbox'
import { overlayQueuedTaskChanges, TASK_PATCH, useTaskItemsStore } from '../stores/taskItems'
import { browserTimeZone, calendarSession, isCalendarSessionCurrent } from './useCalendars'

const somedayTask = ({ id, content, durationMinutes, priority }) => ({
  id,
  content,
  durationMinutes: durationMinutes ?? null,
  priority: priority ?? null,
  done: false,
  saving: false,
})

// Tasks on Cookie Calendar: those due inside the loaded window and those put
// off to Someday. They are read here, as the calendar's own overlay; every
// change goes through the Tasks store (patchItem), so it is the same edit the
// Tasks app makes, serialised per task and kept in the outbox while the tasks
// Worker is unreachable. `isUnmounted` tells a reply for a view that has gone.
export function useCalendarTasks(isUnmounted) {
  const store = useInboxStore()
  const taskItems = useTaskItemsStore()
  const stale = (session) => isUnmounted() || !isCalendarSessionCurrent(session)

  // Every task row read here, by id, as the server sent it with the edits
  // still queued for it laid over. An edit kept for later (offline) is not
  // on the server yet, so a read in the meantime would put the task back
  // where it was: each read lays the queued edits over what it gets, the
  // way the Tasks app's cached lists do, and a task an edit has carried
  // into what a read covers comes from here. Edits the server has refused
  // are not laid over: it has said what is true.
  const knownRows = new Map()

  async function withQueuedEdits(items) {
    let entries = []
    try {
      entries = (await pendingOutboxEntries(TASK_PATCH)).filter(
        (entry) => entry.failure !== 'blocked',
      )
    } catch (error) {
      console.error('Failed to read the task edits kept for later:', error)
    }
    const ids = new Set(items.map((item) => item.id))
    // One row per task, however many edits wait for it.
    const carried = [...new Set(entries.map(({ payload }) => payload.id))]
      .map((id) => !ids.has(id) && knownRows.get(id))
      .filter(Boolean)
    const rows = overlayQueuedTaskChanges([...items, ...carried], entries)
    for (const row of rows) knownRows.set(row.id, row)
    // Only a row an edit changed may have left what the read covers.
    const changed = new Set(entries.map(({ payload }) => payload.id))
    return { rows, changed }
  }

  // Tasks due inside the loaded window, done ones included, already shaped as
  // calendar items (features/calendar/taskCalendarItems). Kept apart from events so nothing
  // that edits or saves events ever sees a task; they only meet in the
  // view's visible events.
  const calendarTasks = ref([])
  let tasksRequestSeq = 0
  let tasksWindow = null

  async function loadCalendarTasks(from, to) {
    const seq = ++tasksRequestSeq
    const session = calendarSession()
    tasksWindow = { from, to }
    try {
      const headers = await store.authHeaders()
      if (stale(session) || seq !== tasksRequestSeq) return
      const pages = await Promise.all(
        taskCalendarWindows(from, to).map(async (window) => {
          const { items } = await jsonRequest(
            // Done tasks stay on their day, struck through, so the window asks
            // for them too.
            `${TASKS_API_URL}/task-items?view=calendar&from=${window.from}&to=${window.to}&completed=1`,
            { ...UNTRACKED, headers },
          )
          return Array.isArray(items) ? items : []
        }),
      )
      if (stale(session) || seq !== tasksRequestSeq) return
      const { rows, changed } = await withQueuedEdits(pages.flat())
      if (stale(session) || seq !== tasksRequestSeq) return
      const inWindow = (row) => row.dueDate >= from && row.dueDate <= to && row.dueDate !== SOMEDAY
      calendarTasks.value = rows
        .filter((row) => !changed.has(row.id) || inWindow(row))
        .flatMap(taskToCalendarItems)
    } catch (error) {
      if (stale(session) || seq !== tasksRequestSeq) return
      // Tasks are an overlay on the calendar: a failure keeps the events
      // readable rather than blocking them.
      console.error('Failed to load tasks for the calendar:', error)
    }
  }

  // Tasks put off to Someday have no day to sit on, so they line the foot of
  // the calendar in every view, under the same Tasks toggle as dated tasks.
  // With none, the row is not shown at all.
  // They are read once, when the calendar opens: a task ticked here stays in
  // the row, ticked, so a slip can be undone, and is gone the next time.
  const somedayTasks = ref([])
  let somedayRequestSeq = 0

  async function loadSomedayTasks() {
    const seq = ++somedayRequestSeq
    const session = calendarSession()
    try {
      const headers = await store.authHeaders()
      if (stale(session) || seq !== somedayRequestSeq) return
      const { items } = await jsonRequest(
        `${TASKS_API_URL}/task-items?view=calendar&from=${SOMEDAY}&to=${SOMEDAY}`,
        { ...UNTRACKED, headers },
      )
      if (stale(session) || seq !== somedayRequestSeq) return
      const { rows, changed } = await withQueuedEdits(Array.isArray(items) ? items : [])
      if (stale(session) || seq !== somedayRequestSeq) return
      const stillSomeday = (row) => row.dueDate === SOMEDAY && !row.completedAt
      // A task an edit kept for later moved onto a day in the loaded window
      // is shown there, should the window's own read have come first (after
      // a reload, say) without the task to carry.
      const shown = new Set(calendarTasks.value.map((item) => item.taskId))
      const placed = rows.filter(
        (row) =>
          changed.has(row.id) &&
          !shown.has(row.id) &&
          !stillSomeday(row) &&
          tasksWindow &&
          row.dueDate >= tasksWindow.from &&
          row.dueDate <= tasksWindow.to,
      )
      if (placed.length) {
        calendarTasks.value = [...calendarTasks.value, ...placed.flatMap(taskToCalendarItems)]
      }
      // A reload after an edit in the task panel keeps the rows ticked here.
      const ticked = somedayTasks.value.filter((task) => task.done)
      somedayTasks.value = [
        ...rows
          .filter((row) => !changed.has(row.id) || stillSomeday(row))
          .filter((row) => !ticked.some((task) => task.id === row.id))
          .map(somedayTask),
        ...ticked,
      ]
    } catch (error) {
      if (stale(session) || seq !== somedayRequestSeq) return
      // Like dated tasks, an overlay: the calendar stays readable without it.
      console.error('Failed to load Someday tasks for the calendar:', error)
    }
  }

  // Whatever the panel changes (a new date, a rename, completion, a delete),
  // and an edit made here offline once it is sent, is read back onto the
  // calendar as it is saved.
  function reloadTasks() {
    if (tasksWindow) void loadCalendarTasks(tasksWindow.from, tasksWindow.to)
    void loadSomedayTasks()
  }

  // The calendar's own edits follow up on themselves (below), so the
  // refresh above passes over the requests they make, told apart by their
  // origin: an edit to the same task from the panel meanwhile still counts.
  const origin = Symbol('calendar task edit')
  const stopTaskMutations = subscribeTaskMutations(taskItems, reloadTasks, {
    ignore: ([, options]) => options?.origin === origin,
  })
  onUnmounted(stopTaskMutations)

  // Resolves { item, queued } (item is the server's row unless queued), or
  // null when the server refused; the store has then said so. `write` is a
  // Tasks store action, given the options that mark the edit as this one's.
  async function writeTask(write) {
    let queued = false
    const item = await write({
      origin,
      onQueued: () => {
        queued = true
      },
    })
    return item && { item, queued }
  }

  const patchTask = (id, fields, failureMessage) =>
    writeTask((options) =>
      taskItems.patchItem(id, fields, fields, failureMessage, { detached: true, ...options }),
    )

  // Ticking a task here is the Tasks app's own completion (setCompleted): a
  // repeating task names the occurrence it completes (today and
  // expectedDueDate), so a tick sent twice, or after another device's,
  // cannot move it on twice.
  const completeTask = (id, done) => {
    const row = knownRows.get(id)
    return writeTask((options) =>
      taskItems.setCompleted(id, done, {
        row: { id, recurrence: row?.recurrence ?? null, dueDate: row?.dueDate ?? null },
        ...options,
      }),
    )
  }

  async function toggleSomedayTask(task) {
    if (task.saving) return
    const session = calendarSession()
    const done = !task.done
    task.done = done
    task.saving = true
    try {
      const saved = await completeTask(task.id, done)
      if (stale(session)) return
      if (!saved) task.done = !done
    } finally {
      task.saving = false
    }
  }

  // In the day view a task's checkbox ticks it off where it sits; only the
  // rest of the chip opens the panel. The tick shows at once and is undone if
  // the save fails. The reload afterwards picks up what completion changes
  // beyond the tick, such as a repeating task moving to its next date; a
  // tick kept for later stays as it is until it has been sent.
  const savingTaskIds = new Set()

  async function toggleCalendarTask(event) {
    const id = event.taskId
    if (savingTaskIds.has(id)) return
    const session = calendarSession()
    const done = !event.done
    // An overnight task is two chips for one task, so both follow the tick.
    const setDone = (value) => {
      for (const item of calendarTasks.value) if (item.taskId === id) item.done = value
    }
    savingTaskIds.add(id)
    setDone(done)
    try {
      const saved = await completeTask(id, done)
      if (stale(session)) return
      if (!saved) setDone(!done)
      else if (!saved.queued && tasksWindow)
        void loadCalendarTasks(tasksWindow.from, tasksWindow.to)
    } finally {
      savingTaskIds.delete(id)
    }
  }

  // Dropped on a day, a Someday task is due there at that time and runs for
  // its estimate, or the calendar's usual thirty minutes without one. It
  // moves to the day at once and comes back to its place in the row if the
  // save fails.
  async function scheduleSomedayTask(task, dueDate, dueTime) {
    const index = somedayTasks.value.indexOf(task)
    if (index === -1 || task.saving) return
    const session = calendarSession()
    task.saving = true
    somedayTasks.value.splice(index, 1)
    const placed = (row) => [
      ...calendarTasks.value.filter((item) => item.taskId !== task.id),
      ...taskToCalendarItems(row),
    ]
    calendarTasks.value = placed({ ...task, dueDate, dueTime })
    try {
      const fields = { dueDate, dueTime, timeZone: browserTimeZone() }
      const saved = await patchTask(task.id, fields, 'Failed to schedule the task.')
      if (stale(session)) return
      if (saved && !saved.queued) calendarTasks.value = placed(saved.item)
      else if (!saved) {
        calendarTasks.value = calendarTasks.value.filter((item) => item.taskId !== task.id)
        somedayTasks.value.splice(Math.min(index, somedayTasks.value.length), 0, task)
      }
    } finally {
      task.saving = false
    }
  }

  // A timed task carried along the day lane: it sits at its new time at once
  // and goes back if the save fails.
  async function moveTask(event, start) {
    const session = calendarSession()
    const previousRows = calendarTasks.value.filter((row) => row.taskId === event.taskId)
    calendarTasks.value = calendarTasks.value
      .filter((row) => row.taskId !== event.taskId || row.id === event.id)
      .map((row) => (row.id === event.id ? { ...row, start } : row))
    const fields = { dueTime: start, timeZone: browserTimeZone() }
    const saved = await patchTask(event.taskId, fields, 'Failed to move the task.')
    if (stale(session)) return
    if (saved && !saved.queued) {
      calendarTasks.value = [
        ...calendarTasks.value.filter((row) => row.taskId !== event.taskId),
        ...taskToCalendarItems(saved.item),
      ]
    } else if (!saved) {
      calendarTasks.value = [
        ...calendarTasks.value.filter((row) => row.taskId !== event.taskId),
        ...previousRows,
      ]
    }
  }

  function resetTasks() {
    knownRows.clear()
    calendarTasks.value = []
    somedayTasks.value = []
  }

  return {
    calendarTasks,
    somedayTasks,
    loadCalendarTasks,
    loadSomedayTasks,
    reloadTasks,
    toggleSomedayTask,
    toggleCalendarTask,
    scheduleSomedayTask,
    moveTask,
    resetTasks,
  }
}
