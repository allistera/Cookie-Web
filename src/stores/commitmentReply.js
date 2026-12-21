import { htmlToText, plainTextToHtml } from '../features/mail/composeHtml'
import { followUpSubject } from './compose'

// Reply in the source thread, without copying Cc or Bcc. Leave an update
// on our own promise blank so it never claims progress we cannot verify.
export async function draftCommitmentReply(store, { message, quote }, signal) {
  // Join the startup load before filling the body. A late signature can
  // only be added automatically to a blank draft.
  if (store.composeOwnerSub && !store.composePreferencesLoaded) {
    const session = store.composerSessionId
    await store.loadComposePreferences()
    if (signal?.aborted || session !== store.composerSessionId) return
    if (!store.composePreferencesLoaded) {
      store.notify('Could not load your signature. Check the draft before sending.', 'error')
    }
  }
  store.setComposerAside()
  store.openComposer()
  store.composerTo = message.is_sent
    ? (message.recipients?.to ?? [])
        .map((person) => person.address)
        .filter(Boolean)
        .join(', ')
    : message.from_address
  store.composerSubject = followUpSubject(message.subject)
  store.composerReplyToMessageId = message.id
  if (!message.is_sent) {
    const text = `Hi,\n\nI'm following up on your earlier message. Could you let me know where things stand?\n\n> ${quote}\n\nThanks!`
    store.composerHtml = plainTextToHtml(text) + store.composerHtml
    store.composerTextArea = [text, htmlToText(store.signatureHtml)].filter(Boolean).join('\n\n')
  }
}
