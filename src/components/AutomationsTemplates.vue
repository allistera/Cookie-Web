<script setup>
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'

import { NEW_AUTOMATION_SECTION, automationRoute } from '../lib/automations'
import { TEMPLATE_APPS, searchTemplateGroups } from '../lib/automationTemplates'
import AutomationsGallery from './AutomationsGallery.vue'

// A gallery of automation ideas. The list is hard-coded: a card, the
// questions button and the prompt box all lead to Create Automation, where
// any idea can be written as an AI Task.
const router = useRouter()
const createRoute = automationRoute(NEW_AUTOMATION_SECTION)

// A card opens Create Automation filled in from its template's starting point.
function templateRoute(template) {
  return template.job ? { path: createRoute, query: { job: template.job } } : createRoute
}

const query = ref('')
const groups = computed(() =>
  searchTemplateGroups(query.value).map((group) => ({
    ...group,
    cards: group.templates.map((template) => ({
      ...template,
      icons: template.apps.map((app) => TEMPLATE_APPS[app]),
      to: templateRoute(template),
    })),
  })),
)

const prompt = ref('')
function submitPrompt() {
  if (prompt.value.trim()) router.push(createRoute)
}
</script>

<template>
  <AutomationsGallery
    v-model:query="query"
    data-testid="automations-templates"
    heading="Find an automation that works for you"
    intro="Be inspired by these ideas, or create your own."
    noun="ideas"
    :groups="groups"
  >
    <template #header>
      <router-link class="templates-questions" :to="createRoute">
        Not sure what to automate? Answer a few questions
      </router-link>
    </template>

    <!-- Floats over the foot of the page, as the question box does in Chat. -->
    <form class="templates-prompt" @submit.prevent="submitPrompt">
      <label class="visually-hidden" for="templatesPrompt">Describe an automation</label>
      <input
        id="templatesPrompt"
        v-model="prompt"
        type="text"
        placeholder="Describe an automation you'd like to create or ask a question"
      />
      <button type="submit" aria-label="Create automation" :disabled="!prompt.trim()">
        <span class="material-symbols-outlined" aria-hidden="true">arrow_upward</span>
      </button>
    </form>
  </AutomationsGallery>
</template>

<style scoped>
.templates-questions {
  display: inline-flex;
  align-items: center;
  height: 34px;
  padding: 0 14px;
  border-radius: 8px;
  background-color: var(--bg-input);
  color: var(--text-primary);
  font-size: 14px;
  font-weight: 600;
  text-decoration: none;
}

.templates-questions:hover,
.templates-questions:focus-visible {
  background-color: var(--bg-hover);
}

.templates-prompt {
  position: absolute;
  left: 50%;
  bottom: 20px;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 8px;
  width: min(640px, calc(100% - 32px));
  padding: 6px 6px 6px 18px;
  border: 1px solid var(--border-color);
  border-radius: 26px;
  background-color: var(--bg-card);
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.14);
}

.templates-prompt:focus-within {
  border-color: var(--accent);
}

.templates-prompt input {
  flex: 1;
  min-width: 0;
  height: 36px;
  border: 0;
  outline: 0;
  background: none;
  color: var(--text-primary);
  font: inherit;
  font-size: 14px;
}

.templates-prompt button {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border: 0;
  border-radius: 50%;
  background-color: var(--accent);
  color: #ffffff;
  cursor: pointer;
}

.templates-prompt button:disabled {
  background-color: var(--bg-input);
  color: var(--text-secondary);
  cursor: default;
}

.templates-prompt .material-symbols-outlined {
  font-size: 18px;
}
</style>
