<script setup>
import { computed, nextTick, ref, toRefs, watch } from 'vue'
import CommitmentRow from './CommitmentRow.vue'
import DailyCapacity from './DailyCapacity.vue'
import { useTaskDrag } from '../composables/useTaskDrag'
import { formatDue, isDivider } from '../features/tasks/taskRows'
import { upcomingGroups } from '../features/tasks/taskUpcoming'
import { blockedLine, isBlocked } from '../features/tasks/taskDependencies'
import { PRIORITIES, priorityOf } from '../features/tasks/taskPriority'
import { labelChipStyle } from '../features/tasks/taskLabels'
import { useProjectsStore } from '../stores/projects'
import { useTaskLabelsStore } from '../stores/taskLabels'
import { useTaskItemsStore } from '../stores/taskItems'

const props = defineProps({
  project: { type: String, required: true },
  today: { type: String, required: true },
  isToday: Boolean,
  isUpcoming: Boolean,
  isFilter: Boolean,
  taskLayout: { type: String, required: true },
  grouping: { type: String, required: true },
  visibleItems: { type: Array, required: true },
  topLevelItems: { type: Array, required: true },
  capacityTasks: { type: Array, required: true },
  selectedIdSet: { type: Set, required: true },
  commitments: { type: Map, required: true },
  canAddDividers: Boolean,
  addingDivider: Boolean,
})
const emit = defineEmits(['open', 'remove', 'add-divider', 'linked', 'refresh'])
const {
  today,
  isToday,
  isUpcoming,
  isFilter,
  taskLayout,
  grouping,
  visibleItems,
  topLevelItems,
  capacityTasks,
  canAddDividers,
} = toRefs(props)
const projects = useProjectsStore()
const items = useTaskItemsStore()
const labels = useTaskLabelsStore()

const {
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
} = useTaskDrag({ today, isUpcoming, isToday, isFilter, taskLayout, visibleItems, topLevelItems })

// Today's rows come from across the tree, so each says where it lives.
function homeOf(item) {
  if (!item.projectId) return 'Inbox'
  return projects.projectsById.get(item.projectId)?.name ?? 'Inbox'
}

// A divider's heading sits on the rule's midpoint and edits in place. Only
// one edits at a time; Enter or blur saves, Escape discards, and a cleared
// heading returns the divider to a plain rule.
const editingDividerId = ref(null)
const dividerDraft = ref('')
const dividerInput = ref(null)

watch(
  () => props.project,
  () => {
    editingDividerId.value = null
  },
)

async function startDividerEdit(item) {
  editingDividerId.value = item.id
  dividerDraft.value = item.content ?? ''
  await nextTick()
  dividerInput.value?.[0]?.focus?.()
  dividerInput.value?.[0]?.select?.()
}

async function submitDividerEdit(item) {
  // Same Enter-then-blur double fire as the title edit: the second call
  // must be a no-op.
  if (editingDividerId.value !== item.id) return
  const content = dividerDraft.value.trim()
  editingDividerId.value = null
  if (content !== (item.content ?? '')) await items.setDividerText(item.id, content)
}

// No plus on either side of a divider: two rules in a row say nothing.
function offersDividerAfter(index) {
  if (!canAddDividers.value) return false
  const next = visibleItems.value[index + 1]
  return !isDivider(visibleItems.value[index]) && !(next && isDivider(next))
}

function labelOf(item) {
  return isDivider(item) ? item.content || 'divider' : item.content
}

function labelStyleOf(name) {
  return labelChipStyle(labels.byName.get(name)?.color)
}

// Today carries overdue tasks forward, so its rows no longer share one date.
// A row due today needs no chip — the heading already says so — but anything
// late does, and says it plainly.
function isOverdue(item) {
  return Boolean(item.dueDate) && item.dueDate < today.value
}

// Nor does a row in Upcoming, which sits under its day's heading.
function showsDue(item) {
  if (isUpcoming.value) return false
  return Boolean(item.dueDate) && (!isToday.value || isOverdue(item))
}

function formatTime(dueTime) {
  const [hourText, minute] = dueTime.split(':')
  const hour = Number(hourText)
  return `${hour % 12 || 12}:${minute} ${hour < 12 ? 'AM' : 'PM'}`
}

function formatDueLine(item) {
  const parts = []
  if (showsDue(item)) parts.push(formatDue(item.dueDate))
  if (item.dueTime) parts.push(formatTime(item.dueTime))
  return parts.join(' · ')
}

const capacityTasksByDay = computed(() => {
  const byDay = new Map()
  for (const item of capacityTasks.value) {
    if (!byDay.has(item.dueDate)) byDay.set(item.dueDate, [])
    byDay.get(item.dueDate).push(item)
  }
  return byDay
})

// Upcoming is grouped by day in either layout: day sections down the list,
// or a column per day on the board.
const taskGroups = computed(() => {
  if (isUpcoming.value) {
    return upcomingGroups(
      visibleItems.value.filter((item) => !isDivider(item)),
      today.value,
    )
  }
  if (taskLayout.value === 'list') return [{ id: 'list', items: visibleItems.value }]
  const tasks = visibleItems.value.filter((item) => !isDivider(item))
  if (grouping.value === 'priority') {
    const byPriority = new Map(PRIORITIES.map((priority) => [priority.value, []]))
    for (const item of tasks) {
      byPriority.get(priorityOf(item))?.push(item)
    }
    return PRIORITIES.map((priority) => ({
      id: priority.value,
      name: priority.label,
      items: byPriority.get(priority.value) ?? [],
    }))
  }
  const byLabel = new Map()
  const unlabelled = []
  for (const item of tasks) {
    if (!item.labels?.length) {
      unlabelled.push(item)
      continue
    }
    for (const label of item.labels) {
      let bucket = byLabel.get(label)
      if (!bucket) {
        bucket = []
        byLabel.set(label, bucket)
      }
      bucket.push(item)
    }
  }
  const labelNames = [...byLabel.keys()].sort((a, b) => a.localeCompare(b))
  return [
    ...labelNames.map((label) => ({
      id: `label:${label}`,
      name: label,
      style: labelStyleOf(label),
      items: byLabel.get(label),
    })),
    { id: 'unlabelled', name: 'No label', items: unlabelled },
  ]
})

// Multi-select: Shift-click (or Shift+Enter/Space on the row from the
// keyboard) selects a task (and starts selecting); while
// any are selected a plain click adds or removes one instead of opening it.
function onTaskClick(item, event) {
  if (event.shiftKey || items.selectedIds.length) {
    items.toggleSelected(item.id)
    return
  }
  emit('open', item.id)
}
</script>

<template>
  <!-- The store clears items.items before a switch goes out, so this only
   ever shows while genuinely waiting on the newly-selected project —
   never the previous project's rows. -->
  <div
    v-if="items.isLoading && !items.items.length"
    class="tasks-loading loading-state"
    role="status"
  >
    <div class="spinner" aria-hidden="true"></div>
    <span class="visually-hidden">Loading tasks…</span>
  </div>
  <p
    v-else-if="isFilter && taskLayout === 'list' && !topLevelItems.length"
    class="tasks-empty empty-state"
  >
    No tasks match this filter.
  </p>
  <p
    v-else-if="isToday && taskLayout === 'list' && !topLevelItems.length && !commitments.has(today)"
    class="tasks-empty empty-state"
  >
    No tasks due today.
  </p>
  <div v-else :class="{ 'task-board': taskLayout === 'board' }">
    <!-- In Upcoming each group is a day, and a task dropped anywhere on it
       becomes due that day. -->
    <section
      v-for="group in taskGroups"
      :key="group.id"
      :class="{
        'task-column': taskLayout === 'board',
        'task-day': isUpcoming,
        'drop-day': isUpcoming && dropDay === group.date,
      }"
      :aria-label="group.name"
      @dragover="onDayDragOver(group, $event)"
      @dragleave="onDayDragLeave(group, $event)"
      @drop="onDayDrop(group, $event)"
    >
      <h2 v-if="taskLayout === 'board' || isUpcoming" class="task-column-title">
        <span
          v-if="group.style"
          class="task-column-dot"
          :style="{ backgroundColor: group.style.color }"
          aria-hidden="true"
        ></span>
        {{ group.name }}
        <span>{{
          group.items.length + (isUpcoming ? (commitments.get(group.date)?.length ?? 0) : 0)
        }}</span>
      </h2>
      <DailyCapacity
        v-if="isUpcoming && group.items.length"
        :date="group.date"
        :today="today"
        :more="Boolean(items.nextCursor)"
        :tasks="capacityTasksByDay.get(group.date) ?? group.items"
      />
      <template v-if="isUpcoming && commitments.has(group.date)">
        <CommitmentRow
          v-for="item in commitments.get(group.date)"
          :key="item.id"
          :item="item"
          @linked="$emit('linked', $event)"
          @refresh="$emit('refresh')"
        />
      </template>
      <p
        v-else-if="(taskLayout === 'board' || isUpcoming) && !group.items.length"
        class="tasks-empty"
      >
        No tasks
      </p>
      <ul class="task-rows">
        <template v-for="(item, index) in group.items" :key="item.id">
          <li
            class="task-row"
            :class="{
              'task-divider': isDivider(item),
              blocked: isBlocked(item),
              dragging: dragTaskId === item.id || (draggingMany && selectedIdSet.has(item.id)),
              selected: selectedIdSet.has(item.id),
              'drop-before': dropRowId === item.id && dropPlace === 'before',
              'drop-after': dropRowId === item.id && dropPlace === 'after',
            }"
            @dragover="onTaskDragOver(item, $event)"
            @dragleave="onTaskDragLeave(item)"
            @drop.prevent="onTaskDrop(item)"
          >
            <!-- The grip is the drag source, not the row: text in the title can
         still be selected, and the affordance says what dragging does. -->
            <button
              v-if="taskLayout === 'list' || isUpcoming"
              class="task-grip"
              type="button"
              draggable="true"
              :data-item-id="item.id"
              :title="
                isUpcoming
                  ? 'Drag to another day to reschedule (Alt+Up or Alt+Down moves it a day)'
                  : 'Drag to re-arrange or move (Alt+Up or Alt+Down moves it one place)'
              "
              :aria-label="`Drag ${labelOf(item)}`"
              :aria-description="
                isUpcoming
                  ? 'Alt+Up or Alt+Down moves it a day earlier or later'
                  : 'Alt+Up or Alt+Down moves it one place'
              "
              aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
              @keydown.alt.up.prevent="onGripKeydown(item, -1)"
              @keydown.alt.down.prevent="onGripKeydown(item, 1)"
              @dragstart="onTaskDragStart(item, $event)"
              @dragend="clearTaskDrag"
              @click.prevent
            >
              <span class="material-symbols-outlined" aria-hidden="true">drag_indicator</span>
            </button>
            <template v-if="isDivider(item)">
              <!-- A rule with an optional heading on its midpoint and its
           delete at the right end, shown when the pointer rests on it.
           Nothing to confirm on delete: a divider holds only its text. -->
              <span class="divider-line" aria-hidden="true"></span>
              <input
                v-if="editingDividerId === item.id"
                ref="dividerInput"
                v-model="dividerDraft"
                class="divider-text-input"
                aria-label="Divider text"
                maxlength="120"
                @keydown.enter.prevent="submitDividerEdit(item)"
                @keydown.escape.stop="editingDividerId = null"
                @blur="submitDividerEdit(item)"
              />
              <button
                v-else
                type="button"
                class="divider-text"
                :class="{ 'divider-text-empty': !item.content }"
                :title="item.content ? 'Edit divider text' : 'Add divider text'"
                @click="startDividerEdit(item)"
              >
                {{ item.content || 'Add text' }}
              </button>
              <span class="divider-line" aria-hidden="true"></span>
              <button
                class="divider-delete"
                type="button"
                title="Delete divider"
                aria-label="Delete divider"
                @click="$emit('remove', item)"
              >
                <span class="material-symbols-outlined" aria-hidden="true">delete</span>
              </button>
            </template>
            <template v-else>
              <!-- The circle takes the priority's colour, the way Todoist's list
           does, so an urgent task stands out without another chip. -->
              <button
                class="task-check"
                :class="`priority-${priorityOf(item)}`"
                type="button"
                :disabled="items.completingIds.includes(item.id)"
                :aria-label="`Complete ${item.content}`"
                @click="items.setCompleted(item.id, true)"
              ></button>
              <button
                class="task-open"
                type="button"
                :aria-pressed="items.selectedIds.length ? selectedIdSet.has(item.id) : undefined"
                @mousedown="$event.shiftKey && $event.preventDefault()"
                @click="onTaskClick(item, $event)"
                @keydown.shift.enter.prevent="onTaskClick(item, $event)"
                @keydown.shift.space.prevent="onTaskClick(item, $event)"
              >
                <span class="task-content">{{ item.content }}</span>
                <span v-if="item.description" class="task-description">{{ item.description }}</span>
                <span
                  v-if="showsDue(item) || item.dueTime"
                  class="task-due"
                  :class="{ overdue: isOverdue(item) }"
                >
                  {{ formatDueLine(item) }}
                </span>
                <span v-if="item.labels?.length" class="task-labels" aria-label="Labels">
                  <span
                    v-for="label in item.labels"
                    :key="label"
                    class="task-label"
                    :style="labelStyleOf(label)"
                  >
                    @{{ label }}
                  </span>
                </span>
                <span
                  v-if="item.recurrence"
                  class="task-home"
                  :aria-label="`Repeats ${item.recurrence}`"
                >
                  ↻ {{ item.recurrence }}
                </span>
                <span v-if="isToday || isUpcoming || isFilter" class="task-home">{{
                  homeOf(item)
                }}</span>
              </button>
              <!-- Its own button, beside the title rather than inside it: it
           opens the task this one is waiting on, not this one. -->
              <button
                v-if="isBlocked(item)"
                class="task-blocked"
                type="button"
                :title="`${blockedLine(item)}. Open that task.`"
                @click="$emit('open', item.blockedBy[0].id)"
              >
                <span class="material-symbols-outlined" aria-hidden="true">lock</span>
                <span class="task-blocked-text">{{ blockedLine(item) }}</span>
              </button>
              <button
                class="task-delete"
                type="button"
                title="Delete task"
                :aria-label="`Delete ${item.content}`"
                @click="$emit('remove', item)"
              >
                <span class="material-symbols-outlined" aria-hidden="true">delete</span>
              </button>
            </template>
          </li>
          <!-- A zero-height row straddling the line under the one above: the
       plus appears while the pointer is on the line, and adds a divider
       there. -->
          <li v-if="offersDividerAfter(index)" class="task-insert">
            <button
              class="task-insert-btn"
              type="button"
              title="Add divider"
              :aria-label="`Add divider after ${labelOf(item)}`"
              :disabled="addingDivider"
              @click="$emit('add-divider', item)"
            >
              <span class="material-symbols-outlined" aria-hidden="true">add</span>
            </button>
          </li>
        </template>
      </ul>
    </section>
  </div>
</template>

<style scoped src="./taskGroups.css"></style>
