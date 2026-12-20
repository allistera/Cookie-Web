<script setup>
// The inbox list's bulk action bar: floats over the list while any row is
// checked. The selection, and the actions its keyboard shortcuts share, are
// the view's (useInboxSelection, useSenderScreening); the rest load with the
// bar, which the view loads the first time a row is ticked.
import { computed } from 'vue'

import { useInboxStore } from '../stores/inbox'
import { scheduleChoices } from '../utils/schedule'
import { useInboxBulkActions } from '../composables/useInboxBulkActions'
import ScheduleMenu from './ScheduleMenu.vue'

const props = defineProps({
  selection: { type: Object, required: true },
  screening: { type: Object, required: true },
  // The folder the list shows (the view's ?filter), or null.
  activeFilter: { type: String, default: null },
  // How many rows are ticked, and the New senders decision in flight. Props
  // rather than read off the selection so the bar keeps what it showed while
  // it slides away.
  count: { type: Number, required: true },
  deciding: { type: String, default: null },
})

const store = useInboxStore()
const {
  clearSelection,
  markSelectedDone,
  markSelectedRead,
  deleteSelected,
  bulkLabelOpen,
  bulkCategoryOpen,
  bulkScheduleOpen,
} = props.selection
const {
  starSelected,
  toggleBulkLabelMenu,
  toggleBulkCategoryMenu,
  labelSelected,
  categorySelected,
  scheduleSelected,
  restoreSelectedMessage,
  decideSelectedSenders,
} = useInboxBulkActions({ selection: props.selection, screening: props.screening })

// Depends on the menu's open flag so the presets recompute from the current
// clock each time it opens.
const scheduleOptions = computed(() => (bulkScheduleOpen.value ? scheduleChoices() : []))
</script>

<template>
  <div class="ni-bulk-bar" role="toolbar" aria-label="Selected emails">
    <button
      class="ni-bulk-icon"
      title="Clear selection (Esc)"
      aria-label="Clear selection"
      @click="clearSelection"
    >
      <span class="material-symbols-outlined" aria-hidden="true">close</span>
    </button>
    <span class="ni-bulk-count">{{ count }} selected</span>
    <span class="ni-bulk-divider" aria-hidden="true"></span>
    <template v-if="activeFilter === 'screening'">
      <button
        v-if="count === 1"
        class="ni-bulk-pill"
        :disabled="Boolean(deciding)"
        :aria-busy="deciding === 'restore'"
        @click="restoreSelectedMessage"
      >
        <span>{{ deciding === 'restore' ? 'Restoring…' : 'Restore this message only' }}</span>
      </button>
      <button
        class="ni-bulk-pill ni-bulk-pill--primary"
        :disabled="Boolean(deciding)"
        :aria-busy="deciding === 'accept'"
        @click="decideSelectedSenders('accept')"
      >
        <span v-if="deciding === 'accept'" class="ni-bulk-spinner" aria-hidden="true"></span>
        <span v-else class="material-symbols-outlined" aria-hidden="true">how_to_reg</span>
        <span>{{ deciding === 'accept' ? 'Accepting…' : 'Accept' }}</span>
      </button>
      <button
        class="ni-bulk-pill ni-bulk-pill--danger"
        :disabled="Boolean(deciding)"
        :aria-busy="deciding === 'block'"
        @click="decideSelectedSenders('block')"
      >
        <span v-if="deciding === 'block'" class="ni-bulk-spinner" aria-hidden="true"></span>
        <span v-else class="material-symbols-outlined" aria-hidden="true">block</span>
        <span>{{ deciding === 'block' ? 'Blocking…' : 'Block' }}</span>
      </button>
    </template>
    <button
      v-if="activeFilter !== 'done'"
      class="ni-bulk-pill"
      :class="{ 'ni-bulk-pill--primary': activeFilter !== 'screening' }"
      title="Done (E)"
      aria-keyshortcuts="E"
      @click="markSelectedDone"
    >
      <span class="material-symbols-outlined" aria-hidden="true">check</span>
      <span>Done</span>
      <kbd v-if="activeFilter !== 'screening'" class="ni-bulk-kbd" aria-hidden="true">E</kbd>
    </button>
    <div v-if="activeFilter !== 'done'" class="ni-schedule-wrap ni-schedule-wrap-bulk">
      <button
        class="ni-bulk-pill"
        aria-haspopup="menu"
        :aria-expanded="bulkScheduleOpen"
        @click="bulkScheduleOpen = !bulkScheduleOpen"
      >
        <span class="material-symbols-outlined" aria-hidden="true">schedule</span>
        <span>Reschedule</span>
      </button>
      <ScheduleMenu v-if="bulkScheduleOpen" :choices="scheduleOptions" @select="scheduleSelected" />
    </div>
    <button
      class="ni-bulk-pill"
      title="Mark read (Shift+I)"
      aria-keyshortcuts="Shift+I"
      @click="markSelectedRead"
    >
      <span class="material-symbols-outlined" aria-hidden="true">mark_email_read</span>
      <span>Mark Read</span>
    </button>
    <div class="ni-schedule-wrap ni-schedule-wrap-bulk">
      <button
        class="ni-bulk-pill"
        title="Label (L)"
        aria-haspopup="menu"
        aria-keyshortcuts="L"
        :aria-expanded="bulkLabelOpen"
        @click="toggleBulkLabelMenu"
      >
        <span class="material-symbols-outlined" aria-hidden="true">sell</span>
        <span>Label</span>
      </button>
      <div v-if="bulkLabelOpen" class="ni-schedule-menu" role="menu">
        <button
          v-for="label in store.allLabels"
          :key="label.id"
          role="menuitem"
          @click="labelSelected(label)"
        >
          <span class="ni-label-dot" :style="{ background: label.color }"></span>
          <span>{{ label.name }}</span>
        </button>
        <span v-if="!store.allLabels.length" class="ni-schedule-menu-empty">No labels yet</span>
      </div>
    </div>
    <div class="ni-schedule-wrap ni-schedule-wrap-bulk">
      <button
        class="ni-bulk-pill"
        aria-haspopup="menu"
        :aria-expanded="bulkCategoryOpen"
        @click="toggleBulkCategoryMenu"
      >
        <span class="material-symbols-outlined" aria-hidden="true">folder</span>
        <span>Category</span>
      </button>
      <div v-if="bulkCategoryOpen" class="ni-schedule-menu" role="menu">
        <button role="menuitem" @click="categorySelected(null)">
          <span class="material-symbols-outlined ni-menu-leading-icon">close</span>
          <span>No category</span>
        </button>
        <button
          v-for="category in store.allCategories"
          :key="category.id"
          role="menuitem"
          @click="categorySelected(category)"
        >
          <span class="ni-label-dot" :style="{ background: category.color }"></span>
          <span>{{ category.name }}</span>
        </button>
        <span v-if="!store.allCategories.length" class="ni-schedule-menu-empty">
          Create categories in Settings
        </span>
      </div>
    </div>
    <span class="ni-bulk-divider" aria-hidden="true"></span>
    <button class="ni-bulk-pill ni-bulk-pill--icon" title="Star" @click="starSelected">
      <span class="material-symbols-outlined" aria-hidden="true">star</span>
      <span class="visually-hidden">Star</span>
    </button>
    <button
      class="ni-bulk-pill ni-bulk-pill--icon"
      title="Delete (#)"
      aria-keyshortcuts="#"
      @click="deleteSelected"
    >
      <span class="material-symbols-outlined" aria-hidden="true">delete</span>
      <span class="visually-hidden">Delete</span>
    </button>
  </div>
</template>
