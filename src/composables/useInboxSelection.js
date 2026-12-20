import { computed, ref, watch } from 'vue'

import { useInboxStore, isInboxRow } from '../stores/inbox'

/**
 * The inbox list's multi-select: the rows ticked by their checkboxes, the
 * bulk actions their keyboard shortcuts run (Done, Mark read, Delete) and the
 * open state of the bulk bar's menus. The bar's other actions load with it
 * (useInboxBulkActions). `list` is the view's useInboxTabs().
 */
export function useInboxSelection(list) {
  const store = useInboxStore()

  // --- Multi-select (row checkboxes) ---
  // Local view state: ids picked via the row checkboxes. selectedEmails maps
  // them back through the visible list, so ids that leave the list (archived,
  // filtered away) drop out on their own.
  const selectedIds = ref(new Set())

  const selectedEmails = computed(() =>
    list.flatEmails.value.filter((e) => selectedIds.value.has(e.id)),
  )

  function isSelected(email) {
    return selectedIds.value.has(email.id)
  }

  function toggleSelect(email) {
    const next = new Set(selectedIds.value)
    if (next.has(email.id)) next.delete(email.id)
    else next.add(email.id)
    selectedIds.value = next
  }

  function clearSelection() {
    selectedIds.value = new Set()
  }

  // A selection belongs to the list it was made in: switching tab or filter
  // drops it, so bulk shortcuts never act on rows the user can no longer see.
  watch([list.activeFilter, list.activeTab], clearSelection)

  function markSelectedDone() {
    const emails = [...selectedEmails.value]
    const undoActions = []
    const batchWrite = emails.length
      ? store.sendMessagesPatch(
          emails.map((email) => email.id),
          {
            is_archived: true,
            is_unread: false,
          },
        )
      : Promise.resolve()
    const persist = (email, changes) =>
      changes.is_archived === true ? batchWrite : store.updateMessage(email.id, changes)
    for (const email of emails) {
      store.archiveEmail(email, false, undoActions, persist)
    }
    clearSelection()
    store.notify(
      `${emails.length} ${emails.length === 1 ? 'email' : 'emails'} marked done.`,
      'info',
      {
        label: 'Undo',
        run: () => Promise.all(undoActions.toReversed().map((undo) => undo())),
      },
    )
  }

  // Marks every selected email as read.
  async function markSelectedRead() {
    const emails = [...selectedEmails.value].filter((email) => email.unread)
    const traditionalIds = new Set(store.traditionalEmails.map((item) => item.id))
    for (const email of emails) {
      email.unread = false
      if (traditionalIds.has(email.id) && isInboxRow(store, email))
        store.unreadInboxCount = Math.max(0, store.unreadInboxCount - 1)
    }
    let succeeded = true
    try {
      if (emails.length)
        await store.sendMessagesPatchSerialized(
          emails.map((email) => email.id),
          { is_unread: false },
        )
    } catch {
      succeeded = false
      for (const email of emails) {
        email.unread = true
        if (traditionalIds.has(email.id) && isInboxRow(store, email)) store.unreadInboxCount++
      }
      store.notify('Failed to mark messages as read.', 'error')
    }
    clearSelection()
    if (succeeded) store.notify('Marked as read.')
  }

  // Soft-deletes every selected email.
  function deleteSelected() {
    const emails = [...selectedEmails.value]
    const undoActions = []
    const batchWrite = emails.length
      ? store.sendMessagesPatch(
          emails.map((email) => email.id),
          { is_deleted: true },
        )
      : Promise.resolve()
    const persist = (email, changes) =>
      changes.is_deleted === true ? batchWrite : store.updateMessage(email.id, changes)
    for (const email of emails) {
      store.deleteEmail(email, false, undoActions, persist)
    }
    clearSelection()
    store.notify(`${emails.length} ${emails.length === 1 ? 'email' : 'emails'} deleted.`, 'info', {
      label: 'Undo',
      run: () => Promise.all(undoActions.toReversed().map((undo) => undo())),
    })
  }

  // The bar's Label, Category and Reschedule menus ('l' opens the first).
  const bulkLabelOpen = ref(false)
  const bulkCategoryOpen = ref(false)
  const bulkScheduleOpen = ref(false)

  // A click outside the bar's menus closes them all.
  function closeBulkMenus() {
    bulkScheduleOpen.value = false
    bulkLabelOpen.value = false
    bulkCategoryOpen.value = false
  }

  return {
    selectedEmails,
    isSelected,
    toggleSelect,
    clearSelection,
    markSelectedDone,
    markSelectedRead,
    deleteSelected,
    bulkLabelOpen,
    bulkCategoryOpen,
    bulkScheduleOpen,
    closeBulkMenus,
  }
}
