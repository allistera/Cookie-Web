import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

export function useTaskPanelFocus(close) {
  const menuOpen = ref(false)
  const menuRoot = ref(null)
  const menuButton = ref(null)
  const menu = ref(null)

  async function toggleMenu() {
    menuOpen.value = !menuOpen.value
    if (!menuOpen.value) return
    await nextTick()
    menu.value?.querySelector('[role="menuitem"]')?.focus()
  }

  function closeMenu({ refocus = true } = {}) {
    if (!menuOpen.value) return
    menuOpen.value = false
    if (refocus) menuButton.value?.focus()
  }

  function runMenuAction(action) {
    closeMenu()
    return action()
  }

  // A click anywhere else in the panel closes the menu. The dialog stops clicks
  // from reaching the backdrop (which would close the whole panel), so this is
  // where an "outside" click is seen; a backdrop click closes everything anyway.
  function onPanelClick(event) {
    if (!menuOpen.value) return
    if (event.target instanceof Node && menuRoot.value?.contains(event.target)) return
    closeMenu({ refocus: false })
  }

  // The panel is aria-modal: Tab and Shift+Tab cycle inside it, and a focus
  // that has fallen out of it (an inline edit unmounting, say) comes back in.
  const panel = ref(null)
  const closeButton = ref(null)

  function trapTab(event) {
    const focusable = [
      ...panel.value.querySelectorAll('a[href], input, select, textarea, button, [tabindex="0"]'),
    ].filter(
      (element) =>
        !element.disabled && !element.hidden && element.getAttribute('aria-hidden') !== 'true',
    )
    const first = focusable[0]
    const last = focusable.at(-1)
    if (!first) return
    const active = document.activeElement
    if (!panel.value.contains(active)) {
      // Only reclaim focus that was lost to the page; focus in another overlay
      // stacked above the panel (such as the command palette) stays there.
      if (active && active !== document.body) return
      event.preventDefault()
      ;(event.shiftKey ? last : first).focus()
    } else if (event.shiftKey && active === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && active === last) {
      event.preventDefault()
      first.focus()
    }
  }

  function onKeydown(event) {
    if (event.key === 'Tab' && panel.value) return trapTab(event)
    if (event.key !== 'Escape' || event.defaultPrevented) return
    if (document.querySelector('.cp-overlay.active')) return
    // Escape with the menu open is asking to leave the menu, not the panel.
    if (menuOpen.value) {
      closeMenu()
      return
    }
    close()
  }

  // Focus moves into the panel when it opens and returns to whatever opened it
  // once it closes.
  let opener = null
  onMounted(() => {
    opener = document.activeElement
    closeButton.value?.focus()
    document.addEventListener('keydown', onKeydown)
  })
  onBeforeUnmount(() => {
    document.removeEventListener('keydown', onKeydown)
    if (opener?.isConnected) opener.focus?.()
  })

  return {
    panel,
    closeButton,
    menuOpen,
    menuRoot,
    menuButton,
    menu,
    toggleMenu,
    runMenuAction,
    onPanelClick,
  }
}
