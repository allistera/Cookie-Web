<script setup>
import { ref } from 'vue'

// The card gallery Automations > Templates and Connections share: a heading,
// a search box and groups of cards. Each group is { id, title, description,
// cards }, and a card is { id, title, description, icons: [{ icon, label }],
// to }. The page filters the groups by `query`; the default slot floats over
// the foot of the page.
defineProps({
  heading: { type: String, required: true },
  intro: { type: String, required: true },
  // What the search box looks through, as in "Search ideas...".
  noun: { type: String, required: true },
  groups: { type: Array, required: true },
})
const query = defineModel('query', { type: String, default: '' })

// How many cards a row shows at a common width before it scrolls.
const ROW_SIZE = 3

// Groups showing every card as a grid instead of one scrolling row.
const expanded = ref(new Set())
function toggleGroup(id) {
  const next = new Set(expanded.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expanded.value = next
}
</script>

<template>
  <div class="gallery-page">
    <div class="gallery-scroll">
      <div class="gallery-column page page-wide" :class="{ 'has-foot': $slots.default }">
        <header class="gallery-header">
          <h1 class="page-title">{{ heading }}</h1>
          <p class="page-subtitle">{{ intro }}</p>
          <slot name="header" />
        </header>

        <label class="gallery-search search-field">
          <span class="material-symbols-outlined" aria-hidden="true">search</span>
          <span class="visually-hidden">Search {{ noun }}</span>
          <input v-model="query" type="search" :placeholder="`Search ${noun}...`" />
        </label>

        <p v-if="groups.length === 0" class="gallery-empty empty-state" role="status">
          No {{ noun }} match “{{ query.trim() }}”.
        </p>

        <section
          v-for="group in groups"
          :key="group.id"
          class="gallery-group"
          :aria-labelledby="`gallery-group-${group.id}`"
        >
          <div class="gallery-group-head">
            <div>
              <h2 :id="`gallery-group-${group.id}`" class="section-title">{{ group.title }}</h2>
              <p v-if="group.description">{{ group.description }}</p>
            </div>
            <!-- A group that fits in one row has nothing more to show. -->
            <button
              v-if="group.cards.length > ROW_SIZE"
              type="button"
              class="gallery-see-all"
              :aria-expanded="expanded.has(group.id)"
              @click="toggleGroup(group.id)"
            >
              {{ expanded.has(group.id) ? 'Show less' : 'See all' }}
              <span class="visually-hidden">{{ group.title }}</span>
              <span class="material-symbols-outlined" aria-hidden="true">{{
                expanded.has(group.id) ? 'keyboard_arrow_up' : 'keyboard_arrow_right'
              }}</span>
            </button>
          </div>

          <ul class="gallery-row" :class="{ expanded: expanded.has(group.id) }">
            <li v-for="card in group.cards" :key="card.id">
              <router-link class="gallery-card" :to="card.to">
                <span class="gallery-apps">
                  <span
                    v-for="app in card.icons"
                    :key="app.label"
                    class="gallery-app"
                    :title="app.label"
                  >
                    <span class="material-symbols-outlined" aria-hidden="true">{{ app.icon }}</span>
                    <span class="visually-hidden">{{ app.label }}</span>
                  </span>
                </span>
                <span class="gallery-card-title">{{ card.title }}</span>
                <span class="gallery-card-text">{{ card.description }}</span>
                <span class="gallery-author">
                  <template v-if="card.custom">
                    <span class="material-symbols-outlined gallery-author-icon" aria-hidden="true"
                      >link</span
                    >
                    Custom MCP
                  </template>
                  <template v-else>
                    <img src="/icons/cookie-mark.svg" alt="" />
                    By Cookie
                  </template>
                </span>
              </router-link>
            </li>
          </ul>
        </section>
      </div>
    </div>

    <slot />
  </div>
</template>

<style scoped>
.gallery-page {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.gallery-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

/* Room at the foot for whatever floats there. */
.gallery-column.has-foot {
  padding-bottom: 120px;
}

.gallery-search {
  margin: 24px 0 32px;
}

.gallery-group {
  margin-bottom: 36px;
}

.gallery-group-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
}

.gallery-group-head p {
  margin: 4px 0 0;
  color: var(--text-secondary);
  font-size: 14px;
}

.gallery-see-all {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.gallery-see-all:hover,
.gallery-see-all:focus-visible {
  color: var(--text-primary);
}

.gallery-see-all .material-symbols-outlined {
  font-size: 18px;
}

/* One row that scrolls sideways; See all lays the same cards out as a grid. */
.gallery-row {
  display: flex;
  gap: 14px;
  margin: 0;
  padding: 0 0 4px;
  list-style: none;
  overflow-x: auto;
}

.gallery-row > li {
  flex: 0 0 340px;
  display: flex;
}

.gallery-row.expanded {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  overflow-x: visible;
}

.gallery-card {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 20px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background-color: var(--bg-card);
  color: var(--text-primary);
  text-decoration: none;
  transition:
    border-color var(--transition-fast),
    box-shadow var(--transition-fast);
}

.gallery-card:hover,
.gallery-card:focus-visible {
  border-color: var(--accent);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.06);
}

.gallery-apps {
  display: flex;
  gap: 6px;
  margin-bottom: 6px;
}

.gallery-app {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 1px solid var(--border-color);
  border-radius: 7px;
}

.gallery-app .material-symbols-outlined {
  font-size: 16px;
  color: var(--text-blue);
}

.gallery-card-title {
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
}

.gallery-card-text {
  flex: 1;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.6;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  overflow: hidden;
}

.gallery-author {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  color: var(--text-secondary);
  font-size: 13px;
}

.gallery-author img {
  width: 20px;
  height: 20px;
}

.gallery-author-icon {
  font-size: 16px;
}

@media (max-width: 760px) {
  .gallery-column.has-foot {
    padding-bottom: 110px;
  }

  .gallery-row > li {
    flex-basis: 280px;
  }
}
</style>
