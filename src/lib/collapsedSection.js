import { createRailState } from './railState'

// Whether a sidebar section is folded down to its heading. Open by default;
// like the rails, the choice is kept in this browser only.
export function createCollapsedSection(storageKey) {
  const state = createRailState(storageKey)
  return {
    collapsed: state.isOpen,
    toggle: state.toggle,
    expand: () => state.setOpen(false),
  }
}
