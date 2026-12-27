<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'

import DocumentIcon from './DocumentIcon.vue'
import { useDocumentsStore } from '../stores/documents'
import { useDocumentTemplatesStore } from '../stores/documentTemplates'
import { useModalFocus } from '../composables/useModalFocus'

const store = useDocumentTemplatesStore()
const documents = useDocumentsStore()
const router = useRouter()
const isCreating = ref(false)
// The "AI document" option swaps itself for a Cookie AI prompt, like the
// composer footer does; Enter generates, Escape or the close button returns
// to the option list.
const aiPromptOpen = ref(false)
const aiInstruction = ref('')
const aiPromptRef = ref(null)
const aiOptionRef = ref(null)
const dialog = ref(null)
useModalFocus(dialog)

onMounted(() => {
  store.loadTemplates()
  document.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => document.removeEventListener('keydown', onKeydown))

function onKeydown(event) {
  if (event.key === 'Escape' && !isCreating.value) store.closeNewDocumentDialog()
}

async function openAiPrompt() {
  aiPromptOpen.value = true
  await nextTick()
  aiPromptRef.value?.focus()
}

async function closeAiPrompt() {
  if (isCreating.value) return
  aiPromptOpen.value = false
  await nextTick()
  aiOptionRef.value?.focus()
}

function openCreated(document) {
  if (!document) return
  store.closeNewDocumentDialog()
  router.push(`/documents/${document.id}`)
}

async function createDocument(templateId = null) {
  if (isCreating.value) return
  isCreating.value = true
  const document = await documents.createDocument({
    folderId: store.newDocumentFolderId,
    templateId,
  })
  isCreating.value = false
  openCreated(document)
}

async function createAiDocument() {
  const instruction = aiInstruction.value.trim()
  if (!instruction || isCreating.value) return
  isCreating.value = true
  const document = await documents.createAiDocument({
    folderId: store.newDocumentFolderId,
    instruction,
  })
  isCreating.value = false
  openCreated(document)
}
</script>

<template>
  <div class="new-document-overlay" @mousedown.self="!isCreating && store.closeNewDocumentDialog()">
    <section
      ref="dialog"
      class="new-document-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-document-title"
      tabindex="-1"
    >
      <header class="new-document-dialog-header">
        <div>
          <h2 id="new-document-title">New document</h2>
          <p>Start blank, ask Cookie AI, or use a template.</p>
        </div>
        <button
          type="button"
          class="ni-action-btn"
          aria-label="Close new document dialog"
          :disabled="isCreating"
          @click="store.closeNewDocumentDialog()"
        >
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
      </header>

      <div class="new-document-options">
        <button
          type="button"
          class="new-document-option"
          :disabled="isCreating"
          @click="createDocument()"
        >
          <span class="new-document-option-icon material-symbols-outlined" aria-hidden="true"
            >description</span
          >
          <span>
            <strong>Blank document</strong>
            <small>Start with an empty page</small>
          </span>
        </button>

        <div v-if="aiPromptOpen" class="new-document-ai-prompt">
          <span class="material-symbols-outlined gemini-color" aria-hidden="true"
            >auto_fix_high</span
          >
          <input
            ref="aiPromptRef"
            v-model="aiInstruction"
            class="new-document-ai-input"
            maxlength="1000"
            :placeholder="isCreating ? 'Writing your document…' : 'Describe your document'"
            aria-label="Describe your document"
            :disabled="isCreating"
            @keydown.enter.prevent="createAiDocument"
            @keydown.escape.stop="closeAiPrompt"
          />
          <button
            type="button"
            class="ni-action-btn new-document-ai-close"
            title="Back to document options"
            aria-label="Close Cookie AI prompt"
            :disabled="isCreating"
            @click="closeAiPrompt"
          >
            <span class="material-symbols-outlined" aria-hidden="true">close</span>
          </button>
        </div>
        <button
          v-else
          type="button"
          class="new-document-option new-document-ai-option"
          ref="aiOptionRef"
          :disabled="isCreating"
          @click="openAiPrompt"
        >
          <span class="new-document-option-icon" aria-hidden="true">
            <span class="material-symbols-outlined gemini-color">auto_fix_high</span>
          </span>
          <span>
            <strong>AI document</strong>
            <small>Describe it and Cookie AI writes the first draft</small>
          </span>
        </button>

        <p v-if="store.templatesLoading" class="new-document-loading">Loading templates…</p>
        <template v-else-if="store.templates.length">
          <h3>Templates</h3>
          <button
            v-for="template in store.templates"
            :key="template.id"
            type="button"
            class="new-document-option"
            :disabled="isCreating"
            @click="createDocument(template.id)"
          >
            <DocumentIcon class="new-document-option-icon" :value="template.emoji" fallback="📄" />
            <span>
              <strong>{{ template.title }}</strong>
              <small>Use this template</small>
            </span>
          </button>
        </template>
      </div>

      <router-link
        class="new-document-manage-link"
        :to="{ name: 'settings', params: { section: 'document-templates' } }"
        @click="store.closeNewDocumentDialog()"
      >
        Manage templates
      </router-link>
    </section>
  </div>
</template>

<style scoped>
.new-document-overlay {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  display: grid;
  place-items: center;
  padding: 20px;
  background: var(--backdrop);
}

.new-document-dialog {
  width: min(100%, 480px);
  max-height: min(680px, calc(100vh - 40px));
  overflow-y: auto;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background: var(--bg-dialog);
  box-shadow: var(--shadow-lg);
}

.new-document-dialog-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 20px 22px 16px;
  border-bottom: 1px solid var(--border-color);
}

.new-document-dialog-header h2 {
  margin: 0;
  color: var(--text-primary);
  font-size: 18px;
  font-weight: 650;
}

.new-document-dialog-header p {
  margin: 4px 0 0;
  color: var(--text-secondary);
  font-size: 13px;
}

.new-document-options {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px;
}

.new-document-options h3 {
  margin: 10px 8px 2px;
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.new-document-option {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 11px 12px;
  border: 0;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.new-document-option:hover,
.new-document-option:focus-visible {
  background: var(--bg-hover);
  outline: none;
}

.new-document-option:disabled {
  cursor: wait;
  opacity: 0.6;
}

.new-document-option-icon {
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  width: 34px;
  height: 34px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  background: var(--bg-card);
  font-size: 18px;
}

.new-document-option > span:last-child {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.new-document-option strong {
  overflow: hidden;
  font-size: 14px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Mirrors the composer footer's Cookie AI prompt (.composer-ai-inline). */
.new-document-ai-prompt {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 16px;
  border-radius: var(--radius-control);
  background: var(--bg-input);
}

.new-document-ai-prompt > .material-symbols-outlined {
  font-size: 18px;
}

.new-document-ai-input {
  flex: 1 1 auto;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  font-size: 14px;
}

.new-document-ai-input::placeholder {
  color: var(--text-secondary);
}

.new-document-ai-input:disabled {
  cursor: wait;
}

.new-document-ai-close {
  margin-left: 4px;
}

.new-document-option small,
.new-document-loading {
  color: var(--text-secondary);
  font-size: 12px;
}

.new-document-loading {
  margin: 8px;
}

.new-document-manage-link {
  display: block;
  padding: 13px 22px 16px;
  border-top: 1px solid var(--border-color);
  color: var(--text-secondary);
  font-size: 12px;
  text-align: right;
  text-decoration: none;
}

.new-document-manage-link:hover,
.new-document-manage-link:focus-visible {
  color: var(--text-primary);
}
</style>
