// The code a send needs, loaded before Send can be pressed.
//
// Sending and uploading live in their own chunks so the entry stays small.
// Fetched only when Send was pressed, a tab opened before a deploy asked for
// a chunk that no longer exists, the stale-chunk reload fired, and the reply
// was never sent (21 Dec 2026). So the composer and the reply box warm these
// as they open (features/mail/appUpdated), and a load that fails is a loud
// APP_UPDATED error for the caller, never a reload (see loadCriticalChunk).
// A failed load is forgotten, so the next press tries again. Only the
// loaders live here, in the entry; the notice and the Reload that keeps the
// message are in features/mail/appUpdated, beside the composer and the reply box.

import { loadCriticalChunk } from '../../lib/staleChunkReload'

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
