<script setup>
import { computed, inject, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'

import {
  CONNECTION_GROUPS,
  customConnectionCard,
} from '../features/automations/automationConnections'
import { automationConnectionRoute } from '../features/automations/automations'
import { searchTemplateGroups } from '../features/automations/automationTemplates'
import { MCP_CONNECTIONS, mcpConnections } from '../features/automations/mcpConnections'
import AutomationsGallery from './AutomationsGallery.vue'

// A directory of the services Cookie connects to, plus any custom MCP servers
// the person added by HTTPS address.
const router = useRouter()
const api = inject(MCP_CONNECTIONS, mcpConnections)

const query = ref('')
const customConnections = ref([])
const showAddForm = ref(false)
const customUrl = ref('')
const customName = ref('')
const adding = ref(false)
const addError = ref('')

const allGroups = computed(() => {
  if (!customConnections.value.length) return CONNECTION_GROUPS
  return [
    ...CONNECTION_GROUPS,
    {
      id: 'custom',
      title: 'Custom',
      description: 'Remote MCP servers you added by address.',
      connections: customConnections.value.map(customConnectionCard),
    },
  ]
})

const groups = computed(() =>
  searchTemplateGroups(query.value, allGroups.value, 'connections').map((group) => ({
    ...group,
    cards: group.connections,
  })),
)

async function loadCustomConnections() {
  if (!api?.listConnections) return
  try {
    const list = await api.listConnections()
    customConnections.value = (list ?? []).filter((item) => item.custom)
  } catch {
    // Keep the built-in directory usable even if the list cannot be read.
  }
}

function toggleAddForm() {
  showAddForm.value = !showAddForm.value
  addError.value = ''
}

async function addCustom() {
  if (adding.value || !customUrl.value.trim()) return
  adding.value = true
  addError.value = ''
  try {
    const created = await api.addCustomServer({
      name: customName.value.trim(),
      url: customUrl.value.trim(),
    })
    customConnections.value = [
      ...customConnections.value.filter((item) => item.server !== created.server),
      {
        server: created.server,
        name: created.name,
        url: created.url,
        custom: true,
        auth: created.auth,
        connected: created.connected,
      },
    ]
    customUrl.value = ''
    customName.value = ''
    showAddForm.value = false
    await router.push(automationConnectionRoute(created.server))
  } catch (error) {
    addError.value = error.userMessage ?? 'Could not add that MCP server. Try again.'
  } finally {
    adding.value = false
  }
}

onMounted(loadCustomConnections)
</script>

<template>
  <AutomationsGallery
    v-model:query="query"
    data-testid="automations-connections"
    heading="Connections"
    intro="Choose which services to use in your automations, or connect any remote MCP server by its address."
    noun="connections"
    :groups="groups"
  >
    <template #header>
      <div class="custom-mcp-bar">
        <button
          type="button"
          class="btn btn-secondary"
          data-testid="add-custom-mcp-toggle"
          :aria-expanded="showAddForm"
          @click="toggleAddForm"
        >
          <span class="material-symbols-outlined" aria-hidden="true">add</span>
          Add custom MCP server
        </button>
      </div>

      <form
        v-if="showAddForm"
        class="custom-mcp-form"
        data-testid="add-custom-mcp-form"
        @submit.prevent="addCustom"
      >
        <div class="custom-mcp-fields">
          <div class="custom-mcp-field">
            <label for="custom-mcp-url">Server address</label>
            <input
              id="custom-mcp-url"
              v-model="customUrl"
              class="field"
              type="url"
              maxlength="500"
              placeholder="https://mcp.example.com/mcp"
              autocomplete="off"
              required
            />
          </div>
          <div class="custom-mcp-field">
            <label for="custom-mcp-name">Name (optional)</label>
            <input
              id="custom-mcp-name"
              v-model="customName"
              class="field"
              type="text"
              maxlength="80"
              placeholder="Linear, Notion, Internal Docs..."
              autocomplete="off"
            />
          </div>
        </div>
        <p class="custom-mcp-hint">
          Enter a public <code>https://</code> MCP endpoint. Cookie detects whether it uses OAuth,
          an access token, or no sign-in.
        </p>
        <p v-if="addError" class="custom-mcp-error" role="alert">{{ addError }}</p>
        <div class="custom-mcp-actions">
          <button type="button" class="btn btn-secondary" :disabled="adding" @click="toggleAddForm">
            Cancel
          </button>
          <button type="submit" class="btn btn-primary" :disabled="adding || !customUrl.trim()">
            {{ adding ? 'Checking server...' : 'Add server' }}
          </button>
        </div>
      </form>
    </template>
  </AutomationsGallery>
</template>

<style scoped>
.custom-mcp-bar {
  margin-top: 14px;
}

.custom-mcp-bar .btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.custom-mcp-bar .material-symbols-outlined {
  font-size: 18px;
}

.custom-mcp-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 14px;
  padding: 18px 20px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background-color: var(--bg-card);
}

.custom-mcp-fields {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
  gap: 12px;
}

.custom-mcp-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.custom-mcp-field label {
  font-size: 13px;
  font-weight: 600;
}

.custom-mcp-hint,
.custom-mcp-error {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
}

.custom-mcp-hint {
  color: var(--text-secondary);
}

.custom-mcp-hint code {
  font-family: var(--font-mono);
  font-size: 12px;
}

.custom-mcp-error {
  color: var(--danger);
}

.custom-mcp-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}

@media (max-width: 760px) {
  .custom-mcp-fields {
    grid-template-columns: 1fr;
  }
}
</style>
