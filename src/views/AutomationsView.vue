<script setup>
import { computed } from 'vue'
import { useRoute } from 'vue-router'

import { automationSection } from '../features/automations/automations'
import { lazyComponent } from '../router/chunkReload'

const AssistantChatPage = lazyComponent(() => import('../components/AssistantChatPage.vue'))
const AutomationsConnection = lazyComponent(() => import('../components/AutomationsConnection.vue'))
const AutomationsConnections = lazyComponent(
  () => import('../components/AutomationsConnections.vue'),
)
const AutomationsDashboard = lazyComponent(() => import('../components/AutomationsDashboard.vue'))
const AutomationsMcpServer = lazyComponent(() => import('../components/AutomationsMcpServer.vue'))
const AutomationsForm = lazyComponent(() => import('../components/AutomationsForm.vue'))
const AutomationsTemplates = lazyComponent(() => import('../components/AutomationsTemplates.vue'))

const route = useRoute()
const section = computed(() => automationSection(route.params.section))
</script>

<template>
  <!-- Dashboard lists automations, email rules and recent activity,
       Connections is a directory of the services Cookie connects to, with a
       page of details for each (keyed like the form, so that coming back
       from a sign-in starts it afresh), MCP
       Server explains how to connect an MCP client, Templates is a gallery
       of ideas, Chat is Cookie Assistant on a page of its own, and
       the one form serves Create Automation and an automation's settings.
       It is keyed by the full path so that going from one automation, or
       template, to another starts the form afresh. -->
  <div class="automations-view" data-testid="automations-view">
    <AssistantChatPage v-if="section.id === 'chat'" />
    <AutomationsConnections v-else-if="section.id === 'connections'" />
    <AutomationsConnection v-else-if="section.id === 'connection'" :key="route.fullPath" />
    <AutomationsMcpServer v-else-if="section.id === 'mcp-server'" />
    <AutomationsTemplates v-else-if="section.id === 'templates'" />
    <AutomationsForm
      v-else-if="section.id === 'new' || section.id === 'job'"
      :key="route.fullPath"
    />
    <AutomationsDashboard v-else />
  </div>
</template>

<style scoped>
.automations-view {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}
</style>
