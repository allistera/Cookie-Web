// Only the pause control needs this list. Its counter tracks new arrivals,
// even though Pause also hides older non-Important mail.
export function heldInboxEmails(store) {
  const pause = store.inboxPause
  if (!pause || store.activeSearchQuery) return []
  return store.traditionalEmails.filter(
    (email) =>
      Date.parse(email.sentAt) > pause.at &&
      !pause.shown.has(email.id) &&
      email.id !== store.openEmailId &&
      !email.starred &&
      !store.isImportantEmail(email),
  )
}
