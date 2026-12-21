import { fixtureMailRow } from './emails.js'
import { fixtureOtherMessageId } from './ids.js'

// The mail each promise was made in; it is in no mailbox list.
const MESSAGE_IDS = { refund: 11, proposal: 12, travel: 13 }

export function fixtureCommitments() {
  const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString()
  function promise(id, name, address, subject, quote, due, sent = false) {
    return {
      id,
      status: 'open',
      quote,
      dueOn: due === null ? null : day(due).slice(0, 10),
      message: fixtureMailRow({
        id: fixtureOtherMessageId(MESSAGE_IDS[id]),
        subject,
        snippet: quote,
        sent_at: day(-3),
        is_sent: sent,
        from_name: sent ? 'You' : name,
        from_address: sent ? 'owner@example.com' : address,
        recipients: { to: sent ? [{ name, address }] : [] },
        is_unread: false,
        is_starred: false,
      }),
    }
  }
  return [
    promise(
      'refund',
      'Amelia Chen',
      'amelia@example.com',
      'Return confirmation · Order #1842',
      "I'll get that refund processed tomorrow.",
      -2,
    ),
    promise(
      'proposal',
      'James Miller',
      'james@example.com',
      'Design proposal',
      "I'll send you the proposal by Friday.",
      2,
      true,
    ),
    promise(
      'travel',
      'Sam Carter',
      'sam@example.com',
      'Travel arrangements',
      "I'll confirm the train times once the tickets arrive.",
      null,
    ),
  ]
}
