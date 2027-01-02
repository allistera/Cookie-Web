import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { settingsSectionGroups, settingsSections } from '../lib/settingsSections'

export function useSettingsNavigation() {
  const route = useRoute()
  const router = useRouter()

  const sectionGroups = settingsSectionGroups
  const sections = settingsSections
  const settingsSearch = ref('')
  const settingsNav = ref(null)
  const activeSection = computed(() => {
    const requested = String(route.params.section || '')
    return sections.some((section) => section.id === requested) ? requested : 'account'
  })
  const activeSectionLabel = computed(
    () => sections.find((section) => section.id === activeSection.value)?.label || 'Account',
  )
  const filteredSectionGroups = computed(() => {
    const query = settingsSearch.value.trim().toLowerCase()
    if (!query) return sectionGroups
    return sectionGroups
      .map((group) => ({
        ...group,
        sections: group.sections.filter((section) => section.label.toLowerCase().includes(query)),
      }))
      .filter((group) => group.sections.length)
  })

  watch(
    () => route.params.section,
    (section) => {
      // MCP clients moved to Automations > MCP Server; old links follow it.
      if (section === 'mcp-clients') {
        router.replace('/automations/mcp-server')
        return
      }
      if (!sections.some((candidate) => candidate.id === section)) {
        router.replace({ name: 'settings', params: { section: 'account' } })
      }
    },
    { immediate: true },
  )

  // A deep link or Search may select a section beyond the visible strip.
  watch(
    [settingsNav, activeSection, settingsSearch],
    () => {
      settingsNav.value
        ?.querySelector('.active')
        ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    },
    { flush: 'post' },
  )

  return { settingsSearch, settingsNav, activeSection, activeSectionLabel, filteredSectionGroups }
}
