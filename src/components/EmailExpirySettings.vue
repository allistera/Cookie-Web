<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { useInboxStore } from '../stores/inbox'
import { EMAILS_API_URL } from '../lib/apiWorkers'

const store = useInboxStore()
const rules = [
  {
    key: 'codes',
    title: 'Verification codes',
    hint: 'One-time passcodes and sign-in codes',
    days: 1,
  },
  {
    key: 'promotions',
    title: 'Promotions',
    hint: 'Mail in Promotions and recognised sale offers',
    days: 30,
  },
  {
    key: 'links',
    title: 'Temporary links',
    hint: 'Sign-in, verification and password reset links',
    days: 3,
  },
]
const saved = ref(null)
const draft = reactive({})
const busy = ref(false)
const error = ref('')
const dirty = computed(
  () => saved.value && rules.some(({ key }) => draft[key] !== (saved.value[key] || null)),
)
const valid = (days) => Number.isInteger(days) && days >= 0 && days <= 365

async function request(save = false) {
  if (busy.value) return
  const generation = store.composeGeneration
  error.value = ''
  if (
    save &&
    !rules.every(({ key }) => draft[key] === null || (valid(draft[key]) && draft[key] > 0))
  ) {
    error.value = 'Enter a whole number from 1 to 365 for each enabled rule.'
    return
  }
  busy.value = true
  try {
    const headers = await store.authHeaders(save ? { 'Content-Type': 'application/json' } : {})
    if (generation !== store.composeGeneration) return
    const response = await fetch(
      `${EMAILS_API_URL}/emails/expiry`,
      save
        ? {
            method: 'PUT',
            headers,
            body: JSON.stringify({
              emailExpiry: Object.fromEntries(rules.map(({ key }) => [key, draft[key] ?? 0])),
            }),
          }
        : { headers },
    )
    if (!response.ok) throw new Error('Expiry request failed')
    const { emailExpiry } = await response.json()
    if (generation !== store.composeGeneration) return
    if (!rules.every(({ key }) => valid(emailExpiry?.[key]))) throw new Error('Invalid settings')
    saved.value = emailExpiry
    for (const { key } of rules) draft[key] = emailExpiry[key] || null
    if (save) {
      // A cached body may now have a different deadline, or none at all.
      store.messageBodies.clear()
      store.notify('Email expiry saved.')
    }
  } catch {
    if (generation === store.composeGeneration)
      error.value = save
        ? 'Could not save email expiry. Please try again.'
        : 'Could not load email expiry.'
  } finally {
    if (generation === store.composeGeneration) busy.value = false
  }
}

watch(
  () => store.composeGeneration,
  () => {
    busy.value = false
    saved.value = null
    void request()
  },
  { immediate: true },
)
</script>

<template>
  <section class="settings-section" data-testid="email-expiry">
    <h3 class="settings-section-title">Automatically delete short-lived email</h3>
    <p class="settings-section-hint">
      Choose how long to keep each type of email. Existing matches get the full period when you
      enable or change a rule. New messages count from arrival.
    </p>
    <form v-if="saved" @submit.prevent="request(true)">
      <div v-for="rule in rules" :key="rule.key" class="expiry-row">
        <label class="expiry-toggle">
          <input
            type="checkbox"
            :aria-label="rule.title"
            :checked="draft[rule.key] !== null"
            :disabled="busy"
            @change="draft[rule.key] = $event.target.checked ? rule.days : null"
          />
          <span>{{ rule.title }}<small>{{ rule.hint }}</small></span>
        </label>
        <label v-if="draft[rule.key] !== null" class="spam-retention-field">
          Delete after
          <input
            v-model="draft[rule.key]"
            :aria-label="`Days to keep ${rule.title.toLowerCase()}`"
            class="label-input spam-retention-input"
            type="number"
            inputmode="numeric"
            required
            min="1"
            max="365"
            step="1"
            :disabled="busy"
          />
          {{ draft[rule.key] === 1 ? 'day' : 'days' }}
        </label>
        <span v-else class="expiry-off">Off</span>
      </div>
      <p class="settings-section-hint">
        Star a message or mark it Done to keep it. Important mail, Paper Trail records and messages
        with attachments are protected. Expired messages are deleted automatically, even if unread.
      </p>
      <button type="submit" class="btn btn-primary" :disabled="busy || !dirty">Save</button>
    </form>
    <p v-else-if="busy" role="status">Loading email expiry…</p>
    <p v-if="error" class="settings-error" role="alert">
      {{ error }}
      <button v-if="!saved" class="btn btn-text" type="button" @click="request()">Try again</button>
    </p>
  </section>
</template>

<style scoped>
.expiry-row,
.expiry-toggle {
  display: flex;
  gap: 12px;
  align-items: center;
}
.expiry-row {
  flex-wrap: wrap;
  justify-content: space-between;
  padding: 16px 0;
  border-top: 1px solid var(--border-color);
}
.expiry-row:last-of-type {
  margin-bottom: 16px;
  border-bottom: 1px solid var(--border-color);
}
.expiry-toggle {
  cursor: pointer;
  font-weight: 500;
}
.expiry-toggle small,
.expiry-off {
  display: block;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 400;
}
.expiry-toggle small {
  margin-top: 3px;
}
</style>
