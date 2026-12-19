// Save to Documents: files an email attachment into a Documents folder. Mail
// and Documents keep their files apart, so the attachment is copied: its bytes
// are read the way a download reads them and uploaded as an ordinary file,
// with the attachment's id so the copy remembers its email (Cookie-Worker
// cookie-web-tasks, files.js). The email keeps its attachment.
//
// This is its own module, loaded with the dialog, so none of it is part of
// what the inbox loads first.
import { MESSAGES_API_URL, TASKS_API_URL } from './apiWorkers'
import { authHeaders } from './authHeaders'
import { MAX_UPLOAD_BYTES, fileFolderKey, folderBreadcrumb } from './documentFiles'

const MAX_MB = MAX_UPLOAD_BYTES / 1024 / 1024

// An attachment comes from the attachment library ({contentType, sizeBytes})
// or from an open email ({content_type, size_bytes}).
function attachmentType(attachment) {
  return attachment.contentType || attachment.content_type || 'application/octet-stream'
}

const UNREACHABLE = 'Cookie could not be reached. Check your connection and try again.'

// fetch, with a lost connection reported in words fit to show. An abort is
// passed on as it is.
async function reach(url, options) {
  try {
    return await fetch(url, options)
  } catch (error) {
    if (error?.name === 'AbortError') throw error
    throw new Error(UNREACHABLE, { cause: error })
  }
}

// Copies the attachment into the folder (null for the top of Documents).
// Resolves { saved, file }: saved is false when the folder already holds a
// copy of this attachment, and file is then the copy that is there. Rejects
// with a message fit to show, or with an AbortError once `signal` aborts.
export async function saveAttachmentToFolder(attachment, folderId, { signal } = {}) {
  const size = Number(attachment.sizeBytes ?? attachment.size_bytes) || 0
  if (size > MAX_UPLOAD_BYTES) throw new Error(`Files in Documents can be up to ${MAX_MB} MB.`)

  const headers = await authHeaders()
  const content = await reach(
    `${MESSAGES_API_URL}/messages/attachment-content?id=${encodeURIComponent(attachment.id)}`,
    { headers, signal },
  )
  if (!content.ok) throw new Error('The attachment could not be read.')
  const blob = await content.blob()

  const form = new FormData()
  form.append(
    'file',
    new File([blob], attachment.filename || 'Attachment', { type: attachmentType(attachment) }),
  )
  if (folderId) form.append('folder', folderId)
  form.append('source_attachment', attachment.id)
  const response = await reach(`${TASKS_API_URL}/files`, {
    method: 'POST',
    headers,
    body: form,
    signal,
  })
  const data = await response.json().catch(() => ({}))
  if (response.status === 409 && data?.file) return { saved: false, file: data.file }
  if (!response.ok || !data?.file) {
    throw new Error(data?.error || `The file could not be saved (${response.status}).`)
  }
  return { saved: true, file: data.file }
}

// Shows a file saved here in the Documents browser without a reload. A folder
// that was never opened lists the file when it loads.
export function rememberSavedFile(documents, file) {
  documents.files[file.id] = file
  const page = documents.filePages[fileFolderKey(file.folder_id)]
  if (page?.loaded && !page.ids.includes(file.id)) page.ids.unshift(file.id)
}

// Where a file can be saved, as the rows of a tree: the top of Documents,
// then each folder, with the folders inside it when it is open.
export function folderChoices(folders, expandedIds) {
  const childrenOf = new Map()
  for (const folder of folders) {
    const parent = folder.parent_id ?? null
    childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), folder])
  }
  const rows = [{ id: null, title: 'Documents', depth: 0, hasChildren: false, expanded: false }]
  const seen = new Set()
  const add = (parentId, depth) => {
    const children = [...(childrenOf.get(parentId) ?? [])].sort((a, b) =>
      String(a.title).localeCompare(String(b.title), undefined, { sensitivity: 'base' }),
    )
    for (const folder of children) {
      if (seen.has(folder.id)) continue
      seen.add(folder.id)
      const expanded = expandedIds.has(folder.id)
      rows.push({
        id: folder.id,
        title: folder.title,
        depth,
        hasChildren: childrenOf.has(folder.id),
        expanded,
      })
      if (expanded) add(folder.id, depth + 1)
    }
  }
  add(null, 1)
  return rows
}

// "Documents › House › Legal": where a file was saved.
export function savedWhere(folders, folderId) {
  return folderBreadcrumb(folders, folderId)
    .map((crumb) => crumb.title)
    .join(' › ')
}
