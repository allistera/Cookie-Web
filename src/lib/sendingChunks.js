// The code a send needs, loaded before Send can be pressed.
//
// Sending and uploading live in their own chunks so the entry stays small.
// Fetched only when Send was pressed, a tab opened before a deploy asked for
// a chunk that no longer exists, the stale-chunk reload fired, and the reply
// was never sent (21 Dec 2026). So the composer and the reply box warm these
// as they open, and a load that fails is a loud APP_UPDATED error for the
// caller, never a reload (see loadCriticalChunk). A failed load is forgotten,
// so the next press tries again.

import { loadCriticalChunk } from './staleChunkReload'

const chunks = {
  mailSending: { load: () => import('./mailSending'), loading: null },
  attachmentUpload: { load: () => import('./attachmentUpload'), loading: null },
}

function loadChunk(name) {
  const chunk = chunks[name]
  return (chunk.loading ??= loadCriticalChunk(chunk.load).catch((error) => {
    chunk.loading = null
    throw error
  }))
}

export const loadMailSending = () => loadChunk('mailSending')
export const loadAttachmentUpload = () => loadChunk('attachmentUpload')

// Stands in another way to fetch a chunk (a tab whose chunk is gone, say) and
// returns a function that puts the real one back.
/** @internal */
export function replaceChunkLoader(name, load) {
  const previous = chunks[name]
  chunks[name] = { load, loading: null }
  return () => {
    chunks[name] = { load: previous.load, loading: null }
  }
}

// Called when a message is opened for writing. Resolves to the load error,
// or null once both chunks are here.
export function warmSending() {
  return Promise.all([loadMailSending(), loadAttachmentUpload()]).then(
    () => null,
    (error) => error,
  )
}

// Tells the person their message could not go because this tab runs an older
// Cookie, with a Reload that first saves it (`keep`, which may name the page
// to come back to). A save that fails leaves the page as it is rather than
// reload away from the message.
export function notifyAppUpdated(store, message, keep) {
  store.notify(message, 'error', {
    label: 'Reload',
    undo: false,
    timeout: 15_000,
    run: async () => {
      let href
      try {
        href = await keep?.()
      } catch (error) {
        console.error('Could not save before reloading:', error)
        store.notify('Your message could not be saved, so Cookie did not reload.', 'error')
        return
      }
      if (href) globalThis.location.assign(href)
      else globalThis.location.reload()
    },
  })
}
