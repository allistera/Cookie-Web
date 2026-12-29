<script setup>
defineProps({
  schedule: { type: Object, required: true },
  failed: Boolean,
  loading: Boolean,
})
defineEmits(['retry'])

function calendarLink(event) {
  const { date, id } = event.segmentOf ?? event
  return { name: 'calendar', query: { date, event: id } }
}
</script>

<template>
  <aside aria-label="Today's calendar">
    <div class="timeline">
      <div class="point now">
        <time>{{ schedule.time }}</time>
        <span>Now</span>
      </div>
      <p v-if="loading" role="status">Loading calendar…</p>
      <p v-else-if="failed" role="alert">
        Some events may be missing. <button type="button" @click="$emit('retry')">Try again</button>
      </p>
      <div v-for="event in schedule.allDay" :key="event.id" class="point">
        <span>All day</span>
        <RouterLink :to="calendarLink(event)">{{ event.title }}</RouterLink>
      </div>
      <template v-for="(entry, index) in schedule.entries" :key="entry.event.id">
        <p v-if="entry.free && !failed" class="gap" :style="{ '--minutes': entry.free }">
          {{ entry.gap }}
        </p>
        <div class="point">
          <time>{{ entry.start }}</time>
          <RouterLink
            :class="{ next: index === 0 }"
            :to="calendarLink(entry.event)"
            :title="`${entry.start} – ${entry.end}`"
          >
            {{ entry.event.title }}
            <small v-if="entry.ongoing">Until {{ entry.end }}</small>
          </RouterLink>
        </div>
      </template>
      <p v-if="!loading && !failed && schedule.tail" class="tail">
        {{ schedule.entries.length ? schedule.tail : 'No more events today' }}
      </p>
    </div>
  </aside>
</template>

<style scoped>
aside {
  padding-top: 28px;
  font-size: 15px;
}
.timeline {
  position: relative;
  isolation: isolate;
  min-height: 456px;
  padding-bottom: var(--space-4);
}
.timeline::before {
  content: '';
  position: absolute;
  left: 56px;
  width: 2px;
  background: var(--sage);
  top: 12px;
  bottom: 0;
  z-index: -1;
}
.point {
  display: grid;
  grid-template-columns: 40px 14px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  margin-top: var(--space-1);
  font-weight: 600;
}
.point > :first-child {
  font-size: 14px;
}
.point::before {
  grid-column: 2;
  grid-row: 1;
  content: '';
  width: 8px;
  height: 8px;
  border-radius: 50%;
  border: 3px solid var(--text-primary);
  background: var(--bg-app);
}
.now {
  margin-top: 0;
  min-height: 24px;
  font-size: 14px;
}
.now::before {
  background: var(--text-primary);
}
p {
  margin-left: 74px;
  padding: var(--space-2) 6px;
  color: var(--text-secondary);
  line-height: 1.5;
}
.gap {
  display: flex;
  align-items: center;
  min-height: clamp(72px, calc(var(--minutes) * 0.74px), 288px);
}
.tail {
  margin-top: var(--space-4);
}
a,
button {
  font: inherit;
  font-weight: 600;
  color: inherit;
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-height: var(--target-size);
  text-decoration: none;
  overflow-wrap: anywhere;
  border-radius: var(--radius-row);
}
a {
  padding: var(--space-2);
  line-height: 1.5;
  font-size: 16px;
  background: var(--light-sage);
}
a.next {
  background: var(--cookie-ink);
  color: var(--cookie-paper);
}
small {
  font-size: var(--font-small);
}
button {
  border: 0;
  background: none;
  cursor: pointer;
  color: var(--heading-accent);
}
:is(a, button):hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}
:is(a, button):focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
@media (max-width: 800px) {
  aside {
    padding-top: var(--space-2);
  }
  .timeline {
    min-height: 0;
  }
  .gap {
    min-height: 64px;
  }
  .tail {
    margin-top: var(--space-1);
  }
}
</style>
