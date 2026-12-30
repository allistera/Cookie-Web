// Whether a keyboard event or DOM target is inside an editable control
// (inputs, textareas, selects, or active contenteditable regions).
export function isEditableTarget(targetOrEvent) {
  const raw = targetOrEvent instanceof Element ? targetOrEvent : targetOrEvent?.target
  const target = raw instanceof Element ? raw : null
  if (!target) return false
  if (target instanceof HTMLElement && target.isContentEditable) return true
  return Boolean(
    target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'),
  )
}
