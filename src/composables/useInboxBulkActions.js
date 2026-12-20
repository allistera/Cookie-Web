import { useInboxStore } from '../stores/inbox'
import { normalizeSender, useSendersStore } from '../stores/senders'

/**
 * The bulk bar's actions beyond its keyboard shortcuts: star, label,
 * category and reschedule the selection, and in New senders accept, block or
 * restore it. Loaded with the bar (InboxBulkBar.vue), which only shows once a
 * row is ticked. `selection` is the view's useInboxSelection() and
 * `screening` its useSenderScreening().
 */
export function useInboxBulkActions({ selection, screening }) {
  const store = useInboxStore()
  const senders = useSendersStore()
  const { selectedEmails, clearSelection, bulkLabelOpen, bulkCategoryOpen, bulkScheduleOpen } =
    selection
  const { decidingSenders } = screening

  // Stars the whole selection; if every selected email is already starred the
  // action unstars them instead (same flip semantics as the row star).
  async function starSelected() {
    const emails = [...selectedEmails.value]
    const target = !emails.every((e) => e.starred)
    const changed = emails.filter((email) => email.starred !== target)
    if (!changed.length) return clearSelection()
    const applyStar = (email, starred) => {
      email.starred = starred
      if (['held', 'blocked'].includes(email.screeningStatus)) return
      store.adjustStarredCount(starred ? 1 : -1)
      if (store.isStarredLoaded) {
        const index = store.starredEmails.findIndex((item) => item.id === email.id)
        if (starred && index === -1) store.starredEmails.unshift(email)
        else if (!starred && index > -1) store.starredEmails.splice(index, 1)
      }
    }
    for (const email of changed) {
      applyStar(email, target)
    }
    try {
      await store.sendMessagesPatchSerialized(
        changed.map((email) => email.id),
        { is_starred: target },
      )
    } catch {
      for (const email of changed) {
        applyStar(email, !target)
      }
      store.notify('Failed to update starred state.', 'error')
    }
    clearSelection()
  }

  function toggleBulkLabelMenu() {
    bulkCategoryOpen.value = false
    bulkLabelOpen.value = !bulkLabelOpen.value
  }

  function toggleBulkCategoryMenu() {
    bulkLabelOpen.value = false
    bulkCategoryOpen.value = !bulkCategoryOpen.value
  }

  // Applies a label to every selected email. Unlike the reader's label menu
  // (which toggles), bulk-label always adds because the selection may be a mix.
  async function labelSelected(label) {
    const emails = [...selectedEmails.value]
    const changed = emails.filter(
      (email) => !(email.labels || []).some((item) => item.name === label.name),
    )
    bulkLabelOpen.value = false
    try {
      if (changed.length)
        await store.sendMessagesPost(
          changed.map((email) => email.id),
          'add_label',
          { label_id: label.id },
        )
      for (const email of changed) {
        email.labels = [
          ...(email.labels || []),
          { name: label.name, color: label.color, kind: label.kind },
        ]
      }
      store.notify(`Label "${label.name}" applied.`)
    } catch {
      store.notify('Failed to update tags.', 'error')
    }
    clearSelection()
  }

  async function categorySelected(category) {
    const emails = [...selectedEmails.value]
    bulkCategoryOpen.value = false
    let changed = 0
    try {
      if (emails.length) {
        const result = await store.sendMessagesPatch(
          emails.map((email) => email.id),
          {
            category_id: category?.id ?? null,
          },
        )
        const changedIdSet = new Set(result.queued ? emails.map((email) => email.id) : result.ids)
        changed = result.queued ? emails.length : result.updated
        for (const list of [
          store.traditionalEmails,
          store.starredEmails,
          store.labelEmails,
          store.sentEmails,
          store.spamEmails,
          store.snoozedEmails,
          store.doneEmails,
          store.screeningEmails,
          store.blockedEmails,
        ]) {
          for (const email of list) {
            if (changedIdSet.has(email.id)) email.category = category ?? null
          }
        }
      }
    } catch {
      store.notify('Failed to update category.', 'error')
    }
    clearSelection()
    if (changed) {
      store.notify(
        category
          ? `Category "${category.name}" applied to ${changed} ${changed === 1 ? 'email' : 'emails'}.`
          : `Category cleared from ${changed} ${changed === 1 ? 'email' : 'emails'}.`,
      )
    }
  }

  async function scheduleSelected(choice) {
    const emails = [...selectedEmails.value]
    const undoActions = []
    bulkScheduleOpen.value = false
    clearSelection()
    const scheduledFor = choice.date.toISOString()
    const batchWrite = emails.length
      ? store.sendMessagesPatch(
          emails.map((email) => email.id),
          { scheduled_for: scheduledFor },
        )
      : Promise.resolve()
    const persist = (email, changes) =>
      changes.scheduled_for === scheduledFor ? batchWrite : store.updateMessage(email.id, changes)
    const results = await Promise.all(
      emails.map((email) =>
        store.scheduleEmail(email, scheduledFor, choice.label, false, undoActions, persist),
      ),
    )
    const scheduledCount = results.filter(Boolean).length
    if (scheduledCount) {
      store.notify(
        `${scheduledCount} ${scheduledCount === 1 ? 'email' : 'emails'} scheduled for ${choice.label}.`,
        'info',
        {
          label: 'Undo',
          run: () => Promise.all(undoActions.toReversed().map((undo) => undo())),
        },
      )
    }
  }

  // Accept or Block every sender selected in New senders. One decision per
  // domain is enough: it covers the other addresses on that domain (reported
  // back as related), so those are skipped.
  async function restoreSelectedMessage() {
    if (decidingSenders.value || selectedEmails.value.length !== 1) return
    const email = selectedEmails.value[0]
    decidingSenders.value = 'restore'
    try {
      if (
        await senders.update({
          action: 'restore',
          address: normalizeSender(email.address),
          messageId: email.id,
        })
      ) {
        clearSelection()
        await store.refreshSenderMail()
        store.notify('Message restored without accepting its sender.')
      } else store.notify(senders.error || 'Could not restore this message.', 'error')
    } finally {
      decidingSenders.value = null
    }
  }

  async function decideSelectedSenders(action) {
    if (decidingSenders.value) return
    const snapshot = [...selectedEmails.value]
    const firstEmailByAddress = new Map()
    for (const email of snapshot) {
      const address = normalizeSender(email.address)
      if (address && !firstEmailByAddress.has(address)) firstEmailByAddress.set(address, email.id)
    }
    decidingSenders.value = action
    const covered = new Set()
    let decided = 0
    let failed = 0
    try {
      for (const [address, messageId] of firstEmailByAddress) {
        if (covered.has(address)) continue
        if (await senders.update({ action, address, messageId })) {
          decided++
          covered.add(address)
          for (const related of senders.lastRelated) covered.add(related)
        } else failed++
      }
      // Approving mail counts as reading it: the accepted emails reach the
      // inbox already read instead of arriving there as new unread mail. The
      // PATCHes settle before the reload so it can't fetch them unread again.
      if (action === 'accept') {
        await Promise.all(
          snapshot
            .filter((email) => covered.has(normalizeSender(email.address)))
            .map((email) => store.setUnread(email, false)),
        )
      }
      clearSelection()
      await store.refreshSenderMail()
    } finally {
      decidingSenders.value = null
    }
    const verb = action === 'block' ? 'Blocked' : 'Accepted'
    const noun = (count) => `${count} ${count === 1 ? 'sender' : 'senders'}`
    if (!failed) store.notify(`${verb} ${noun(decided)}.`)
    else
      store.notify(
        `${verb} ${noun(decided)}; ${noun(failed)} could not be changed. ${senders.error}`.trim(),
        'error',
      )
  }

  return {
    starSelected,
    toggleBulkLabelMenu,
    toggleBulkCategoryMenu,
    labelSelected,
    categorySelected,
    scheduleSelected,
    restoreSelectedMessage,
    decideSelectedSenders,
  }
}
