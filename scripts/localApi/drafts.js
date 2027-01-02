import { randomUUID } from 'node:crypto'
import { URL } from 'node:url'
import { readBody, json } from './http.js'

export function createDraftsHandlers(fixtureMailboxState) {
  // cookie-web-drafts: GET/POST /drafts, GET/PATCH/DELETE /drafts/:id and
  // PUT /drafts/:id/star. Keeps the Worker's whole-draft-replace semantics —
  // an empty create is refused and a save that empties a draft deletes it —
  // because the sidebar's Drafts folder keys off whether any row exists at all.
  const handleWorkerDraftsApi = async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const segments = url.pathname.split('/').filter(Boolean)
    const isStar = segments.length === 3 && segments[2] === 'star'
    if (segments[0] !== 'drafts' || (segments.length > 2 && !isStar)) {
      return json(res, { error: 'Not Found' }, 404)
    }
    const { drafts } = fixtureMailboxState(req, res)
    const id = segments[1] ?? null
    if (isStar) {
      if (req.method !== 'PUT') return json(res, { error: 'Method not allowed' }, 405)
      const draft = drafts.find((entry) => entry.id === id)
      if (!draft) return json(res, { error: 'Draft not found' }, 404)
      draft.isStarred = Boolean((await readBody(req)).starred)
      return json(res, { draft: { id, isStarred: draft.isStarred } })
    }
    // A draft's attachment is an upload made for it or, as on the Worker, an
    // attachment of an email already in the mailbox ('inbound').
    const { fixtureEmailAttachments } = await import('./fixtures/emailAttachments.js')
    const mailboxAttachments = fixtureEmailAttachments({ embedded: true }).attachments
    const { outboundUploads } = fixtureMailboxState(req, res)
    const draftAttachment = (attachmentId) => {
      const upload = outboundUploads.get(attachmentId)
      if (upload) return { ...upload, source: 'upload' }
      const inbound = mailboxAttachments.find((file) => file.id === attachmentId)
      if (inbound) {
        return {
          id: inbound.id,
          filename: inbound.filename,
          content_type: inbound.contentType,
          size_bytes: inbound.sizeBytes,
          source: 'inbound',
        }
      }
      return {
        id: attachmentId,
        filename: 'attachment',
        content_type: 'application/octet-stream',
        size_bytes: 0,
        source: 'upload',
      }
    }
    const fromBody = (body) => ({
      to: String(body.to ?? ''),
      cc: String(body.cc ?? ''),
      bcc: String(body.bcc ?? ''),
      subject: String(body.subject ?? ''),
      text: String(body.text ?? ''),
      html: body.html ?? null,
      replyToMessageId: body.replyToMessageId ?? null,
      followUpAt: body.followUpAt ?? null,
      attachments: (Array.isArray(body.attachmentIds) ? body.attachmentIds : []).map(
        draftAttachment,
      ),
    })
    const isEmpty = (draft) =>
      !(draft.to + draft.cc + draft.bcc).trim() &&
      !draft.subject.trim() &&
      !draft.text.trim() &&
      draft.attachments.length === 0
    const noContent = () => {
      res.statusCode = 204
      res.end()
    }

    if (req.method === 'GET') {
      if (!id) {
        // Summaries only, whatever the query says: the Worker never lists bodies.
        return json(res, {
          drafts: drafts.map((draft) => ({
            id: draft.id,
            to: draft.to.slice(0, 512),
            subject: draft.subject,
            preview: draft.text.slice(0, 141),
            replyToMessageId: draft.replyToMessageId,
            updatedAt: draft.updatedAt,
            isAiGenerated: draft.isAiGenerated ?? false,
            isStarred: draft.isStarred ?? false,
            isSummary: true,
            attachmentCount: draft.attachments.length,
          })),
        })
      }
      const draft = drafts.find((entry) => entry.id === id)
      return draft ? json(res, { draft }) : json(res, { error: 'Draft not found' }, 404)
    }
    if (req.method === 'DELETE') {
      if (!id) return json(res, { error: 'A draft id is required' }, 400)
      const index = drafts.findIndex((entry) => entry.id === id)
      if (index === -1) return json(res, { error: 'Draft not found' }, 404)
      drafts.splice(index, 1)
      return noContent()
    }
    if (req.method === 'POST' && !id) {
      const draft = fromBody(await readBody(req))
      if (isEmpty(draft)) return json(res, { error: 'Draft is empty' }, 400)
      const saved = {
        id: randomUUID(),
        ...draft,
        updatedAt: new Date().toISOString(),
        isAiGenerated: false,
        isStarred: false,
      }
      drafts.unshift(saved)
      return json(res, { draft: { id: saved.id, updatedAt: saved.updatedAt } }, 201)
    }
    if (req.method === 'PATCH' && id) {
      const index = drafts.findIndex((entry) => entry.id === id)
      if (index === -1) return json(res, { error: 'Draft not found' }, 404)
      const body = await readBody(req)
      // expectedUpdatedAt makes the save conditional, compared to the
      // millisecond, as updateDraft does: a draft saved since by another tab
      // is left alone and comes back with the 409.
      if (body.expectedUpdatedAt != null) {
        const expected = Date.parse(body.expectedUpdatedAt)
        if (!Number.isFinite(expected)) {
          return json(res, { error: 'expectedUpdatedAt must be an ISO timestamp' }, 400)
        }
        if (expected !== Date.parse(drafts[index].updatedAt)) {
          return json(res, { error: 'Draft changed elsewhere', draft: drafts[index] }, 409)
        }
      }
      const draft = fromBody(body)
      const [previous] = drafts.splice(index, 1)
      if (isEmpty(draft)) return noContent()
      const saved = {
        id,
        ...draft,
        isStarred: previous.isStarred ?? false,
        isAiGenerated: previous.isAiGenerated ?? false,
        updatedAt: new Date().toISOString(),
      }
      drafts.unshift(saved)
      return json(res, { draft: { id: saved.id, updatedAt: saved.updatedAt } })
    }
    return json(res, { error: 'Method not allowed' }, 405)
  }

  return { handleWorkerDraftsApi }
}
