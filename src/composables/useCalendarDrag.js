import { computed, onUnmounted, ref } from 'vue'

import { isContinuationSegment } from '../utils/calendarEventSegments'
import { dateKey } from '../utils/calendarDates'
import {
  AXES,
  DAY_MINUTES,
  SNAP_MINUTES,
  WEEK_HOUR_HEIGHT,
  clampMinutes,
  minutesFromOffset,
  minutesToTimeString,
  snapMinutes,
  timeStringToMinutes,
} from '../utils/calendarTime'
import { TIMED_TASK_MINUTES } from '../features/calendar/taskCalendarItems'

// The pointer on the Calendar view's grids: a range dragged out for a new
// event (day lane or week column), an event or task carried along the day
// lane to a new time, and a Someday task dragged from the row onto a slot.
//
// `selectedDate` and `weekDays` are the view's refs; `canWrite(calendarId)`
// says whether an event there can be moved; `openNewEvent(prefill)`,
// `moveEvent(event, start)` and `scheduleSomedayTask(task, date, time)` do
// what each drag ends in.
export function useCalendarDrag({
  selectedDate,
  weekDays,
  canWrite,
  openNewEvent,
  moveEvent,
  scheduleSomedayTask,
}) {
  const dragDraft = ref(null)

  // Where a pointer sits on the dragged surface's time axis: across the day
  // lane, whose hours share its width, or down a week column at a fixed
  // height per hour. The surface is measured afresh each time, since it may
  // have been scrolled under the pointer since the drag began.
  function dragMinutes(event, { view, surface }) {
    const rect = surface.getBoundingClientRect()
    return view === 'day'
      ? minutesFromOffset(event.clientX - rect.left, rect.width / 24, view)
      : minutesFromOffset(event.clientY - rect.top, WEEK_HOUR_HEIGHT, view)
  }

  function beginDrag(event, date, view) {
    if (event.button !== 0) return
    event.preventDefault()
    const axis = { view, surface: event.currentTarget }
    const minutes = dragMinutes(event, axis)
    dragDraft.value = {
      ...axis,
      date: new Date(date),
      anchorMinutes: minutes,
      currentMinutes: minutes,
    }
    window.addEventListener('mousemove', onDragMove)
    window.addEventListener('mouseup', onDragEnd)
  }

  function onDragMove(event) {
    if (!dragDraft.value) return
    const { currentMinutes } = dragDraft.value
    const minutes = dragMinutes(event, dragDraft.value)
    // Minutes snap to 15-minute steps, so most mousemoves resolve to the same
    // value — skip them instead of re-rendering the whole grid per pixel.
    if (minutes === currentMinutes) return
    dragDraft.value = { ...dragDraft.value, currentMinutes: minutes }
  }

  function onDragEnd() {
    window.removeEventListener('mousemove', onDragMove)
    window.removeEventListener('mouseup', onDragEnd)
    if (!dragDraft.value) return
    const { view, date, anchorMinutes, currentMinutes } = dragDraft.value
    // The dialog's times are clock times, which stop a minute short of
    // midnight, and a click at the bottom edge of the week grid still
    // reserves at least one quarter-hour slot.
    const maxStart = Math.min(AXES[view].last, DAY_MINUTES) - SNAP_MINUTES
    const startMinutes = Math.min(anchorMinutes, currentMinutes, maxStart)
    const endMinutes = Math.min(
      currentMinutes === anchorMinutes
        ? clampMinutes(startMinutes + 30, view)
        : Math.max(anchorMinutes, currentMinutes),
      DAY_MINUTES - 1,
    )
    dragDraft.value = null
    openNewEvent({
      date,
      startMinutes,
      endMinutes: Math.max(endMinutes, startMinutes + SNAP_MINUTES),
    })
  }

  // A timed event or task picked up on the day lane and carried along it to
  // another time the same day. The chip stays where it was, dimmed, while a
  // preview shows the slot it would take; letting go saves the new start. A
  // press that never travels is still the click that opens the event.
  const MOVE_THRESHOLD_PX = 4
  const moveDraft = ref(null)
  // Events with a move being saved; one cannot be picked up again until the
  // save settles, so a failed save always has one place to put it back.
  const movingIds = new Set()
  // The click that follows the mouseup of a drag must not open the event.
  let moveClickSuppressed = false

  // A repeating Cookie event is one series, so dragging one occurrence would
  // move them all; that stays a deliberate edit in the dialog. A task running
  // past midnight shows its remainder on the next day, which is not a start;
  // the same goes for an event's pieces after its first day.
  function canMoveEvent(event) {
    if (movingIds.has(event.id) || isContinuationSegment(event)) return false
    if (event.kind === 'task') return !event.id.endsWith(':continuation')
    return !event.recurrenceRule && canWrite(event.calendar)
  }

  function beginEventMove(event, item) {
    if (event.button !== 0 || !canMoveEvent(item.event)) return
    const lane = event.currentTarget.parentElement
    const rect = lane.getBoundingClientRect()
    // The first day's piece of an event past midnight moves the whole event.
    const moved = item.event.segmentOf ?? item.event
    const start = timeStringToMinutes(moved.start)
    moveDraft.value = {
      event: moved,
      lane,
      // Where on the lane the event was picked up; the lane may be scrolled
      // under the pointer before it is put down.
      grabOffset: event.clientX - rect.left,
      hourSize: rect.width / 24,
      start,
      startMinutes: start,
      // The event stays inside the day; one already running past midnight
      // can stay where it is or come in.
      earliest: 0,
      latest: Math.max(DAY_MINUTES - Number(moved.duration), start),
      dragging: false,
    }
    window.addEventListener('mousemove', onEventMove)
    window.addEventListener('mouseup', onEventMoveEnd)
  }

  function onEventMove(event) {
    const draft = moveDraft.value
    if (!draft) return
    const travelled = event.clientX - draft.lane.getBoundingClientRect().left - draft.grabOffset
    if (!draft.dragging && Math.abs(travelled) < MOVE_THRESHOLD_PX) return
    // The start moves in quarter-hour steps from where it was, so an event at
    // 9:05 keeps its five past.
    const startMinutes = Math.min(
      Math.max(draft.start + snapMinutes((travelled / draft.hourSize) * 60), draft.earliest),
      draft.latest,
    )
    if (draft.dragging && startMinutes === draft.startMinutes) return
    moveDraft.value = { ...draft, startMinutes, dragging: true }
  }

  function endEventMove() {
    window.removeEventListener('mousemove', onEventMove)
    window.removeEventListener('mouseup', onEventMoveEnd)
    const draft = moveDraft.value
    moveDraft.value = null
    return draft
  }

  async function onEventMoveEnd() {
    const draft = endEventMove()
    if (!draft?.dragging) return
    moveClickSuppressed = true
    setTimeout(() => {
      moveClickSuppressed = false
    })
    if (draft.startMinutes === draft.start) return
    movingIds.add(draft.event.id)
    try {
      await moveEvent(draft.event, minutesToTimeString(draft.startMinutes))
    } finally {
      movingIds.delete(draft.event.id)
    }
  }

  const isMoveClick = () => moveClickSuppressed

  // A Someday task dragged from the row, and the slot it hangs over on the
  // day lane or the week grid, drawn like the range dragged out for a new
  // event. The month view has no time axis, so it takes no drops.
  const draggedSomedayTask = ref(null)
  const somedayDrop = ref(null)

  const somedayTaskMinutes = (task) => task.durationMinutes ?? TIMED_TASK_MINUTES

  function beginSomedayDrag(event, task) {
    draggedSomedayTask.value = task
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', task.content)
  }

  function endSomedayDrag() {
    draggedSomedayTask.value = null
    somedayDrop.value = null
  }

  // The slot under the pointer on a drop surface. The day lane runs its hours
  // across; the week grid is one surface for all seven columns, so the column
  // under the pointer names the date and the height the time. The task starts
  // at the pointer, no later than the surface's last quarter hour.
  function somedaySlot(event, view) {
    const rect = event.currentTarget.getBoundingClientRect()
    const lastStart = AXES[view].last - SNAP_MINUTES
    if (view === 'day') {
      return {
        date: selectedDate.value,
        startMinutes: Math.min(
          minutesFromOffset(event.clientX - rect.left, rect.width / 24, view),
          lastStart,
        ),
      }
    }
    const column = Math.floor(((event.clientX - rect.left) / rect.width) * 7)
    return {
      date: weekDays.value[Math.min(Math.max(column, 0), 6)],
      startMinutes: Math.min(
        minutesFromOffset(event.clientY - rect.top, WEEK_HOUR_HEIGHT, view),
        lastStart,
      ),
    }
  }

  function overSomedayDrop(event, view) {
    const task = draggedSomedayTask.value
    if (!task) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const slot = somedaySlot(event, view)
    const current = somedayDrop.value
    // dragover fires every few milliseconds; most land in the same quarter
    // hour.
    if (
      current &&
      current.startMinutes === slot.startMinutes &&
      dateKey(current.date) === dateKey(slot.date)
    )
      return
    somedayDrop.value = { view, ...slot, duration: somedayTaskMinutes(task) }
  }

  // dragleave also fires on the way onto a child of the surface (an event
  // chip, an hour line); the pointer is still inside then, so the preview
  // stays.
  function leaveSomedayDrop(event) {
    if (!somedayDrop.value) return
    const rect = event.currentTarget.getBoundingClientRect()
    const inside =
      event.clientX > rect.left &&
      event.clientX < rect.right &&
      event.clientY > rect.top &&
      event.clientY < rect.bottom
    if (!inside) somedayDrop.value = null
  }

  function dropSomedayTask(event, view) {
    const task = draggedSomedayTask.value
    if (!task) return
    event.preventDefault()
    const { date, startMinutes } = somedaySlot(event, view)
    endSomedayDrag()
    void scheduleSomedayTask(task, dateKey(date), minutesToTimeString(startMinutes))
  }

  // The slot drawn on a surface while something is dragged over it: the
  // range dragged out for a new event, or the time a Someday task from the
  // row hangs over.
  function previewRange(view) {
    const draft = dragDraft.value
    if (draft?.view === view) {
      return {
        date: draft.date,
        start: Math.min(draft.anchorMinutes, draft.currentMinutes),
        end: Math.max(draft.anchorMinutes, draft.currentMinutes),
      }
    }
    const drop = somedayDrop.value
    if (drop?.view === view) {
      return {
        date: drop.date,
        start: drop.startMinutes,
        end: Math.min(drop.startMinutes + drop.duration, AXES[view].last),
      }
    }
    return null
  }

  const dayPreview = computed(() => previewRange('day'))
  const weekPreview = computed(() => previewRange('week'))

  // Every handler the view's surfaces take, as the grids' `drag` prop.
  const surface = {
    beginDrag,
    beginEventMove,
    overSomedayDrop,
    leaveSomedayDrop,
    dropSomedayTask,
  }

  onUnmounted(() => {
    window.removeEventListener('mousemove', onDragMove)
    window.removeEventListener('mouseup', onDragEnd)
    endEventMove()
  })

  return {
    surface,
    moveDraft,
    dayPreview,
    weekPreview,
    isMoveClick,
    beginSomedayDrag,
    endSomedayDrag,
  }
}
