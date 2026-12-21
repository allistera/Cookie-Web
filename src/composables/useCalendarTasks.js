import { onUnmounted, ref } from 'vue'

import { TASKS_API_URL } from '../lib/apiWorkers'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { taskCalendarWindows, taskToCalendarItems } from '../lib/taskCalendarItems'
import { subscribeTaskMutations } from '../lib/taskMutationRefresh'
import { SOMEDAY } from '../lib/taskSomeday'
import { useInboxStore } from '../stores/inbox'
import { useTaskItemsStore } from '../stores/taskItems'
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

  // Tasks due inside the loaded window, done ones included, already shaped as
  // calendar items (lib/taskCalendarItems). Kept apart from events so nothing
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
      calendarTasks.value = pages.flat().flatMap(taskToCalendarItems)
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
      // A reload after an edit in the task panel keeps the rows ticked here.
      const ticked = somedayTasks.value.filter((task) => task.done)
      somedayTasks.value = [
        ...(Array.isArray(items) ? items : [])
          .filter((item) => !ticked.some((task) => task.id === item.id))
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
  // refresh above passes them over while they are in flight.
  const ownWrites = new Map()
  const stopTaskMutations = subscribeTaskMutations(taskItems, reloadTasks, {
    ignore: ([, options]) => ownWrites.has(options?.body?.id),
  })
  onUnmounted(stopTaskMutations)

  // Resolves { item, queued } (item is the server's row unless queued), or
  // null when the server refused; the store has then said so.
  async function writeTask(id, localPatch, body, failureMessage) {
    ownWrites.set(id, (ownWrites.get(id) ?? 0) + 1)
    let queued = false
    try {
      const item = await taskItems.patchItem(id, localPatch, body, failureMessage, {
        detached: true,
        onQueued: () => {
          queued = true
        },
      })
      return item && { item, queued }
    } finally {
      const count = ownWrites.get(id) - 1
      if (count) ownWrites.set(id, count)
      else ownWrites.delete(id)
    }
  }

  const completion = (done) => [
    { completedAt: done ? new Date().toISOString() : null },
    { completed: done },
  ]

  async function toggleSomedayTask(task) {
    if (task.saving) return
    const session = calendarSession()
    const done = !task.done
    task.done = done
    task.saving = true
    try {
      const saved = await writeTask(task.id, ...completion(done), 'Failed to update the task.')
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
      const saved = await writeTask(id, ...completion(done), 'Failed to update the task.')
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
      const saved = await writeTask(task.id, fields, fields, 'Failed to schedule the task.')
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
    const saved = await writeTask(event.taskId, fields, fields, 'Failed to move the task.')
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
