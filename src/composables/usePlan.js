import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useCalendarStore } from '../stores/calendar'
import { useInboxStore } from '../stores/inbox'
import { useProjectsStore } from '../stores/projects'
import { overlayQueuedTaskChanges, TASK_PATCH, useTaskItemsStore } from '../stores/taskItems'
import { useToastStore } from '../stores/toasts'
import { pendingOutboxEntries } from '../lib/outbox'
import {
  findTaskSlot,
  mondayOf,
  planItems,
  planWeek,
  taskLink,
  taskSlotOnDay,
} from '../features/calendar/plan'
import { addDays, dateFromIso, formatDay, toIso } from '../features/tasks/taskSchedule'
import { SOMEDAY } from '../features/tasks/taskSomeday'
import { isBlocked } from '../features/tasks/taskDependencies'
import { subscribeTaskMutations } from '../features/tasks/taskMutationRefresh'
import {
  browserTimeZone,
  calendarSession,
  isCalendarSessionCurrent,
  newEventCalendarId,
  useCalendars,
} from './useCalendars'
import { useVisibleInterval } from './useVisibleInterval'

export function usePlan() {
  const inbox = useInboxStore()
  const projects = useProjectsStore()
  const items = useTaskItemsStore()
  const calendar = useCalendarStore()
  const toasts = useToastStore()
  const { defaultCalendarId, workingHours, writableCalendars, loadCalendars } = useCalendars(
    (init) => inbox.authHeaders(init),
    toasts.notify,
  )
  const destination = computed(() => {
    const id = newEventCalendarId(defaultCalendarId.value, writableCalendars.value)
    return writableCalendars.value.find((entry) => entry.id === id)
  })
  const now = ref(new Date())
  const today = computed(() => toIso(now.value))
  const currentWeek = computed(() => mondayOf(now.value))
  const selected = ref(null)
  const monday = computed(() => selected.value ?? currentWeek.value)
  function moveWeek(offset) {
    const next = offset ? addDays(monday.value, offset * 7) : currentWeek.value
    selected.value = next === currentWeek.value ? null : next
  }
  function selectWeekOf(date) {
    const local = dateFromIso(date)
    if (!local) return
    const start = mondayOf(local)
    selected.value = start === currentWeek.value ? null : start
  }

  const tasks = ref([])
  const tasksFailed = ref(false)
  const calendarFailed = ref(false)
  const loading = ref(true)
  const saving = ref('')
  const incomplete = computed(
    () => calendarFailed.value || calendar.eventsTruncated || !!calendar.lastGoogleError,
  )
  const plan = computed(() => planItems(tasks.value, calendar.events, today.value))
  const week = computed(() =>
    planWeek(monday.value, plan.value.pieces, today.value, workingHours.value),
  )
  const session = calendarSession()
  let disposed = false
  let sequence = 0
  // Whether the calendar still has to be read: a load of the tasks alone that
  // overtakes a full one takes the calendar over from it.
  let calendarDue = true
  const current = () => !disposed && isCalendarSessionCurrent(session)

  // One fast tree read brings back every open and completed task across every
  // project and Inbox so Plan and Projects stay fast even past 1,000 tasks.
  async function readTasks(valid) {
    const [projectsReady, tree] = await Promise.all([
      projects.loadProjects({ force: true }),
      items.request('GET', { params: '?view=tree' }),
    ])
    if (!projectsReady || !valid() || !Array.isArray(tree?.items)) return null
    const pending = await pendingOutboxEntries(TASK_PATCH)
    return overlayQueuedTaskChanges(
      tree.items,
      (pending ?? []).filter((entry) => entry.failure !== 'blocked'),
    )
  }

  async function refresh({ tasksOnly = false } = {}) {
    if (!tasksOnly || incomplete.value) calendarDue = true
    const withCalendar = calendarDue
    const request = ++sequence
    const valid = () => request === sequence && current()
    loading.value = true
    // Include ongoing events, prep on the following day, and the next week
    // for Friday afternoons. Keep nearby linked bookings across week changes.
    const range = { from: addDays(monday.value, -30), to: addDays(monday.value, 30) }
    const [rows, eventsReady, calendarsReady] = await Promise.all([
      readTasks(valid).catch(() => null),
      withCalendar ? calendar.loadEvents(range) : true,
      withCalendar ? loadCalendars() : true,
    ])
    if (!valid()) return false
    tasksFailed.value = !rows
    if (rows) tasks.value = rows
    if (withCalendar) {
      calendarDue = false
      calendarFailed.value = !eventsReady || !calendarsReady
    }
    loading.value = false
    return !tasksFailed.value && !incomplete.value
  }

  function reload() {
    if (!saving.value && current()) void refresh()
  }
  // After an edit to a task or project, which changes no calendar event. The
  // write is seen here and the projects tree asks for a reload as well, one
  // right after the other, so both are answered by one load.
  let reloadTimer = null
  function reloadTasks() {
    reloadTimer ??= setTimeout(() => {
      reloadTimer = null
      if (!saving.value && current()) void refresh({ tasksOnly: true })
    })
  }
  onMounted(reload)
  watch(monday, reload)
  useVisibleInterval(() => {
    now.value = new Date()
  }, 15000)
  useVisibleInterval(reload, 300000, { minVisibleGapMs: 30_000 })
  const stop = subscribeTaskMutations(items, reloadTasks, {
    ignore: ([, options]) => options?.params === '/interpret',
  })
  onBeforeUnmount(() => {
    disposed = true
    clearTimeout(reloadTimer)
    stop()
    calendar.reset()
  })

  const addError = ref('')
  async function addTask(text, asTitle = false) {
    if (saving.value || !text.trim()) return false
    saving.value = 'add'
    addError.value = ''
    try {
      const draft = asTitle ? { content: text.trim() } : await items.interpretItem(text.trim())
      if (!current()) return false
      if (!draft?.content?.trim()) {
        addError.value = 'Give the task a name.'
        return false
      }
      const created = await items.createItem({ ...draft, dueDate: draft.dueDate || SOMEDAY })
      if (!current()) return false
      if (!created) {
        addError.value = 'Couldn’t save this task. Try again.'
        return false
      }
      tasks.value = [created, ...tasks.value.filter((item) => item.id !== created.id)]
      if (created.dueTime && created.dueDate) {
        const start = mondayOf(dateFromIso(created.dueDate))
        selected.value = start === currentWeek.value ? null : start
      }
      toasts.notify('Task added.')
      return true
    } catch {
      addError.value = 'Couldn’t read this task. Try again or add just the title.'
      return false
    } finally {
      saving.value = ''
      if (current() && !addError.value) void refresh()
    }
  }

  async function undo(id) {
    if (!isCalendarSessionCurrent(session)) return
    try {
      if (await calendar.deleteEvent(id)) {
        calendar.events = calendar.events.filter((event) => event.id !== id)
        reload()
      }
    } catch {
      if (isCalendarSessionCurrent(session))
        toasts.notify('Couldn’t remove that time. Open the calendar to try again.', 'error')
    }
  }

  async function schedule(id, target = null) {
    if (saving.value || loading.value) return
    saving.value = id
    try {
      // Recheck both sides of the schedule immediately before choosing a gap.
      if (!(await refresh()) || !current() || !destination.value) return
      const task = tasks.value.find(
        (row) => row.id === id && row.kind !== 'divider' && !row.completedAt,
      )
      if (!task || isBlocked(task) || task.dueTime || plan.value.plannedByTaskId.has(task.id)) {
        toasts.notify('The task has changed. Check your list.')
        return
      }
      now.value = new Date()
      const slot = target
        ? taskSlotOnDay(
            task,
            plan.value.pieces,
            target.date,
            now.value,
            target.minute,
            workingHours.value,
          )
        : findTaskSlot(task, plan.value.pieces, monday.value, now.value, workingHours.value)
      if (!slot) {
        toasts.notify(
          target
            ? 'That time is unavailable. Choose a free slot before the deadline.'
            : 'No free time fits this task. Try another week or change the estimate.',
        )
        return
      }
      const fields = {
        ...slot,
        title: task.content.slice(0, 200),
        description: taskLink(task.id),
        calendar: destination.value.id,
        timeZone: browserTimeZone(),
        allDay: false,
        repeat: 'none',
      }
      const event = await calendar.createEvent(fields)
      if (!isCalendarSessionCurrent(session)) return
      if (!event) throw new Error('No event returned')
      if (current()) {
        calendar.events = [...calendar.events, { ...fields, ...event }]
        const start = mondayOf(dateFromIso(slot.date))
        selected.value = start === currentWeek.value ? null : start
      }
      toasts.notify(
        `Scheduled for ${formatDay(slot.date, today.value)} at ${slot.start}.`,
        'info',
        {
          label: 'Undo',
          timeout: 10000,
          run: () => undo(event.id),
        },
      )
    } catch {
      if (current()) {
        toasts.notify(
          'Couldn’t confirm that time. Check your calendar before trying again.',
          'error',
        )
        void refresh()
      }
    } finally {
      saving.value = ''
    }
  }

  return {
    now,
    today,
    currentWeek,
    monday,
    week,
    workingHours,
    tasks,
    plan,
    destination,
    moveWeek,
    selectWeekOf,
    tasksFailed,
    incomplete,
    loading,
    saving,
    reload,
    reloadTasks,
    addTask,
    addError,
    schedule,
  }
}
