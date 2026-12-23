<script setup>
import SidebarLayout from './SidebarLayout.vue'

// The Calendar view's left sidebar: New event, each section's calendars to
// show or hide, and the way to Settings.
defineProps({
  // [{ id, label, calendars }], in the order they are listed.
  sections: { type: Array, required: true },
  // Ids of the calendars showing.
  visible: { type: Set, required: true },
})

const emit = defineEmits(['new-event', 'toggle'])
</script>

<template>
  <aside id="app-navigation" class="left-sidebar calendar-sidebar" aria-label="Calendar sidebar">
    <button type="button" class="compose-btn calendar-sidebar-create" @click="emit('new-event')">
      <span class="material-symbols-outlined" aria-hidden="true">add</span>
      <span>New event</span>
    </button>

    <SidebarLayout
      app="calendar"
      :sections="[...sections, { id: 'manage', label: 'Manage calendars' }]"
    >
      <template #default="{ section }">
        <div
          v-if="section.id === 'calendars' || section.calendars.length"
          class="calendar-sidebar-section"
        >
          <div class="sb-section-label calendar-sidebar-label">
            <span>{{ section.label }}</span>
          </div>

          <nav class="sidebar-nav calendar-list" :aria-label="section.label">
            <div v-for="calendar in section.calendars" :key="calendar.id" class="calendar-list-row">
              <button
                type="button"
                class="nav-item calendar-list-item"
                :class="{ muted: !visible.has(calendar.id) }"
                :aria-pressed="visible.has(calendar.id)"
                @click="emit('toggle', calendar.id)"
              >
                <span
                  class="calendar-color"
                  :style="{ '--calendar-list-color': calendar.color }"
                  aria-hidden="true"
                >
                  <svg v-if="visible.has(calendar.id)" viewBox="0 0 16 16">
                    <path d="m3.5 8 2.7 2.7 6.3-6.2" />
                  </svg>
                </span>
                <span class="nav-text">{{ calendar.name }}</span>
              </button>
            </div>
          </nav>
        </div>
      </template>
      <template #manage>
        <router-link
          class="nav-item calendar-manage-link"
          :to="{ name: 'settings', params: { section: 'calendar' } }"
        >
          <span class="material-symbols-outlined" aria-hidden="true">settings</span>
          <span class="nav-text">Manage calendars</span>
        </router-link>
      </template>
    </SidebarLayout>
  </aside>
</template>

<style scoped>
.calendar-sidebar-section {
  min-width: 0;
}

.calendar-list-item.nav-item {
  width: 100%;
  border: 0;
  background: transparent;
  color: var(--calendar-ink);
  cursor: pointer;
  font-family: var(--font-stack);
  text-align: left;
}

.calendar-list-item.nav-item:hover,
.calendar-list-item.nav-item:focus-visible {
  background: var(--calendar-soft);
  outline: none;
}

.calendar-list-item.muted {
  color: var(--calendar-muted);
}

/* As wide, with its margins, as the icons in the other sidebars. */
.calendar-color {
  width: 16px;
  height: 16px;
  margin: 0 1px;
  border: 2px solid var(--calendar-list-color);
  border-radius: 5px;
  background: var(--calendar-list-color);
  color: #fff;
  display: grid;
  place-items: center;
  flex: 0 0 auto;
}

.calendar-list-item.muted .calendar-color {
  background: transparent;
}

.calendar-color svg {
  width: 11px;
  height: 11px;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 2;
}

.calendar-list-row {
  min-width: 0;
}

.calendar-manage-link {
  color: var(--calendar-muted);
  text-decoration: none;
}

.calendar-manage-link:hover,
.calendar-manage-link:focus-visible {
  background: var(--calendar-soft);
  color: var(--calendar-ink);
  outline: none;
}
</style>
