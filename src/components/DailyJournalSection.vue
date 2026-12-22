<script setup>
import { ref } from 'vue'

defineProps({
  label: { type: String, required: true },
  source: { type: Object, required: true },
  empty: { type: String, required: true },
})
const expanded = ref(false)
const preview = 2
</script>

<template>
  <section class="journal-group" :aria-label="label" :aria-busy="source.loading">
    <h3>
      {{ label }}
      <span v-if="source.rows.length"
        >{{ source.rows.length }}{{ source.truncated ? '+' : '' }}</span
      >
    </h3>
    <div>
      <button v-if="source.failed" type="button" class="more" @click="source.refresh">
        Couldn't load {{ label.toLowerCase() }}. Retry
      </button>
      <ul v-if="source.rows.length">
        <li v-for="row in expanded ? source.rows : source.rows.slice(0, preview)" :key="row.id">
          <slot :row="row" />
        </li>
      </ul>
      <span v-else-if="!source.failed">{{ source.loading ? 'Loading…' : empty }}</span>
      <button
        v-if="source.rows.length > preview"
        type="button"
        class="more"
        :aria-expanded="expanded"
        @click="expanded = !expanded"
      >
        {{ expanded ? 'Show less' : `Show ${source.rows.length - preview} more` }}
      </button>
      <span v-if="source.truncated">Some results are missing.</span>
    </div>
  </section>
</template>

<style scoped>
.journal-group {
  display: grid;
  grid-template-columns: minmax(142px, 26%) minmax(0, 1fr);
  gap: 12px;
  padding: 9px 0;
  line-height: 26px;
  border-top: 1px solid var(--border-color);
}
h3 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}
span {
  color: var(--text-secondary);
  font-weight: 400;
  font-size: 13px;
}
h3 span {
  margin-left: 4px;
  font-variant-numeric: tabular-nums;
}
ul {
  list-style: none;
  padding: 0;
  margin: 0;
}
li {
  display: flex;
  align-items: center;
  gap: 6px;
}
.more {
  display: block;
  background: none;
  padding: 0;
  border: none;
  color: var(--text-blue);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.more:hover {
  text-decoration: underline;
}
@container (max-width: 470px) {
  .journal-group {
    grid-template-columns: minmax(0, 1fr);
    gap: 0;
  }
}
</style>
