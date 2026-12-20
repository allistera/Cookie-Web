import { useInboxStore } from '../stores/inbox'
import { normalizeSender, useSendersStore } from '../stores/senders'

// Hoisted once — toLocaleString with options constructs a DateTimeFormat
// internally on every call, which is expensive when rendering N Sent rows.
const READ_RECEIPT_FMT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})

// A follow-up reminder's time, on the reply's Remind me button and the
// reader's More menu.
export const FOLLOW_UP_FMT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})

/**
 * How the inbox's list rows, The Feed and the reader show an email: whether
 * its remote images load, whether it carries an AI summary, and its read
 * receipt.
 */
export function useEmailDisplay() {
  const store = useInboxStore()
  const senders = useSendersStore()

  // Mail from a sender you accepted (that address, or its domain) is trusted
  // like Important mail and opens with its remote images. The decision can
  // arrive just after the body renders; EmailBody widens to images when it does.
  function senderAccepted(email) {
    return senders.known[normalizeSender(email.address)] === 'accepted'
  }

  // Whether the email is read with its remote images in place rather than
  // behind "Show images": the reader and The Feed's posts share this test.
  function showsRemoteImages(email) {
    return (
      !['held', 'blocked'].includes(email.screeningStatus) &&
      (store.isImportantEmail(email) || senderAccepted(email))
    )
  }

  // An earlier message in the open conversation is trusted on its own merits:
  // its listed row when loaded, otherwise whether its sender was accepted.
  function threadMessageShowsImages(message) {
    const row = store.emailById(message.id)
    if (row) return showsRemoteImages(row)
    return senders.known[normalizeSender(message.from_address)] === 'accepted'
  }

  function emailHasAiSummary(email) {
    const threadId = store.messageBodies.get(email.id)?.threadId
    return Boolean(email.hasAiSummary || (threadId && store.threadSummaries.get(threadId)))
  }

  return { showsRemoteImages, threadMessageShowsImages, emailHasAiSummary }
}

// Outbound rows (Sent view, sent copies surfaced by search, and a sent email
// open in the reader) say when the mail was opened.
export function readReceiptTitle(email) {
  if (!email.readAt) return 'Sent — not opened yet'
  return `Opened ${READ_RECEIPT_FMT.format(new Date(email.readAt))}`
}

// Re-enter the normal document-level shortcut pipeline for key presses that
// originated inside the isolated HTML-email frame. This lets the reader and
// other global shortcut owners apply their existing guards in one place.
// Dispatched from the focused element (the frame itself) rather than the
// document: the guards read target.closest(), which the document does not
// have (Sentry COOKIE-WEB-1M).
export function forwardEmailKeydown(event) {
  const origin = document.activeElement instanceof Element ? document.activeElement : document.body
  origin.dispatchEvent(event)
}
