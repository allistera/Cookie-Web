<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import TaskComments from './TaskComments.vue'
import TaskDependencies from './TaskDependencies.vue'
import TaskHistory from './TaskHistory.vue'
import TaskDetailEditor from './TaskDetailEditor.vue'
import TaskDetailRail from './TaskDetailRail.vue'
import TaskDetailSubtasks from './TaskDetailSubtasks.vue'
import TaskProjectPicker from './TaskProjectPicker.vue'
import { lazyComponent } from '../router/chunkReload'
import { useAuth } from '../composables/useAuth'
import { useBucketCandidate } from '../composables/useBucketCandidate'
import { useTaskPanelFocus } from '../composables/useTaskPanelFocus'
import { taskBucketItem } from '../lib/bucketItems'
import { shortUserName, taskAsText, taskSiblings } from '../features/tasks/taskDetail'
import { priorityOf } from '../features/tasks/taskPriority'
import { useProjectsStore } from '../stores/projects'
import { useTaskCommentsStore } from '../stores/taskComments'
import { useTaskItemsStore } from '../stores/taskItems'

const DocumentMentions = lazyComponent(() => import('./DocumentMentions.vue'))

const props = defineProps({ taskId: { type: String, required: true } })
// The panel does not decide where it lives. Whatever shows it (the Tasks
// list, the calendar) owns which task is open, so stepping to another task
// and closing are asked of it rather than written to the URL from here.
const emit = defineEmits(['open', 'close'])

const router = useRouter()
const items = useTaskItemsStore()
const projects = useProjectsStore()
const comments = useTaskCommentsStore()

// Who the panel signs things as: the footer's "by …" and the comments'
// author. A session without a name (or a test without a provider) leaves
// it blank and the thread falls back to "You".
const auth = useAuth()
const userName = computed(() => shortUserName(auth?.user?.value?.name))

const item = computed(() => items.itemById(props.taskId))
const parent = computed(() => (item.value?.parentId ? items.itemById(item.value.parentId) : null))
watch(
  () => props.taskId,
  (id) => items.setOpenDetailId(id),
  { immediate: true },
)
watch(
  () => [props.taskId, items.isLoading],
  () => {
    if (!items.isLoading && (!item.value || item.value.summary)) void items.loadDetail(props.taskId)
  },
  { immediate: true },
)
const savingRecurrence = ref(false)
async function saveRecurrence(draft) {
  if (savingRecurrence.value) return
  savingRecurrence.value = true
  try {
    const updated = await items.setRecurrence(props.taskId, String(draft ?? '').trim() || null)
    if (updated && !item.value) closeIfStillOpen()
  } finally {
    savingRecurrence.value = false
  }
}

// A task with no project is in the Inbox — the same rule the sidebar encodes.
const projectName = computed(() => {
  if (!item.value?.projectId) return 'Inbox'
  return projects.projects.find((row) => row.id === item.value.projectId)?.name ?? 'Inbox'
})

// The open task is what 'b' pins to the bucket.
useBucketCandidate(() => taskBucketItem(item.value, projectName.value))

// The picker hands back a project id, or null for the Inbox, as the wire
// carries it.
const projectPicker = ref(null)

function onProjectChange(projectId) {
  items.moveItem(props.taskId, projectId)
}

// ---- header: siblings, link, size, menu ------------------------------------

// The up and down arrows step through the rows beside this task in the
// loaded list, the way the list itself reads.
const siblings = computed(() => taskSiblings(items.items, item.value))
const siblingIndex = computed(() => siblings.value.findIndex((row) => row.id === props.taskId))
const previousId = computed(() =>
  siblingIndex.value > 0 ? siblings.value[siblingIndex.value - 1].id : null,
)
const nextId = computed(() =>
  siblingIndex.value >= 0 && siblingIndex.value < siblings.value.length - 1
    ? siblings.value[siblingIndex.value + 1].id
    : null,
)

function open(id) {
  if (id) emit('open', id)
}

// The task's own address, as the list links it: /tasks?task=<id>.
const taskLink = computed(
  () =>
    new URL(router.resolve({ path: '/tasks', query: { task: props.taskId } }).href, location.href)
      .href,
)

async function copyToClipboard(text, done) {
  try {
    await navigator.clipboard.writeText(text)
    items.notify(done, 'info')
  } catch {
    items.notify('Could not copy to the clipboard.', 'error')
  }
}

function copyLink() {
  return copyToClipboard(taskLink.value, 'Link copied.')
}

function copyAsText() {
  return copyToClipboard(taskAsText(item.value, subtasks.value), 'Task copied as text.')
}

function openInNewWindow() {
  window.open(taskLink.value, '_blank', 'noopener')
}

// Expanded, the panel fills the viewport rather than sitting as a dialog.
const expanded = ref(false)

const {
  panel,
  closeButton,
  menuOpen,
  menuRoot,
  menuButton,
  menu,
  toggleMenu,
  runMenuAction,
  onPanelClick,
} = useTaskPanelFocus(close)

// A copy of the task beside it: the same fields the server accepts on
// create, filed under the same parent or project.
async function duplicate() {
  const row = item.value
  if (!row) return
  const created = await items.createItem({
    content: row.content,
    projectId: row.projectId ?? null,
    parentId: row.parentId ?? null,
    description: row.description ?? null,
    dueDate: row.dueDate ?? null,
    dueTime: row.dueTime ?? null,
    timeZone: row.timeZone ?? null,
    durationMinutes: row.durationMinutes ?? null,
    priority: priorityOf(row),
    labels: row.labels ?? [],
    recurrence: row.recurrence ?? undefined,
  })
  if (created) items.notify('Task duplicated.', 'info')
}

async function moveTo() {
  await nextTick()
  await projectPicker.value?.open()
}

// ---- sub-tasks --------------------------------------------------------------

// Sub-tasks resolve out of the same loaded list the panel's own task does —
// the list query returns them (completed included) alongside their parent.
const subtasks = computed(() => items.items.filter((row) => row.parentId === props.taskId))
const subtaskOrder = ref('manual')
const hideCompleted = ref(false)

// ---- comments and activity ---------------------------------------------------

// The thread stays mounted behind the Activity tab so a half-written
// comment survives a look at the history; activity mounts the first time
// it is opened and stays too, so switching back does not refetch.
const tab = ref('comments')
const activityOpened = ref(false)
watch(tab, (value) => {
  if (value === 'activity') activityOpened.value = true
})

// The thread is read a page at a time, so until the last page is in the
// badge is a lower bound and says so.
const commentCount = computed(() => {
  const thread = comments.thread(props.taskId)
  if (!thread.loaded) return null
  return thread.nextCursor ? `${thread.comments.length}+` : String(thread.comments.length)
})

watch(
  () => props.taskId,
  () => {
    savingRecurrence.value = false
    completing.value = false
    menuOpen.value = false
    tab.value = 'comments'
    activityOpened.value = false
  },
)

// Completing takes the task out of the visible list, so the panel would be
// left pointing at something that is no longer there.
const completing = ref(false)
async function complete() {
  if (completing.value) return
  completing.value = true
  const updated = await items.setCompleted(props.taskId, !item.value?.completedAt)
  if (updated) closeIfStillOpen()
  else completing.value = false
}

// Deleting takes any sub-tasks with it via ON DELETE CASCADE and there is no
// undo endpoint, so it asks first and names what it is about to remove.
async function remove() {
  if (!item.value) return
  if (!confirm(`Delete "${item.value.content}"?`)) return
  const deleted = await items.deleteItem(props.taskId)
  // A failed delete has already notified; stay put rather than close over a
  // task that is still there. The thread went with the task on the server.
  if (deleted) {
    comments.forgetThread(props.taskId)
    closeIfStillOpen()
  }
}

function close() {
  emit('close')
}

// The panel is keyed by task id, so by the time a slow request settles the
// person may have opened another task (or left the view). Closing then would
// shut that other panel, so only close while this one is still the one shown.
let unmounted = false
function closeIfStillOpen() {
  if (!unmounted) close()
}

// A task id naming nothing in the loaded list is a stale link, a deleted task,
// or one hidden because it is complete. Wait for the load to settle before
// judging, or a panel opened by a deep link closes itself while the list is
// still in flight.
watch(
  () => [items.detailErrors[props.taskId], items.detailLoading[props.taskId]],
  () => {
    if (
      completing.value ||
      savingRecurrence.value ||
      items.isLoading ||
      items.loadedProject === null ||
      item.value ||
      items.detailLoading[props.taskId] ||
      items.detailErrors[props.taskId] !== 'missing'
    )
      return
    items.notify('That task no longer exists.', 'error')
    close()
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  unmounted = true
  items.setOpenDetailId(null)
})
</script>

<template>
  <div class="task-panel-backdrop" :class="{ expanded }" @click="close()">
    <div
      ref="panel"
      class="task-panel"
      :class="{ expanded }"
      role="dialog"
      aria-modal="true"
      :aria-label="item?.content ?? 'Task'"
      @click.stop="onPanelClick($event)"
    >
      <header class="task-panel-header">
        <TaskProjectPicker
          ref="projectPicker"
          :model-value="item?.projectId ?? null"
          :owner-name="userName"
          @update:model-value="onProjectChange"
        />

        <div class="task-panel-actions">
          <button
            class="task-panel-prev"
            type="button"
            title="Previous task"
            aria-label="Previous task"
            :disabled="!previousId"
            @click="open(previousId)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">keyboard_arrow_up</span>
          </button>
          <button
            class="task-panel-next"
            type="button"
            title="Next task"
            aria-label="Next task"
            :disabled="!nextId"
            @click="open(nextId)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">keyboard_arrow_down</span>
          </button>
          <span class="task-panel-actions-divider" aria-hidden="true"></span>
          <button
            class="task-panel-copy-link"
            type="button"
            title="Copy link to task"
            aria-label="Copy link to task"
            @click="copyLink()"
          >
            <span class="material-symbols-outlined" aria-hidden="true">link</span>
          </button>
          <button
            class="task-panel-expand"
            type="button"
            :title="expanded ? 'Shrink' : 'Expand'"
            :aria-label="expanded ? 'Shrink task' : 'Expand task'"
            :aria-pressed="expanded ? 'true' : 'false'"
            @click="expanded = !expanded"
          >
            <span class="material-symbols-outlined" aria-hidden="true">{{
              expanded ? 'close_fullscreen' : 'open_in_full'
            }}</span>
          </button>
          <div ref="menuRoot" class="task-panel-menu-wrap">
            <button
              ref="menuButton"
              class="task-panel-more"
              :class="{ open: menuOpen }"
              type="button"
              title="More actions"
              aria-label="More actions"
              aria-haspopup="menu"
              :aria-expanded="menuOpen ? 'true' : 'false'"
              @click="toggleMenu()"
            >
              <span class="material-symbols-outlined" aria-hidden="true">more_horiz</span>
            </button>
            <div
              v-if="menuOpen"
              ref="menu"
              class="task-panel-menu"
              role="menu"
              aria-label="Task actions"
            >
              <button
                type="button"
                class="task-panel-menu-item task-panel-duplicate"
                role="menuitem"
                @click="runMenuAction(duplicate)"
              >
                <span class="material-symbols-outlined" aria-hidden="true">content_copy</span>
                Duplicate
              </button>
              <button
                type="button"
                class="task-panel-menu-item task-panel-move"
                role="menuitem"
                @click="runMenuAction(moveTo)"
              >
                <span class="material-symbols-outlined" aria-hidden="true">drive_file_move</span>
                Move to…
              </button>
              <button
                type="button"
                class="task-panel-menu-item"
                role="menuitem"
                @click="runMenuAction(copyLink)"
              >
                <span class="material-symbols-outlined" aria-hidden="true">link</span>
                Copy link to task
              </button>
              <button
                type="button"
                class="task-panel-menu-item task-panel-copy-text"
                role="menuitem"
                @click="runMenuAction(copyAsText)"
              >
                <span class="material-symbols-outlined" aria-hidden="true">description</span>
                Copy as text
              </button>
              <hr class="task-panel-menu-rule" role="separator" />
              <button
                type="button"
                class="task-panel-menu-item task-panel-view-activity"
                role="menuitem"
                @click="runMenuAction(() => (tab = 'activity'))"
              >
                <span class="material-symbols-outlined" aria-hidden="true">history</span>
                View activity
              </button>
              <button
                type="button"
                class="task-panel-menu-item"
                role="menuitem"
                @click="runMenuAction(openInNewWindow)"
              >
                <span class="material-symbols-outlined" aria-hidden="true">open_in_new</span>
                Open in new window
              </button>
              <hr class="task-panel-menu-rule" role="separator" />
              <button
                type="button"
                class="task-panel-menu-item task-panel-delete"
                role="menuitem"
                @click="runMenuAction(remove)"
              >
                <span class="material-symbols-outlined" aria-hidden="true">delete</span>
                Delete task
              </button>
            </div>
          </div>
          <button
            ref="closeButton"
            class="task-panel-close"
            type="button"
            title="Close"
            aria-label="Close task"
            @click="close()"
          >
            <span class="material-symbols-outlined" aria-hidden="true">close</span>
          </button>
        </div>
      </header>

      <div v-if="!item || item.summary" class="task-panel-main" role="status">
        <p>{{ items.detailLoading[taskId] ? 'Loading task…' : 'Could not load task details.' }}</p>
        <button v-if="!items.detailLoading[taskId]" @click="items.loadDetail(taskId)">Retry</button>
      </div>
      <div v-else class="task-panel-body">
        <div class="task-panel-main">
          <button
            v-if="item.parentId"
            class="task-panel-parent"
            type="button"
            :title="parent?.content ? `Back to ${parent.content}` : 'Back to parent task'"
            @click="open(item.parentId)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">arrow_back</span>
            <span class="task-panel-parent-name">{{ parent?.content || 'Parent task' }}</span>
          </button>
          <TaskDetailEditor :task-id="taskId" :item="item" @complete="complete" />

          <TaskDetailSubtasks
            :task-id="taskId"
            :subtasks="subtasks"
            v-model:order="subtaskOrder"
            v-model:hide-completed="hideCompleted"
            @open="open"
          />

          <TaskDependencies :task-id="taskId" @open="open" />

          <DocumentMentions type="task" :id="taskId" />

          <div class="task-panel-tabs" role="tablist" aria-label="Discussion">
            <button
              id="task-panel-tab-comments"
              type="button"
              class="task-panel-tab"
              role="tab"
              :aria-selected="tab === 'comments' ? 'true' : 'false'"
              aria-controls="task-panel-tabpanel"
              @click="tab = 'comments'"
            >
              Comments
              <span v-if="commentCount !== null" class="task-comments-count">{{
                commentCount
              }}</span>
            </button>
            <button
              id="task-panel-tab-activity"
              type="button"
              class="task-panel-tab"
              role="tab"
              :aria-selected="tab === 'activity' ? 'true' : 'false'"
              aria-controls="task-panel-tabpanel"
              @click="tab = 'activity'"
            >
              Activity
            </button>
          </div>
          <div
            id="task-panel-tabpanel"
            class="task-panel-tabpanel"
            role="tabpanel"
            :aria-labelledby="`task-panel-tab-${tab}`"
          >
            <TaskComments v-show="tab === 'comments'" :task-id="taskId" :author-name="userName" />
            <TaskHistory v-if="activityOpened" v-show="tab === 'activity'" :task-id="taskId" />
          </div>
        </div>

        <TaskDetailRail
          :task-id="taskId"
          :item="item"
          :user-name="userName"
          :saving-recurrence="savingRecurrence"
          @save-recurrence="saveRecurrence"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Keep a roomy, centred dialog regardless of content length, with space
   around it to dismiss and independent scrolling for the content and rail. */
.task-panel-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 7vh 24px;
  background: var(--backdrop);
}

.task-panel-backdrop.expanded {
  padding: 0;
}

.task-panel {
  width: 100%;
  max-width: 1120px;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--bg-dialog);
  border-radius: var(--radius-card);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.18);
  overflow: hidden;
}

.task-panel.expanded {
  max-width: none;
  height: 100%;
  border-radius: 0;
}

/* ---- header ---------------------------------------------------------- */

.task-panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border-color);
}

.task-panel-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

.task-panel-actions-divider {
  width: 1px;
  height: 20px;
  margin: 0 8px;
  background: var(--border-color);
}

.task-panel-actions button {
  display: flex;
  align-items: center;
  padding: 6px;
  border: none;
  border-radius: var(--radius-control);
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
}

.task-panel-actions button:hover:not(:disabled),
.task-panel-actions .task-panel-more.open {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.task-panel-actions button:disabled {
  opacity: 0.35;
  cursor: default;
}

.task-panel-actions .material-symbols-outlined {
  font-size: 20px;
}

.task-panel-menu-wrap {
  position: relative;
}

/* The menu drops out of its button, over the body. The panel is the
   stacking context, so z-index only has to clear the body's content. */
.task-panel-menu {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 1;
  min-width: 240px;
  padding: 6px;
  background: var(--bg-dialog);
  border: 1px solid var(--border-color);
  border-radius: 10px;
  box-shadow: var(--shadow-lg);
}

.task-panel-actions .task-panel-menu-item {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 8px 10px;
  border-radius: 6px;
  font: inherit;
  font-size: 14px;
  color: var(--text-primary);
  text-align: left;
  white-space: nowrap;
}

.task-panel-actions .task-panel-menu-item .material-symbols-outlined {
  font-size: 20px;
  color: var(--text-secondary);
}

.task-panel-actions .task-panel-menu-item.task-panel-delete,
.task-panel-actions .task-panel-menu-item.task-panel-delete .material-symbols-outlined {
  color: #d1453b;
}

.task-panel-menu-rule {
  margin: 6px 0;
  border: none;
  border-top: 1px solid var(--border-color);
}

/* ---- body ---------------------------------------------------------- */

.task-panel-body {
  display: flex;
  min-height: 0;
  flex: 1;
}

.task-panel-main {
  flex: 1;
  min-width: 0;
  padding: 28px 32px 32px;
  overflow-y: auto;
}

.task-panel-parent {
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  margin: 0 0 8px;
  padding: 2px 6px 2px 2px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.task-panel-parent:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.task-panel-parent .material-symbols-outlined {
  font-size: 18px;
}
.task-panel-parent-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ---- comments and activity -------------------------------------------- */

.task-panel-tabs {
  display: flex;
  gap: 24px;
  margin: 40px 0 0 34px;
  border-bottom: 1px solid var(--border-color);
}

.task-panel-tab {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 0 10px;
  margin-bottom: -1px;
  border: none;
  border-bottom: 2px solid transparent;
  background: none;
  font: inherit;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-secondary);
  cursor: pointer;
}

.task-panel-tab:hover {
  color: var(--text-primary);
}

.task-panel-tab[aria-selected='true'] {
  color: var(--text-primary);
  border-bottom-color: var(--accent);
}

.task-comments-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  border-radius: 10px;
  background: var(--bg-input);
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.task-panel-tabpanel {
  margin-left: 34px;
}

.task-panel-tabpanel :deep(.task-activity) {
  margin: 12px 0 0;
}

@media (max-width: 720px) {
  .task-panel-backdrop {
    padding: 16px;
  }

  .task-panel-body {
    flex-direction: column;
    overflow-y: auto;
  }

  .task-panel-main {
    flex: none;
    padding: 20px;
    overflow: visible;
  }
}
</style>
