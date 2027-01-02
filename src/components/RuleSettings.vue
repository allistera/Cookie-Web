<script setup>
import { ref, reactive, computed, watch, nextTick, onBeforeUnmount } from 'vue'
import { useInboxStore } from '../stores/inbox'
import RuleActionList from './RuleActionList.vue'
import {
  actionSummaries,
  cleanAction,
  loadExpirySettings,
  newAction,
  ruleActions,
} from '../lib/ruleActions'
import { lazyComponent } from '../router/chunkReload'

const RuleSimulator = lazyComponent(() => import('./RuleSimulator.vue'))

defineProps({ active: Boolean })
const store = useInboxStore()

const RULE_FIELDS = [
  { value: 'subject', label: 'Subject' },
  { value: 'body', label: 'Body' },
  { value: 'from', label: 'From' },
  { value: 'to', label: 'To' },
]
const RULE_OPERATORS = [
  { value: 'contains', label: 'contains' },
  { value: 'equals', label: 'equals' },
  { value: 'starts_with', label: 'starts with' },
  { value: 'ends_with', label: 'ends with' },
]

function blankCondition() {
  return { field: 'subject', operator: 'contains', value: '' }
}

function blankRuleDraft() {
  return {
    name: '',
    // 'conditions' (subject/body/from/to matching) or 'ai' (a plain-language
    // prompt Cookie AI judges each new message against).
    kind: 'conditions',
    prompt: '',
    actions: [newAction('apply_label')],
    match_type: 'all',
    conditions: [blankCondition()],
  }
}

const ruleDraft = reactive(blankRuleDraft())
// Counts drafts replaced whole (a generated draft, a rule opened, a reset),
// so a hint that depends on the draft can reload for the new one.
const ruleDraftVersion = ref(0)
const enableOnCreate = ref(true)
const isSavingRule = ref(false)
const editingRuleId = ref(null)
const ruleError = ref('')
const ruleInstruction = ref('')
const isGeneratingRule = ref(false)
const ruleDraftReady = ref(false)
const ruleGenerationError = ref('')
let ruleGenerationVersion = 0
onBeforeUnmount(() => {
  ruleGenerationVersion++
})

async function generateRuleDraft() {
  if (isGeneratingRule.value || !ruleInstruction.value.trim()) return
  const version = ++ruleGenerationVersion
  isGeneratingRule.value = true
  ruleGenerationError.value = ''
  try {
    const draft = await store.requestAiRuleDraft(ruleInstruction.value)
    if (version !== ruleGenerationVersion) return
    Object.assign(ruleDraft, blankRuleDraft(), draft, {
      prompt: draft.prompt || '',
      actions: draftActions(draft),
    })
    ruleDraftVersion.value++
    ruleDraftReady.value = true
    ruleError.value = ''
    await nextTick()
    document.querySelector('.rule-editor-form > input')?.focus()
  } catch (error) {
    if (version === ruleGenerationVersion)
      ruleGenerationError.value = error.message || 'AI rule generation failed. Please try again.'
  } finally {
    if (version === ruleGenerationVersion) isGeneratingRule.value = false
  }
}

const userLabels = computed(() => store.labels.filter((label) => label.kind === 'user'))
const ruleCategories = computed(() =>
  [...store.categories].sort((a, b) => a.name.localeCompare(b.name)),
)
const ruleLookups = computed(() => ({ labels: store.labels, categories: store.categories }))

// An editable copy of a draft's or rule's actions. A tag the AI could not
// resolve (label_id null) stays in the list with an empty picker, and an
// empty list (a legacy apply_label without a label) starts as one tag to pick.
function editableActions(actions) {
  const copies = actions.map((action) =>
    action.type === 'apply_label' ? { ...action, label_id: action.label_id || '' } : { ...action },
  )
  return copies.length ? copies : [newAction('apply_label')]
}

function draftActions(draft) {
  return editableActions(
    Array.isArray(draft.actions) ? draft.actions : ruleActions({ ...draft, actions: [] }),
  )
}

function addRuleCondition() {
  if (ruleDraft.conditions.length >= 10) return
  ruleDraft.conditions.push(blankCondition())
}

function removeRuleCondition(index) {
  if (ruleDraft.conditions.length <= 1) return
  ruleDraft.conditions.splice(index, 1)
}

function resetRuleDraft() {
  enableOnCreate.value = true
  ruleGenerationVersion++
  isGeneratingRule.value = false
  ruleDraftReady.value = false
  ruleInstruction.value = ''
  ruleGenerationError.value = ''
  Object.assign(ruleDraft, blankRuleDraft())
  editingRuleId.value = null
  ruleError.value = ''
}

function editRule(rule) {
  resetRuleDraft()
  ruleDraftReady.value = true
  ruleDraft.name = rule.name || ''
  ruleDraft.kind = rule.kind === 'ai' ? 'ai' : 'conditions'
  ruleDraft.prompt = rule.prompt || ''
  ruleDraft.actions = editableActions(ruleActions(rule))
  ruleDraftVersion.value++
  ruleDraft.match_type = rule.match_type
  ruleDraft.conditions = rule.conditions.length
    ? rule.conditions.map((condition) => ({ ...condition }))
    : [blankCondition()]
  editingRuleId.value = rule.id
  ruleError.value = ''
  nextTick(() =>
    document
      .querySelector('.rule-editor-form')
      ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }),
  )
}

watch(() => store.composeGeneration, resetRuleDraft)

// A tag or category still to pick: Save waits for it, and the error shows
// at once rather than on submit.
const rulePickError = computed(() => {
  const missing = (type, choices, key) =>
    ruleDraft.actions.some(
      (action) => action.type === type && !choices.some((item) => item.id === action[key]),
    )
  if (missing('apply_label', userLabels.value, 'label_id')) return 'Choose a label to apply.'
  if (missing('set_category', store.categories, 'category_id')) return 'Choose a category.'
  return ''
})

// Keep preview and save in sync, including the treatment of empty rows.
const ruleInput = computed(() => {
  if (rulePickError.value) return { error: rulePickError.value }
  const payload = {
    name: ruleDraft.name.trim() || null,
    kind: ruleDraft.kind,
  }
  if (ruleDraft.kind === 'ai') {
    const prompt = ruleDraft.prompt.trim()
    if (!prompt) {
      return { error: 'Describe the mail this rule should catch.' }
    }
    payload.prompt = prompt
  } else {
    const conditions = ruleDraft.conditions
      .map((condition) => ({ ...condition, value: condition.value.trim() }))
      .filter((condition) => condition.value)
    if (conditions.length === 0) {
      return { error: 'Add at least one condition with a value.' }
    }
    payload.match_type = ruleDraft.match_type
    payload.conditions = conditions
  }
  payload.actions = ruleDraft.actions.map(cleanAction)
  return { payload }
})

const ruleDraftSummaries = computed(() => actionSummaries(ruleDraft.actions, ruleLookups.value))
const ruleMarksDone = computed(() => ruleDraft.actions.some((a) => a.type === 'mark_done'))

// The expiry hint needs the owner's Email expiry settings. They are read
// fresh each time a draft gains an expiry (adding one, or opening or
// generating a draft that has one, even in place of another that had one),
// so a change made in Settings → Email expiry shows up here.
// Unknown means no hint.
const expirySettings = ref(null)
let expirySettingsRead = 0
watch(
  [() => ruleDraft.actions.some((action) => action.type === 'set_expiry'), ruleDraftVersion],
  async ([needed]) => {
    expirySettings.value = null
    if (!needed) return
    const read = ++expirySettingsRead
    const generation = store.composeGeneration
    const settings = await loadExpirySettings(store)
    if (read !== expirySettingsRead || generation !== store.composeGeneration) return
    expirySettings.value = settings
  },
)

watch(ruleInput, () => {
  ruleError.value = ''
})

async function submitRule() {
  if (isSavingRule.value || !ruleDraftReady.value) return
  const { payload, error } = ruleInput.value
  ruleError.value = error || ''
  if (!payload) return
  isSavingRule.value = true
  const savingRuleId = editingRuleId.value
  let ok
  try {
    if (savingRuleId) {
      const rule = store.rules.find((r) => r.id === savingRuleId)
      ok = rule ? await store.updateRule(rule, payload) : false
    } else {
      ok = Boolean(
        await store.createRule(enableOnCreate.value ? payload : { ...payload, enabled: false }),
      )
    }
  } finally {
    isSavingRule.value = false
  }
  // Edit may have opened another rule while this save was in flight; leave
  // that newer draft (and its error slot) alone.
  if (editingRuleId.value !== savingRuleId) return
  if (ok) resetRuleDraft()
  else ruleError.value = 'Failed to save the rule.'
}

function fieldLabel(field) {
  return RULE_FIELDS.find((f) => f.value === field)?.label || field
}

function operatorLabel(operator) {
  return RULE_OPERATORS.find((o) => o.value === operator)?.label || operator
}

function toggleRuleEnabled(rule) {
  store.updateRule(rule, { enabled: !rule.enabled })
}
</script>

<template>
  <section v-if="active" class="settings-section">
    <h3 class="settings-section-title">Email rules</h3>
    <p class="settings-section-hint">
      Automatically apply a tag or mark mail done when new mail matches conditions on subject, body,
      from, or to — or describe the mail in plain language and let Cookie AI decide. Condition rules
      run the moment mail arrives; AI rules run with AI auto-tagging.
    </p>

    <div class="rule-list" v-if="store.rules.length">
      <div class="rule-row" v-for="rule in store.rules" :key="rule.id">
        <div class="rule-row-main">
          <span class="rule-row-name">{{ rule.name || 'Untitled rule' }}</span>
          <span class="ni-label-pill" :style="{ color: '#64748b', backgroundColor: '#64748b1f' }">
            {{ actionSummaries(ruleActions(rule), ruleLookups).join(' · ') || 'No actions' }}
          </span>
          <span
            v-if="rule.kind === 'ai'"
            class="rule-row-summary rule-row-summary-ai"
            :title="rule.prompt"
          >
            <span class="material-symbols-outlined gemini-color rule-row-ai-icon" aria-hidden="true"
              >auto_fix_high</span
            >
            <span class="rule-row-summary-text">Cookie AI: "{{ rule.prompt }}"</span>
          </span>
          <span v-else class="rule-row-summary">
            {{ rule.match_type === 'any' ? 'Any of' : 'All of' }}:
            {{
              rule.conditions
                .map((c) => `${fieldLabel(c.field)} ${operatorLabel(c.operator)} "${c.value}"`)
                .join(rule.match_type === 'any' ? ' · or ' : ' · and ')
            }}
          </span>
        </div>
        <div class="rule-row-actions">
          <input
            type="checkbox"
            class="settings-switch"
            :aria-label="`Enable ${rule.name || 'rule'}`"
            :checked="rule.enabled"
            @change="toggleRuleEnabled(rule)"
          />
          <div class="label-row-actions">
            <button
              class="ni-action-btn"
              :title="`Edit ${rule.name || 'rule'}`"
              :aria-label="`Edit ${rule.name || 'rule'}`"
              @click="editRule(rule)"
            >
              <span class="material-symbols-outlined">edit</span>
            </button>
            <button
              class="ni-action-btn label-delete-btn"
              :title="`Delete ${rule.name || 'rule'}`"
              :aria-label="`Delete ${rule.name || 'rule'}`"
              @click="store.deleteRule(rule.id)"
            >
              <span class="material-symbols-outlined">delete</span>
            </button>
          </div>
        </div>
      </div>
    </div>
    <p v-else class="settings-section-hint">No rules yet — create your first below.</p>

    <form v-if="!ruleDraftReady" class="rule-generator-form" @submit.prevent="generateRuleDraft">
      <label class="rule-prompt-field">
        <span class="rule-prompt-label">Describe your filter</span>
        <textarea
          v-model="ruleInstruction"
          class="label-input rule-prompt-input"
          rows="3"
          maxlength="1000"
          aria-label="Describe your filter"
          placeholder="e.g. Tag emails from billing@zoom.us as Finance"
          :disabled="isGeneratingRule"
        ></textarea>
      </label>
      <p class="settings-section-hint">
        Describe which emails to match and what to do with them. Cookie will draft a rule you can
        preview against existing mail before saving.
      </p>
      <p v-if="ruleGenerationError" class="snippet-error" role="alert">
        {{ ruleGenerationError }}
      </p>
      <div class="label-create-actions">
        <button
          v-if="isGeneratingRule"
          type="button"
          class="btn btn-secondary"
          @click="resetRuleDraft"
        >
          Cancel
        </button>
        <button
          type="submit"
          class="btn btn-primary"
          :disabled="isGeneratingRule || !ruleInstruction.trim()"
        >
          {{ isGeneratingRule ? 'Generating…' : 'Generate Rule' }}
        </button>
      </div>
    </form>

    <form v-else class="rule-editor-form" @submit.prevent="submitRule">
      <p class="settings-section-hint">
        {{
          editingRuleId
            ? 'Edit your rule below.'
            : 'Review your generated rule and correct anything before creating it.'
        }}
      </p>
      <input
        v-model="ruleDraft.name"
        aria-label="Rule name"
        class="label-input"
        maxlength="100"
        placeholder="Rule name (optional)"
      />

      <p class="settings-section-hint">
        {{
          ruleDraft.kind === 'ai'
            ? 'AI matching: Cookie judges new mail against the description below during AI auto-tagging.'
            : 'Exact matching: these conditions run as new mail arrives.'
        }}
      </p>

      <label v-if="ruleDraft.kind === 'ai'" class="rule-prompt-field">
        <span class="rule-prompt-label">
          <span class="material-symbols-outlined gemini-color rule-row-ai-icon" aria-hidden="true"
            >auto_fix_high</span
          >
          Describe the mail this rule should catch
        </span>
        <textarea
          v-model="ruleDraft.prompt"
          class="label-input rule-prompt-input"
          rows="3"
          maxlength="500"
          placeholder="e.g. Receipts and order confirmations from online shops"
          aria-label="AI prompt"
        ></textarea>
      </label>

      <div
        v-for="(condition, index) in ruleDraft.conditions"
        v-else
        class="rule-condition-row"
        :key="index"
      >
        <select
          class="settings-select"
          v-model="condition.field"
          :aria-label="`Condition ${index + 1} field`"
        >
          <option v-for="field in RULE_FIELDS" :key="field.value" :value="field.value">
            {{ field.label }}
          </option>
        </select>
        <select
          class="settings-select"
          v-model="condition.operator"
          :aria-label="`Condition ${index + 1} operator`"
        >
          <option v-for="operator in RULE_OPERATORS" :key="operator.value" :value="operator.value">
            {{ operator.label }}
          </option>
        </select>
        <input
          v-model="condition.value"
          :aria-label="`Condition ${index + 1} value`"
          class="label-input"
          maxlength="200"
          placeholder="Value"
        />
        <button
          type="button"
          class="ni-action-btn label-delete-btn"
          title="Remove condition"
          aria-label="Remove condition"
          :disabled="ruleDraft.conditions.length <= 1"
          @click="removeRuleCondition(index)"
        >
          <span class="material-symbols-outlined">close</span>
        </button>
      </div>
      <button
        v-if="ruleDraft.kind === 'conditions'"
        type="button"
        class="btn btn-secondary rule-add-condition-btn"
        :disabled="ruleDraft.conditions.length >= 10"
        @click="addRuleCondition"
      >
        + Add condition
      </button>

      <div v-if="ruleDraft.kind === 'conditions'" class="rule-create-fields">
        <label class="settings-row">
          <span>Match</span>
          <select class="settings-select" v-model="ruleDraft.match_type">
            <option value="all">All conditions</option>
            <option value="any">Any condition</option>
          </select>
        </label>
      </div>
      <RuleActionList
        v-model="ruleDraft.actions"
        :labels="userLabels"
        :categories="ruleCategories"
        :expiry="expirySettings"
      />

      <p v-if="ruleError || rulePickError" class="snippet-error" role="alert">
        {{ ruleError || rulePickError }}
      </p>
      <p v-if="ruleMarksDone" class="settings-section-hint">
        Matching mail will be archived and marked read. It remains available in Done.
      </p>
      <RuleSimulator
        :key="editingRuleId"
        :draft="ruleInput.payload"
        :validation-error="ruleError || rulePickError ? '' : ruleInput.error"
        :is-ai="ruleDraft.kind === 'ai'"
        :action-summaries="ruleDraftSummaries"
        :saving="isSavingRule"
      />
      <label v-if="!editingRuleId" class="settings-row">
        <span>Enable when created</span>
        <input
          v-model="enableOnCreate"
          type="checkbox"
          class="settings-switch"
          :disabled="isSavingRule"
        />
      </label>
      <div class="label-create-actions">
        <button
          type="button"
          class="btn btn-secondary"
          :disabled="isSavingRule"
          @click="resetRuleDraft"
        >
          Cancel
        </button>
        <button
          v-if="!editingRuleId"
          type="button"
          class="btn btn-secondary"
          :disabled="isSavingRule"
          @click="ruleDraftReady = false"
        >
          Back to description
        </button>
        <button
          type="submit"
          class="btn btn-primary"
          :disabled="isSavingRule || Boolean(rulePickError)"
        >
          {{ editingRuleId ? 'Save rule' : 'Create Rule' }}
        </button>
      </div>
    </form>
  </section>
</template>
