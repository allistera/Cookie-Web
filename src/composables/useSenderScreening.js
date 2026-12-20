import { ref } from 'vue'

import { useInboxStore } from '../stores/inbox'
import { normalizeSender, useSendersStore } from '../stores/senders'

/**
 * Deciding the sender of the held email open in the reader (mail waiting in
 * New senders), and which sender decision is in flight. The bulk bar decides
 * the selected rows' senders (useInboxBulkActions).
 *
 * `reader` carries the list the reader steps through: activeFilter and
 * flatEmails (refs), openIndex (a ref to the open email's place in
 * flatEmails) and openReader(email).
 */
export function useSenderScreening(reader) {
  const store = useInboxStore()
  const senders = useSendersStore()

  // The sender/release action in flight for the list's selection (the bulk
  // bar's New senders buttons, useInboxBulkActions), or null.
  const decidingSenders = ref(null)

  // Accept or Block the sender of the held email open in the reader (mail
  // waiting in New senders). The decision clears that sender's held mail from
  // the list; like Done, the reader then moves on to the next email still
  // waiting for review (the one that took its place, else the new last one).
  const decidingOpenSender = ref(null)

  async function decideOpenSender(action) {
    const email = store.openEmail
    if (!email || decidingOpenSender.value || decidingSenders.value) return
    const address = normalizeSender(email.address)
    decidingOpenSender.value = action
    try {
      if (!(await senders.update({ action, address, messageId: email.id }))) {
        store.notify(senders.error || 'Could not change this sender.', 'error')
        return
      }
      const verb = action === 'block' ? 'Blocked' : 'Accepted'
      // A domain decision also moves other senders' held mail on that domain;
      // say so, as those emails leave the list too.
      const related = senders.lastRelated
      const also = related.length
        ? ` Also ${verb.toLowerCase()} ${related.join(', ')} on the same domain.`
        : ''
      store.notify(`${verb} ${address}.${also}`)
      // Opening marked it read already; approving it keeps it so even if the
      // user flagged it unread again before deciding.
      if (action === 'accept') await store.setUnread(email, false)
      const reviewing = reader.activeFilter.value === 'screening'
      const index = reader.openIndex.value
      await store.refreshSenderMail()
      if (!reviewing || reader.activeFilter.value !== 'screening') return
      const remaining = reader.flatEmails.value
      const next = remaining[Math.max(index, 0)] ?? remaining[remaining.length - 1]
      if (next) reader.openReader(next)
    } finally {
      decidingOpenSender.value = null
    }
  }

  return { decidingSenders, decidingOpenSender, decideOpenSender }
}
