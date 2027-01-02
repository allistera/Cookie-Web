import { computed, nextTick, ref } from 'vue'
import { upcomingDayAfterStep } from '../features/tasks/taskUpcoming'
import { isDivider } from '../features/tasks/taskRows'
import {
  DIVIDER_DRAG_TYPE,
  TASK_DRAG_TYPE,
  TASKS_DRAG_TYPE,
  orderAfterDrop,
} from '../features/tasks/taskOrder'
import { useTaskItemsStore } from '../stores/taskItems'

export function useTaskDrag({
  today,
  isUpcoming,
  isToday,
  isFilter,
  taskLayout,
  visibleItems,
  topLevelItems,
}) {
  const items = useTaskItemsStore()

  // --- Drag and drop ---
  // A row is dragged by the grip that appears at its left edge. Dropped on
  // another row it re-arranges the list; dropped on the sidebar (Inbox, Today,
  // or a project) it moves — TasksSidebar handles those drops, reading the id
  // back from this MIME type. Today is ordered by due date, so there a row can
  // only be re-arranged among the rows due the same day.
  const dragTaskId = ref(null)
  // More than one task in the air: only the sidebar takes the drop.
  const draggingMany = ref(false)
  const dropRowId = ref(null)
  const dropPlace = ref('after')
  const draggedItem = computed(() =>
    dragTaskId.value ? items.itemById(dragTaskId.value) : undefined,
  )

  function canDropOn(item) {
    if (isUpcoming.value) return false
    if (taskLayout.value === 'board' || draggingMany.value || isFilter.value) return false
    if (!draggedItem.value || draggedItem.value.id === item.id) return false
    return !isToday.value || draggedItem.value.dueDate === item.dueDate
  }

  // The rows a drop re-arranges: the whole list, or in Today the dragged
  // row's day.
  function reorderGroup() {
    if (!isToday.value) return visibleItems.value
    const { dueDate } = draggedItem.value
    return visibleItems.value.filter((row) => row.dueDate === dueDate)
  }

  function onTaskDragStart(item, event) {
    dragTaskId.value = item.id
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData(TASK_DRAG_TYPE, item.id)
    // Dragging one of the selected tasks takes the whole selection along;
    // an unselected one moves on its own as before.
    const selected = items.selectedIds
    draggingMany.value = selected.length > 1 && selected.includes(item.id)
    if (draggingMany.value) event.dataTransfer.setData(TASKS_DRAG_TYPE, JSON.stringify(selected))
    if (isDivider(item)) event.dataTransfer.setData(DIVIDER_DRAG_TYPE, item.id)
    event.dataTransfer.setData('text/plain', item.id)
  }

  // A divider is not dropped beside another: two rules in a row say nothing.
  function dividerWouldTouch(item, place) {
    if (!isDivider(draggedItem.value)) return false
    if (isDivider(item)) return true
    const list = topLevelItems.value
    const index = list.indexOf(item)
    const neighbour = place === 'before' ? list[index - 1] : list[index + 1]
    return Boolean(neighbour) && neighbour.id !== draggedItem.value.id && isDivider(neighbour)
  }

  // The upper half of a row means "before it", the lower half "after".
  function onTaskDragOver(item, event) {
    if (!canDropOn(item)) return
    const rect = event.currentTarget.getBoundingClientRect()
    const place = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
    if (dividerWouldTouch(item, place)) {
      if (dropRowId.value === item.id) dropRowId.value = null
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    dropRowId.value = item.id
    dropPlace.value = place
  }

  function onTaskDragLeave(item) {
    if (dropRowId.value === item.id) dropRowId.value = null
  }

  function clearTaskDrag() {
    dragTaskId.value = null
    dropRowId.value = null
    dropDay.value = null
    draggingMany.value = false
  }

  // --- Rescheduling by drag (Upcoming) ---
  // Each day of Upcoming takes a drop: the task, or the whole selection when
  // several were dragged together, becomes due that day. The ids are read back
  // from the drag itself, as the sidebar does, since the row's own drop
  // handler has already cleared the drag state by the time the day hears it.
  const dropDay = ref(null)

  function isTaskDrag(event) {
    const types = Array.from(event.dataTransfer?.types ?? [])
    return types.includes(TASK_DRAG_TYPE) && !types.includes(DIVIDER_DRAG_TYPE)
  }

  function onDayDragOver(group, event) {
    if (!group.date || !isTaskDrag(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    dropDay.value = group.date
  }

  // Leaving for a row inside the same day is not leaving the day.
  function onDayDragLeave(group, event) {
    if (event.currentTarget.contains(event.relatedTarget)) return
    if (dropDay.value === group.date) dropDay.value = null
  }

  function draggedTaskIds(event) {
    const many = event.dataTransfer.getData(TASKS_DRAG_TYPE)
    if (many) {
      try {
        const ids = JSON.parse(many)
        if (Array.isArray(ids) && ids.length) return ids.map(String)
      } catch {
        // Fall back to the single task below.
      }
    }
    const id = event.dataTransfer.getData(TASK_DRAG_TYPE)
    return id ? [id] : []
  }

  function onDayDrop(group, event) {
    dropDay.value = null
    if (!group.date || !isTaskDrag(event)) return
    event.preventDefault()
    const many = draggedTaskIds(event)
    // Tasks already due that day have nowhere to go.
    const ids = many.filter((id) => items.itemById(id)?.dueDate !== group.date)
    clearTaskDrag()
    if (many.length > 1) {
      if (ids.length) items.rescheduleItems(ids, group.date)
      items.clearSelection()
    } else if (ids.length) {
      items.setDueDate(ids[0], group.date)
    }
  }

  async function focusGrip(id) {
    await nextTick()
    const grips = document.querySelectorAll('.task-grip')
    Array.from(grips)
      .find((grip) => grip.dataset.itemId === id)
      ?.focus()
  }

  // A drop counts only on the row the last dragover accepted.
  function onTaskDrop(item) {
    const draggedId = dragTaskId.value
    const place = dropPlace.value
    const allowed =
      dropRowId.value === item.id && canDropOn(item) && !dividerWouldTouch(item, place)
    const ids = allowed ? reorderGroup().map((row) => row.id) : []
    clearTaskDrag()
    if (!allowed) return
    const order = orderAfterDrop(ids, draggedId, item.id, place)
    if (order) items.reorderItems(order)
  }

  // The keyboard twin of a drop: Alt+ArrowUp/Down on the grip moves the row
  // one place within the rows a drag could re-arrange, under the same rules,
  // then keeps focus on the grip so the move can be repeated. In Upcoming it
  // moves the task a day earlier or later instead, within the week on screen.
  async function onGripKeydown(item, step) {
    if (isFilter.value) return
    if (isUpcoming.value) {
      const dueDate = upcomingDayAfterStep(item.dueDate, step, today.value)
      if (!dueDate) return
      items.setDueDate(item.id, dueDate)
      await focusGrip(item.id)
      return
    }
    const group = isToday.value
      ? visibleItems.value.filter((row) => row.dueDate === item.dueDate)
      : visibleItems.value
    const ids = group.map((row) => row.id)
    const target = group[ids.indexOf(item.id) + step]
    if (!target) return
    const order = orderAfterDrop(ids, item.id, target.id, step < 0 ? 'before' : 'after')
    if (!order) return
    // Like a drop, a divider is not moved beside another.
    if (isDivider(item)) {
      const at = order.indexOf(item.id)
      const besideDivider = [order[at - 1], order[at + 1]].some((id) => {
        const row = group.find((candidate) => candidate.id === id)
        return Boolean(row) && isDivider(row)
      })
      if (besideDivider) return
    }
    items.reorderItems(order)
    await focusGrip(item.id)
  }

  return {
    dragTaskId,
    draggingMany,
    dropRowId,
    dropPlace,
    dropDay,
    onTaskDragStart,
    onTaskDragOver,
    onTaskDragLeave,
    clearTaskDrag,
    onDayDragOver,
    onDayDragLeave,
    onDayDrop,
    onTaskDrop,
    onGripKeydown,
  }
}
