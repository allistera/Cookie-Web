<script setup>
import { onBeforeUnmount, ref } from 'vue'

import {
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  useSidebarWidth,
} from '../composables/useSidebarWidth'

// Drag the gap after the first group to adjust the width of each column.
const KEY_STEP = 16
const props = defineProps({ defaultWidth: { type: Number, default: 256 } })

const { width, setWidth, resetWidth } = useSidebarWidth()
const handle = ref(null)
const dragging = ref(false)
let startX = 0
let startWidth = 0

function sidebarWidth() {
  return (
    width.value ??
    handle.value?.parentElement?.querySelector('.tools-group:not(:empty)')?.offsetWidth ??
    props.defaultWidth
  )
}

function onPointerDown(event) {
  if (event.button !== 0) return
  event.preventDefault()
  startX = event.clientX
  startWidth = sidebarWidth()
  dragging.value = true
  handle.value?.setPointerCapture?.(event.pointerId)
  document.body.classList.add('sidebar-resizing')
}

function onPointerMove(event) {
  if (!dragging.value) return
  setWidth(startWidth + event.clientX - startX)
}

function stopDragging() {
  if (!dragging.value) return
  dragging.value = false
  document.body.classList.remove('sidebar-resizing')
}

function onKeydown(event) {
  const current = sidebarWidth()
  const next = {
    ArrowLeft: current - KEY_STEP,
    ArrowRight: current + KEY_STEP,
    Home: SIDEBAR_MIN_WIDTH,
    End: SIDEBAR_MAX_WIDTH,
  }[event.key]
  if (event.key === 'Escape') {
    resetWidth()
  } else if (next === undefined) {
    return
  } else {
    setWidth(next)
  }
  event.preventDefault()
}

onBeforeUnmount(stopDragging)
</script>

<template>
  <div
    ref="handle"
    class="sidebar-resizer"
    :class="{ dragging }"
    role="separator"
    aria-orientation="vertical"
    aria-label="Resize columns"
    :aria-valuemin="SIDEBAR_MIN_WIDTH"
    :aria-valuemax="SIDEBAR_MAX_WIDTH"
    :aria-valuenow="width ?? defaultWidth"
    tabindex="0"
    title="Drag to resize the columns. Double-click to reset."
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="stopDragging"
    @pointercancel="stopDragging"
    @lostpointercapture="stopDragging"
    @dblclick="resetWidth"
    @keydown="onKeydown"
  ></div>
</template>

<style scoped>
.sidebar-resizer {
  position: absolute;
  top: var(--space-2);
  left: calc(var(--tool-width) + 2px);
  width: var(--target-size);
  height: var(--target-size);
  cursor: col-resize;
  touch-action: none;
  z-index: 1;
}

/* A thin line that appears on hover, focus and while dragging. */
.sidebar-resizer::after {
  content: '';
  position: absolute;
  top: 8px;
  bottom: 8px;
  left: 21px;
  width: 2px;
  border-radius: 1px;
  background: var(--border-color);
  transition: background-color 0.15s;
}

.sidebar-resizer:hover::after,
.sidebar-resizer.dragging::after,
.sidebar-resizer:focus-visible::after {
  background: var(--focus-ring);
}

.sidebar-resizer:focus-visible {
  outline: 2px solid var(--focus-ring);
}

@media (max-width: 760px) {
  .sidebar-resizer {
    display: none;
  }
}
</style>
