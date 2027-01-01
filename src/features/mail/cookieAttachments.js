// Attach from Cookie: the composer's picker over things already in Cookie.
// An attachment of an earlier email is attached where it is, since a draft and
// a send both take its id. A file uploaded to Documents, and a document as a
// PDF, are stored apart from mail, so they are copied in through the same
// upload as a file picked from the device.
import { TASKS_API_URL } from '../../lib/apiWorkers'
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS } from './attachmentLimits'
import { authHeaders } from '../../lib/authHeaders'
import { folderBreadcrumb } from '../documents/documentFiles'
import { buildTabTree, flattenTabTree, resolveDocumentTabs } from '../documents/documentTabs'
import { flattenDocumentsTree } from '../documents/documentsTree'
import { jsonRequest, UNTRACKED } from '../../lib/jsonRequest'
import { loadCriticalChunk } from '../../lib/staleChunkReload'
import { escapeHtml } from './composeHtml'

const MAX_MB = MAX_ATTACHMENT_BYTES / 1024 / 1024

// Uploaded files whose name contains the words, from every folder, newest
// first. `truncated` says the Worker found more than it returns.
export async function searchUploadedFiles(query) {
  const params = new URLSearchParams({ q: query.trim() })
  const data = await jsonRequest(`${TASKS_API_URL}/files?${params}`, {
    headers: await authHeaders(),
  })
  return {
    files: Array.isArray(data?.files) ? data.files : [],
    truncated: Boolean(data?.truncated),
  }
}

// Documents whose title or text holds the words. Keyword search, not the
// search by meaning the Documents sidebar uses: someone looking for a
// document to attach types part of its name, and results by meaning would
// put unrelated documents beside it.
export async function searchDocumentsByKeyword(query) {
  const params = new URLSearchParams({ q: query.trim(), mode: 'keyword' })
  const data = await jsonRequest(`${TASKS_API_URL}/documents?${params}`, {
    headers: await authHeaders(),
  })
  return Array.isArray(data?.documents) ? data.documents : []
}

// The document with its blocks; the rows of a list never carry them.
/** @internal */
export async function fetchDocumentForPdf(id) {
  const data = await jsonRequest(`${TASKS_API_URL}/documents?id=${encodeURIComponent(id)}`, {
    headers: await authHeaders(),
  })
  return data.document
}

/** @internal */
export async function fetchUploadedFileBlob(id) {
  return jsonRequest(`${TASKS_API_URL}/files/${encodeURIComponent(id)}/content`, {
    ...UNTRACKED,
    headers: await authHeaders(),
    responseType: 'blob',
  })
}

// Something picked is { kind, item }: an 'email' attachment (a row of the
// attachment library), an uploaded 'file', or a 'document'.
export function pickKey(kind, id) {
  return `${kind}:${id}`
}

function pickedBytes({ kind, item }) {
  if (kind === 'email') return Number(item.sizeBytes) || 0
  if (kind === 'file') return Number(item.size_bytes) || 0
  return 0
}

// Why a row cannot be picked, or '' when it can. `attachedIds` are the ids
// already on the message: the same email attachment cannot be attached twice.
export function pickProblem(kind, item, attachedIds) {
  if (kind === 'document') return ''
  if (kind === 'email') {
    if (!item.downloadable) return 'Not stored'
    if (attachedIds.has(item.id)) return 'Already attached'
  }
  const size = kind === 'email' ? item.sizeBytes : item.size_bytes
  if (kind === 'file' && Number(size) === 0) return 'Empty file'
  if (Number(size) > MAX_ATTACHMENT_BYTES) return `Larger than ${MAX_MB} MB`
  return ''
}

// What the picked things come to, on top of what the message already carries.
// A document has no size until its PDF is made, so it is counted in `unsized`.
export function selectionSummary(picked, attached) {
  const count = picked.length
  const bytes =
    attached.reduce((sum, attachment) => sum + (Number(attachment.size_bytes) || 0), 0) +
    picked.reduce((sum, pick) => sum + pickedBytes(pick), 0)
  const unsized = picked.filter((pick) => pick.kind === 'document').length
  let problem = ''
  if (attached.length + count > MAX_ATTACHMENTS) {
    problem = `One email can carry ${MAX_ATTACHMENTS} files.`
  } else if (bytes > MAX_ATTACHMENT_BYTES) {
    problem = `One email can carry ${MAX_MB} MB in all.`
  }
  return { count, bytes, unsized, problem }
}

// "Documents › House › Legal": where a search result lives.
export function folderPath(folders, folderId) {
  return folderBreadcrumb(folders, folderId)
    .map((crumb) => crumb.title)
    .join(' › ')
}

// The folder tree with what its open folders hold, as flat rows: 'folder',
// 'item' (a file or a document), 'more' (a folder still loading, or with
// another page) and 'empty' (an open folder that holds nothing).
export function pickerTreeRows(folders, items, expandedIds, pageFor = () => null) {
  const rows = flattenDocumentsTree(folders, items, expandedIds, pageFor).map((row) =>
    row.kind === 'document' ? { ...row, kind: 'item' } : row,
  )
  return rows.flatMap((row, index) => {
    if (row.kind !== 'folder' || !row.expanded) return [row]
    const holdsSomething = (rows[index + 1]?.depth ?? -1) > row.depth
    if (holdsSomething) return [row]
    return [row, { kind: 'empty', item: { id: row.item.id }, depth: row.depth + 1 }]
  })
}

// The row a draft keeps for a file that stays with its email ('inbound' is
// what the drafts Worker calls it), so removing it from a message only drops
// it from that message.
/** @internal */
export function linkedAttachment(attachment) {
  return {
    id: attachment.id,
    filename: attachment.filename || 'Attachment',
    content_type: attachment.contentType || null,
    size_bytes: attachment.sizeBytes ?? null,
    source: 'inbound',
  }
}

// A document's title as the name of its PDF: readable, without what a file
// name cannot hold.
/** @internal */
export function pdfFilename(title) {
  const name = Array.from(String(title ?? ''), (char) => (char.charCodeAt(0) < 32 ? ' ' : char))
    .join('')
    .replace(/[<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
    .trim()
  return `${name || 'Untitled'}.pdf`
}

// The code that makes a document into a PDF, in chunks of its own: the
// exporter, and html2pdf, which draws the page. In a tab opened before a
// deploy those chunks are gone. Loaded as a critical chunk, that is an
// APP_UPDATED error for the upload, which says so, rather than a stale-chunk
// reload under the message being written (see lib/staleChunkReload).
async function loadPdfCode() {
  const [exporter, engine] = await Promise.all([
    import('../documents/documentExport'),
    import('html2pdf.js'),
  ])
  return { ...exporter, html2pdf: engine.default }
}

// Fetches that code ahead of Attach, as the picker shows its documents, so
// attaching does not wait on it. Resolves to the load error, or null.
export function warmDocumentPdf(load = loadPdfCode) {
  return loadCriticalChunk(load).then(
    () => null,
    (error) => error,
  )
}

// The whole render counts as the load: a drawing fetches its own code
// part-way through (prepareExportBlocks).
/** @internal */
export function renderDocumentPdf(blocks, title, load = loadPdfCode) {
  return loadCriticalChunk(async () => {
    const { convertBlocksToHTML, prepareExportBlocks, renderPDF, html2pdf } = await load()
    const html = convertBlocksToHTML(await prepareExportBlocks(blocks), title)
    return renderPDF(html, async () => html2pdf)
  })
}

// html2pdf lays the document out over the page to draw it, so PDFs are made
// one after another. A failed one must not hold up the next.
let pdfQueue = Promise.resolve()
function queuePdf(render) {
  const result = pdfQueue.then(render)
  pdfQueue = result.catch(() => {})
  return result
}

// Everything written in a document, as one run of blocks: each tab under its
// title, in the order the tab list shows them. The title of an only tab says
// nothing the document's own does not, so it is left out.
function documentPdfBlocks(document) {
  const tabs = flattenTabTree(buildTabTree(resolveDocumentTabs(document)))
  if (tabs.length === 1) return tabs[0].blocks
  return tabs.flatMap(({ title, blocks }) => [
    // Header text is HTML; a tab's title is plain text.
    { type: 'header', data: { text: escapeHtml(title), level: 2 } },
    ...blocks,
  ])
}

// The picked files and documents as uploads: { name, load }, where load()
// resolves to the File to send. Nothing is read until load() is called, so
// the caller decides how many to read at once. Email attachments are left
// out; see linkedAttachment.
/** @internal */
export function cookieUploads(
  picked,
  {
    fetchBlob = fetchUploadedFileBlob,
    fetchDocument = fetchDocumentForPdf,
    renderPdf = renderDocumentPdf,
  } = {},
) {
  return picked.flatMap(({ kind, item }) => {
    if (kind === 'file') {
      return [
        {
          name: item.name,
          load: async () => {
            const blob = await fetchBlob(item.id)
            return new File([blob], item.name, {
              type: item.mime_type || blob.type || 'application/octet-stream',
            })
          },
        },
      ]
    }
    if (kind === 'document') {
      return [
        {
          name: pdfFilename(item.title),
          load: async () => {
            const document = await fetchDocument(item.id)
            const title = document.title ?? item.title
            const blob = await queuePdf(() => renderPdf(documentPdfBlocks(document), title))
            return new File([blob], pdfFilename(title), { type: 'application/pdf' })
          },
        },
      ]
    }
    return []
  })
}

// Attach from Cookie. `picked` is what the picker returns: { kind, item }
// with kind 'email' (an attachment of an earlier email), 'file' (uploaded to
// Documents) or 'document'. An email attachment is attached where it is; a
// file and a document's PDF are copied in through the ordinary upload.
// Returns the rows to add to a message that already carries `existing`, and
// leaves adding them to the caller, which knows whether its message is still
// the one on screen. `mail` is the mail store: it says when the message is
// full (notify) and does the copying (uploadAttachmentSources).
// `renderPdf(blocks, title)` is how a document becomes a PDF; left out, it is
// drawn in the page, as Export PDF does.
//
// This lives here and not in the store so that it loads with the picker: the
// store is part of what every page loads first.
export async function attachPicked(mail, picked, existing, { renderPdf } = {}) {
  const attachedIds = new Set(existing.map((attachment) => attachment.id))
  const links = picked
    .filter(({ kind, item }) => kind === 'email' && !attachedIds.has(item.id))
    .map(({ item }) => linkedAttachment(item))
  const uploads = cookieUploads(picked, {
    renderPdf,
    // A document open in the editor saves a moment after each edit. The PDF
    // is made from what is saved, so save first; if that fails the PDF would
    // silently miss the latest edits, so it is not made.
    fetchDocument: async (id) => {
      const { useDocumentsStore } = await import('../../stores/documents')
      const documents = useDocumentsStore()
      if (documents.openDocId === id && !(await documents.flushPendingSave())) {
        throw new Error('The open document could not be saved')
      }
      return fetchDocumentForPdf(id)
    },
  })

  const room = MAX_ATTACHMENTS - existing.length
  if (links.length + uploads.length === 0) return []
  if (room <= 0) {
    mail.notify(`You can attach up to ${MAX_ATTACHMENTS} files.`, 'error')
    return []
  }
  if (links.length + uploads.length > room) {
    mail.notify(`Only the first ${room} of those files were attached.`, 'info')
  }
  const linked = links.slice(0, room)
  const copies = uploads.slice(0, room - linked.length)
  const uploaded = await mail.uploadAttachmentSources(copies, existing.length + linked.length)
  return [...linked, ...uploaded]
}

// The same for the message in the composer, which is added to here. As in the
// store's attachComposerFiles, a copy that lands after the composer moved on
// to another message has no owner and is reclaimed. A linked email attachment
// was never copied, so there is nothing of it to reclaim.
export async function attachPickedToComposer(mail, picked, options) {
  const session = mail.composerSessionId
  const rows = await attachPicked(mail, picked, mail.composerAttachments, options)
  if (!rows.length) return
  if (!mail.isComposerActive || session !== mail.composerSessionId) {
    mail.discardUploads(rows.filter((row) => row.source === 'upload'))
    return
  }
  const attachedIds = new Set(mail.composerAttachments.map((attachment) => attachment.id))
  mail.composerAttachments.push(...rows.filter((row) => !attachedIds.has(row.id)))
}
