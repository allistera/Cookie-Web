<script setup>
import { computed, ref } from 'vue'

import VirtualList from './VirtualList.vue'
import { isCompanyContact } from '../features/mail/contactType'
import {
  formatDaysAgo,
  formatShortYmd,
  formatYmd,
  initialsFor,
  upcomingDateIcon,
} from '../features/people/personFormat'
import { usePeopleStore } from '../stores/people'

const emit = defineEmits([
  'open-person',
  'compose',
  'accept-suggestion',
  'dismiss-suggestion',
  'mark-done',
  'snooze',
])

const peopleStore = usePeopleStore()

const searchQuery = ref('')
const activeFilter = ref('all')
const showAddPerson = ref(false)
const newPersonEmail = ref('')
const addPersonError = ref('')

const filterLabels = {
  all: 'All',
  people: 'People',
  companies: 'Companies',
  waiting: 'Waiting',
  keep_in_touch: 'Keep in touch',
  upcoming_dates: 'Upcoming dates',
}

const directoryGroups = computed(() => {
  const groups = {
    all: peopleStore.people,
    people: [],
    companies: [],
    waiting: [],
    keep_in_touch: [],
    upcoming_dates: [],
  }
  for (const person of peopleStore.people) {
    groups[isCompanyContact(person) ? 'companies' : 'people'].push(person)
    if (person.waitingOnReplyCount) groups.waiting.push(person)
    if (person.keepInTouch?.days) groups.keep_in_touch.push(person)
    if (person.nextDate && person.nextDate.daysUntil >= 0 && person.nextDate.daysUntil <= 30) {
      groups.upcoming_dates.push(person)
    }
  }
  return groups
})

const personSearchKeys = computed(() => {
  const keys = new Map()
  for (const person of peopleStore.people) {
    keys.set(
      person.address,
      [person.name, person.address, person.company, person.role]
        .filter(Boolean)
        .join(' ')
        .toLowerCase(),
    )
  }
  return keys
})

const filteredPeople = computed(() => {
  const contacts = directoryGroups.value[activeFilter.value]
  const q = searchQuery.value.trim().toLowerCase()
  if (!q) return contacts
  const keys = personSearchKeys.value
  return contacts.filter((person) => (keys.get(person.address) ?? '').includes(q))
})

const virtualPeople = computed(() =>
  filteredPeople.value.map((entry) => ({ key: entry.address, entry })),
)

const emptyDirectoryMessage = computed(() => {
  const noun = activeFilter.value === 'companies' ? 'companies' : 'people'
  return searchQuery.value.trim() ? `No ${noun} match your search.` : `No ${noun} in this view yet.`
})

function submitAddPerson() {
  addPersonError.value = ''
  const addr = newPersonEmail.value.trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) {
    addPersonError.value = 'Enter a valid email address.'
    return
  }
  showAddPerson.value = false
  newPersonEmail.value = ''
  emit('open-person', addr)
}
</script>

<template>
  <div class="page page-wide">
    <header class="page-header directory-header">
      <div>
        <div class="ni-title">
          <span class="material-symbols-outlined ni-title-icon" aria-hidden="true">person</span>
          <h1 class="page-title">People</h1>
        </div>
        <p class="page-subtitle">
          Open anyone to see their conversations, shared files, meetings, commitments and dates.
        </p>
      </div>
      <button type="button" class="btn btn-secondary" @click="showAddPerson = !showAddPerson">
        <span class="material-symbols-outlined" aria-hidden="true">add</span>
        Open by email
      </button>
    </header>

    <form v-if="showAddPerson" class="add-person-bar" @submit.prevent="submitAddPerson">
      <input
        v-model="newPersonEmail"
        type="email"
        placeholder="name@example.com"
        aria-label="Person email address"
        required
      />
      <button type="submit" class="btn btn-primary btn-sm">Open person</button>
      <button type="button" class="btn btn-text btn-sm" @click="showAddPerson = false">
        Cancel
      </button>
      <p v-if="addPersonError" class="add-person-error" role="alert">{{ addPersonError }}</p>
    </form>

    <div class="filter-toolbar">
      <label class="search-field">
        <span class="material-symbols-outlined" aria-hidden="true">search</span>
        <input
          v-model="searchQuery"
          type="search"
          placeholder="Search people by name, email, company or role…"
          aria-label="Search people"
        />
      </label>
      <div class="segmented" role="group" aria-label="Filter people">
        <button
          v-for="(label, key) in filterLabels"
          :key="key"
          type="button"
          :class="{ active: activeFilter === key }"
          :aria-pressed="activeFilter === key"
          @click="activeFilter = key"
        >
          {{ label }} · {{ directoryGroups[key].length }}
        </button>
      </div>
    </div>

    <p v-if="peopleStore.listError" class="error-banner" role="alert">
      {{ peopleStore.listError }}
      <button type="button" class="btn btn-text btn-sm" @click="peopleStore.loadDirectory()">
        Try again
      </button>
    </p>

    <div
      v-if="peopleStore.isLoadingList && !peopleStore.listLoaded"
      class="loading-state"
      role="status"
      aria-label="Loading people"
    >
      <div class="spinner"></div>
    </div>

    <template v-else>
      <!-- DUE KEEP IN TOUCH REMINDERS -->
      <section
        v-if="
          peopleStore.dueReminders.length &&
          (activeFilter === 'all' || activeFilter === 'keep_in_touch') &&
          !searchQuery.trim()
        "
        class="highlight-section"
        aria-label="Keep in touch reminders due"
      >
        <h2 class="section-title">
          Time to check in <span class="count">{{ peopleStore.dueReminders.length }}</span>
        </h2>
        <ul class="card-list">
          <li v-for="item in peopleStore.dueReminders" :key="item.address" class="highlight-row">
            <button
              type="button"
              class="highlight-person"
              @click="emit('open-person', item.address)"
            >
              <span class="person-avatar" aria-hidden="true">
                {{ initialsFor(item.name, item.address) }}
              </span>
              <span class="highlight-copy">
                <strong>{{ item.name || item.address }}</strong>
                <small>
                  Due {{ formatYmd(item.keepInTouch.nextAt) }}
                  <template v-if="item.daysSinceContact !== null">
                    · Last contact {{ formatDaysAgo(item.daysSinceContact) }}
                  </template>
                </small>
              </span>
            </button>
            <div class="highlight-actions">
              <button
                type="button"
                class="btn btn-primary btn-sm"
                @click="emit('compose', item.address, 'Checking in')"
              >
                Write
              </button>
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                @click="emit('mark-done', item.address)"
              >
                Checked in
              </button>
              <button
                type="button"
                class="btn btn-text btn-sm"
                @click="emit('snooze', item.address, 14)"
              >
                Snooze
              </button>
            </div>
          </li>
        </ul>
      </section>

      <!-- SUGGESTED KEEP IN TOUCH -->
      <section
        v-if="
          peopleStore.suggestions.length &&
          (activeFilter === 'all' || activeFilter === 'keep_in_touch') &&
          !searchQuery.trim()
        "
        class="highlight-section"
        aria-label="Suggested keep in touch reminders"
      >
        <h2 class="section-title">
          Keep in touch suggestions
          <span class="count">{{ peopleStore.suggestions.length }}</span>
        </h2>
        <p class="section-hint">
          People you used to write to often and have not heard from in months.
        </p>
        <ul class="card-list">
          <li v-for="item in peopleStore.suggestions" :key="item.address" class="highlight-row">
            <button
              type="button"
              class="highlight-person"
              @click="emit('open-person', item.address)"
            >
              <span class="person-avatar" aria-hidden="true">
                {{ initialsFor(item.name, item.address) }}
              </span>
              <span class="highlight-copy">
                <strong>{{ item.name || item.address }}</strong>
                <small>
                  {{ item.totalCount }} emails · Last heard
                  {{ formatDaysAgo(item.daysSinceContact) }}
                  <template v-if="item.company"> · {{ item.company }}</template>
                </small>
              </span>
            </button>
            <div class="highlight-actions">
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                @click="emit('accept-suggestion', item.address, 90)"
              >
                Remind every 3 months
              </button>
              <button
                type="button"
                class="btn btn-text btn-sm"
                @click="emit('compose', item.address, 'Catching up')"
              >
                Write
              </button>
              <button
                type="button"
                class="btn btn-text btn-sm"
                @click="emit('dismiss-suggestion', item.address)"
              >
                Dismiss
              </button>
            </div>
          </li>
        </ul>
      </section>

      <!-- UPCOMING DATES -->
      <section
        v-if="
          peopleStore.upcomingDates.length &&
          (activeFilter === 'all' || activeFilter === 'upcoming_dates') &&
          !searchQuery.trim()
        "
        class="highlight-section"
        aria-label="Upcoming dates"
      >
        <h2 class="section-title">
          Upcoming dates <span class="count">{{ peopleStore.upcomingDates.length }}</span>
        </h2>
        <div class="upcoming-dates-grid">
          <button
            v-for="item in peopleStore.upcomingDates"
            :key="item.id"
            type="button"
            class="upcoming-date-chip"
            @click="emit('open-person', item.address)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">
              {{ upcomingDateIcon(item.kind) }}
            </span>
            <span class="chip-copy">
              <strong>{{ item.personName || item.address }}</strong>
              <small>
                {{ item.label }} · {{ formatShortYmd(item.nextOccurrence) }}
                <template v-if="item.daysUntil === 0"> (Today)</template>
                <template v-else-if="item.daysUntil === 1"> (Tomorrow)</template>
                <template v-else> (In {{ item.daysUntil }} days)</template>
              </small>
            </span>
          </button>
        </div>
      </section>

      <!-- DIRECTORY LIST -->
      <section class="highlight-section" aria-label="People list">
        <h2 class="section-title">
          Directory <span class="count">{{ filteredPeople.length }}</span>
        </h2>
        <VirtualList
          v-if="virtualPeople.length"
          :items="virtualPeople"
          :estimate="() => 76"
          class="card-list directory-virtual-list"
          role="list"
        >
          <template #default="{ item: { entry } }">
            <div role="listitem" class="directory-virtual-item">
              <button
                type="button"
                class="directory-row"
                @click="emit('open-person', entry.address)"
              >
                <span class="person-avatar" aria-hidden="true">
                  {{ initialsFor(entry.name, entry.address) }}
                </span>
                <span class="directory-main">
                  <span class="directory-name-line">
                    <strong>{{ entry.name || entry.address }}</strong>
                    <span v-if="entry.company || entry.role" class="directory-org">
                      {{ [entry.role, entry.company].filter(Boolean).join(' · ') }}
                    </span>
                  </span>
                  <small class="directory-email">{{ entry.address }}</small>
                  <span class="directory-pills">
                    <span v-if="entry.waitingOnYouCount" class="badge badge-you">
                      {{ entry.waitingOnYouCount }} needs your reply
                    </span>
                    <span v-else-if="entry.waitingOnThemCount" class="badge badge-them">
                      {{ entry.waitingOnThemCount }} waiting on reply
                    </span>
                    <span v-if="entry.openCommitmentsCount" class="badge badge-neutral">
                      {{ entry.openCommitmentsCount }}
                      {{ entry.openCommitmentsCount === 1 ? 'commitment' : 'commitments' }}
                    </span>
                    <span v-if="entry.keepInTouch?.days" class="badge badge-neutral">
                      Keep in touch · {{ entry.keepInTouch.days }}d
                    </span>
                    <span
                      v-if="entry.nextDate && entry.nextDate.daysUntil <= 30"
                      class="badge badge-date"
                    >
                      {{ entry.nextDate.label }} ·
                      {{
                        entry.nextDate.daysUntil === 0
                          ? 'Today'
                          : entry.nextDate.daysUntil === 1
                            ? 'Tomorrow'
                            : `In ${entry.nextDate.daysUntil}d`
                      }}
                    </span>
                  </span>
                </span>
                <span class="directory-meta">
                  <span>{{ formatDaysAgo(entry.daysSinceContact) }}</span>
                  <small v-if="entry.totalCount">{{ entry.totalCount }} emails</small>
                </span>
              </button>
            </div>
          </template>
        </VirtualList>
        <p v-else class="empty-card">
          {{ emptyDirectoryMessage }}
        </p>
      </section>
    </template>
  </div>
</template>

<style scoped>
.directory-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.add-person-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 16px;
  padding: 12px 14px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background: var(--bg-card);
}

.add-person-bar input {
  flex: 1 1 240px;
  padding: 7px 10px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  background: var(--bg-card);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
}

.add-person-error {
  width: 100%;
  margin: 0;
  color: var(--danger);
  font-size: 12px;
}

.highlight-section {
  margin-top: 22px;
}

.section-hint {
  margin: 4px 0 0;
  color: var(--text-secondary);
  font-size: 13px;
}

.count {
  color: var(--text-secondary);
  font-weight: 400;
  margin-left: 4px;
  font-size: 13px;
}

.card-list {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background: var(--bg-card);
  overflow: hidden;
}

.card-list > li + li {
  border-top: 1px solid var(--border-color);
}

.person-avatar {
  display: grid;
  width: 38px;
  height: 38px;
  flex-shrink: 0;
  place-items: center;
  border-radius: 50%;
  background: var(--accent-soft);
  color: var(--text-blue);
  font-size: 13px;
  font-weight: 700;
}

.highlight-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  padding: 12px 16px;
}

.highlight-person {
  display: flex;
  align-items: center;
  gap: 12px;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  padding: 0;
  min-width: 0;
  flex: 1 1 220px;
}

.highlight-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.highlight-copy strong {
  font-size: 14px;
}

.highlight-copy small {
  color: var(--text-secondary);
  font-size: 12px;
}

.highlight-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.upcoming-dates-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 10px;
}

.upcoming-date-chip {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background: var(--bg-card);
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
}

.upcoming-date-chip:hover {
  background: var(--bg-hover);
}

.upcoming-date-chip .material-symbols-outlined {
  color: var(--text-blue);
  font-size: 20px;
}

.chip-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.chip-copy strong {
  font-size: 13px;
}

.chip-copy small {
  color: var(--text-secondary);
  font-size: 12px;
}

.directory-virtual-list {
  max-height: min(68vh, 720px);
}

.directory-virtual-item {
  border-bottom: 1px solid var(--border-color);
}

.directory-row {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 13px 16px;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.directory-row:hover {
  background: var(--bg-hover);
}

.directory-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.directory-name-line {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
}

.directory-name-line strong {
  font-size: 14px;
}

.directory-org,
.directory-email {
  color: var(--text-secondary);
  font-size: 12px;
}

.directory-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 2px;
}

.directory-meta {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  flex-shrink: 0;
  gap: 2px;
  font-size: 12px;
  color: var(--text-secondary);
}

.badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}

.badge-you {
  background: color-mix(in srgb, var(--danger) 13%, transparent);
  color: color-mix(in srgb, var(--danger) 85%, var(--text-primary));
}

.badge-them {
  background: var(--accent-soft);
  color: var(--text-blue);
}

.badge-neutral {
  background: var(--bg-hover);
  color: var(--text-secondary);
}

.badge-date {
  background: color-mix(in srgb, var(--text-blue) 12%, transparent);
  color: var(--text-blue);
}

.empty-card {
  margin: 10px 0 0;
  padding: 18px 16px;
  border: 1px dashed var(--border-color);
  border-radius: var(--radius-card);
  color: var(--text-secondary);
  font-size: 13px;
  text-align: center;
}

.error-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  margin: 0 0 14px;
  border-radius: var(--radius-control);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  color: var(--danger);
  font-size: 13px;
}

.btn-sm {
  font-size: 12px;
  padding: 5px 10px;
}
</style>
