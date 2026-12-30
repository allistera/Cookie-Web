<script setup>
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import { useDocumentsStore } from '../stores/documents'
import { documentContentKey, requestDocumentChat } from '../features/documents/documentAi'

const props = defineProps({
  open: { type: Boolean, default: false },
  documentId: { type: String, default: '' },
  documentTitle: { type: String, default: '' },
  activeTabId: { type: String, default: '' },
  readDocument: { type: Function, required: true },
  blocksPayloadForTab: { type: Function, required: true },
})

const emit = defineEmits(['close'])

const store = useDocumentsStore()
const router = useRouter()

const aiDraft = ref('')
const aiMessages = ref([])
const aiBusy = ref(false)
const includeFiles = ref(true)
const sourceStatus = {
  included: 'Included',
  too_large: 'Skipped · size limit',
  unsupported: 'Skipped · unsupported format',
  unavailable: 'Skipped · unavailable',
}
const aiError = ref('')
const aiConversation = ref(null)
const aiCloseButton = ref(null)
let aiController = null
let aiRequestSerial = 0
let aiConversationId = null

function reset() {
  aiRequestSerial++
  aiController?.abort()
  aiController = null
  aiBusy.value = false
  aiMessages.value = []
  aiConversationId = null
  aiError.value = ''
  aiDraft.value = ''
  includeFiles.value = true
}

onBeforeUnmount(reset)

watch(
  () => props.documentId,
  () => {
    reset()
  },
)

watch(
  () => props.open,
  async (isOpen) => {
    if (!isOpen) return
    await nextTick()
    aiCloseButton.value?.focus()
  },
)

async function scrollAiChat() {
  await nextTick()
  aiConversation.value?.scrollTo({ top: aiConversation.value.scrollHeight })
}

async function sendAiMessage() {
  const instruction = aiDraft.value.trim()
  if (!instruction || aiBusy.value) return
  aiBusy.value = true
  aiError.value = ''
  const serial = ++aiRequestSerial
  aiController = new AbortController()
  try {
    const document = await props.readDocument()
    if (serial !== aiRequestSerial) return
    const history = aiMessages.value.slice(-12).map(({ role, content, proposal, applied }) => ({
      role,
      content: proposal
        ? `${content}\n${applied ? 'Applied' : 'Proposed, not yet applied'} document: ${proposal.title}\n${proposal.preview}`.slice(
            0,
            16000,
          )
        : content,
    }))
    const userMessage = { role: 'user', content: instruction }
    aiMessages.value.push(userMessage)
    void scrollAiChat()
    aiConversationId ??= crypto.randomUUID()
    const result = await requestDocumentChat(store, {
      conversationId: aiConversationId,
      includeFiles: document ? includeFiles.value : undefined,
      instruction,
      document,
      history,
      signal: aiController.signal,
    })
    if (serial !== aiRequestSerial) return
    aiMessages.value.push({
      role: 'assistant',
      content: result.reply,
      model: result.model,
      sources: result.sources,
      moreFilesSkipped: result.moreFilesSkipped,
      proposal: result.proposal,
      base: documentContentKey(document),
      documentId: document?.id ?? null,
      tabId: document ? props.activeTabId : null,
      applied: false,
    })
    aiDraft.value = ''
    void scrollAiChat()
  } catch (error) {
    if (serial !== aiRequestSerial) return
    if (aiMessages.value.at(-1)?.role === 'user') aiMessages.value.pop()
    aiError.value =
      error.name === 'TimeoutError'
        ? 'AI took too long to respond. Your message is still here; try again.'
        : error.message || 'AI request failed. Please try again.'
  } finally {
    if (serial === aiRequestSerial) {
      aiBusy.value = false
      aiController = null
    }
  }
}

function onAiEnter(event) {
  if (event.isComposing || event.shiftKey) return
  event.preventDefault()
  void sendAiMessage()
}

async function applyAiProposal(message) {
  if (aiBusy.value || message.applied) return
  aiBusy.value = true
  aiError.value = ''
  const serial = aiRequestSerial
  try {
    const current = await props.readDocument()
    if (serial !== aiRequestSerial) return
    if (
      (current?.id ?? null) !== message.documentId ||
      (current && message.tabId && props.activeTabId !== message.tabId) ||
      documentContentKey(current) !== message.base
    ) {
      throw new Error(
        'The document changed since this suggestion. Ask AI again using the latest draft.',
      )
    }
    let id = current?.id
    if (id) {
      if (!(await store.flushPendingSave()))
        throw new Error('Save your current changes before applying this suggestion.')
      const latest = await props.readDocument()
      if (serial !== aiRequestSerial) return
      if (documentContentKey(latest) !== message.base)
        throw new Error('The document changed. Ask AI again using the latest draft.')
    } else {
      const created = await store.createDocument({ title: message.proposal.title })
      if (!created) throw new Error('Could not create the document.')
      id = created.id
    }
    store.scheduleContentSave(id, {
      title: message.proposal.title,
      ...props.blocksPayloadForTab(id, message.proposal.blocks),
      source: 'ai',
    })
    if (current && serial === aiRequestSerial) store.editorRevision++
    message.applied = true
    const saved = await store.flushPendingSave()
    if (!current && serial === aiRequestSerial) await router.push(`/documents/${id}`)
    if (!saved)
      throw new Error(
        'The changes are in your draft, but saving failed. Use Retry save in the document header.',
      )
  } catch (error) {
    if (serial === aiRequestSerial)
      aiError.value = error.message || 'Could not apply these changes.'
  } finally {
    if (serial === aiRequestSerial) aiBusy.value = false
  }
}

defineExpose({ reset })
</script>

<template>
  <Transition name="document-ai-slide">
    <aside v-if="open" id="document-ai-panel" class="document-ai-panel" aria-label="Document AI">
      <header class="document-ai-panel-header">
        <h2>Document AI</h2>
        <button
          ref="aiCloseButton"
          type="button"
          aria-label="Close document AI"
          @click="emit('close')"
        >
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>
      <div class="document-ai-context">
        <span class="material-symbols-outlined" aria-hidden="true">description</span>
        <span>{{ documentId ? documentTitle || 'Untitled' : 'No document attached' }}</span>
      </div>
      <label v-if="documentId" class="document-ai-files">
        <input v-model="includeFiles" type="checkbox" :disabled="aiBusy" />
        Include page images and linked files
      </label>
      <div
        ref="aiConversation"
        class="document-ai-conversation"
        role="log"
        aria-label="AI conversation"
        aria-live="polite"
      >
        <div v-if="!aiMessages.length" class="document-ai-welcome">
          <span class="material-symbols-outlined" aria-hidden="true">auto_awesome</span>
          <h3>A space for your ideas</h3>
          <p>Ask a question or describe the changes you want to make.</p>
          <p v-if="documentId && includeFiles">
            Type <kbd>[[</kbd> and a filename on the page to link an upload. Each message can send
            up to six images and files (6 MiB total) to OpenAI.
          </p>
        </div>
        <article
          v-for="(message, index) in aiMessages"
          :key="index"
          class="document-ai-message"
          :class="`message-${message.role}`"
        >
          <strong>{{ message.role === 'user' ? 'You' : 'AI' }}</strong>
          <p>{{ message.content }}</p>
          <details
            v-if="message.sources?.length"
            class="document-ai-sources"
            :open="
              message.moreFilesSkipped ||
              message.sources.some((source) => source.status !== 'included')
            "
          >
            <summary>Images and files ({{ message.sources.length }})</summary>
            <ul>
              <li v-for="(source, i) of message.sources" :key="i">
                <span>{{ source.name }}</span>
                <span>{{ sourceStatus[source.status] }}</span>
              </li>
            </ul>
            <p v-if="message.moreFilesSkipped">Only the first six references were checked.</p>
          </details>
          <template v-if="message.proposal">
            <details>
              <summary>Preview changes</summary>
              <h3>{{ message.proposal.title }}</h3>
              <pre>{{ message.proposal.preview }}</pre>
            </details>
            <button
              type="button"
              :disabled="aiBusy || message.applied"
              @click="applyAiProposal(message)"
            >
              {{
                message.applied
                  ? 'Applied'
                  : message.documentId
                    ? 'Apply changes'
                    : 'Create document'
              }}
            </button>
          </template>
        </article>
        <p v-if="aiBusy" class="document-ai-thinking" role="status">Working on your request…</p>
      </div>
      <div class="document-ai-composer">
        <div class="document-ai-input-wrap">
          <textarea
            v-model="aiDraft"
            aria-label="Message document AI"
            aria-describedby="document-ai-availability"
            :disabled="aiBusy"
            maxlength="8000"
            @keydown.enter="onAiEnter"
            placeholder="Ask about this document…"
            rows="3"
          ></textarea>
          <div class="document-ai-composer-actions">
            <span>{{ documentId ? 'Current document included' : 'New conversation' }}</span>
            <button
              type="button"
              aria-label="Send message"
              :disabled="aiBusy || !aiDraft.trim()"
              title="Send message"
              @click="sendAiMessage"
            >
              <span class="material-symbols-outlined" aria-hidden="true">arrow_upward</span>
            </button>
          </div>
        </div>
        <p v-if="aiError" class="document-ai-error" role="alert">{{ aiError }}</p>
        <p id="document-ai-availability">Enter to send · Shift+Enter for a new line</p>
      </div>
    </aside>
  </Transition>
</template>

<style scoped>
.document-ai-panel-header button {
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
.document-ai-panel-header button:hover {
  background: var(--bg-hover);
}
.document-ai-panel {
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
.document-ai-panel-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--border-color);
}
.document-ai-panel-header h2 {
  margin: 0;
  font-size: var(--section-title-size);
}
.document-ai-context {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  margin: 12px 16px;
  padding: 8px 10px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  color: var(--text-secondary);
  font-size: 12px;
}
.document-ai-context > span:last-child {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.document-ai-context .material-symbols-outlined {
  font-size: 16px;
}
.document-ai-files {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 16px 8px;
  cursor: pointer;
  font-size: 13px;
}
.document-ai-files input {
  accent-color: var(--gemini-purple);
}
.document-ai-sources ul {
  padding: 0;
  margin: 8px 0 0;
}
.document-ai-sources li {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
  padding: 6px 0;
  border-top: 1px solid var(--border-color);
}
.document-ai-sources li span:last-child {
  flex-shrink: 0;
  max-width: 48%;
  color: var(--text-secondary);
  text-align: right;
  font-size: 12px;
}
.document-ai-conversation {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 24px 20px;
}
.document-ai-welcome {
  margin-top: 24px;
  text-align: center;
}
.document-ai-welcome > span {
  color: var(--gemini-purple);
  font-size: 32px;
}
.document-ai-welcome h3 {
  margin: 12px 0 8px;
  font-size: 16px;
}
.document-ai-welcome p {
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.6;
}
.document-ai-composer {
  flex-shrink: 0;
  padding: 12px 16px 16px;
}
.document-ai-input-wrap {
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background: var(--bg-primary);
  padding: 12px;
}
.document-ai-input-wrap:focus-within {
  border-color: var(--gemini-purple);
}
.document-ai-input-wrap textarea {
  display: block;
  box-sizing: border-box;
  width: 100%;
  resize: none;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  font-size: 14px;
  line-height: 1.5;
}
.document-ai-composer-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 8px;
  font-size: 11px;
  color: var(--text-secondary);
}
.document-ai-composer-actions button {
  display: inline-flex;
  padding: 6px;
  border: 0;
  border-radius: var(--radius-control);
  background: var(--accent);
  color: white;
  cursor: pointer;
}
.document-ai-composer-actions button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.document-ai-message {
  padding: 12px;
  margin: 0 0 12px;
  border-radius: 10px;
  background: var(--bg-primary);
  font-size: 13px;
  overflow-wrap: anywhere;
}
.document-ai-message.message-user {
  margin-left: 24px;
  background: color-mix(in srgb, var(--gemini-purple) 10%, var(--bg-card));
}
.document-ai-message p,
.document-ai-message pre {
  white-space: pre-wrap;
  font: inherit;
  line-height: 1.6;
}
.document-ai-message p {
  margin: 6px 0;
}
.document-ai-message details {
  margin: 12px 0;
}
.document-ai-message summary {
  cursor: pointer;
}
.document-ai-message button {
  padding: 6px 10px;
  background: var(--accent);
  color: white;
  border: 0;
  border-radius: 6px;
  cursor: pointer;
}
.document-ai-message button:disabled {
  opacity: 0.5;
  cursor: default;
}
.document-ai-thinking {
  color: var(--text-secondary);
  font-size: 13px;
}
.document-ai-error {
  color: var(--danger);
}
.document-ai-composer > p {
  margin: 8px 0 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-secondary);
}
.document-ai-slide-enter-active,
.document-ai-slide-leave-active {
  transition: transform 200ms ease;
}
.document-ai-slide-enter-from,
.document-ai-slide-leave-to {
  transform: translateX(100%);
}
@media (prefers-reduced-motion: reduce) {
  .document-ai-slide-enter-active,
  .document-ai-slide-leave-active {
    transition: none;
  }
}
</style>
