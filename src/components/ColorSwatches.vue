<script setup>
import { LABEL_PALETTE } from '../lib/labelPalette'

// "No colour" plus the eight colours task labels and email categories use,
// as a row of toggle buttons. Used for a document's background and for a
// tag's colour, so both read as the same family as the rest of the app.
defineProps({
  modelValue: { type: String, default: null },
  // Names the group for assistive technology, e.g. "Background colour".
  label: { type: String, required: true },
})
const emit = defineEmits(['update:modelValue'])

// In LABEL_PALETTE's order.
const NAMES = ['Red', 'Orange', 'Green', 'Blue', 'Purple', 'Pink', 'Teal', 'Grey']
const OPTIONS = [
  { name: 'None', value: null },
  ...LABEL_PALETTE.map((value, index) => ({ name: NAMES[index], value })),
]
</script>

<template>
  <div class="color-swatches" role="group" :aria-label="label">
    <button
      v-for="option in OPTIONS"
      :key="option.name"
      type="button"
      class="color-swatch"
      :class="{ none: !option.value, selected: modelValue === option.value }"
      :style="option.value ? { '--swatch': option.value } : undefined"
      :title="option.name"
      :aria-label="option.name"
      :aria-pressed="modelValue === option.value"
      @click="emit('update:modelValue', option.value)"
    ></button>
  </div>
</template>

<style scoped>
.color-swatches {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.color-swatch {
  position: relative;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: var(--swatch);
  cursor: pointer;
  transition: transform var(--transition-fast);
}

.color-swatch:hover {
  transform: scale(1.12);
}

/* The ring sits outside the dot, in the page's own colour, so it reads on
   every swatch in light and dark. */
.color-swatch.selected {
  box-shadow:
    0 0 0 2px var(--bg-card),
    0 0 0 4px var(--swatch, var(--text-secondary));
}

.color-swatch:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 3px;
}

/* "None": an empty ring with a stroke through it. */
.color-swatch.none {
  background: transparent;
  box-shadow: inset 0 0 0 1.5px var(--border-color);
}

.color-swatch.none::after {
  content: '';
  position: absolute;
  inset: 8px 2px;
  border-radius: 1px;
  background: var(--text-secondary);
  opacity: 0.55;
  transform: rotate(-45deg);
}

.color-swatch.none.selected {
  box-shadow: inset 0 0 0 1.5px var(--text-secondary);
}
</style>
