<script setup>
import { computed, ref, nextTick, watch } from 'vue'
import { useAppBusStore } from '../stores/appBus'
import { eventTrigger, isEventTrigger } from '../features/automations/automationJobs'
import {
  jobDraft,
  jobTrigger,
  mailDraft,
  mailResult,
  mailTrigger,
  scheduledDraft,
} from '../features/automations/automationRules'
import { useInboxStore } from '../stores/inbox'
import { useAutomationsStore } from '../stores/automations'

const props = defineProps({ loading: Boolean })
const inbox = useInboxStore()
const jobs = useAutomationsStore()
const description = ref('')
const field = ref(null)
const heading = ref(null)
const draft = ref(null)
const error = ref('')
const busy = ref(false)
const offerEmailTrigger = ref(false)
const appBus = useAppBusStore()
// A search shortcut may arrive before this view mounts or during a review.
watch(
  () => appBus.automationCreatePending,
  async (pending) => {
    if (!pending) return
    appBus.automationCreatePending = false
    await nextTick()
    const target = draft.value ? heading.value : field.value
    target?.focus()
  },
  { immediate: true },
)
const labels = computed(() => inbox.labels.filter((label) => label.kind === 'user'))
const missingChoice = computed(() =>
  draft.value?.actions?.some(
    (action) =>
      (action.type === 'apply_label' &&
        !labels.value.some((label) => label.id === action.label_id)) ||
      (action.type === 'set_category' &&
        !inbox.categories.some((category) => category.id === action.category_id)),
  ),
)

function review(value) {
  error.value = ''
  offerEmailTrigger.value = false
  draft.value = value
  nextTick(() => heading.value?.focus())
}

async function interpret() {
  if (busy.value || draft.value || props.loading) return
  const text = description.value.trim()
  if (!text) {
    error.value = 'Describe what should happen and when.'
    field.value?.focus()
    return
  }
  busy.value = true
  error.value = ''
  offerEmailTrigger.value = false
  try {
    const scheduled = scheduledDraft(text)
    if (scheduled) return review(scheduled)
    offerEmailTrigger.value = true
    const rule = await inbox.requestAiRuleDraft(text)
    if (rule) review(mailDraft(rule))
  } catch (reason) {
    error.value = reason.message || 'Couldn’t interpret this automation. Please try again.'
  } finally {
    busy.value = false
  }
}

function edit() {
  draft.value = null
  error.value = ''
  offerEmailTrigger.value = false
  nextTick(() => field.value?.focus())
}

async function confirm() {
  if (busy.value || !draft.value || missingChoice.value || props.loading) return
  busy.value = true
  error.value = ''
  try {
    const saved = draft.value.trigger
      ? await jobs.create(draft.value)
      : await inbox.createRule(draft.value)
    if (saved) {
      description.value = ''
      edit()
    } else error.value = 'Couldn’t save this automation. Please try again.'
  } catch {
    error.value = 'Couldn’t save this automation. Please try again.'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <aside aria-labelledby="automation-create">
    <h2 id="automation-create" ref="heading" tabindex="-1">
      {{ draft ? 'Check your automation' : 'Add another in your own words' }}
    </h2>
    <form v-if="!draft" @submit.prevent="interpret">
      <textarea
        ref="field"
        v-model="description"
        aria-labelledby="automation-create"
        maxlength="1000"
        :disabled="busy"
        placeholder="Say when Cookie should act and what you want it to do"
        @input="
          error = '';
          offerEmailTrigger = false
        "
      />
      <button class="primary" type="submit" :disabled="busy || loading">
        {{ busy ? 'Reading…' : 'Create automation' }}
      </button>
    </form>
    <div v-else class="review">
      <template v-if="draft.trigger">
        <strong>{{ jobTrigger(draft, jobs.automations) }}</strong>
        <p v-if="isEventTrigger(draft.trigger)">
          Every new email that passes screening will start a run. Cookie will read its details and
          follow this instruction.
        </p>
        <p v-else>{{ draft.trigger.timeZone }} time</p>
        <p>{{ draft.instruction }}</p>
        <label class="access"
          ><input v-model="draft.useCookieMcp" type="checkbox" :disabled="busy" /> Allow Cookie
          tools</label
        >
      </template>
      <template v-else>
        <strong>{{ mailTrigger(draft) }}</strong>
        <p>{{ mailResult(draft, inbox) }}</p>
        <template v-for="(action, index) in draft.actions" :key="index">
          <label v-if="action.type === 'apply_label'"
            >Label
            <select v-model="action.label_id" :disabled="busy">
              <option disabled :value="null">Choose a label</option>
              <option v-for="label in labels" :key="label.id" :value="label.id">
                {{ label.name }}
              </option>
            </select>
          </label>
          <label v-if="action.type === 'set_category'"
            >Category
            <select v-model="action.category_id" :disabled="busy">
              <option v-for="category in inbox.categories" :key="category.id" :value="category.id">
                {{ category.name }}
              </option>
            </select>
          </label>
        </template>
        <p v-if="missingChoice">Choose an available label or category to continue.</p>
      </template>
      <button
        type="button"
        class="primary"
        :disabled="busy || missingChoice || loading"
        @click="confirm"
      >
        {{ busy ? 'Saving…' : 'Confirm and turn on' }}
      </button>
      <div>
        <button type="button" :disabled="busy" @click="edit">Edit</button>
        <button
          type="button"
          :disabled="busy"
          @click="
            description = '';
            edit()
          "
        >
          Cancel
        </button>
      </div>
    </div>
    <div v-if="error" class="problem">
      <p role="alert">{{ error }}</p>
      <button
        v-if="offerEmailTrigger"
        type="button"
        @click="review(jobDraft(eventTrigger(), description.trim()))"
      >
        Review with an email trigger
      </button>
      <RouterLink to="/automations/new">Advanced setup</RouterLink>
    </div>
  </aside>
</template>

<style scoped>
aside {
  min-width: 0;
  padding: var(--space-3);
  border-radius: var(--radius-panel);
  background: var(--sage);
  overflow-wrap: anywhere;
}
h2 {
  font-size: 20px;
  font-weight: 600;
  line-height: 1.3;
  margin-bottom: 12px;
}
textarea,
select {
  display: block;
  background: var(--bg-card);
  border: 1px solid color-mix(in srgb, var(--text-secondary) 50%, var(--bg-card));
  border-radius: var(--radius-control);
  color: inherit;
  font: inherit;
  width: 100%;
  min-height: var(--target-size);
  padding: var(--space-1);
}
textarea {
  padding: var(--space-2);
  resize: vertical;
  height: 136px;
  line-height: 1.5;
  margin-bottom: var(--space-3);
}
textarea::placeholder {
  color: var(--text-secondary);
  opacity: 1;
}
button,
a {
  background: none;
  color: inherit;
  font: inherit;
  font-size: 14px;
  font-weight: 600;
  border: 0;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  min-height: var(--target-size);
  min-width: var(--target-size);
  border-radius: var(--radius-control);
  padding: 0 var(--space-2);
}
.primary {
  background: var(--cookie-ink);
  color: var(--cookie-paper);
  padding: 0 17px;
}
.primary:hover:not(:disabled) {
  background: var(--cookie-forest);
}
button:disabled {
  cursor: not-allowed;
}
button:not(.primary):hover {
  text-decoration: underline;
}
.review {
  display: grid;
  gap: var(--space-1);
  grid-template-columns: minmax(0, 1fr);
  justify-items: start;
}
.review label {
  width: 100%;
}
.review p {
  white-space: pre-wrap;
}
.access {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  min-height: var(--target-size);
}
.access input {
  width: 18px;
  height: 18px;
}
.problem {
  margin-top: var(--space-2);
}
.problem :is(a, button) {
  text-decoration: underline;
  padding: 0;
  text-align: left;
}
:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
</style>
