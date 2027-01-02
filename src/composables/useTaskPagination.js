import { computed, ref, watch } from 'vue'
import { isDivider } from '../features/tasks/taskRows'
import { useTaskItemsStore } from '../stores/taskItems'

export function useTaskPagination(project) {
  const items = useTaskItemsStore()

  // Sub-tasks live inside their parent's panel, not in the list; the store
  // still loads them so the panel can resolve them from the same list. A
  // query filter is the exception: it lists the sub-tasks it fits as rows of
  // their own (`subtask` asks for exactly those), and the store marks the
  // ones only there for a panel as detailOnly.
  const topLevelItems = computed(() =>
    items.items.filter((item) => (!item.parentId || items.listsSubtasks) && !item.detailOnly),
  )

  const taskOffset = ref(0)
  watch(project, () => {
    taskOffset.value = 0
  })
  const visibleItems = computed(() =>
    topLevelItems.value.slice(taskOffset.value, taskOffset.value + 100),
  )
  // A later page emptied by a bulk delete (or completion) falls back to the
  // last page that still has rows, rather than showing nothing.
  watch(
    () => topLevelItems.value.length,
    (count) => {
      if (taskOffset.value && taskOffset.value >= count) {
        taskOffset.value = Math.max(0, Math.floor((count - 1) / 100) * 100)
      }
    },
  )
  async function nextTaskPage() {
    if (taskOffset.value + 100 >= topLevelItems.value.length) {
      // A project switch mid-load resets the offset for the new project; don't
      // skip its first page by advancing it with this project's result.
      const scope = project.value
      await items.loadMoreItems()
      if (project.value !== scope) return
    }
    if (taskOffset.value + 100 < topLevelItems.value.length) taskOffset.value += 100
  }

  // What a day is asked to hold: every task listed for it, whichever page of
  // the list is showing.
  const capacityTasks = computed(() => topLevelItems.value.filter((item) => !isDivider(item)))

  const selectedIdSet = computed(() => new Set(items.selectedIds))

  // Select all gathers the tasks on screen — not the dividers, which none of
  // the bulk actions apply to. A selection made before More tasks was pressed
  // stays part of the count, so "all" means every row on this page is in.
  const selectableItems = computed(() => visibleItems.value.filter((item) => !isDivider(item)))
  const allSelected = computed(
    () =>
      selectableItems.value.length > 0 &&
      selectableItems.value.every((item) => selectedIdSet.value.has(item.id)),
  )

  function selectAll() {
    items.selectItems(selectableItems.value.map((item) => item.id))
  }

  return {
    topLevelItems,
    visibleItems,
    taskOffset,
    nextTaskPage,
    capacityTasks,
    selectedIdSet,
    selectableItems,
    allSelected,
    selectAll,
  }
}
