import { readonly, ref } from 'vue'

// Tool columns in mail, documents, tasks and calendar can be dragged wider
// or narrower. The choice is deliberately temporary: it lives in memory for
// this page load only and every reload starts from the default widths.
export const SIDEBAR_MIN_WIDTH = 180
export const SIDEBAR_MAX_WIDTH = 480

// null until the user resizes, so the grid uses its default width.
const width = ref(null)

function clampSidebarWidth(value) {
  return Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, value)))
}

export function useSidebarWidth() {
  return {
    width: readonly(width),
    setWidth(value) {
      width.value = clampSidebarWidth(value)
    },
    resetWidth() {
      width.value = null
    },
  }
}
