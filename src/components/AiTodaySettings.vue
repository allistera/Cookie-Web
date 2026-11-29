<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useInboxStore } from '../stores/inbox'
import { cloneEnrichmentSettings, enrichmentModelOptions } from '../lib/enrichmentSettings'

// Settings > AI Today: the model the rebuild uses. When it runs is the AI
// Today Refresh automation's schedule, set in Automations. The stored
// schedule is still sent back unchanged with every save, because the
// Worker checks the whole settings object.
const store = useInboxStore()
const draft = reactive(cloneEnrichmentSettings(store.enrichmentSettings))
const loading = ref(false)
const saving = ref(false)
const error = ref('')

watch(
  () => store.enrichmentSettings,
  (saved) => Object.assign(draft, cloneEnrichmentSettings(saved)),
)

const dirty = computed(() => draft.model !== store.enrichmentSettings.model)
const selectedModel = computed(() =>
  enrichmentModelOptions.find(({ value }) => value === draft.model),
)

async function load() {
  loading.value = true
  error.value = ''
  try {
    await store.loadEnrichmentSettings()
  } catch {
    error.value = 'Could not load AI Today settings. Please retry.'
  } finally {
    loading.value = false
  }
}

async function save() {
  saving.value = true
  error.value = ''
  try {
    await store.saveEnrichmentSettings(cloneEnrichmentSettings(draft))
    store.notify('AI Today settings saved.')
  } catch {
    error.value = 'Could not save. Your changes have not been applied. Please try again.'
  } finally {
    saving.value = false
  }
}

onMounted(load)
</script>

<template>
  <section class="settings-section" data-testid="ai-today-settings-section">
    <h3 class="settings-section-title">AI Today</h3>
    <p class="settings-section-hint">
      Choose the model Cookie uses to rebuild your email analysis, inbox triage and news.
    </p>

    <form class="ai-today-settings" @submit.prevent="save">
      <fieldset :disabled="loading || saving || !store.enrichmentSettingsLoaded">
        <label class="ai-today-field">
          <span>Model</span>
          <select v-model="draft.model" aria-label="AI Today model">
            <option
              v-for="option in enrichmentModelOptions"
              :key="option.value"
              :value="option.value"
            >
              {{ option.label }}
            </option>
          </select>
          <small>{{ selectedModel?.hint }}</small>
        </label>

        <p class="ai-today-schedule-note">
          The schedule is set in
          <router-link to="/automations">Automations</router-link>, as the AI Today Refresh
          automation.
        </p>
      </fieldset>

      <button
        class="btn btn-primary"
        type="submit"
        :disabled="loading || saving || !store.enrichmentSettingsLoaded || !dirty"
      >
        {{ saving ? 'Saving…' : 'Save' }}
      </button>
    </form>
    <p v-if="error" class="settings-error" role="alert">{{ error }}</p>
    <button
      v-if="error && !store.enrichmentSettingsLoaded"
      class="btn btn-secondary"
      data-testid="retry-ai-today-settings"
      :disabled="loading"
      @click="load"
    >
      Retry
    </button>
  </section>
</template>

<style scoped>
.ai-today-settings > fieldset {
  display: grid;
  gap: 24px;
  margin: 22px 0;
  padding: 0;
  border: 0;
}
.ai-today-field {
  display: grid;
  gap: 7px;
}
.ai-today-field select {
  max-width: 340px;
  min-height: 40px;
  padding: 8px 10px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  color: var(--text-primary);
  background: var(--bg-input);
}
.ai-today-field small,
.ai-today-schedule-note {
  color: var(--text-secondary);
}
.ai-today-schedule-note {
  margin: 0;
}
.ai-today-schedule-note a {
  color: var(--accent);
}
</style>
