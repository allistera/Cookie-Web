<script setup>
import { computed, inject, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import {
  automationConnection,
  customConnectionCard,
  isCustomConnectionId,
} from '../features/automations/automationConnections'
import { formatMoment, localTimeZone } from '../features/automations/automationJobs'
import {
  AUTOMATION_SECTIONS,
  automationConnectionRoute,
  automationRoute,
} from '../features/automations/automations'
import { NAVIGATE_TO, navigateTo as leaveTo } from '../lib/externalNavigation'
import { MCP_CONNECTIONS, mcpConnections } from '../features/automations/mcpConnections'

// One connection's details: whether Cookie is signed in to the MCP server,
// the way to sign in (the server's own OAuth sign-in when it offers one
// Cookie can use, a pasted token otherwise) and the tools the server offers.
//
// A sign-in leaves Cookie for the service and comes back to this page as
// ?code=...&state=..., which is handed to the Worker and then swapped for the
// connection's own address.
const route = useRoute()
const router = useRouter()
const navigateTo = inject(NAVIGATE_TO, leaveTo)
const api = inject(MCP_CONNECTIONS, mcpConnections)

const connectionsRoute = automationRoute(
  AUTOMATION_SECTIONS.find((section) => section.id === 'connections'),
)
const query = (name) => String(route.query[name] ?? '')
const isCallback = Boolean(query('state') && (query('code') || query('error')))
const serverId = computed(() => query('id'))
const builtInEntry = computed(() => automationConnection(serverId.value))
const isCustomId = computed(() => !builtInEntry.value && isCustomConnectionId(serverId.value))

// What the Worker says about the connection; null until it has answered.
const connection = ref(null)
const loadError = ref('')
const notFound = ref(false)
// The one request under way: 'load', 'finish', 'connect', 'token', 'disconnect', 'remove'.
const busy = ref('')
const actionError = ref('')
const token = ref('')
// The tool list starts folded.
const showTools = ref(false)

const entry = computed(() => {
  if (builtInEntry.value) return builtInEntry.value
  if (connection.value?.custom) return customConnectionCard(connection.value)
  return null
})
const hasValidTarget = computed(() =>
  Boolean(builtInEntry.value || (isCustomId.value && !notFound.value)),
)

const signInLabel = computed(() => `Connect to ${entry.value?.title ?? ''}`)
const connectedText = computed(() => {
  const since = formatMoment(connection.value?.connectedAt, localTimeZone())
  return since ? `Connected since ${since}.` : 'Connected.'
})
const methodText = computed(() => {
  if (!connection.value) return ''
  if (connection.value.auth === 'oauth') return `Sign-in at ${entry.value?.title ?? ''} (OAuth)`
  if (connection.value.auth === 'token') return 'Access token'
  return 'No sign-in needed'
})

async function load() {
  busy.value = 'load'
  loadError.value = ''
  notFound.value = false
  try {
    connection.value = await api.readConnection(serverId.value)
  } catch (error) {
    if (error.status === 404) {
      notFound.value = true
    } else {
      loadError.value = error.userMessage ?? 'The connection could not be read.'
    }
  } finally {
    busy.value = ''
  }
}

// What a sign-in came back with. Whatever comes of it, the code and state
// leave the address bar: they are good for one use.
async function finish() {
  if (query('error')) {
    loadError.value = 'The sign-in was cancelled, so nothing was connected.'
    return
  }
  busy.value = 'finish'
  try {
    const server = await api.finishSignIn(query('state'), query('code'))
    await router.replace(automationConnectionRoute(server))
  } catch (error) {
    loadError.value = error.userMessage ?? 'The sign-in could not be finished. Start again.'
  } finally {
    busy.value = ''
  }
}

async function connect() {
  busy.value = 'connect'
  actionError.value = ''
  try {
    navigateTo(await api.startSignIn(entry.value.id))
  } catch (error) {
    actionError.value = error.userMessage ?? 'The sign-in could not be started. Try again.'
    busy.value = ''
  }
}

async function saveToken() {
  busy.value = 'token'
  actionError.value = ''
  try {
    connection.value = await api.saveConnectionToken(entry.value.id, token.value.trim())
    token.value = ''
  } catch (error) {
    actionError.value = error.userMessage ?? 'The token could not be saved. Try again.'
  } finally {
    busy.value = ''
  }
}

async function disconnect() {
  busy.value = 'disconnect'
  actionError.value = ''
  try {
    await api.deleteConnection(entry.value.id)
    await load()
  } catch (error) {
    actionError.value = error.userMessage ?? 'The connection could not be removed. Try again.'
    busy.value = ''
  }
}

async function removeCustom() {
  if (!connection.value?.custom) return
  if (
    !window.confirm(
      `Remove “${connection.value.name}”? Automations using it will no longer receive its tools.`,
    )
  ) {
    return
  }
  busy.value = 'remove'
  actionError.value = ''
  try {
    await api.removeCustomServer(connection.value.server)
    await router.push(connectionsRoute)
  } catch (error) {
    actionError.value = error.userMessage ?? 'The server could not be removed. Try again.'
    busy.value = ''
  }
}

onMounted(() => {
  if (isCallback) finish()
  else if (builtInEntry.value || isCustomId.value) load()
})
</script>

<template>
  <div class="connection-page page page-column" data-testid="automations-connection">
    <router-link class="connection-back" :to="connectionsRoute">
      <span class="material-symbols-outlined" aria-hidden="true">arrow_back</span>
      Connections
    </router-link>

    <template v-if="isCallback">
      <h1 class="page-title">Finishing the sign-in</h1>
      <p v-if="loadError" class="connection-problem" role="alert">{{ loadError }}</p>
      <p v-else class="connection-note" role="status">One moment...</p>
    </template>

    <template v-else-if="!hasValidTarget">
      <h1 class="page-title">Connection not found</h1>
      <p class="connection-note">Choose one from Connections.</p>
    </template>

    <template v-else>
      <header v-if="entry" class="connection-header">
        <span class="connection-icon">
          <span class="material-symbols-outlined" aria-hidden="true">{{
            entry.icons[0].icon
          }}</span>
        </span>
        <div>
          <h1 class="page-title">{{ entry.title }}</h1>
          <p>{{ entry.description }}</p>
        </div>
      </header>

      <p v-if="loadError" class="connection-problem" role="alert">
        {{ loadError }}
        <button type="button" class="connection-link" @click="load">Try again</button>
      </p>
      <p v-else-if="!connection" class="connection-note" role="status">Loading...</p>

      <template v-else>
        <section class="connection-card" aria-labelledby="connection-status">
          <h2 id="connection-status" class="section-title">Connection</h2>

          <template v-if="entry.builtIn">
            <p class="connection-state">
              <span class="connection-dot is-on" aria-hidden="true"></span>
              Available through your Cookie account.
            </p>
            <p class="connection-note">
              Cookie is selected by default. You can turn it off under MCP Connections in any
              automation’s settings.
            </p>
          </template>
          <template v-else-if="connection.auth === 'none'">
            <p class="connection-state">
              <span class="connection-dot is-on" aria-hidden="true"></span>
              This server needs no sign-in.
            </p>
            <p v-if="connection.toolsError" class="connection-problem" role="alert">
              {{ connection.toolsError }}
            </p>
          </template>
          <template v-else-if="connection.connected">
            <p class="connection-state">
              <span class="connection-dot is-on" aria-hidden="true"></span>
              {{ connectedText }}
            </p>
            <p v-if="connection.toolsError" class="connection-problem" role="alert">
              {{ connection.toolsError }}
            </p>
          </template>
          <p v-else class="connection-state">
            <span class="connection-dot" aria-hidden="true"></span>
            Not connected.
          </p>

          <p v-if="!connection.configured && connection.auth !== 'none'" class="connection-note">
            Connections are not switched on for this deployment yet, so signing in is unavailable.
          </p>
          <template v-else-if="connection.auth === 'oauth'">
            <p v-if="!connection.connected" class="connection-note">
              You sign in at {{ entry.title }} and choose what Cookie may do. Cookie never sees your
              password.
            </p>
            <div class="connection-actions">
              <button
                v-if="!connection.connected || connection.toolsError"
                type="button"
                class="btn btn-primary"
                :disabled="Boolean(busy)"
                @click="connect"
              >
                {{ connection.connected ? 'Connect again' : signInLabel }}
              </button>
              <button
                v-if="connection.connected"
                type="button"
                class="btn btn-secondary"
                :disabled="Boolean(busy)"
                @click="disconnect"
              >
                Disconnect
              </button>
            </div>
          </template>
          <template v-else-if="connection.auth === 'token'">
            <form
              v-if="!connection.connected || connection.toolsError"
              class="connection-token"
              @submit.prevent="saveToken"
            >
              <label for="connection-token">Access token</label>
              <p class="connection-note">
                {{ entry.title }} offers no sign-in Cookie can use, so paste an access token from
                your {{ entry.title }} account. Cookie stores it encrypted and never shows it again.
              </p>
              <div class="connection-token-row">
                <input
                  id="connection-token"
                  class="field"
                  v-model="token"
                  type="password"
                  maxlength="500"
                  autocomplete="off"
                  required
                />
                <button
                  type="submit"
                  class="btn btn-primary"
                  :disabled="Boolean(busy) || !token.trim()"
                >
                  Save token
                </button>
              </div>
            </form>
            <div v-if="connection.connected" class="connection-actions">
              <button
                type="button"
                class="btn btn-secondary"
                :disabled="Boolean(busy)"
                @click="disconnect"
              >
                Disconnect
              </button>
            </div>
          </template>

          <p v-if="actionError" class="connection-problem" role="alert">{{ actionError }}</p>
        </section>

        <section class="connection-card" aria-labelledby="connection-tools">
          <h2 id="connection-tools" class="section-title">
            Tools<template v-if="connection.tools"> ({{ connection.tools.length }})</template>
          </h2>
          <p v-if="entry.builtIn" class="connection-note">
            Tools available when Cookie is selected in an automation’s settings.
          </p>
          <p v-else class="connection-note">
            What {{ entry.title }}’s MCP server offers. An automation is given these once
            {{ entry.title }} is ticked under MCP Connections in its settings.
          </p>
          <!-- A server can offer dozens, so the list stays folded until asked for. -->
          <button
            v-if="connection.tools?.length"
            type="button"
            class="connection-toggle"
            :aria-expanded="showTools"
            aria-controls="connection-tool-list"
            @click="showTools = !showTools"
          >
            <span class="material-symbols-outlined" aria-hidden="true">{{
              showTools ? 'keyboard_arrow_down' : 'keyboard_arrow_right'
            }}</span>
            {{ showTools ? 'Hide tools' : 'Show tools' }}
          </button>
          <ul
            v-if="connection.tools?.length && showTools"
            id="connection-tool-list"
            class="connection-tools"
          >
            <li v-for="tool in connection.tools" :key="tool.name">
              <div class="connection-tool-head">
                <code>{{ tool.name }}</code>
                <span class="connection-badge" :class="{ 'is-read': tool.readOnly }">{{
                  tool.readOnly ? 'Read only' : 'Makes changes'
                }}</span>
              </div>
              <p v-if="tool.title">{{ tool.title }}</p>
              <p v-if="tool.description" class="connection-tool-text">{{ tool.description }}</p>
            </li>
          </ul>
          <p v-else-if="connection.tools && !connection.tools.length" class="connection-note">
            This server offers no tools.
          </p>
          <p
            v-else-if="!connection.connected && connection.auth !== 'none'"
            class="connection-note"
          >
            Connect to see the tools: {{ entry.title }} lists them only to a signed-in account.
          </p>
        </section>

        <section v-if="!entry.builtIn" class="connection-card" aria-labelledby="connection-server">
          <h2 id="connection-server" class="section-title">Server</h2>
          <dl class="connection-details">
            <div>
              <dt>Address</dt>
              <dd>
                <code>{{ connection.url }}</code>
              </dd>
            </div>
            <div>
              <dt>Sign-in</dt>
              <dd>{{ methodText }}</dd>
            </div>
          </dl>
          <p v-if="entry.elsewhere" class="connection-note">
            {{ entry.elsewhere.text }}
            <router-link class="connection-link" :to="entry.elsewhere.to">{{
              entry.elsewhere.label
            }}</router-link>
          </p>
          <div v-if="connection.custom" class="connection-actions">
            <button
              type="button"
              class="btn btn-secondary"
              data-testid="remove-custom-mcp"
              :disabled="Boolean(busy)"
              @click="removeCustom"
            >
              Remove server
            </button>
          </div>
        </section>
      </template>
    </template>
  </div>
</template>

<style scoped>
.connection-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  font-size: 14px;
  line-height: 1.6;
}

.connection-back {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text-secondary);
  font-size: 13px;
  text-decoration: none;
}

.connection-back:hover,
.connection-back:focus-visible {
  color: var(--text-primary);
}

.connection-back .material-symbols-outlined {
  font-size: 18px;
}

.connection-header {
  display: flex;
  align-items: flex-start;
  gap: 14px;
}

.connection-header p {
  margin: 0;
  color: var(--text-secondary);
}

.connection-icon {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border: 1px solid var(--border-color);
  border-radius: 10px;
}

.connection-icon .material-symbols-outlined {
  font-size: 22px;
  color: var(--text-blue);
}

.connection-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 20px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
}

.connection-note,
.connection-state,
.connection-problem {
  margin: 0;
}

.connection-note {
  color: var(--text-secondary);
}

.connection-problem {
  color: var(--danger);
}

.connection-state {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
}

.connection-dot {
  flex-shrink: 0;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background-color: var(--text-secondary);
}

.connection-dot.is-on {
  background-color: var(--text-green);
}

.connection-actions,
.connection-token-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.connection-token {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.connection-token label {
  font-weight: 600;
}

.connection-token input {
  flex: 1;
  min-width: 200px;
}

.connection-link {
  padding: 0;
  border: 0;
  background: none;
  color: var(--text-blue);
  font: inherit;
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
}

.connection-toggle {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--text-blue);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}

.connection-toggle .material-symbols-outlined {
  font-size: 18px;
}

.connection-tools {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.connection-tools li {
  padding: 12px 0;
  border-top: 1px solid var(--border-color);
}

.connection-tools p {
  margin: 4px 0 0;
}

.connection-tool-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.connection-page code {
  font-family: var(--font-mono);
  font-size: 13px;
  overflow-wrap: anywhere;
}

.connection-tool-text {
  color: var(--text-secondary);
  white-space: pre-line;
}

.connection-badge {
  padding: 1px 8px;
  border: 1px solid var(--border-color);
  border-radius: 999px;
  color: var(--text-secondary);
  font-size: 12px;
}

.connection-badge.is-read {
  color: var(--text-green);
}

.connection-details {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
}

.connection-details div {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
}

.connection-details dt {
  width: 80px;
  color: var(--text-secondary);
}

.connection-details dd {
  margin: 0;
}
</style>
