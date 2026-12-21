<script setup>
// Cards over the day and month grids: the first scheduling conflict ahead,
// and how many events Cookie booked this week.
defineProps({
  // { laterTitle, earlierTitle, overlapMinutes, dayLabel } or null.
  conflict: { type: Object, default: null },
  autoScheduledCount: { type: Number, default: 0 },
})

const emit = defineEmits(['show-conflict', 'dismiss-conflict'])
</script>

<template>
  <section class="calendar-insights" aria-label="Calendar insights">
    <article v-if="conflict" class="calendar-insight-card">
      <span class="insight-icon conflict-icon material-symbols-outlined" aria-hidden="true">
        warning_amber
      </span>
      <div class="insight-copy">
        <h2 class="section-title">Scheduling conflict</h2>
        <p>
          "{{ conflict.laterTitle }}" overlaps "{{ conflict.earlierTitle }}" by
          {{ conflict.overlapMinutes }} min on {{ conflict.dayLabel }}.
        </p>
        <div class="insight-actions">
          <button type="button" class="btn btn-primary" @click="emit('show-conflict')">Show</button>
          <button type="button" class="btn btn-secondary" @click="emit('dismiss-conflict')">
            Dismiss
          </button>
        </div>
      </div>
    </article>

    <article v-if="autoScheduledCount > 0" class="calendar-insight-card auto-scheduled-card">
      <span class="insight-icon auto-icon material-symbols-outlined" aria-hidden="true">bolt</span>
      <div class="insight-copy">
        <h2 class="section-title">Auto-scheduled</h2>
        <p>
          Cookie booked {{ autoScheduledCount }}
          {{ autoScheduledCount === 1 ? 'event' : 'events' }} this week around your availability.
        </p>
      </div>
    </article>
  </section>
</template>

<style scoped>
.calendar-insights {
  margin-top: 20px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.calendar-insights:empty {
  display: none;
}

.calendar-insight-card {
  padding: 20px;
  border: 1px solid var(--calendar-line);
  border-radius: var(--radius-card);
  background: var(--calendar-surface);
  box-shadow: var(--calendar-card-shadow);
  display: flex;
  align-items: flex-start;
  gap: 16px;
}

.insight-icon {
  width: 44px;
  height: 44px;
  border-radius: 13px;
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  font-size: 22px;
}

.conflict-icon {
  background: var(--calendar-coral-soft);
  color: var(--calendar-coral);
}

.auto-icon {
  background: var(--calendar-soft);
  color: var(--calendar-event-ink);
}

.insight-copy {
  min-width: 0;
}

.insight-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 16px;
}

.insight-copy p {
  margin: 4px 0 0;
  color: var(--calendar-muted);
  font-size: 14px;
  line-height: 1.48;
}

.auto-scheduled-card {
  grid-column: 1 / -1;
  align-items: center;
}

@media (max-width: 760px) {
  .calendar-insights {
    grid-template-columns: 1fr;
  }

  .calendar-insight-card,
  .auto-scheduled-card {
    grid-column: auto;
  }
}
</style>
