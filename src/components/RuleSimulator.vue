<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useInboxStore } from '../stores/inbox'

const props = defineProps({
  draft: Object,
  isAi: Boolean,
  // The draft's actions as the rules list summarises them (lib/ruleActions).
  actionSummaries: { type: Array, default: () => [] },
  validationError: String,
  saving: Boolean,
})

const store = useInboxStore()
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const preview = ref(null)
const busy = ref(false)
const error = ref('')
let request

function cancel() {
  request?.abort()
  request = null
  busy.value = false
}

// A result belongs only to the exact draft shown. Discard even responses that
// arrived while the request was being cancelled or the editor was closing.
watch(
  () => props.draft,
  () => {
    cancel()
    preview.value = null
    error.value = ''
  },
)
onBeforeUnmount(cancel)

async function run(more = false) {
  if (!props.draft || busy.value || props.saving) return
  const previous = more ? preview.value : null
  const controller = new AbortController()
  request = controller
  busy.value = true
  error.value = ''
  if (!more) preview.value = null
  try {
    const page = await store.previewRule(props.draft, previous?.nextCursor, controller.signal)
    if (controller.signal.aborted || !page) return
    const matches = [...(previous?.matches ?? []), ...page.matches]
    preview.value = {
      matches,
      nextCursor: page.nextCursor,
      checked: (previous?.checked ?? 0) + (page.checked ?? 0),
      total: props.isAi ? matches.length : (previous?.total ?? page.total),
      affected: props.isAi
        ? matches.filter((m) => !m.alreadyApplied).length
        : (previous?.affected ?? page.affected),
    }
  } catch (err) {
    if (!controller.signal.aborted) {
      error.value = err.userMessage || 'Could not preview this rule. Please try again.'
    }
  } finally {
    if (request === controller) {
      request = null
      busy.value = false
    }
  }
}

const summary = computed(() => {
  if (!preview.value) return ''
  const { checked, total, affected } = preview.value
  if (props.isAi && !checked) return 'No received emails to check.'
  const count = props.isAi
    ? `${total} of ${checked} checked email${checked === 1 ? '' : 's'} matched`
    : `${total} matching email${total === 1 ? '' : 's'}`
  if (!total) return props.isAi ? count : 'No matching emails.'
  return `${count} · ${affected} would change`
})
</script>

<template>
  <section class="rule-simulator" aria-label="Rule simulator">
    <div class="sim-header">
      <div>
        <h4>Rule simulator</h4>
        <p>Previewing leaves your mail unchanged. Enabled rules apply to new mail only.</p>
      </div>
      <button v-if="busy" type="button" class="btn btn-secondary" @click="cancel">
        Stop preview
      </button>
      <button
        v-else
        type="button"
        class="btn btn-secondary"
        :disabled="saving || !draft"
        @click="run()"
      >
        <span class="material-symbols-outlined" aria-hidden="true">search</span>
        {{ preview ? 'Refresh preview' : 'Preview matches' }}
      </button>
    </div>
    <p v-if="isAi">
      Cookie checks up to 5 emails at a time, newest first. It sends your prompt, the sender
      address, subject and up to 12,000 characters of each email to OpenAI. Results are estimates.
    </p>
    <p v-if="validationError">{{ validationError }}</p>
    <p v-if="busy || preview" role="status" class="sim-summary">
      {{ busy ? 'Checking emails…' : summary }}
    </p>
    <p v-if="preview" class="sim-scope">
      Includes Done and Snoozed. Skips sent, deleted, blocked, held and spam mail.
    </p>
    <ul v-if="preview?.matches.length" tabindex="0" aria-label="Preview results">
      <li v-for="mail of preview.matches" :key="mail.id">
        <div class="sim-row">
          <strong>{{ mail.fromName || mail.fromAddress }}</strong>
          <time :datetime="mail.sentAt">{{ date.format(new Date(mail.sentAt)) }}</time>
        </div>
        <span v-if="mail.fromName">{{ mail.fromAddress }}</span>
        <div class="sim-subject">{{ mail.subject || '(No subject)' }}</div>
        <span v-if="mail.snippet">{{ mail.snippet }}</span>
        <span class="sim-outcome" :class="{ applied: mail.alreadyApplied }">
          {{ mail.alreadyApplied ? 'Already applied' : 'Would apply' }}
          <span v-for="(summary, index) of actionSummaries" :key="index" class="sim-action">{{
            summary
          }}</span>
        </span>
        <span v-if="mail.paper_trail" class="sim-paper-trail">won't expire: Paper Trail</span>
      </li>
    </ul>
    <p v-if="error" class="sim-error" role="alert">{{ error }}</p>
    <button
      v-if="preview?.nextCursor"
      type="button"
      class="btn btn-secondary"
      :disabled="busy || saving"
      @click="run(true)"
    >
      {{ isAi ? 'Check up to 5 more' : 'Show more matches' }}
    </button>
  </section>
</template>

<style scoped>
.rule-simulator {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  padding: 14px;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  font-size: 13px;
  line-height: 1.45;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}
.sim-header,
.sim-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.sim-header {
  flex-wrap: wrap;
}
.sim-header > div {
  flex: 1 1 240px;
}
h4,
strong,
.sim-summary {
  color: var(--text-primary);
  font-weight: 600;
}
h4 {
  font-size: 14px;
  margin-bottom: 3px;
}
.sim-scope {
  margin-top: -6px;
  font-size: 12px;
}
.rule-simulator > button {
  justify-self: center;
}
ul {
  list-style: none;
  border-block: 1px solid var(--border-color);
  overflow-y: auto;
  max-height: min(340px, 45vh);
}
li {
  padding: 12px 0;
  font-size: 12px;
}
li + li {
  border-top: 1px solid var(--border-color);
}
time {
  flex: none;
}
.sim-subject {
  margin-top: 4px;
  color: var(--text-primary);
  font-size: 13px;
}
.sim-outcome {
  display: block;
  width: fit-content;
  max-width: 100%;
  margin-top: 6px;
  border-radius: 5px;
  padding: 2px 6px;
  color: var(--accent-hover);
  background: var(--accent-soft);
}
.sim-action::before {
  content: ' · ';
}
.sim-paper-trail {
  display: block;
  margin-top: 4px;
  font-size: 12px;
}
.applied {
  background: var(--bg-input);
  color: var(--text-secondary);
}
.sim-error {
  color: var(--danger);
}
</style>
