import { randomBytes, randomUUID } from 'node:crypto'
import { URL } from 'node:url'
import { readBody, json } from './http.js'
import { ensureCalendarEvents } from './calendar.js'

export function createSendHandlers(fixtureMailboxState) {
  // cookie-web-send's mail routes: POST /send (send now or later),
  // GET/DELETE /send/scheduled (the "Send Later" queue) and PATCH
  // /send/follow-up, all against the per-session fixture state.
  const handleSend = async (req, res, resource) => {
    const state = fixtureMailboxState(req, res)
    res.setHeader('Content-Type', 'application/json')

    if (resource === 'scheduled') {
      if (req.method === 'GET') {
        res.end(
          JSON.stringify({
            scheduledSends: state.scheduledSends.filter((item) => item.status === 'pending'),
          }),
        )
        return
      }
      if (req.method === 'DELETE') {
        let raw = ''
        for await (const chunk of req) raw += chunk
        const body = JSON.parse(raw || '{}')
        const index = state.scheduledSends.findIndex(
          (item) => item.id === body.id && item.status === 'pending',
        )
        if (index === -1) {
          res.statusCode = 404
          res.end(JSON.stringify({ error: 'Scheduled send not found or already sent' }))
          return
        }
        const [scheduledSend] = state.scheduledSends.splice(index, 1)
        res.end(JSON.stringify({ scheduledSend }))
        return
      }
      res.statusCode = 405
      res.end(JSON.stringify({ error: 'Method not allowed' }))
      return
    }

    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw || '{}')
    if (resource === 'follow-up') {
      if (req.method !== 'PATCH') {
        res.statusCode = 405
        res.end(JSON.stringify({ error: 'Method not allowed' }))
        return
      }
      const exists = (await import('./fixtures/emails.js'))
        .fixtureSentEmails()
        .some((email) => email.id === body.messageId)
      if (!exists) {
        res.statusCode = 404
        res.end(JSON.stringify({ error: 'Sent message not found' }))
        return
      }
      if (body.followUpAt === null) state.followUps.delete(body.messageId)
      else state.followUps.set(body.messageId, body.followUpAt)
      res.end(
        JSON.stringify({
          message: { id: body.messageId, followUpAt: body.followUpAt },
        }),
      )
      return
    }
    if (body.sendAt) {
      const scheduledSend = {
        id: `stub-scheduled-${randomUUID()}`,
        toAddresses: body.to,
        ccAddresses: body.cc ?? '',
        bccAddresses: body.bcc ?? '',
        subject: body.subject,
        text: body.text,
        html: body.html ?? null,
        replyToMessageId: body.replyToMessageId ?? null,
        scheduledFor: body.sendAt,
        followUpAt: body.followUpAt ?? null,
        status: 'pending',
      }
      state.scheduledSends.push(scheduledSend)
      res.statusCode = 201
      res.end(JSON.stringify({ scheduledSend }))
      return
    }

    res.end(
      JSON.stringify({
        id: 'e2e-fixture',
        messageId: `stub-sent-${randomUUID()}`,
        followUpScheduled: body.followUpAt ? true : undefined,
      }),
    )
  }

  // cookie-web-send. /send/invitation-reply mirrors invitationReply.js: one
  // calendar entry per invitation, replaced on every answer and removed by a
  // decline.
  const handleWorkerSendApi = async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const mailRoute = {
      '/send': 'send',
      '/send/scheduled': 'scheduled',
      '/send/follow-up': 'follow-up',
    }[url.pathname]
    if (mailRoute) return handleSend(req, res, mailRoute)
    // Composer uploads, mirroring cookie-web-send/src/attachments.js: POST
    // /send/attachments stores one multipart `file` and answers with its row,
    // DELETE /send/attachments/:id discards it. Only the row is kept; nothing
    // here ever reads the bytes back.
    if (url.pathname === '/send/attachments' || url.pathname.startsWith('/send/attachments/')) {
      const { outboundUploads } = fixtureMailboxState(req, res)
      const uploadId = url.pathname.split('/')[3] ?? null
      if (!uploadId && req.method === 'POST') {
        const { Readable } = await import('node:stream')
        const upload = new Request('http://localhost/send/attachments', {
          method: 'POST',
          headers: { 'content-type': req.headers['content-type'] || '' },
          body: Readable.toWeb(req),
          duplex: 'half',
        })
        const file = (await upload.formData()).get('file')
        if (!(file instanceof File)) return json(res, { error: 'file is required' }, 400)
        if (file.size === 0) return json(res, { error: 'File is empty' }, 400)
        if (file.size > 17 * 1024 * 1024) {
          return json(res, { error: 'Attachments are limited to 17MB' }, 413)
        }
        const row = {
          id: randomUUID(),
          filename: file.name,
          content_type: file.type || 'application/octet-stream',
          size_bytes: file.size,
        }
        outboundUploads.set(row.id, row)
        return json(res, { attachment: row }, 201)
      }
      if (uploadId && req.method === 'DELETE') {
        if (!outboundUploads.delete(uploadId)) {
          return json(res, { error: 'Attachment not found' }, 404)
        }
        res.statusCode = 204
        res.end()
        return
      }
      return json(res, { error: 'Method not allowed' }, 405)
    }
    // One-use code an MCP agent passes with cookie_send_email (Automations ->
    // MCP Server -> Send confirmations). Valid for ten minutes on the Worker.
    if (url.pathname === '/send/confirmation') {
      if (req.method !== 'POST') return json(res, { error: 'Method not allowed' }, 405)
      return json(res, {
        confirmation: randomBytes(32).toString('hex'),
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      })
    }
    if (url.pathname !== '/send/invitation-reply') return json(res, { error: 'Not Found' }, 404)
    if (req.method !== 'POST') return json(res, { error: 'Method not allowed' }, 405)
    const body = await readBody(req)
    const { FIXTURE_INVITATION_ID, fixtureInvitationEvent } =
      await import('./fixtures/invitations.js')
    if (!['accepted', 'tentative', 'declined'].includes(body.response) || !body.timeZone) {
      return json(res, { error: 'invitationId, response and a valid timeZone are required' }, 400)
    }
    if (body.invitationId !== FIXTURE_INVITATION_ID) {
      return json(res, { error: 'Invitation not found' }, 404)
    }
    const state = await ensureCalendarEvents(fixtureMailboxState(req, res))
    const previous = state.invitationAnswers.get(FIXTURE_INVITATION_ID)
    state.calendarEvents = state.calendarEvents.filter(
      (event) => event.invitationId !== FIXTURE_INVITATION_ID,
    )
    let event = null
    if (body.response !== 'declined') {
      const entry = fixtureInvitationEvent(body.response, body.timeZone)
      state.calendarEvents.push(entry)
      event = { id: entry.id, date: entry.date }
    }
    const answer = {
      response: body.response,
      responded_at:
        previous?.response === body.response ? previous.responded_at : new Date().toISOString(),
      event,
    }
    state.invitationAnswers.set(FIXTURE_INVITATION_ID, answer)
    return json(res, {
      invitation: { id: FIXTURE_INVITATION_ID, ...answer },
      sent: previous?.response !== body.response,
    })
  }

  return { handleWorkerSendApi }
}
