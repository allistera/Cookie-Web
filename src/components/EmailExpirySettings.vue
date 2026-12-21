<script setup>
import { computed, onMounted, ref } from 'vue'

import { EMAILS_API_URL } from '../lib/apiWorkers'
import { EXPIRY_TYPES } from '../features/mail/emailExpiry'
import { jsonRequest } from '../lib/jsonRequest'
import { useInboxStore } from '../stores/inbox'
import { useToastStore } from '../stores/toasts'

const ENDPOINT = `${EMAILS_API_URL}/emails/expiry`
const store = useInboxStore()
const toasts = useToastStore()
const generation = store.composeGeneration

const status = ref('loading')
const saved = ref(null)
const draft = ref(null)
const bounds = ref({ minDays: 1, maxDays: 365 })
const saving = ref(false)
const error = ref('')

const lowerFirst = (text) => text.charAt(0).toLowerCase() + text.slice(1)

async function request(method, body) {
  const headers = await store.authHeaders(body ? { 'Content-Type': 'application/json' } : {})
  if (generation !== store.composeGeneration) throw new Error('Account changed')
  const { expiry, minDays, maxDays } = await jsonRequest(ENDPOINT, { method, headers, body })
  if (generation !== store.composeGeneration) throw new Error('Account changed')
  saved.value = expiry
  draft.value = structuredClone(expiry)
  bounds.value = { minDays, maxDays }
}

async function load() {
  status.value = 'loading'
  try {
    await request('GET')
    status.value = 'ready'
  } catch {
    status.value = 'failed'
  }
}
onMounted(load)

// A number input hands back '' while it is empty or half typed.
const isDirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(saved.value))

async function save() {
  const { minDays, maxDays } = bounds.value
  const isValid = ({ days }) => Number.isInteger(days) && days >= minDays && days <= maxDays
  // The days of a type that is off cannot be edited, so never ask for them.
  for (const [id, type] of Object.entries(draft.value)) {
    if (!type.enabled && !isValid(type)) type.days = saved.value[id].days
  }
  if (!Object.values(draft.value).every(isValid)) {
    error.value = `Enter a whole number of days from ${minDays} to ${maxDays}.`
    return
  }
  error.value = ''
  saving.value = true
  try {
    // Only the types changed here, so a setting changed in another tab stays.
    const changed = Object.entries(draft.value).filter(
      ([id, type]) => JSON.stringify(type) !== JSON.stringify(saved.value[id]),
    )
    await request('PUT', { expiry: Object.fromEntries(changed) })
    if (generation === store.composeGeneration) toasts.notify('Email expiry settings saved.')
  } catch {
    error.value = 'Could not save. Please try again.'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="settings-section" data-testid="email-expiry-section">
    <h3 class="settings-section-title">Delete short-lived mail automatically</h3>
    <p class="settings-section-hint">
      Cookie AI recognises these as they arrive, and each one says when it will be deleted. Only
      mail that arrives after you switch a type on is affected. Deleted mail can’t be restored.
    </p>

    <p v-if="status === 'loading'" role="status">Loading settings…</p>
    <p v-else-if="status === 'failed'" role="alert">
      Could not load these settings.
      <button type="button" class="btn btn-text" @click="load">Try again</button>
    </p>
    <form v-else novalidate @submit.prevent="save">
      <div v-for="type in EXPIRY_TYPES" :key="type.id" class="settings-row email-expiry-row">
        <div class="settings-row-text">
          <span>{{ type.label }}</span>
          <small>{{ type.hint }}</small>
        </div>
        <label class="spam-retention-field">
          <span>after</span>
          <input
            v-model.number="draft[type.id].days"
            class="label-input email-expiry-days"
            type="number"
            inputmode="numeric"
            :min="bounds.minDays"
            :max="bounds.maxDays"
            step="1"
            :disabled="saving || !draft[type.id].enabled"
            :aria-label="`Days to keep ${lowerFirst(type.label)}`"
          />
          <span>{{ draft[type.id].days === 1 ? 'day' : 'days' }}</span>
        </label>
        <input
          v-model="draft[type.id].enabled"
          type="checkbox"
          class="settings-switch"
          :disabled="saving"
          :aria-label="`Delete ${lowerFirst(type.label)}`"
        />
      </div>
      <p class="settings-section-hint email-expiry-kept">
        Never deleted: starred or snoozed mail, anything in Paper Trail, mail with a private note,
        conversations you have replied to, and anything you choose to keep.
      </p>
      <button class="btn btn-primary" type="submit" :disabled="saving || !isDirty">Save</button>
      <p v-if="error" class="settings-error" role="alert">{{ error }}</p>
    </form>
  </section>
</template>
