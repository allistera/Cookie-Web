<script setup>
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'

import { useInboxStore } from '../stores/inbox'
import { createCollapsedSection } from '../lib/collapsedSection'
import { PAPER_TRAIL_LABEL, PAPER_TRAIL_ROUTE } from '../features/mail/paperTrail'
import { FEED_ROUTE, isFeedQuery } from '../features/mail/theFeed'
import { lazyComponent } from '../router/chunkReload'
import SidebarLayout from './SidebarLayout.vue'

const SavedViewsSidebar = lazyComponent(() => import('./SavedViewsSidebar.vue'))

const store = useInboxStore()
const route = useRoute()

const showMoreNav = ref(false)
const labelsSection = createCollapsedSection('cookie-mail-labels-collapsed')
const screeningRoute = '/inbox?filter=screening'
const screeningNotificationCount = computed(() => (store.inboxPause ? 0 : store.screeningCount))

function mailbox(id, label, icon, hidden = false) {
  return {
    id,
    label,
    icon,
    to: { path: '/inbox', query: { filter: id } },
    active: route.query.filter === id,
    hidden,
  }
}

// Keep conditional destinations in the editor so an empty folder keeps
// its place. Drafts is a child of Sent and moves with it.
const mailSections = computed(() => [
  {
    id: 'areas',
    label: 'Areas',
    items: [
      {
        id: 'ai',
        label: 'Today',
        icon: 'auto_awesome',
        to: '/today',
        active: route.name === 'ai-inbox',
      },
      {
        id: 'commitments',
        label: 'Commitments',
        icon: 'flag',
        to: '/commitments',
        active: route.name === 'commitments',
      },
      {
        id: 'timeline',
        label: 'Timeline',
        icon: 'history',
        to: '/timeline',
        active: route.name === 'timeline',
      },
      {
        id: 'people',
        label: 'People',
        icon: 'person',
        to: '/people',
        active: route.name === 'people' || route.name === 'person-detail',
      },
      {
        id: 'spaces',
        label: 'Spaces',
        icon: 'grid_view',
        to: '/spaces',
        active: route.name === 'spaces',
      },
      {
        id: 'paper',
        label: 'Paper trail',
        icon: 'receipt_long',
        to: PAPER_TRAIL_ROUTE,
        active: route.query.label === PAPER_TRAIL_LABEL,
      },
      {
        id: 'feed',
        label: 'Feed',
        icon: 'auto_stories',
        to: FEED_ROUTE,
        active: isFeedQuery(route.query),
      },
      {
        id: 'screening',
        label: 'New senders',
        icon: 'person',
        to: screeningRoute,
        active: route.query.filter === 'screening',
        hidden: !screeningNotificationCount.value && route.query.filter !== 'screening',
      },
    ],
  },
  {
    id: 'boxes',
    label: 'Boxes',
    hint: 'Links below More start folded. Drafts moves with Sent.',
    items: [
      {
        id: 'inbox',
        label: 'Inbox',
        icon: 'inbox',
        to: '/inbox',
        active: route.name === 'traditional-inbox' && !route.query.filter,
      },
      mailbox(
        'starred',
        'Starred',
        'star',
        !store.starredCount && route.query.filter !== 'starred',
      ),
      { id: 'more', label: 'More' },
      mailbox('snoozed', 'Snoozed', 'schedule', !store.snoozedCount),
      {
        id: 'scheduled',
        label: 'Scheduled',
        icon: 'upcoming',
        to: '/scheduled',
        active: route.name === 'scheduled-sends',
        hidden: !store.scheduledSendCount,
      },
      mailbox('done', 'Done', 'task_alt'),
      mailbox('sent', 'Sent', 'send'),
      mailbox('spam', 'Spam', 'report', !store.spamCount),
      mailbox(
        'blocked',
        'Blocked',
        'visibility_off',
        !store.blockedCount && route.query.filter !== 'blocked',
      ),
      {
        id: 'recycle-bin',
        label: 'Recycle bin',
        icon: 'delete',
        to: '/recycle-bin',
        active: route.name === 'recycle-bin',
      },
    ],
  },
  { id: 'saved', label: 'Saved views' },
  { id: 'labels', label: 'Labels' },
])

function visibleBoxes(items) {
  const boxes = items.filter((box) => !box.hidden)
  const more = boxes.findIndex((box) => box.id === 'more')
  if (more === boxes.length - 1) return boxes.slice(0, more)
  return showMoreNav.value ? boxes : boxes.slice(0, more + 1)
}
</script>

<template>
  <section class="page-tools mail-tools" aria-label="Mail tools">
    <button class="compose-btn" @click="store.composeNew()">
      <span class="material-symbols-outlined">edit_square</span>
      <span>Compose</span>
    </button>

    <SidebarLayout app="email" :sections="mailSections">
      <template #areas="{ items }">
        <div class="sb-section-label">Areas</div>
        <nav class="sidebar-nav" aria-label="Areas">
          <router-link
            v-for="area in items.filter((item) => !item.hidden)"
            :key="area.id"
            :to="area.to"
            class="nav-item"
            :class="{ active: area.active }"
          >
            <span
              class="material-symbols-outlined"
              aria-hidden="true"
              :class="{ 'fill-icon gemini-color': area.id === 'ai' }"
              >{{ area.icon }}</span
            >
            <span class="nav-text">{{ area.label }}</span>
          </router-link>
        </nav>
      </template>
      <template #boxes="{ items }">
        <div class="sb-section-label">Boxes</div>
        <nav class="sidebar-nav" aria-label="Boxes">
          <template v-for="box in visibleBoxes(items)" :key="box.id">
            <button
              v-if="box.id === 'more'"
              type="button"
              :aria-expanded="showMoreNav"
              class="nav-item"
              @click.prevent="showMoreNav = !showMoreNav"
            >
              <span class="material-symbols-outlined" aria-hidden="true">{{
                showMoreNav ? 'keyboard_arrow_up' : 'keyboard_arrow_down'
              }}</span>
              <span class="nav-text">{{ showMoreNav ? 'Less' : 'More' }}</span>
            </button>

            <router-link v-else :to="box.to" class="nav-item" :class="{ active: box.active }">
              <span
                class="material-symbols-outlined"
                aria-hidden="true"
                :class="{ 'nav-icon-red': box.id === 'inbox' }"
                >{{ box.icon }}</span
              >
              <span class="nav-text">{{ box.label }}</span>
              <span class="nav-badge" v-if="box.id === 'inbox' && store.visibleUnreadCount">{{
                store.visibleUnreadCount
              }}</span>
            </router-link>
            <router-link
              v-if="box.id === 'sent' && store.draftCount"
              :to="{ path: '/drafts' }"
              class="nav-item nav-item-nested"
              :class="{ active: route.name === 'drafts' }"
            >
              <span class="material-symbols-outlined">draft</span>
              <span class="nav-text">Drafts</span>
              <span class="nav-badge">{{ store.draftCount }}</span>
            </router-link>
          </template>
        </nav>
      </template>
      <template #saved><SavedViewsSidebar /></template>
      <template #labels>
        <template v-if="store.allLabels.length">
          <div class="sb-section-label">
            <button
              type="button"
              class="sb-section-toggle"
              :aria-expanded="!labelsSection.collapsed.value"
              aria-controls="mail-labels-nav"
              @click="labelsSection.toggle()"
            >
              <span>Labels</span>
              <span class="material-symbols-outlined" aria-hidden="true">
                {{ labelsSection.collapsed.value ? 'keyboard_arrow_right' : 'keyboard_arrow_down' }}
              </span>
            </button>
          </div>
          <nav v-show="!labelsSection.collapsed.value" id="mail-labels-nav" class="sidebar-nav">
            <router-link
              v-for="label in store.allLabels"
              :key="label.name"
              :to="{ path: '/inbox', query: { filter: 'label', label: label.name } }"
              class="nav-item"
              :class="{
                active:
                  route.query.filter === 'label' &&
                  route.query.label === label.name &&
                  !isFeedQuery(route.query),
              }"
            >
              <span class="material-symbols-outlined" :style="{ color: label.color }">sell</span>
              <span class="nav-text">{{ label.name }}</span>
            </router-link>
          </nav>
        </template>
      </template>
    </SidebarLayout>
  </section>
</template>
