<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { useInboxStore } from '../stores/inbox'
import { plainTextToHtml } from '../features/mail/composeHtml'
import { normalizeSnippetName, snippetNameIsReserved } from '../features/mail/snippets'
import { getLegacySignature, clearLegacySignature } from '../features/mail/signature'
import { getLegacySnippets, clearLegacySnippets } from '../features/mail/snippets'
import { replyCoverageEnabled, setReplyCoverageEnabled } from '../features/mail/replyCoverage'
import { setSmartComposeEnabled, smartComposeEnabled } from '../features/mail/smartCompose'
import ComposerEditor from './ComposerEditor.vue'

const props = defineProps({
  activeSection: { type: String, required: true },
  ownerId: { type: String, default: undefined },
})
const store = useInboxStore()

// Writing suggestions in the message editor; the choice is kept in this
// browser (features/mail/smartCompose.js).
const writingSuggestionsOn = ref(smartComposeEnabled())

function toggleWritingSuggestions(event) {
  writingSuggestionsOn.value = event.target.checked
  setSmartComposeEnabled(writingSuggestionsOn.value)
}

// Reply coverage is likewise kept in this browser (features/mail/replyCoverage.js).
const replyCoverageOn = ref(replyCoverageEnabled())

function toggleReplyCoverage(event) {
  replyCoverageOn.value = event.target.checked
  setReplyCoverageEnabled(replyCoverageOn.value)
}

// --- Account-scoped composer preferences and reviewed legacy import ---
const snippetDraft = reactive({ name: '', html: '' })
const editingSnippetId = ref(null)
const snippetError = ref('')
const snippetConflict = ref(false)
const signatureDraft = ref(store.signatureHtml)
const signatureTouched = ref(false)
const signatureEditVersion = ref(0)
const signatureError = ref('')
const signatureConflict = ref(false)
const legacySignature = ref('')
const legacySnippets = ref([])
const importSignature = ref(false)
const importSnippets = ref(false)
const importError = ref('')
const importConflict = ref(false)
const legacyAvailable = computed(() =>
  Boolean(legacySignature.value || legacySnippets.value.length),
)
const aiSnippetInstruction = ref('')
const isGeneratingSnippet = ref(false)
let snippetGenerationVersion = 0
let snippetDraftSession = 0

function refreshLegacyValues() {
  legacySignature.value = getLegacySignature()
  legacySnippets.value = getLegacySnippets()
}

watch(
  () => props.ownerId,
  () => {
    signatureDraft.value = store.signatureHtml
    signatureTouched.value = false
    signatureEditVersion.value += 1
    signatureError.value = ''
    signatureConflict.value = false
    resetSnippetDraft()
    snippetConflict.value = false
    importSignature.value = false
    importSnippets.value = false
    importError.value = ''
    importConflict.value = false
    aiSnippetInstruction.value = ''
    isGeneratingSnippet.value = false
    snippetGenerationVersion += 1
    refreshLegacyValues()
  },
  { immediate: true },
)

watch(
  () => store.signatureHtml,
  (html) => {
    if (!signatureTouched.value) signatureDraft.value = html
  },
)

function updateSignatureDraft(html) {
  signatureDraft.value = html
  signatureTouched.value = true
  signatureEditVersion.value += 1
}

async function saveSignature() {
  if (signatureConflict.value || store.composePreferencesSaving) return
  const ownerGeneration = store.composeGeneration
  const editVersion = signatureEditVersion.value
  const draft = signatureDraft.value
  const saved = await store.saveComposePreferences({ signatureHtml: draft })
  if (ownerGeneration !== store.composeGeneration) return
  if (saved) {
    if (editVersion === signatureEditVersion.value) {
      signatureTouched.value = false
      signatureDraft.value = store.signatureHtml
    }
    signatureError.value = ''
  } else {
    signatureError.value = store.composePreferencesError
    signatureConflict.value = store.composePreferencesConflict
  }
}

function useLatestSignature() {
  signatureDraft.value = store.signatureHtml
  signatureTouched.value = false
  signatureConflict.value = false
  signatureError.value = ''
}

async function overwriteLatestSignature() {
  signatureConflict.value = false
  await saveSignature()
}

async function importLegacyValues() {
  if (importConflict.value || store.composePreferencesSaving) return
  if (!importSignature.value && !importSnippets.value) {
    importError.value = 'Choose the local values you want to import.'
    return
  }
  const ownerGeneration = store.composeGeneration
  const selectedSignature = importSignature.value
  const selectedSnippets = importSnippets.value
  const signature = selectedSignature ? legacySignature.value : store.signatureHtml
  const snippets = selectedSnippets ? legacySnippets.value : store.snippets
  const saved = await store.saveComposePreferences({
    signatureHtml: signature,
    snippets,
  })
  if (ownerGeneration !== store.composeGeneration) return
  if (!saved) {
    importError.value = store.composePreferencesError
    importConflict.value = store.composePreferencesConflict
    return
  }
  // Another tab may change an old key while this request is pending. Remove
  // only the exact sanitized value the user reviewed and imported.
  if (selectedSignature && getLegacySignature() === signature) clearLegacySignature()
  if (selectedSnippets && JSON.stringify(getLegacySnippets()) === JSON.stringify(snippets))
    clearLegacySnippets()
  if (selectedSignature) importSignature.value = false
  if (selectedSnippets) importSnippets.value = false
  importConflict.value = false
  importError.value = ''
  refreshLegacyValues()
  if (!signatureTouched.value) signatureDraft.value = store.signatureHtml
}

function reviewImportAgain() {
  importConflict.value = false
  importError.value = ''
}

function resetSnippetDraft() {
  snippetDraftSession += 1
  snippetDraft.name = ''
  snippetDraft.html = ''
  editingSnippetId.value = null
  snippetError.value = ''
}

function editSnippet(snippet) {
  snippetDraftSession += 1
  snippetDraft.name = snippet.name
  snippetDraft.html = snippet.html
  editingSnippetId.value = snippet.id
  snippetError.value = ''
}

async function saveSnippet() {
  if (store.composePreferencesSaving) return
  if (!editingSnippetId.value && store.snippets.length >= 50) {
    snippetError.value = 'You can save up to 50 snippets.'
    return
  }
  const name = normalizeSnippetName(snippetDraft.name)
  if (!name || !snippetDraft.html.trim()) {
    snippetError.value = 'Give the snippet a name and content.'
    return
  }
  if (snippetNameIsReserved(name)) {
    snippetError.value = `/${name} is already a built-in command.`
    return
  }
  if (
    store.snippets.some((snippet) => snippet.name === name && snippet.id !== editingSnippetId.value)
  ) {
    snippetError.value = `/${name} already exists.`
    return
  }
  const id = editingSnippetId.value || globalThis.crypto?.randomUUID?.() || `snippet-${Date.now()}`
  const ownerGeneration = store.composeGeneration
  const draft = {
    name: snippetDraft.name,
    html: snippetDraft.html,
    editingId: editingSnippetId.value,
    session: snippetDraftSession,
  }
  const saved = await store.saveComposePreferences({
    snippets: [
      ...store.snippets.filter((snippet) => snippet.id !== id),
      { id, name, html: snippetDraft.html },
    ],
  })
  if (ownerGeneration !== store.composeGeneration || draft.session !== snippetDraftSession) return
  if (saved) {
    snippetConflict.value = false
    snippetError.value = ''
    if (
      snippetDraft.name === draft.name &&
      snippetDraft.html === draft.html &&
      editingSnippetId.value === draft.editingId
    ) {
      resetSnippetDraft()
    } else if (draft.editingId === null && editingSnippetId.value === null) {
      // This is still the same new draft, but it changed during creation.
      // The next save must update the created snippet rather than add a duplicate.
      editingSnippetId.value = id
    }
  } else {
    snippetError.value = store.composePreferencesError
    snippetConflict.value = store.composePreferencesConflict
  }
}

async function deleteSnippet(id) {
  if (store.composePreferencesSaving) return
  const ownerGeneration = store.composeGeneration
  const draft = {
    name: snippetDraft.name,
    html: snippetDraft.html,
    editingId: editingSnippetId.value,
  }
  const saved = await store.saveComposePreferences({
    snippets: store.snippets.filter((snippet) => snippet.id !== id),
  })
  if (ownerGeneration !== store.composeGeneration) return
  if (saved) {
    snippetConflict.value = false
    snippetError.value = ''
    if (
      editingSnippetId.value === id &&
      snippetDraft.name === draft.name &&
      snippetDraft.html === draft.html &&
      editingSnippetId.value === draft.editingId
    )
      resetSnippetDraft()
  } else {
    snippetError.value = store.composePreferencesError
    snippetConflict.value = store.composePreferencesConflict
  }
}

async function generateSnippet() {
  if (!aiSnippetInstruction.value.trim() || isGeneratingSnippet.value) return
  const ownerGeneration = store.composeGeneration
  const version = ++snippetGenerationVersion
  isGeneratingSnippet.value = true
  try {
    const snippet = await store.requestAiSnippet(aiSnippetInstruction.value)
    if (ownerGeneration !== store.composeGeneration || version !== snippetGenerationVersion) return
    if (!snippet) return
    snippetDraftSession += 1
    snippetDraft.name = snippet.name
    snippetDraft.html = plainTextToHtml(snippet.text)
    editingSnippetId.value = null
    snippetError.value = ''
  } finally {
    if (ownerGeneration === store.composeGeneration && version === snippetGenerationVersion) {
      isGeneratingSnippet.value = false
    }
  }
}
</script>

<template>
  <div
    v-if="
      (activeSection === 'signature' || activeSection === 'snippets') &&
      legacyAvailable &&
      store.composePreferencesLoaded
    "
    class="settings-legacy-import"
  >
    <h3>Import old values from this browser</h3>
    <p>
      These values were saved without an account. Review them before choosing whether to replace
      this account's synced signature or snippets. Nothing is imported automatically.
    </p>
    <label v-if="legacySignature" class="settings-legacy-option">
      <input v-model="importSignature" type="checkbox" />
      <span>Replace synced signature with this local signature:</span>
    </label>
    <div v-if="legacySignature" class="settings-legacy-preview" v-html="legacySignature" />
    <label v-if="legacySnippets.length" class="settings-legacy-option">
      <input v-model="importSnippets" type="checkbox" />
      <span>Replace synced snippets with these {{ legacySnippets.length }} local snippets:</span>
    </label>
    <ul v-if="legacySnippets.length" class="settings-legacy-list">
      <li v-for="snippet in legacySnippets" :key="snippet.id">
        /{{ snippet.name }}
        <div class="settings-legacy-preview" v-html="snippet.html" />
      </li>
    </ul>
    <p v-if="importConflict" class="snippet-error" role="alert">
      The account's newer values are loaded. Review them below before applying this import. Current
      snippets:
      {{ store.snippets.map((snippet) => `/${snippet.name}`).join(', ') || 'none' }}.
    </p>
    <div v-if="importConflict" class="settings-legacy-preview">
      Latest account signature: <span v-html="store.signatureHtml || 'None'" />
    </div>
    <p v-else-if="importError" class="snippet-error" role="alert">{{ importError }}</p>
    <div class="settings-sync-actions">
      <button
        v-if="importConflict"
        type="button"
        class="btn btn-secondary"
        @click="reviewImportAgain"
      >
        I reviewed the latest values
      </button>
      <button
        type="button"
        class="btn btn-secondary"
        :disabled="importConflict || store.composePreferencesSaving"
        @click="importLegacyValues"
      >
        Import selected values
      </button>
    </div>
  </div>

  <!-- Signature -->
  <section v-if="activeSection === 'signature'" class="settings-section">
    <h3 class="settings-section-title">Email signature</h3>
    <p class="settings-signature-hint">
      Synced with your account and added to new emails. Type “/” for formatting.
    </p>
    <p v-if="!store.composePreferencesLoaded" role="status">
      {{
        store.composePreferencesLoading
          ? 'Loading synced signature…'
          : store.composePreferencesError || 'Sign in to load your signature.'
      }}
    </p>
    <button
      v-if="
        !store.composePreferencesLoaded && !store.composePreferencesLoading && store.composeOwnerSub
      "
      type="button"
      class="btn btn-secondary"
      @click="store.loadComposePreferences()"
    >
      Retry
    </button>
    <div v-if="store.composePreferencesLoaded" class="settings-signature-editor">
      <ComposerEditor
        :model-value="signatureDraft"
        :hide-generate="true"
        placeholder="Your signature…"
        @update:model-value="updateSignatureDraft"
      />
    </div>
    <p v-if="signatureError" class="snippet-error" role="alert">{{ signatureError }}</p>
    <div v-if="signatureConflict" class="settings-legacy-preview">
      Latest saved signature: <span v-html="store.signatureHtml || 'None'" />
    </div>
    <div v-if="store.composePreferencesLoaded" class="settings-sync-actions">
      <button
        v-if="signatureConflict"
        type="button"
        class="btn btn-secondary"
        @click="useLatestSignature"
      >
        Use latest
      </button>
      <button
        v-if="signatureConflict"
        type="button"
        class="btn btn-primary"
        :disabled="store.composePreferencesSaving"
        @click="overwriteLatestSignature"
      >
        Save my draft over latest
      </button>
      <button
        v-else
        type="button"
        class="btn btn-primary"
        :disabled="!signatureTouched || store.composePreferencesSaving"
        @click="saveSignature"
      >
        {{ store.composePreferencesSaving ? 'Saving…' : 'Save signature' }}
      </button>
    </div>
    <h3 class="settings-section-title settings-subsection-title">Writing suggestions</h3>
    <label class="settings-row">
      <div class="settings-row-text">
        <span>Suggest the next words as I write</span>
        <small>
          Cookie AI offers the likely next words in grey while you write an email. Press Tab to
          accept them, or keep typing to ignore them. The text before the cursor is sent to the AI
          model each time you pause. This choice is kept in this browser.
        </small>
      </div>
      <input
        type="checkbox"
        class="settings-switch"
        data-testid="writing-suggestions-switch"
        :checked="writingSuggestionsOn"
        @change="toggleWritingSuggestions"
      />
    </label>

    <h3 class="settings-section-title settings-subsection-title">Reply coverage</h3>
    <label class="settings-row">
      <div class="settings-row-text">
        <span>Check my replies for unanswered questions</span>
        <small>
          When you send a reply, Cookie AI compares it with the email you are answering. If a
          question was left open, the reply is held so you can answer it or send anyway. Your reply
          and that email are sent to the AI model each time. This choice is kept in this browser.
        </small>
      </div>
      <input
        type="checkbox"
        class="settings-switch"
        data-testid="reply-coverage-switch"
        :checked="replyCoverageOn"
        @change="toggleReplyCoverage"
      />
    </label>
  </section>

  <!-- Compose snippets -->
  <section v-if="activeSection === 'snippets'" class="settings-section">
    <h3 class="settings-section-title">Compose snippets</h3>
    <p class="settings-section-hint">
      Reusable templates synced with your account. In a new email, type a trigger such as
      “/hello-world” and choose it from the menu.
    </p>
    <p class="settings-section-hint">
      Add <code>&#123;&#123;recipient.first_name&#125;&#125;</code>,
      <code>&#123;&#123;recipient.name&#125;&#125;</code>, or
      <code>&#123;&#123;recipient.email&#125;&#125;</code>, and editable fields such as
      <code>&#123;&#123;fill:meeting time&#125;&#125;</code>. Cookie previews these before
      insertion. Fill or remove missing fields before sending.
    </p>
    <p v-if="!store.composePreferencesLoaded" role="status">
      {{
        store.composePreferencesLoading
          ? 'Loading synced snippets…'
          : store.composePreferencesError || 'Sign in to load your snippets.'
      }}
    </p>
    <button
      v-if="
        !store.composePreferencesLoaded && !store.composePreferencesLoading && store.composeOwnerSub
      "
      type="button"
      class="btn btn-secondary"
      @click="store.loadComposePreferences()"
    >
      Retry
    </button>

    <template v-if="store.composePreferencesLoaded">
      <div v-if="store.snippets.length" class="snippet-list">
        <div v-for="snippet in store.snippets" :key="snippet.id" class="snippet-row">
          <span class="snippet-trigger">/{{ snippet.name }}</span>
          <div class="label-row-actions">
            <button
              class="ni-action-btn"
              :title="`Edit /${snippet.name}`"
              :aria-label="`Edit snippet /${snippet.name}`"
              :disabled="store.composePreferencesSaving"
              @click="editSnippet(snippet)"
            >
              <span class="material-symbols-outlined">edit</span>
            </button>
            <button
              class="ni-action-btn label-delete-btn"
              :title="`Delete /${snippet.name}`"
              :aria-label="`Delete snippet /${snippet.name}`"
              :disabled="store.composePreferencesSaving"
              @click="deleteSnippet(snippet.id)"
            >
              <span class="material-symbols-outlined">delete</span>
            </button>
          </div>
        </div>
      </div>

      <div class="snippet-ai-row">
        <input
          v-model="aiSnippetInstruction"
          class="label-input"
          maxlength="1000"
          placeholder="Describe a template for Cookie AI to draft…"
          @keydown.enter.prevent="generateSnippet"
        />
        <button
          class="btn btn-secondary"
          :disabled="!aiSnippetInstruction.trim() || isGeneratingSnippet"
          @click="generateSnippet"
        >
          {{ isGeneratingSnippet ? 'Drafting…' : 'Generate with AI' }}
        </button>
      </div>

      <form class="snippet-editor-form" @submit.prevent="saveSnippet">
        <input
          v-model="snippetDraft.name"
          class="label-input"
          maxlength="50"
          placeholder="Trigger, e.g. hello-world"
        />
        <div class="settings-signature-editor snippet-editor">
          <ComposerEditor
            :model-value="snippetDraft.html"
            :hide-generate="true"
            placeholder="Write your reusable template…"
            @update:model-value="snippetDraft.html = $event"
          />
        </div>
        <p v-if="snippetError" class="snippet-error" role="alert">{{ snippetError }}</p>
        <p v-if="snippetConflict" class="settings-section-hint">
          The synced list above is the latest version. Review it, then save your draft again if you
          want to apply it.
        </p>
        <div class="label-create-actions">
          <button
            v-if="editingSnippetId"
            type="button"
            class="btn btn-secondary"
            @click="resetSnippetDraft"
          >
            Cancel
          </button>
          <button type="submit" class="btn btn-primary" :disabled="store.composePreferencesSaving">
            {{
              snippetConflict
                ? 'Save my draft over latest'
                : editingSnippetId
                  ? 'Save snippet'
                  : 'Add snippet'
            }}
          </button>
        </div>
      </form>
    </template>
  </section>
</template>
