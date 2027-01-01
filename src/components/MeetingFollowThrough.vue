<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import {
  openFollowUpDraft,
  requestFollowThrough,
  resolveRecipients,
} from '../features/documents/meetingFollowThrough'
import { useDocumentsStore } from '../stores/documents'
import { useInboxStore } from '../stores/inbox'
import { useTaskItemsStore } from '../stores/taskItems'

// The Follow through panel beside an open document: Cookie AI reads the
// notes once when the panel opens and lists suggested tasks, decisions and
// follow-up emails. Each is only a suggestion until it is accepted here.
const props = defineProps({
  // Resolves to the editor's current draft as {id, title, blocks}.
  readDocument: { type: Function, required: true },
  // Writes the decisions into the notes and saves; rejects with words to show.
  addDecisions: { type: Function, required: true },
  activeTabId: { type: String, default: '' },
})
const emit = defineEmits(['close'])

const documents = useDocumentsStore()
const mail = useInboxStore()
const tasks = useTaskItemsStore()

const closeButton = ref(null)
const state = ref('reading')
const error = ref('')
const documentId = ref(null)
const tabId = ref(null)
const taskRows = ref([])
const decisions = ref([])
const emails = ref([])
const addedTasks = ref(0)
const addingTasks = ref(false)
const taskError = ref('')
const decisionsState = ref('idle')
const decisionsError = ref('')
let controller = null
let serial = 0

const chosen = computed(() => taskRows.value.filter((row) => row.selected && row.title.trim()))
const nothingFound = computed(
  () =>
    state.value === 'ready' &&
    !taskRows.value.length &&
    !decisions.value.length &&
    !emails.value.length &&
    !addedTasks.value &&
    decisionsState.value !== 'added',
)

function recipients(email) {
  return resolveRecipients(email.to, mail.contacts)
}

async function read() {
  const run = ++serial
  controller?.abort()
  controller = new AbortController()
  state.value = 'reading'
  error.value = ''
  taskError.value = ''
  decisionsError.value = ''
  decisionsState.value = 'idle'
  addedTasks.value = 0
  try {
    const document = await props.readDocument()
    if (run !== serial) return
    documentId.value = document.id
    tabId.value = document ? props.activeTabId : null
    const result = await requestFollowThrough(documents, {
      document,
      signal: controller.signal,
    })
    if (run !== serial) return
    taskRows.value = result.tasks.map((task, index) => ({
      key: index,
      title: task.title,
      owner: task.owner || '',
      mine: task.mine !== false,
      dueDate: task.dueDate || '',
      // Someone else's action is listed, but it is theirs to do: it only
      // becomes a task here when it is ticked.
      selected: task.mine !== false,
    }))
    decisions.value = result.decisions
    emails.value = result.emails.map((email, index) => ({ ...email, key: index, opened: false }))
    state.value = 'ready'
  } catch (failure) {
    if (run !== serial) return
    error.value =
      failure.name === 'TimeoutError'
        ? 'Reading these notes took too long. Try again.'
        : failure.status === 429
          ? 'Too many requests just now. Wait a minute and try again.'
          : failure.userMessage || failure.message || 'Could not read these notes.'
    state.value = 'failed'
  }
}

// Every ticked task is added once the button is pressed, even if the panel
// is closed meanwhile: stopping part-way would leave some made and some not,
// with nothing to say which.
async function addTasks() {
  if (addingTasks.value || !chosen.value.length) return
  addingTasks.value = true
  taskError.value = ''
  const rows = [...chosen.value]
  const source = documentId.value
  let failed = 0
  try {
    for (const row of rows) {
      const draft = { content: row.title.trim(), sourceDocumentId: source }
      if (row.dueDate) draft.dueDate = row.dueDate
      const item = await tasks.createItem(draft)
      if (item) {
        addedTasks.value += 1
        taskRows.value = taskRows.value.filter((other) => other !== row)
      } else failed += 1
    }
    if (failed) {
      taskError.value =
        failed === 1 ? 'One task could not be added.' : `${failed} tasks could not be added.`
    }
  } finally {
    addingTasks.value = false
  }
}

async function writeDecisions() {
  if (decisionsState.value === 'adding' || !decisions.value.length) return
  decisionsState.value = 'adding'
  decisionsError.value = ''
  const run = serial
  try {
    await props.addDecisions([...decisions.value], {
      documentId: documentId.value,
      tabId: tabId.value,
    })
    if (run !== serial) return
    decisions.value = []
    decisionsState.value = 'added'
  } catch (failure) {
    if (run !== serial) return
    decisionsError.value = failure.message || 'Could not add the decisions to your notes.'
    decisionsState.value = 'idle'
  }
}

async function openDraft(email) {
  await openFollowUpDraft(mail, {
    to: recipients(email).to,
    subject: email.subject,
    body: email.body,
  })
  email.opened = true
}

function onEscape(event) {
  if (event.key !== 'Escape' || event.defaultPrevented) return
  // Escape inside the composer, or a field of it, belongs to the composer.
  if (mail.isComposerActive) return
  event.preventDefault()
  emit('close')
}

onMounted(() => {
  window.addEventListener('keydown', onEscape)
  closeButton.value?.focus()
  // The names in a suggested email are matched against the mailbox's contacts.
  mail.loadContacts()
  void read()
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onEscape)
  serial += 1
  controller?.abort()
})
</script>

<template>
  <aside
    id="follow-through-panel"
    class="follow-through-panel"
    aria-label="Follow through"
    data-testid="follow-through"
  >
    <header class="follow-through-header">
      <h2>Follow through</h2>
      <button
        ref="closeButton"
        type="button"
        aria-label="Close follow through"
        @click="emit('close')"
      >
        <span class="material-symbols-outlined" aria-hidden="true">close</span>
      </button>
    </header>

    <div class="follow-through-body">
      <p v-if="state === 'reading'" class="follow-through-status" role="status">
        Reading your notes…
      </p>

      <div v-else-if="state === 'failed'" class="follow-through-failed">
        <p role="alert">{{ error }}</p>
        <button type="button" class="btn btn-secondary" @click="read">Try again</button>
      </div>

      <template v-else>
        <p v-if="nothingFound" class="follow-through-status" role="status">
          Nothing to follow up in these notes.
        </p>

        <section v-if="taskRows.length || addedTasks" aria-labelledby="follow-through-tasks">
          <h3 id="follow-through-tasks">Suggested tasks</h3>
          <ul class="follow-through-tasks">
            <li v-for="row in taskRows" :key="row.key">
              <input
                v-model="row.selected"
                type="checkbox"
                :aria-label="`Add “${row.title}”`"
                :disabled="addingTasks"
              />
              <div class="follow-through-task">
                <input
                  v-model="row.title"
                  type="text"
                  maxlength="500"
                  aria-label="Task title"
                  :disabled="addingTasks"
                />
                <div class="follow-through-task-meta">
                  <input
                    v-model="row.dueDate"
                    type="date"
                    :aria-label="`Due date for “${row.title}”`"
                    :disabled="addingTasks"
                  />
                  <span v-if="row.owner && !row.mine" class="follow-through-owner">
                    For {{ row.owner }}
                  </span>
                </div>
              </div>
            </li>
          </ul>
          <p v-if="addedTasks" class="follow-through-done" role="status">
            {{ addedTasks === 1 ? 'Added 1 task' : `Added ${addedTasks} tasks` }} to your Inbox.
          </p>
          <p v-if="taskError" class="follow-through-error" role="alert">{{ taskError }}</p>
          <button
            v-if="taskRows.length"
            type="button"
            class="btn btn-primary"
            :disabled="addingTasks || !chosen.length"
            @click="addTasks"
          >
            {{
              addingTasks
                ? 'Adding…'
                : !chosen.length
                  ? 'Add tasks'
                  : chosen.length === 1
                    ? 'Add 1 task'
                    : `Add ${chosen.length} tasks`
            }}
          </button>
        </section>

        <section
          v-if="decisions.length || decisionsState === 'added'"
          aria-labelledby="follow-through-decisions"
        >
          <h3 id="follow-through-decisions">Decisions</h3>
          <ul v-if="decisions.length" class="follow-through-decisions">
            <li v-for="decision in decisions" :key="decision">{{ decision }}</li>
          </ul>
          <p v-if="decisionsState === 'added'" class="follow-through-done" role="status">
            Added to your notes.
          </p>
          <p v-if="decisionsError" class="follow-through-error" role="alert">
            {{ decisionsError }}
          </p>
          <button
            v-if="decisions.length"
            type="button"
            class="btn btn-secondary"
            :disabled="decisionsState === 'adding'"
            @click="writeDecisions"
          >
            {{ decisionsState === 'adding' ? 'Adding…' : 'Add to notes' }}
          </button>
        </section>

        <section v-if="emails.length" aria-labelledby="follow-through-emails">
          <h3 id="follow-through-emails">Follow-up emails</h3>
          <ul class="follow-through-emails">
            <li v-for="email in emails" :key="email.key">
              <p class="follow-through-to">
                <template v-if="email.to.length">To {{ email.to.join(', ') }}</template>
                <template v-else>No recipient named</template>
              </p>
              <p v-if="recipients(email).unmatched.length" class="follow-through-hint">
                No address found for {{ recipients(email).unmatched.join(', ') }}. Add it in the
                draft.
              </p>
              <p class="follow-through-subject">{{ email.subject }}</p>
              <p class="follow-through-email-body">{{ email.body }}</p>
              <button type="button" class="btn btn-secondary" @click="openDraft(email)">
                {{ email.opened ? 'Open draft again' : 'Open draft' }}
              </button>
            </li>
          </ul>
          <p class="follow-through-hint">Drafts are never sent for you.</p>
        </section>

        <button
          type="button"
          class="follow-through-again"
          :disabled="addingTasks || decisionsState === 'adding'"
          @click="read"
        >
          Read the notes again
        </button>
      </template>
    </div>
  </aside>
</template>

<style scoped>
.follow-through-panel {
  display: flex;
  flex-direction: column;
  position: fixed;
  top: var(--top-bar-height);
  right: 0;
  bottom: 0;
  width: min(380px, 100vw);
  box-sizing: border-box;
  z-index: var(--z-drawer);
  background: var(--bg-card);
  color: var(--text-primary);
  border-left: 1px solid var(--border-color);
  box-shadow: -8px 0 24px rgb(0 0 0 / 8%);
  overflow: hidden;
}
.follow-through-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--border-color);
}
.follow-through-header h2 {
  margin: 0;
  font-size: var(--section-title-size);
}
.follow-through-header button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 6px;
  padding: 4px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}
.follow-through-header button:hover {
  background: var(--bg-hover);
}
.follow-through-body {
  flex: 1;
  overflow-y: auto;
  padding: 16px 20px 24px;
  font-size: 13px;
  line-height: 1.5;
}
.follow-through-body section {
  margin-bottom: 24px;
}
.follow-through-body h3 {
  margin: 0 0 8px;
  font-size: 13px;
  font-weight: 600;
}
.follow-through-body ul {
  margin: 0 0 12px;
  padding: 0;
  list-style: none;
}
.follow-through-status,
.follow-through-hint {
  margin: 0 0 8px;
  color: var(--text-secondary);
}
.follow-through-hint {
  font-size: 12px;
}
.follow-through-failed p,
.follow-through-error {
  margin: 0 0 12px;
  color: var(--danger);
}
.follow-through-done {
  margin: 0 0 12px;
  color: var(--text-secondary);
}
.follow-through-tasks li {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 10px;
}
.follow-through-tasks li > input[type='checkbox'] {
  margin-top: 8px;
}
.follow-through-task {
  flex: 1;
  min-width: 0;
}
.follow-through-task input[type='text'],
.follow-through-task input[type='date'] {
  box-sizing: border-box;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 5px 8px;
  background: var(--bg-card);
  color: var(--text-primary);
  font: inherit;
}
.follow-through-task input[type='text'] {
  width: 100%;
}
.follow-through-task-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 4px;
}
.follow-through-task input[type='date'] {
  font-size: 12px;
  color: var(--text-secondary);
}
.follow-through-owner {
  font-size: 12px;
  color: var(--text-secondary);
}
.follow-through-decisions li {
  position: relative;
  margin-bottom: 6px;
  padding-left: 14px;
}
.follow-through-decisions li::before {
  content: '•';
  position: absolute;
  left: 0;
  color: var(--text-secondary);
}
.follow-through-emails li {
  margin-bottom: 12px;
  padding: 12px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
}
.follow-through-emails p {
  margin: 0 0 6px;
}
.follow-through-to {
  font-size: 12px;
  color: var(--text-secondary);
}
.follow-through-subject {
  font-weight: 600;
}
.follow-through-email-body {
  max-height: 140px;
  overflow-y: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.follow-through-again:disabled {
  cursor: default;
  opacity: 0.6;
}
.follow-through-again {
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
}
</style>
