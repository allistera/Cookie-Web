<script setup>
import { ref, watch } from 'vue'
import { useAuth } from '../composables/useAuth'
import { useInboxStore } from '../stores/inbox'
import { useSettingsNavigation } from '../composables/useSettingsNavigation'
import { useBrowserNotificationSettings } from '../composables/useBrowserNotificationSettings'
import ComposeSettings from '../components/ComposeSettings.vue'
import LabelSettings from '../components/LabelSettings.vue'
import RuleSettings from '../components/RuleSettings.vue'
import { getStoredColorTheme, getStoredTheme, setColorTheme, setTheme } from '../lib/theme'
import { lazyComponent } from '../router/chunkReload'

const CalendarSettings = lazyComponent(() => import('../components/CalendarSettings.vue'))
const DocumentTemplateSettings = lazyComponent(
  () => import('../components/DocumentTemplateSettings.vue'),
)
const DailyNoteSettings = lazyComponent(() => import('../components/DailyNoteSettings.vue'))
const OutOfOfficeSettings = lazyComponent(() => import('../components/OutOfOfficeSettings.vue'))
const SenderSettings = lazyComponent(() => import('../components/SenderSettings.vue'))
const SubscriptionSettings = lazyComponent(() => import('../components/SubscriptionSettings.vue'))
const FeedSettings = lazyComponent(() => import('../components/FeedSettings.vue'))
const SpamRetentionSettings = lazyComponent(() => import('../components/SpamRetentionSettings.vue'))
const EmailExpirySettings = lazyComponent(() => import('../components/EmailExpirySettings.vue'))
const AiTodaySettings = lazyComponent(() => import('../components/AiTodaySettings.vue'))
const CategorySettings = lazyComponent(() => import('../components/CategorySettings.vue'))
const TaskLabelSettings = lazyComponent(() => import('../components/TaskLabelSettings.vue'))
const TodoistSettings = lazyComponent(() => import('../components/TodoistSettings.vue'))
const ReminderSettings = lazyComponent(() => import('../components/ReminderSettings.vue'))
const NtfySettings = lazyComponent(() => import('../components/NtfySettings.vue'))

const store = useInboxStore()
const { user } = useAuth()
const { settingsSearch, settingsNav, activeSection, activeSectionLabel, filteredSectionGroups } =
  useSettingsNavigation()

// Set the owner before loading any account-scoped section.
watch(
  () => user.value?.sub,
  (sub) => store.setComposeOwner(sub),
  { immediate: true },
)

watch(
  () => [user.value?.sub, activeSection.value],
  ([sub, section]) => {
    if (!sub) return
    if (section === 'labels') store.loadLabels()
    else if (section === 'categories') store.loadCategories()
    else if (section === 'rules') {
      store.loadLabels()
      store.loadCategories()
      store.loadRules()
    } else if (section === 'personalisation') store.loadInterests()
    else if (section === 'spam') store.loadSpamRetention()
    else if (section === 'signature' || section === 'snippets') store.loadComposePreferences()
  },
  { immediate: true },
)

const {
  notificationOwnerId,
  browserPermission,
  browserNotificationsOn,
  isRequestingBrowserPermission,
  browserNotificationStatus,
  toggleBrowserNotifications,
} = useBrowserNotificationSettings(activeSection)

// --- Personalisation (server-side: the enricher Worker reads these) ---
const interestDraft = ref('')
const interestError = ref('')
const isSavingInterests = ref(false)

// Every edit writes the whole list straight through, so a scheduled run can
// never use a list the user believes they changed.
async function persistInterests(next, personaliseGithub = store.personaliseGithub) {
  interestError.value = ''
  isSavingInterests.value = true
  try {
    await store.saveInterests(next, personaliseGithub)
    return true
  } catch {
    interestError.value = 'Could not save. Try again.'
    return false
  } finally {
    isSavingInterests.value = false
  }
}

async function toggleGithubPersonalisation(event) {
  const checkbox = event.target
  await persistInterests(store.interests, checkbox.checked)
  checkbox.checked = store.personaliseGithub
}

async function addInterest() {
  const value = interestDraft.value.trim()
  if (!value) return
  if (store.interests.some((i) => i.toLowerCase() === value.toLowerCase())) {
    interestError.value = 'Already on the list.'
    return
  }
  const saved = await persistInterests([...store.interests, value])
  if (saved && interestDraft.value.trim() === value) interestDraft.value = ''
}

async function removeInterest(interest) {
  await persistInterests(store.interests.filter((i) => i !== interest))
}

// --- Appearance ---
const theme = ref(getStoredColorTheme())
const mode = ref(getStoredTheme())

function onThemeChange(event) {
  theme.value = event.target.value
  setColorTheme(theme.value)
}

function onModeChange(event) {
  mode.value = event.target.value
  setTheme(mode.value)
}
</script>

<template>
  <div class="settings-page">
    <div class="settings-tools">
      <router-link class="settings-back-link" to="/inbox">
        <span class="material-symbols-outlined" aria-hidden="true">arrow_back</span>
        <span>Back to app</span>
      </router-link>

      <label class="settings-search search-field">
        <span class="material-symbols-outlined" aria-hidden="true">search</span>
        <input
          v-model="settingsSearch"
          type="search"
          aria-label="Search settings"
          placeholder="Search settings…"
        />
      </label>

      <nav ref="settingsNav" class="settings-nav" aria-label="Settings">
        <div v-for="group in filteredSectionGroups" :key="group.label" class="settings-nav-group">
          <h2 class="settings-nav-label visually-hidden">{{ group.label }}</h2>
          <router-link
            v-for="section in group.sections"
            :key="section.id"
            :to="{ name: 'settings', params: { section: section.id } }"
            class="settings-nav-item"
            :class="{ active: activeSection === section.id }"
          >
            <span class="material-symbols-outlined" aria-hidden="true">{{ section.icon }}</span>
            <span>{{ section.label }}</span>
          </router-link>
        </div>
        <p v-if="filteredSectionGroups.length === 0" class="settings-nav-empty">
          No settings found
        </p>
      </nav>
    </div>

    <main class="settings-main">
      <div class="settings-content page">
        <header class="settings-page-header page-header">
          <h1 class="page-title">{{ activeSectionLabel }}</h1>
        </header>

        <div class="settings-pane">
          <OutOfOfficeSettings v-if="activeSection === 'out-of-office'" />
          <SubscriptionSettings v-if="activeSection === 'subscriptions'" />
          <FeedSettings v-if="activeSection === 'feeds'" />
          <SenderSettings v-if="activeSection === 'senders'" />

          <!-- Keep draft state across section changes. Each editor only renders its active pane. -->
          <ComposeSettings :active-section="activeSection" :owner-id="user?.sub" />
          <LabelSettings :active="activeSection === 'labels'" />
          <RuleSettings :active="activeSection === 'rules'" />

          <!-- Account -->
          <section v-if="activeSection === 'account'" class="settings-section">
            <h3 class="settings-section-title">Profile</h3>
            <div class="settings-account-row">
              <img
                :src="user?.picture || '/rose_avatar.webp'"
                :alt="user?.name"
                class="settings-avatar"
              />
              <div class="settings-account-info">
                <span class="settings-account-name">{{
                  user?.name || user?.email || 'Account'
                }}</span>
                <span class="settings-account-email">{{ user?.email || '' }}</span>
                <span class="settings-account-provider">Signed in with Google via Auth0</span>
              </div>
            </div>
          </section>

          <!-- Appearance -->
          <section v-if="activeSection === 'appearance'" class="settings-section">
            <h3 class="settings-section-title">Theme</h3>
            <label class="settings-row">
              <div class="settings-row-text">
                <span>Theme</span>
                <small>Choose the colour theme</small>
              </div>
              <select class="settings-select" :value="theme" @change="onThemeChange">
                <option value="cookie">Cookie</option>
                <option value="catppuccin">Catppuccin</option>
              </select>
            </label>
            <label class="settings-row">
              <div class="settings-row-text">
                <span>Mode</span>
                <small>Choose light, dark, or match your system</small>
              </div>
              <select class="settings-select" :value="mode" @change="onModeChange">
                <option value="light">Light</option>
                <option value="dark">Dark</option>
                <option value="system">System</option>
              </select>
            </label>
          </section>

          <!-- Notifications -->
          <section v-if="activeSection === 'notifications'" class="settings-section">
            <h3 class="settings-section-title">Browser notifications</h3>
            <label class="settings-row">
              <div class="settings-row-text">
                <span>Browser notifications</span>
                <small class="browser-notifications-status">{{ browserNotificationStatus }}</small>
              </div>
              <input
                type="checkbox"
                class="settings-switch browser-notifications-switch"
                :checked="browserNotificationsOn"
                :disabled="
                  isRequestingBrowserPermission ||
                  !notificationOwnerId ||
                  browserPermission === 'denied' ||
                  browserPermission === 'unsupported'
                "
                @change="toggleBrowserNotifications"
              />
            </label>
            <ReminderSettings :key="notificationOwnerId" />
            <NtfySettings />
          </section>

          <AiTodaySettings v-if="activeSection === 'ai-today'" />

          <EmailExpirySettings v-if="activeSection === 'email-expiry'" :key="user?.sub" />

          <SpamRetentionSettings v-if="activeSection === 'spam'" />

          <!-- Personalisation -->
          <section
            v-if="activeSection === 'personalisation'"
            class="settings-section"
            data-testid="personalisation-section"
          >
            <h3 class="settings-section-title">AI Today interests</h3>
            <p class="settings-section-hint">
              Topics used to personalise Product Hunt launches, news picks and, optionally, GitHub
              repositories. UK headlines are never filtered.
            </p>
            <label class="settings-row">
              <div class="settings-row-text">
                <span>Personalise GitHub repositories</span>
                <small>
                  Off by default: show all repositories from the daily top GitHub feed. Changes
                  apply when AI Today next refreshes.
                </small>
              </div>
              <input
                type="checkbox"
                class="settings-switch"
                :checked="store.personaliseGithub"
                :disabled="!store.interestsLoaded || isSavingInterests"
                @change="toggleGithubPersonalisation"
              />
            </label>

            <ul v-if="store.interests.length" class="interest-chips" data-testid="interest-chips">
              <li v-for="interest in store.interests" :key="interest" class="interest-chip">
                <span>{{ interest }}</span>
                <button
                  class="interest-remove"
                  :title="`Remove ${interest}`"
                  :aria-label="`Remove ${interest}`"
                  :disabled="isSavingInterests"
                  @click="removeInterest(interest)"
                >
                  <span class="material-symbols-outlined">close</span>
                </button>
              </li>
            </ul>
            <p v-else class="settings-section-hint">
              No topics yet — add a few, like "Cloudflare Workers" or "self-hosting".
            </p>

            <form class="interest-add" @submit.prevent="addInterest">
              <input
                v-model="interestDraft"
                class="label-input"
                type="text"
                maxlength="60"
                placeholder="Add a topic"
                :disabled="isSavingInterests"
                aria-label="Add a personalisation topic"
              />
              <button
                class="btn btn-primary"
                type="submit"
                :disabled="isSavingInterests || !interestDraft.trim()"
              >
                Add
              </button>
            </form>
            <p v-if="interestError" class="snippet-error">{{ interestError }}</p>
          </section>

          <CategorySettings v-if="activeSection === 'categories'" />

          <!-- Tasks -->
          <TaskLabelSettings v-if="activeSection === 'task-labels'" />
          <TodoistSettings v-if="activeSection === 'todoist'" />

          <!-- Calendar -->
          <section v-if="activeSection === 'calendar'" class="settings-section">
            <CalendarSettings />
          </section>

          <!-- Document templates -->
          <section v-if="activeSection === 'document-templates'" class="settings-section">
            <DocumentTemplateSettings />
          </section>

          <!-- Daily notes -->
          <section v-if="activeSection === 'daily-notes'" class="settings-section">
            <DailyNoteSettings />
          </section>
        </div>
      </div>
    </main>
  </div>
</template>
