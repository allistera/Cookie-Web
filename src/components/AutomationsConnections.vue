<script setup>
import { computed, ref } from 'vue'

import { CONNECTION_GROUPS } from '../features/automations/automationConnections'
import { searchTemplateGroups } from '../features/automations/automationTemplates'
import AutomationsGallery from './AutomationsGallery.vue'

// A directory of the services Cookie connects to, laid out as the Templates
// gallery is. The list is hard-coded; a card opens that service's settings.
const query = ref('')
const groups = computed(() =>
  searchTemplateGroups(query.value, CONNECTION_GROUPS, 'connections').map((group) => ({
    ...group,
    cards: group.connections,
  })),
)
</script>

<template>
  <AutomationsGallery
    v-model:query="query"
    data-testid="automations-connections"
    heading="Connections"
    intro="Choose which services to use in your automations."
    noun="connections"
    :groups="groups"
  />
</template>
