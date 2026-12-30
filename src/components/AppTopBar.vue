<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { spaceRequest } from '../lib/spaces'

const props = defineProps({ user: Object, search: String, hasUnreadMail: Boolean })
const emit = defineEmits(['search', 'clear', 'logout'])
const route = useRoute()

const places = [
  {
    label: 'Today',
    to: '/today',
    routes: ['ai-inbox', 'away-briefing', 'daily-briefing', 'commitments'],
  },
  {
    label: 'Mail',
    to: '/mail',
    routes: ['mail', 'traditional-inbox', 'drafts', 'scheduled-sends'],
  },
  { label: 'Plan', to: '/plan', routes: ['plan', 'calendar', 'tasks', 'task-habits'] },
  { label: 'Docs', to: '/documents', routes: ['documents', 'document-file'] },
  { label: 'Automations', to: '/automations', routes: ['automations'] },
]
const initial = computed(() =>
  (props.user?.name?.trim() || props.user?.email || 'Account').charAt(0).toUpperCase(),
)
const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl+K'
const spacesButton = ref(null)
const accountButton = ref(null)
const menu = ref('')
const spaces = ref([])
const loading = ref(false)
const failed = ref(false)
const retry = ref(0)

watch([menu, retry], async ([open], _, onCleanup) => {
  if (open !== 'spaces') return
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  loading.value = true
  failed.value = false
  try {
    const result = await spaceRequest('', { signal: controller.signal })
    if (!controller.signal.aborted) spaces.value = result.spaces
  } catch {
    if (!controller.signal.aborted) failed.value = true
  } finally {
    if (!controller.signal.aborted) loading.value = false
  }
})

function close() {
  menu.value = ''
}
watch(() => route.fullPath, close)

function outside(event) {
  const trigger = menu.value === 'spaces' ? spacesButton.value : accountButton.value
  if (menu.value && !trigger?.parentElement.contains(event.target)) close()
}

function keydown(event) {
  if (event.defaultPrevented || event.isComposing) return
  if (event.key === 'Escape' && menu.value) {
    event.preventDefault()
    event.stopPropagation()
    const trigger = menu.value === 'spaces' ? spacesButton.value : accountButton.value
    close()
    trigger.focus()
  } else if (
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key?.toLowerCase() === 'k' &&
    !document.querySelector('dialog[open], [aria-modal="true"]')
  ) {
    event.preventDefault()
    close()
    event.stopPropagation()
    emit('search')
  }
}

onMounted(() => {
  document.addEventListener('click', outside, true)
  document.addEventListener('focusin', outside)
  document.addEventListener('keydown', keydown, true)
})
onUnmounted(() => {
  document.removeEventListener('click', outside, true)
  document.removeEventListener('focusin', outside)
  document.removeEventListener('keydown', keydown, true)
})
</script>

<template>
  <header class="app-header">
    <div class="brand">
      <RouterLink class="home" to="/today" aria-label="Cookie home">
        <svg viewBox="0 0 36 36" width="36" height="36" aria-hidden="true">
          <rect width="36" height="36" rx="8" fill="var(--cookie-ink)" />
          <g fill="none" stroke="currentColor" stroke-linecap="round">
            <path d="M25 12.5a7 7 0 1 0 0 11" stroke-width="4" />
            <path d="M21 16h5m-5 2h4m-4 2h3" />
            <path d="m1 11 8 6m-8-2 8 3m-8 2 8-1m-8 6 8-5" stroke-width=".35" />
          </g>
          <g fill="currentColor">
            <circle cx="17.5" cy="18" r="2.25" />
            <circle cx="25.5" cy="12.5" r="2" />
            <circle cx="25.5" cy="23.5" r="2" />
            <circle cx="1" cy="11" r=".6" />
            <circle cx="1" cy="15" r=".6" />
            <circle cx="1" cy="20" r=".6" />
            <circle cx="1" cy="25" r=".6" />
          </g>
        </svg>
      </RouterLink>
    </div>
    <nav aria-label="Primary">
      <RouterLink
        v-for="place in places"
        :key="place.to"
        :to="place.to"
        :aria-current="place.routes.includes(route.name) ? 'page' : undefined"
      >
        <span
          v-if="place.to === '/mail' && hasUnreadMail"
          class="unread-dot"
          aria-hidden="true"
          title="Unread email"
        ></span>
        {{ place.label }}
      </RouterLink>
      <span class="visually-hidden" role="status">{{ hasUnreadMail ? 'Unread email' : '' }}</span>
    </nav>
    <div class="spaces">
      <button
        ref="spacesButton"
        type="button"
        class="spaces-trigger"
        aria-label="Spaces"
        title="Spaces"
        :aria-expanded="menu === 'spaces'"
        :class="{ active: route.name === 'spaces' }"
        @click="menu = menu === 'spaces' ? '' : 'spaces'"
      >
        <svg
          viewBox="0 0 20 20"
          width="20"
          height="20"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <rect
            v-for="(point, index) in [
              [2.5, 2.5],
              [11.5, 2.5],
              [2.5, 11.5],
              [11.5, 11.5],
            ]"
            :key="index"
            :x="point[0]"
            :y="point[1]"
            width="6"
            height="6"
            rx="1.4"
          />
        </svg>
      </button>
      <div v-if="menu === 'spaces'" class="dropdown" role="group" aria-label="Your spaces">
        <p v-if="loading" role="status">Loading spaces…</p>
        <template v-else-if="failed">
          <p role="alert">Couldn’t load spaces.</p>
          <button type="button" @click="retry++">Try again</button>
        </template>
        <p v-else-if="!spaces.length">No spaces yet.</p>
        <template v-else>
          <RouterLink
            v-for="space in spaces"
            :key="space.id"
            :to="{ name: 'spaces', params: { spaceId: space.id } }"
            @click="close"
            >{{ space.title }}</RouterLink
          >
        </template>
        <hr />
        <RouterLink
          class="new-space"
          :to="{ name: 'spaces', params: { spaceId: '' }, query: { new: '1' } }"
          @click="close"
          >New space</RouterLink
        >
      </div>
    </div>
    <div class="search-bar-container">
      <button
        type="button"
        class="search-trigger"
        aria-label="Search"
        aria-haspopup="dialog"
        aria-keyshortcuts="Meta+K Control+K"
        @click="$emit('search')"
      >
        <svg
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          aria-hidden="true"
        >
          <circle cx="10.5" cy="10.5" r="7" />
          <path d="m16 16 5 5" stroke-linecap="round" />
        </svg>
        <span class="search-text" :class="{ 'has-query': search }">{{
          search || 'Find or create anything'
        }}</span>
        <kbd v-if="!search" aria-hidden="true">{{ shortcut }}</kbd>
      </button>
      <button
        v-if="search"
        type="button"
        class="search-clear-icon"
        aria-label="Clear search"
        @click="$emit('clear')"
      >
        <svg
          viewBox="0 0 20 20"
          width="20"
          height="20"
          stroke="currentColor"
          stroke-width="2"
          aria-hidden="true"
        >
          <path d="m5 5 10 10M15 5 5 15" />
        </svg>
      </button>
    </div>
    <div class="profile-container">
      <button
        ref="accountButton"
        class="profile-trigger"
        type="button"
        :title="user?.name || 'Account'"
        aria-label="Account"
        :aria-expanded="menu === 'account'"
        @click="menu = menu === 'account' ? '' : 'account'"
      >
        {{ initial }}
      </button>
      <div v-if="menu === 'account'" class="dropdown profile-dropdown">
        <strong class="user-name">{{ user?.name }}</strong>
        <p class="user-email">{{ user?.email }}</p>
        <hr />
        <slot name="tools" :close="close" />
        <RouterLink class="dropdown-menu-btn" to="/settings/account" @click="close"
          >Settings</RouterLink
        >
        <button
          type="button"
          class="logout-btn"
          @click="
            close();
            $emit('logout')
          "
        >
          Log out
        </button>
      </div>
    </div>
  </header>
</template>

<style scoped>
.app-header {
  display: grid;
  grid-template-columns: var(--target-size) 1fr var(--target-size) 264px var(--target-size);
  align-items: center;
  gap: var(--space-3);
  padding: 0 var(--space-4);
  min-height: var(--top-bar-height);
  flex: none;
  background: var(--bg-app);
  color: var(--text-secondary);
  font-size: var(--font-body);
  font-weight: 600;
  position: relative;
  z-index: var(--z-dropdown);
}

nav {
  display: flex;
  gap: 4px;
  margin-left: -4px;
}

a,
button {
  display: flex;
  align-items: center;
  min-height: var(--target-size);
  color: inherit;
  text-decoration: none;
  border: 0;
  background: transparent;
  font: inherit;
  cursor: pointer;
  border-radius: var(--radius-pill);
}

:is(a, button):hover {
  color: var(--text-primary);
  background: var(--light-sage);
}

:is(a, button):focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

.brand {
  display: flex;
  align-items: center;
}

.home {
  flex: 0 0 var(--target-size);
}

.home:focus-visible {
  outline-offset: -2px;
}

.unread-dot {
  position: absolute;
  top: 6px;
  left: 6px;
  display: block;
  width: var(--space-1);
  height: var(--space-1);
  border-radius: 50%;
  background: var(--urgent);
  pointer-events: none;
}

.home,
.home:hover {
  color: var(--cookie-paper);
  background: none;
  border-radius: var(--radius-control);
}

nav a {
  position: relative;
  justify-content: center;
  min-width: var(--target-size);
  padding: 0 var(--space-2);
}

nav a[aria-current],
.spaces-trigger:is(.active, [aria-expanded='true']) {
  background: var(--sage);
  color: var(--text-primary);
}

.spaces,
.profile-container {
  position: relative;
}

button {
  justify-content: center;
  min-width: var(--target-size);
}

.profile-trigger,
.profile-trigger:hover {
  color: var(--cookie-paper);
  background: var(--cookie-forest);
}

.search-bar-container {
  display: flex;
  height: var(--target-size);
  align-items: center;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-pill);
}
.search-trigger {
  flex: 1;
  min-width: 0;
  padding-inline: var(--space-2);
  gap: 10px;
}
.search-trigger svg {
  flex: none;
}
.search-text {
  font-size: 14px;
  font-weight: 400;
  flex: 1;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  text-align: left;
}
.has-query {
  color: var(--text-primary);
}
kbd {
  font-family: inherit;
  font-size: var(--font-small);
}

.search-clear-icon {
  justify-content: center;
}

.dropdown {
  position: absolute;
  top: calc(100% + var(--space-1));
  right: 0;
  width: 240px;
  max-height: calc(100dvh - 88px);
  overflow-y: auto;
  overflow-wrap: anywhere;
  padding: var(--space-1);
  border-radius: var(--radius-menu);
  border: 1px solid var(--border-color);
  background: var(--bg-card);
  color: var(--text-primary);
  box-shadow:
    0 12px 32px color-mix(in srgb, var(--cookie-ink) 10%, transparent),
    var(--shadow-sm);
}

.dropdown :slotted(button) {
  border: 0;
  background: transparent;
  font: inherit;
  color: inherit;
  cursor: pointer;
}
.dropdown :slotted(button:hover) {
  background: var(--light-sage);
}
.dropdown :slotted(button:focus-visible) {
  outline: 2px solid var(--focus-ring);
}

.dropdown :is(a, button, p, strong),
.dropdown :slotted(button) {
  display: flex;
  align-items: center;
  justify-content: start;
  width: 100%;
  min-height: var(--target-size);
  padding: var(--space-1) var(--space-2);
  border-radius: var(--radius-control);
  text-align: left;
}

.dropdown p {
  font-size: 14px;
  font-weight: 400;
  color: var(--text-secondary);
}

.dropdown hr {
  border: 0;
  height: 1px;
  margin: var(--space-1) var(--space-2);
  background: var(--border-color);
}

.dropdown .new-space {
  color: var(--heading-accent);
}

.dropdown .logout-btn {
  color: var(--danger);
}

@media (max-width: 960px) {
  .app-header {
    padding: 0 var(--space-2);
    gap: var(--space-1);
  }
  nav {
    margin-left: 4px;
  }
  nav a {
    padding-inline: var(--space-1);
  }
  .unread-dot {
    top: 4px;
    left: 4px;
  }
}

@media (max-width: 840px) {
  .app-header {
    grid-template-columns: var(--target-size) var(--target-size) minmax(0, 1fr) var(--target-size);
    padding-block: var(--space-1);
  }
  nav {
    grid-row: 2;
    grid-column: 1/-1;
    justify-content: space-between;
    margin: 0;
    flex-wrap: wrap;
  }
  .spaces .dropdown {
    right: auto;
    left: 0;
    max-width: calc(100vw - 88px);
  }
  .search-trigger {
    gap: var(--space-1);
    padding-inline: var(--space-1);
  }
}

@media (max-width: 475px) {
  kbd {
    display: none;
  }
  nav {
    font-size: 14px;
    gap: 0;
  }
  .app-header {
    padding-inline: var(--space-1);
  }
  .search-text {
    font-size: var(--font-small);
  }
}
</style>
