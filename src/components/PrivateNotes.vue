<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { isOnline } from '../lib/connectivity'
import { MESSAGES_API_URL } from '../lib/apiWorkers'
import { authHeaders } from '../lib/authHeaders'
import { jsonRequest } from '../lib/jsonRequest'
import { formatCommentTime } from '../features/tasks/taskComments'
import { formatEmailDate, useInboxStore } from '../stores/inbox'
import { useToastStore } from '../stores/toasts'
import { privateNoteSession } from '../stores/privateNoteSession'

// The owner's own notes on the open email and its conversation. They are
// stored apart from mail and nothing here touches a reply, a forward or a
// draft, so recipients never see them. Mounted afresh per email.
const props = defineProps({
  messageId: { type: String, required: true },
  // The conversation's rows from GET /messages; empty for a lone email.
  messages: { type: Array, default: () => [] },
})

const CONVERSATION = 'conversation'
const MAX_LENGTH = 10_000
const ENDPOINT = `${MESSAGES_API_URL}/messages/notes`

const store = useInboxStore()
const toasts = useToastStore()
const generation = store.composeGeneration
const { drafts, saving } = privateNoteSession(store)
const notes = ref([])
const status = ref('loading')
const busy = ref(false)
const loading = new AbortController()

async function request(method, query = '', body = undefined, signal = undefined) {
  const headers = await authHeaders(body ? { 'Content-Type': 'application/json' } : {})
  if (generation !== store.composeGeneration) throw new Error('Account changed')
  return jsonRequest(`${ENDPOINT}${query}`, { method, headers, body, signal })
}

async function load() {
  status.value = 'loading'
  try {
    const query = `?messageId=${encodeURIComponent(props.messageId)}`
    const data = await request('GET', query, undefined, loading.signal)
    if (!Array.isArray(data?.notes)) throw new Error('Invalid response')
    notes.value = data.notes
    status.value = 'ready'
  } catch (error) {
    if (loading.signal.aborted) return
    // A messages Worker from before notes existed answers 404; there is
    // nothing to offer until it is updated.
    status.value = error.status === 404 ? 'unavailable' : 'failed'
  }
}

onMounted(async () => {
  // A save can outlive the reader that started it.
  await saving.get(props.messageId)
  if (loading.signal.aborted) return
  restoreDraft()
  await load()
})
onBeforeUnmount(() => loading.abort())
watch(isOnline, (online) => {
  if (online && status.value === 'failed') load()
})

// --- Writing and editing ---

const composing = ref(false)
const text = ref('')
const about = ref(CONVERSATION)
const editingId = ref(null)
const inputRef = ref(null)
const addRef = ref(null)

watch([composing, text, about, editingId], () => {
  if (composing.value && text.value.trim())
    drafts.set(props.messageId, {
      text: text.value,
      about: about.value,
      editingId: editingId.value,
    })
  else drafts.delete(props.messageId)
})

function restoreDraft() {
  const draft = drafts.get(props.messageId)
  if (!draft) return
  text.value = draft.text
  about.value = draft.about
  editingId.value = draft.editingId
  composing.value = true
}

const canSave = computed(() => isOnline.value && !busy.value && Boolean(text.value.trim()))
const rows = computed(() => Math.min(10, Math.max(3, text.value.split('\n').length)))

async function startWriting(note = null) {
  editingId.value = note?.id ?? null
  text.value = note?.body ?? ''
  about.value = CONVERSATION
  composing.value = true
  await nextTick()
  inputRef.value?.focus()
}

async function stopWriting() {
  composing.value = false
  editingId.value = null
  text.value = ''
  await nextTick()
  addRef.value?.focus()
}

// Escape is easy to press by reflex, so it never throws away what was typed;
// Cancel does that.
function onEscape() {
  const original = notes.value.find((note) => note.id === editingId.value)?.body ?? ''
  if (!busy.value && text.value.trim() === original) stopWriting()
}

async function save() {
  if (!canSave.value) return
  const sent = submit()
  saving.set(props.messageId, sent)
  await sent
  saving.delete(props.messageId)
}

// Reports its own failure, so waiting on it never throws.
async function submit() {
  busy.value = true
  const body = text.value.trim()
  const id = editingId.value
  const whole = about.value === CONVERSATION
  try {
    const { note } = id
      ? await request('PATCH', '', { id, body })
      : await request('POST', '', {
          messageId: whole ? props.messageId : about.value,
          scope: whole ? CONVERSATION : 'message',
          body,
        })
    notes.value = id
      ? notes.value.map((entry) => (entry.id === id ? note : entry))
      : [...notes.value, note]
    // The reader may have moved on while this saved, past the watcher above.
    drafts.delete(props.messageId)
    await stopWriting()
  } catch (error) {
    if (generation !== store.composeGeneration) return
    toasts.notify(error.userMessage || 'Could not save your note. Try again.', 'error')
  } finally {
    busy.value = false
  }
}

async function remove(note) {
  if (busy.value || !confirm('Delete this note?')) return
  busy.value = true
  try {
    await request('DELETE', `?id=${encodeURIComponent(note.id)}`)
    notes.value = notes.value.filter((entry) => entry.id !== note.id)
  } catch (error) {
    if (generation !== store.composeGeneration) return
    toasts.notify(error.userMessage || 'Could not delete your note. Try again.', 'error')
  } finally {
    busy.value = false
  }
}

// --- What a note is about ---

const senderOf = (message) =>
  message.is_sent ? 'You' : message.from_name || message.from_address || 'Unknown sender'
const otherEmails = computed(() =>
  props.messages
    .filter((message) => message.id !== props.messageId)
    .map((message) => ({
      id: message.id,
      label: `${senderOf(message)}, ${formatEmailDate(message.sent_at)}`,
    })),
)

function aboutLabel(note) {
  if (!note.messageId) return 'Whole conversation'
  if (note.messageId === props.messageId) return 'This email'
  const choice = otherEmails.value.find(({ id }) => id === note.messageId)
  return `About ${choice?.label ?? 'another email'}`
}
</script>

<template>
  <section
    v-if="status === 'ready' || status === 'failed'"
    class="private-notes"
    :class="{ 'private-notes-filled': notes.length || composing }"
    aria-label="Private notes"
  >
    <p v-if="status === 'failed'" class="private-notes-hint" role="status">
      Could not load your private notes.
      <button type="button" class="btn btn-text" @click="load">Try again</button>
    </p>
    <template v-else>
      <div v-if="notes.length || composing" class="private-notes-heading">
        <span class="material-symbols-outlined" aria-hidden="true">edit_note</span>
        <strong>Private notes</strong>
        <span class="private-notes-hint">Only you can see these</span>
      </div>

      <ul v-if="notes.length">
        <li v-for="note in notes" v-show="note.id !== editingId" :key="note.id">
          <p class="private-notes-body">{{ note.body }}</p>
          <div class="private-notes-meta">
            <span>{{ aboutLabel(note) }}</span>
            <time :datetime="note.updatedAt">
              {{ formatCommentTime(note.updatedAt)
              }}{{ note.updatedAt === note.createdAt ? '' : ' (edited)' }}
            </time>
            <button type="button" :disabled="busy || composing" @click="startWriting(note)">
              Edit
            </button>
            <button type="button" :disabled="busy" @click="remove(note)">Delete</button>
          </div>
        </li>
      </ul>

      <form v-if="composing" @submit.prevent="save" @keydown.esc.stop.prevent="onEscape">
        <textarea
          ref="inputRef"
          v-model="text"
          :rows="rows"
          :maxlength="MAX_LENGTH"
          :readonly="busy"
          aria-label="Private note"
          placeholder="Write a note to yourself…"
          @keydown.enter.meta.prevent="save"
          @keydown.enter.ctrl.prevent="save"
        ></textarea>
        <div class="private-notes-actions">
          <label v-if="!editingId">
            About
            <select v-model="about" :disabled="busy">
              <option :value="CONVERSATION">Whole conversation</option>
              <option :value="messageId">This email</option>
              <option v-for="choice in otherEmails" :key="choice.id" :value="choice.id">
                {{ choice.label }}
              </option>
            </select>
          </label>
          <div class="private-notes-buttons">
            <button type="submit" class="btn btn-primary" :disabled="!canSave" :aria-busy="busy">
              {{ busy ? 'Saving…' : 'Save note' }}
            </button>
            <button type="button" class="btn btn-text" :disabled="busy" @click="stopWriting">
              Cancel
            </button>
          </div>
          <span v-if="!isOnline" class="private-notes-hint">Saving needs a connection</span>
        </div>
      </form>
      <button
        v-else
        ref="addRef"
        type="button"
        class="btn btn-text private-notes-add"
        @click="startWriting()"
      >
        <span class="material-symbols-outlined" aria-hidden="true">edit_note</span>
        Add private note
      </button>
    </template>
  </section>
</template>

<style scoped>
.private-notes {
  margin-bottom: 16px;
  font-size: 13px;
}

.private-notes-filled {
  padding: 12px 16px;
  border: 1px dashed var(--border-color);
  border-radius: var(--radius-control);
  background: var(--bg-input);
}

.private-notes-heading,
.private-notes-actions,
.private-notes-buttons,
.private-notes-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.private-notes-hint,
.private-notes-meta {
  color: var(--text-secondary);
}

.private-notes-meta {
  gap: 4px 12px;
  font-size: 12px;
}

.private-notes-meta button {
  padding: 4px 0;
  border: 0;
  background: none;
  color: var(--text-secondary);
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
}

.private-notes-meta button:disabled {
  opacity: 0.5;
  cursor: default;
}

.private-notes ul {
  margin: 8px 0;
  padding: 0;
  list-style: none;
}

.private-notes li {
  padding: 8px 0;
}

.private-notes li + li {
  border-top: 1px solid var(--border-color);
}

.private-notes-body {
  margin: 0 0 4px;
  font-size: 14px;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.private-notes textarea {
  box-sizing: border-box;
  width: 100%;
  margin: 8px 0;
  padding: 8px 10px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  background: var(--bg-card);
  color: var(--text-primary);
  font: inherit;
  font-size: 14px;
  resize: vertical;
}

.private-notes label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  margin-right: auto;
}

.private-notes select {
  min-width: 0;
  max-width: 220px;
  padding: 6px 8px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  background: var(--bg-card);
  color: var(--text-primary);
  font: inherit;
}

.private-notes-add {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding-left: 0;
}
</style>
