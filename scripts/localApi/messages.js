import { Buffer } from 'node:buffer'
import { URL } from 'node:url'
import { fixtureAttachmentId, fixtureThreadId } from './fixtures/ids.js'
import { readBody, json } from './http.js'
import { fixtureExpiry } from './emails.js'
import { ensureCalendarEvents } from './calendar.js'
import { ensureStubLabels, ensureStubCategories } from './labels.js'

export function createMessagesHandlers(fixtureMailboxState) {
  // cookie-web-messages:
  // /messages[/attachment|attachments|calendar-invite|contacts|contact-insights|notes|subscriptions]
  const handleWorkerMessagesApi = async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const segments = url.pathname.split('/').filter(Boolean)
    if (segments[0] !== 'messages') return json(res, { error: 'Not Found' }, 404)
    const sub = segments[1]
    if (sub === 'snooze-tasks') {
      const state = fixtureMailboxState(req, res)
      const search = (url.searchParams.get('q') || '').trim().toLowerCase()
      const tasks = state.taskItems
        .filter(
          (item) =>
            item.kind === 'task' &&
            !item.completedAt &&
            item.content.toLowerCase().includes(search),
        )
        .map((item) => ({
          id: item.id,
          title: item.content,
          dueDate: item.dueDate,
          related: item.sourceCommitment?.messageId === url.searchParams.get('message'),
        }))
      return json(res, { tasks: tasks.slice(0, 50) })
    }
    if (sub === 'commitments') {
      const state = fixtureMailboxState(req, res)
      const { fixtureCommitments } = await import('./fixtures/commitments.js')
      state.commitments ??= fixtureCommitments()
      if (req.method === 'POST') return json(res, { checked: 0, more: false })
      if (req.method === 'PATCH') {
        const { id, status } = await readBody(req)
        const item = state.commitments.find((entry) => entry.id === id)
        if (!item) return json(res, { error: 'Commitment not found' }, 404)
        item.status = status
        item.completedByTask = false
        return json(res, { id, status })
      }
      const commitments = state.commitments.map((entry) => ({
        ...entry,
        taskId: state.taskItems?.find((task) => task.sourceCommitment?.id === entry.id)?.id ?? null,
      }))
      return json(res, { commitments })
    }
    if (sub === 'feeds') {
      const state = fixtureMailboxState(req, res)
      const feeds = (state.rssFeeds ??= [])
      const items = (state.rssFeedItems ??= [])
      if (req.method === 'POST') {
        const { url: rawUrl } = await readBody(req)
        let parsed
        try {
          parsed = new URL(String(rawUrl ?? '').trim())
        } catch {
          return json(res, { error: 'Enter a valid public https:// RSS or Atom feed URL.' }, 400)
        }
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
          return json(res, { error: 'Enter a valid public https:// RSS or Atom feed URL.' }, 400)
        }
        if (feeds.some((entry) => entry.url === parsed.href)) {
          return json(res, { error: 'You are already following this feed.' }, 409)
        }
        const now = new Date().toISOString()
        const feed = {
          id: crypto.randomUUID(),
          url: parsed.href,
          title: parsed.hostname.replace(/^www\./i, ''),
          siteUrl: parsed.origin,
          lastFetchedAt: now,
          lastError: null,
          createdAt: now,
        }
        feeds.push(feed)
        return json(res, { feed }, 201)
      }
      if (req.method === 'PATCH') {
        const body = await readBody(req)
        const feed = feeds.find((entry) => entry.id === body?.id)
        if (!feed) return json(res, { error: 'Feed not found.' }, 404)
        if (body?.action === 'refresh') {
          feed.lastFetchedAt = new Date().toISOString()
          feed.lastError = null
        } else if (body?.title && String(body.title).trim()) {
          feed.title = String(body.title).trim().slice(0, 200)
        }
        return json(res, { feed })
      }
      if (req.method === 'DELETE') {
        const id = url.searchParams.get('id')
        state.rssFeeds = feeds.filter((entry) => entry.id !== id)
        state.rssFeedItems = items.filter((entry) => entry.feedId !== id)
        res.statusCode = 204
        return res.end()
      }
      return json(res, { feeds })
    }
    if (sub === 'feed-items') {
      const state = fixtureMailboxState(req, res)
      const items = (state.rssFeedItems ??= [])
      if (req.method === 'PATCH') {
        const body = await readBody(req)
        const item = items.find((entry) => entry.id === body?.id)
        if (!item) return json(res, { error: 'Feed item not found.' }, 404)
        if (body?.isDone === true || body?.isDone === false) item.isDone = body.isDone
        if (body?.isRead === true || body?.isRead === false) item.isRead = body.isRead
        else if (body?.isDone === true) item.isRead = true
        return json(res, { item })
      }
      const rawSince = url.searchParams.get('since')
      const sinceMs = rawSince ? Date.parse(rawSince) : 0
      const visible = items
        .filter((entry) => !Number.isFinite(sinceMs) || Date.parse(entry.publishedAt) >= sinceMs)
        .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
      return json(res, { items: visible })
    }
    if (sub === 'read-later') {
      const state = fixtureMailboxState(req, res)
      const { fixtureEmails } = await import('./fixtures/emails.js')
      const entries = (state.readLater ??= [])
      if (req.method === 'POST') {
        const { messageId, url = '', title = '' } = await readBody(req)
        const message = fixtureEmails().find((row) => row.id === messageId)
        if (!message) return json(res, { error: 'Newsletter unavailable.' }, 404)
        const existing = entries.find((item) => item.messageId === messageId && item.url === url)
        if (existing) return json(res, { item: existing })
        const item = {
          id: crypto.randomUUID(),
          messageId,
          url,
          title,
          savedAt: new Date().toISOString(),
        }
        entries.unshift({
          ...item,
          sender: message.from_name || message.from_address,
          subject: message.subject,
        })
        return json(res, { item })
      }
      if (req.method === 'DELETE') {
        state.readLater = entries.filter((item) => item.id !== url.searchParams.get('id'))
        res.statusCode = 204
        return res.end()
      }
      const ids = url.searchParams.get('messages')?.split(',')
      const cursor = url.searchParams.get('cursor')
      const saved = ids ? entries.filter((item) => ids.includes(item.messageId)) : entries
      const start = cursor ? saved.findIndex((item) => item.id === cursor) + 1 : 0
      const items = saved.slice(start, start + 50)
      return json(res, { items, nextCursor: saved.length > start + 50 ? items.at(-1).id : null })
    }
    if (sub === 'notes') {
      const state = fixtureMailboxState(req, res)
      state.privateNotes ??= []
      const noteId = url.searchParams.get('id')
      if (req.method === 'DELETE') {
        state.privateNotes = state.privateNotes.filter((entry) => entry.id !== noteId)
        res.statusCode = 204
        return res.end()
      }
      const strip = ({ threadId: _threadId, ...note }) => note
      const now = new Date().toISOString()
      if (req.method === 'PATCH') {
        const { id, body } = await readBody(req)
        const note = state.privateNotes.find((entry) => entry.id === id)
        if (!note) return json(res, { error: 'Note not found.' }, 404)
        Object.assign(note, { body, updatedAt: now })
        return json(res, { note: strip(note) })
      }
      if (req.method === 'POST') {
        const { messageId, scope, body } = await readBody(req)
        const note = {
          id: crypto.randomUUID(),
          threadId: fixtureThreadId(messageId),
          messageId: scope === 'message' ? messageId : null,
          body,
          createdAt: now,
          updatedAt: now,
        }
        state.privateNotes.push(note)
        return json(res, { note: strip(note) }, 201)
      }
      const threadId = fixtureThreadId(url.searchParams.get('messageId'))
      return json(res, {
        notes: state.privateNotes.filter((entry) => entry.threadId === threadId).map(strip),
      })
    }
    if (sub === 'subscriptions') {
      const { fixtureSubscriptions } = await import('./fixtures/subscriptions.js')
      const { unsubscribedSenders } = fixtureMailboxState(req, res)
      return json(res, { subscriptions: fixtureSubscriptions(unsubscribedSenders) })
    }
    if (sub === 'attachments') {
      const { fixtureEmailAttachments } = await import('./fixtures/emailAttachments.js')
      return json(
        res,
        fixtureEmailAttachments({
          direction: url.searchParams.get('direction') ?? '',
          embedded: url.searchParams.get('embedded') === '1',
          q: url.searchParams.get('q') ?? '',
        }),
      )
    }
    if (sub === 'contacts') {
      const { fixtureEmails } = await import('./fixtures/emails.js')
      const contacts = new Map()
      for (const email of fixtureEmails()) {
        if (email.from_address) {
          contacts.set(email.from_address, {
            address: email.from_address,
            name: email.from_name || null,
            familiar: contacts.has(email.from_address),
          })
        }
      }
      return json(res, { contacts: [...contacts.values()] })
    }
    if (sub === 'contact-insights') {
      const state = fixtureMailboxState(req, res)
      if (req.method === 'PATCH') {
        const body = await readBody(req)
        const address = String(body.address ?? '')
          .trim()
          .toLowerCase()
        const { fixtureEmails } = await import('./fixtures/emails.js')
        const fallback = fixtureEmails().find(
          (message) => message.from_address?.toLowerCase() === address,
        )
        const contact = {
          address,
          name: state.contactInsights.get(address)?.name || fallback?.from_name || null,
          company: body.company || null,
          role: body.role || null,
          linkedinUrl: body.linkedinUrl || null,
          notes: body.notes || '',
        }
        state.contactInsights.set(address, contact)
        return json(res, { contact })
      }
      if (req.method !== 'GET') return json(res, { error: 'Method not allowed' }, 405)
      const address = String(url.searchParams.get('address') ?? '')
        .trim()
        .toLowerCase()
      const { fixtureEmails, fixtureSentEmails } = await import('./fixtures/emails.js')
      const allMessages = [...fixtureEmails(), ...fixtureSentEmails()]
      const history = allMessages
        .filter((message) => {
          if (!message.is_sent) return message.from_address?.toLowerCase() === address
          return ['to', 'cc', 'bcc'].some((kind) =>
            (message.recipients?.[kind] ?? []).some(
              (recipient) => String(recipient.address ?? recipient).toLowerCase() === address,
            ),
          )
        })
        .sort((a, b) => new Date(b.sent_at) - new Date(a.sent_at))
        .slice(0, 10)
      const fallback = allMessages.find(
        (message) => message.from_address?.toLowerCase() === address,
      )
      const saved = state.contactInsights.get(address)
      return json(res, {
        contact: {
          address,
          name: saved?.name || fallback?.from_name || null,
          company: saved?.company || null,
          role: saved?.role || null,
          linkedinUrl: saved?.linkedinUrl || null,
          notes: saved?.notes || '',
        },
        history,
        nextCursor: null,
      })
    }
    if (sub === 'calendar-invite') {
      const { fixtureInvitation } = await import('./fixtures/invitations.js')
      const { invitationAnswers } = fixtureMailboxState(req, res)
      return json(res, fixtureInvitation(url.searchParams.get('id'), invitationAnswers))
    }
    if (sub === 'attachment-content') {
      const id = url.searchParams.get('id')
      if (id !== fixtureAttachmentId(1)) {
        return json(res, { error: 'Attachment is not available' }, 404)
      }
      // No Content-Disposition, unlike the production Worker: the saved name
      // must come from the attachment's own filename in downloadAttachment
      // (mailSettingsActions.js), which is what the e2e download tests check.
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/pdf')
      res.end(Buffer.from('JVBERi0xLjQKJSBDb29raWUgZml4dHVyZQo=', 'base64'))
      return
    }
    if (sub === 'expiry' && req.method === 'GET') {
      return json(res, fixtureExpiry(fixtureMailboxState(req, res), url.searchParams.get('id')))
    }
    if (sub) return json(res, { error: 'Not Found' }, 404)
    if (req.method === 'GET') {
      const { fixtureMessageBody } = await import('./fixtures/messages.js')
      const id = url.searchParams.get('id')
      const state = fixtureMailboxState(req, res)
      const { summaries } = state
      const body = fixtureMessageBody(id)
      const { FIXTURE_INVITATION_MESSAGE_ID } = await import('./fixtures/invitations.js')
      // The reader asks /messages/calendar-invite only when told to.
      if (id === FIXTURE_INVITATION_MESSAGE_ID) body.calendar_invite_pending = true
      // received_at is when the message arrived; fixture mail arrives as sent.
      const thread = body.thread.map(({ body_text: _bodyText, ...message }) => ({
        received_at: message.sent_at,
        ...message,
      }))
      const threadId = fixtureThreadId(id)
      const latestMessageId = thread.at(-1)?.id ?? id
      Object.assign(body, fixtureExpiry(state, id))
      const { fixtureEmails, fixtureSentEmails } = await import('./fixtures/emails.js')
      const { fixtureCommitments } = await import('./fixtures/commitments.js')
      const row = [
        ...fixtureEmails(),
        ...fixtureSentEmails(),
        ...fixtureCommitments().map((entry) => entry.message),
      ].find((email) => email.id === id)
      return json(res, {
        subject: row?.subject ?? null,
        screening_status: state.screeningStates.get(id) || 'allowed',
        // Neither is ever set in the fixture: no thread is muted or read through.
        thread_muted: false,
        thread_read_through: null,
        unsubscribe: null,
        calendar_invite: null,
        ...body,
        thread,
        thread_id: threadId,
        thread_latest_message_id: latestMessageId,
        thread_summary: summaries.get(threadId) ?? null,
      })
    }
    if (req.method === 'POST') {
      const body = await readBody(req)
      if (body.action === 'unsubscribe') {
        const {
          FIXTURE_MANUAL_SUBSCRIPTION_ID,
          FIXTURE_MANUAL_UNSUBSCRIBE_URL,
          fixtureSubscriptions,
        } = await import('./fixtures/subscriptions.js')
        if (body.id === FIXTURE_MANUAL_SUBSCRIPTION_ID) {
          return json(res, {
            status: 'ai_failed',
            method: 'ai',
            url: FIXTURE_MANUAL_UNSUBSCRIBE_URL,
          })
        }
        // Like the Worker, remember the sender so Subscriptions shows it done.
        const sender = fixtureSubscriptions().find((entry) => entry.messageId === body.id)
        if (sender) {
          const { unsubscribedSenders } = fixtureMailboxState(req, res)
          unsubscribedSenders.set(sender.address, new Date().toISOString())
        }
        return json(res, { status: 'unsubscribed', method: 'one-click' })
      }
      if (body.action === 'add_label' || body.action === 'remove_label') {
        const state = fixtureMailboxState(req, res)
        const labels = await ensureStubLabels(state)
        const label = labels.find((l) => l.id === body.label_id)
        let current = state.messageLabels.get(body.id)
        if (!current) {
          const { fixtureEmails } = await import('./fixtures/emails.js')
          current = [...(fixtureEmails().find((e) => e.id === body.id)?.labels || [])]
        }
        if (label && body.action === 'add_label' && !current.some((l) => l.name === label.name)) {
          current = [...current, { name: label.name, color: label.color, kind: label.kind }]
        } else if (label && body.action === 'remove_label') {
          current = current.filter((l) => l.name !== label.name)
        }
        current.sort((a, b) => a.name.localeCompare(b.name))
        state.messageLabels.set(body.id, current)
        return json(res, { labels: current })
      }
      if (body.action === 'set_category') {
        const state = fixtureMailboxState(req, res)
        const categories = ensureStubCategories(state)
        const category = body.category_id
          ? (categories.find((item) => item.id === body.category_id) ?? null)
          : null
        state.messageCategories.set(body.id, category)
        return json(res, { category })
      }
      return json(res, { ok: true })
    }
    if (req.method === 'PATCH') {
      const body = await readBody(req)
      const state = fixtureMailboxState(req, res)
      const { schedules, archived, stars } = state
      // One message by id, or up to 100 by ids, as the Worker takes them.
      const ids = Array.isArray(body.ids) ? body.ids : [body.id]
      for (const id of ids) {
        if (body.smart_snooze === null) {
          state.smartSnoozes.delete(id)
          schedules.set(id, new Date().toISOString())
        } else if (body.smart_snooze) {
          const condition = body.smart_snooze
          let until = '9999-01-01T00:00:00.000Z'
          if (condition.kind === 'event') {
            await ensureCalendarEvents(state)
            const [eventId, day] = condition.target.split(':')
            const event = state.calendarEvents.find((row) => row.id === eventId)
            if (!event) return json(res, { error: 'Meeting not found' }, 409)
            const end = new Date(`${day || event.date}T${event.start}`)
            end.setMinutes(end.getMinutes() + event.duration)
            until = end.toISOString()
            condition.title = event.title
          } else if (condition.kind === 'task') {
            const task = state.taskItems.find(
              (row) => row.id === condition.target && !row.completedAt,
            )
            if (!task) return json(res, { error: 'Task not found' }, 409)
            condition.title = task.content
          }
          state.smartSnoozes.set(id, condition)
          schedules.set(id, until)
        }
        if (Object.hasOwn(body, 'scheduled_for')) {
          state.smartSnoozes.delete(id)
          if (body.scheduled_for === null) schedules.delete(id)
          else schedules.set(id, body.scheduled_for)
        }
        if (Object.hasOwn(body, 'is_archived')) {
          if (body.is_archived) archived.add(id)
          else archived.delete(id)
        }
        // Starred is a server-side folder now, so a star has to outlive the
        // store's optimistic update — the next ?folder=starred re-reads it here.
        if (Object.hasOwn(body, 'is_starred')) stars.set(id, Boolean(body.is_starred))
        if (body.is_kept) state.keptMessages.add(id)
      }
      if (Array.isArray(body.ids)) return json(res, { updated: ids.length, ids })
      // The row as it now stands, as the Worker's UPDATE … RETURNING sends it.
      const { fixtureEmails, fixtureSentEmails } = await import('./fixtures/emails.js')
      const row = [...fixtureEmails(), ...fixtureSentEmails()].find((email) => email.id === body.id)
      const message = {
        id: body.id,
        is_unread: body.is_unread ?? row?.is_unread ?? false,
        is_starred: stars.get(body.id) ?? row?.is_starred ?? false,
        is_archived: archived.has(body.id),
        is_deleted: body.is_deleted ?? false,
        scheduled_for: schedules.get(body.id) ?? null,
      }
      if (body.smart_snooze) message.smart_snooze = state.smartSnoozes.get(body.id)
      if (Object.hasOwn(body, 'is_spam')) message.is_spam = Boolean(body.is_spam)
      return json(res, { message })
    }
    return json(res, { ok: true })
  }

  // Same-origin adapter for the legacy /api/messages?resource=… shape. The
  // service worker (public/sw.js) caches recent mail from this path in
  // e2e/dev — production uses the cross-origin messages Worker — but the
  // original Vercel handler was removed in the Workers migration, so requests
  // fell through to the SPA shell and the offline cache served HTML as JSON.
  const handleLegacyMessagesApi = (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const resource = url.searchParams.get('resource')
    url.searchParams.delete('resource')
    req.url = `/messages${resource ? `/${resource}` : ''}${url.search}`
    return handleWorkerMessagesApi(req, res)
  }

  return { handleLegacyMessagesApi, handleWorkerMessagesApi }
}
