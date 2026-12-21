// What the composer and the reply box do when this tab runs an older Cookie
// than the one deployed (see features/mail/sendingChunks): fetch the send code as a
// message opens, offer a Reload that keeps the message, and bring the
// message back after it. Not in the entry: only the views that write mail
// load it, and they load it before Send can be pressed.

import { useToastStore } from '../../stores/toasts'
import { loadAttachmentUpload, loadMailSending } from './sendingChunks'
import { afterHeldWrites } from '../../lib/staleChunkReload'

// Called when a message is opened for writing. Resolves to the load error,
// or null once both chunks are here.
export function warmSending() {
  return Promise.all([loadMailSending(), loadAttachmentUpload()]).then(
    () => null,
    (error) => error,
  )
}

let offered = null

// Shows `message` with a Reload that first runs `keep` (which saves the
// message and may name the page to come back to). A keep that throws means
// the message is not safe yet: nothing reloads. Nor while an email is
// counting down or being sent; a send in flight elsewhere is waited for.
// `quiet` leaves an offer already on screen in place.
export function offerReload(store, message, keep, { quiet = false } = {}) {
  const toasts = useToastStore()
  const showing = offered && toasts.toasts.some((toast) => toast.id === offered)
  if (showing && quiet) return
  if (showing) toasts.dismissToast(offered)
  offered = store.notify(message, 'error', {
    label: 'Reload',
    undo: false,
    timeout: 15_000,
    run: async () => {
      if (store.pendingSend || store.isSendingEmail) {
        store.notify('An email is still being sent. Reload once it has gone.', 'error')
        return
      }
      let href
      try {
        href = await keep()
      } catch (error) {
        console.error('Could not save before reloading:', error)
        store.notify('Your message could not be saved, so Cookie did not reload.', 'error')
        return
      }
      afterHeldWrites(() => {
        if (href) globalThis.location.assign(href)
        else globalThis.location.reload()
      })
    },
  })
}

// A message kept across that reload (same tab, so sessionStorage): the draft
// row it was saved to, its recovery copy and its send identity, so it comes
// back ready to send once, as the same request.
const resumeKey = (kind) => `cookie-resume-${kind}`

export function rememberResume(kind, value) {
  globalThis.sessionStorage.setItem(resumeKey(kind), JSON.stringify(value))
}

export function readResume(kind, owner) {
  try {
    const value = JSON.parse(globalThis.sessionStorage.getItem(resumeKey(kind)))
    return value?.owner === owner ? value : null
  } catch {
    return null
  }
}

export function forgetResume(kind) {
  globalThis.sessionStorage.removeItem(resumeKey(kind))
}

// The newer of a draft row and its local recovery copy, which can hold
// typing the row never got.
export function newerOfRowAndRecovery(row, recovery) {
  if (!recovery?.snapshot || recovery.savedAt <= (Date.parse(row.updatedAt) || 0)) return row
  return { ...row, ...recovery.snapshot, id: row.id }
}
