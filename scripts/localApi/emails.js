import { URL } from 'node:url'
import { fixtureMessageId, fixtureThreadId } from './fixtures/ids.js'
import { outOfOfficeError, outOfOfficeStatus } from '../../src/features/mail/outOfOffice.js'
import { readBody, json } from './http.js'

// The patio furniture sale expires whenever promotions are set to. The
// messages Worker sends this with the body and from /messages/expiry, the
// emails Worker sends the date on each /emails row.
export const fixtureExpiry = (state, id) =>
  id === fixtureMessageId(11) && state.emailExpiry.promotion.enabled
    ? {
        expiry_type: 'promotion',
        expires_at: state.keptMessages.has(id)
          ? null
          : new Date(Date.now() + 2.5 * 86_400_000).toISOString(),
      }
    : { expiry_type: null, expires_at: null }
export function createEmailsHandlers(fixtureMailboxState) {
  // cookie-web-emails: /emails (folder listing) and /emails/state (unread
  // badge + Realtime identity bootstrap). Fixture-only, like the other
  // migrated Workers — the real handler lives in Cookie-Worker now.
  const handleWorkerEmailsApi = async (req, res) => {
    const { fixtureEmails, fixtureSentEmails } = await import('./fixtures/emails.js')
    const url = new URL(req.url, 'http://localhost')
    const segments = url.pathname.split('/').filter(Boolean)
    const isJournal = segments.length === 2 && segments[1] === 'journal'
    const isState = segments.length === 2 && segments[1] === 'state'
    const isSpamRetention = segments.length === 2 && segments[1] === 'spam-retention'
    const isExpiry = segments.length === 2 && segments[1] === 'expiry'
    const isComposePreferences = segments.length === 2 && segments[1] === 'compose-preferences'
    const isOutOfOffice = segments.length === 2 && segments[1] === 'out-of-office'
    const isSenders = segments.length === 2 && segments[1] === 'senders'
    if (
      segments[0] !== 'emails' ||
      (segments.length > 1 &&
        !isJournal &&
        !isState &&
        !isSpamRetention &&
        !isExpiry &&
        !isComposePreferences &&
        !isOutOfOffice &&
        !isSenders)
    ) {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: 'Not Found' }))
      return
    }
    const folder = url.searchParams.get('folder') || 'inbox'
    const labelName = (url.searchParams.get('label') || '').trim()
    const state = fixtureMailboxState(req, res)
    if (isSenders) {
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Cache-Control', 'private, no-store')
      if (req.method === 'PUT') {
        const body = await readBody(req)
        const address = String(body.address || '')
          .trim()
          .toLowerCase()
        if (body.action === 'settings') {
          state.senderScreening = body.enabled === true
          res.end(JSON.stringify({ enabled: state.senderScreening }))
          return
        }
        if (body.action === 'restore') state.screeningStates.set(body.messageId, 'allowed')
        else {
          if (['block', 'accept'].includes(body.action))
            state.senderDecisions.set(address, body.action === 'block' ? 'blocked' : 'accepted')
          else state.senderDecisions.delete(address)
          const status =
            body.action === 'block'
              ? 'blocked'
              : body.action === 'accept' || !state.senderScreening
                ? 'allowed'
                : 'held'
          for (const email of fixtureEmails()) {
            const previous = state.screeningStates.get(email.id) || 'allowed'
            if (
              email.from_address.toLowerCase() === address &&
              (previous !== 'allowed' || (body.action === 'block' && email.id === body.messageId))
            )
              state.screeningStates.set(email.id, status)
          }
        }
        res.end(JSON.stringify({ address, decision: state.senderDecisions.get(address) || null }))
        return
      }
      const requested = String(url.searchParams.get('address') ?? '')
        .trim()
        .toLowerCase()
      const after = url.searchParams.get('after') || ''
      const decisions = [...state.senderDecisions].map(([address, decision]) => ({
        address,
        decision,
      }))
      if (requested) {
        // Mirrors effective_sender_decision(): the sender's own row, else the
        // most specific '@domain' row covering its domain or a subdomain.
        const domain = requested.slice(requested.lastIndexOf('@') + 1)
        const effective = decisions
          .filter(
            (entry) =>
              entry.address === requested ||
              (entry.address.startsWith('@') &&
                (domain === entry.address.slice(1) ||
                  domain.endsWith(`.${entry.address.slice(1)}`))),
          )
          .sort((a, b) =>
            a.address === requested
              ? -1
              : b.address === requested
                ? 1
                : b.address.length - a.address.length,
          )
        res.end(
          JSON.stringify({
            enabled: state.senderScreening,
            decisions: effective.slice(0, 1),
            nextCursor: null,
          }),
        )
        return
      }
      const needle = String(url.searchParams.get('q') ?? '')
        .trim()
        .toLowerCase()
      const page = decisions
        .filter((entry) => entry.address > after && entry.address.includes(needle))
        .sort((a, b) => a.address.localeCompare(b.address))
      res.end(
        JSON.stringify({
          enabled: state.senderScreening,
          decisions: page.slice(0, 50),
          nextCursor: page.length > 50 ? page[49].address : null,
        }),
      )
      return
    }
    if (isOutOfOffice) {
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Cache-Control', 'private, no-store')
      if (req.method === 'PUT') {
        const body = await readBody(req)
        if (body?.action === 'stop') {
          state.outOfOffice = {
            ...state.outOfOffice,
            enabled: false,
            activatedAt: null,
            revision: state.outOfOffice.revision + 1,
          }
        } else {
          const error = outOfOfficeError(body || {})
          if (
            error ||
            ![true, false].includes(body.enabled) ||
            !Number.isSafeInteger(body.revision)
          ) {
            res.statusCode = 400
            res.end(JSON.stringify({ error: error || 'Invalid settings.' }))
            return
          }
          if (body.revision !== state.outOfOffice.revision) {
            res.statusCode = 409
            res.end(JSON.stringify({ current: state.outOfOffice }))
            return
          }
          state.outOfOffice = {
            ...body,
            revision: body.revision + 1,
            activatedAt: body.enabled ? new Date().toISOString() : null,
            review: [],
          }
        }
      } else if (req.method !== 'GET') {
        res.statusCode = 405
        res.end(JSON.stringify({ error: 'Method not allowed' }))
        return
      }
      res.end(
        JSON.stringify({ ...state.outOfOffice, status: outOfOfficeStatus(state.outOfOffice) }),
      )
      return
    }
    if (isComposePreferences) {
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Cache-Control', 'private, no-store')
      if (req.method === 'PUT') {
        const body = await readBody(req)
        if (
          !Number.isSafeInteger(body?.revision) ||
          body.revision < 0 ||
          !Array.isArray(body.snippets)
        ) {
          res.statusCode = 400
          res.end(JSON.stringify({ error: 'Invalid compose preferences' }))
          return
        }
        if (body.revision !== state.composePreferences.revision) {
          res.statusCode = 409
          res.end(
            JSON.stringify({
              error: 'Compose preferences changed in another session',
              current: state.composePreferences,
            }),
          )
          return
        }
        state.composePreferences = {
          revision: body.revision + 1,
          signatureHtml: body.signatureHtml,
          snippets: body.snippets,
        }
      } else if (req.method !== 'GET') {
        res.statusCode = 405
        res.setHeader('Allow', 'GET, PUT')
        res.end(JSON.stringify({ error: 'Method not allowed' }))
        return
      }
      res.end(JSON.stringify(state.composePreferences))
      return
    }
    if (isExpiry) {
      if (req.method === 'PUT') Object.assign(state.emailExpiry, (await readBody(req)).expiry)
      return json(res, { expiry: state.emailExpiry, minDays: 1, maxDays: 365 })
    }
    // GET/PUT /emails/spam-retention: how long spam and blocked mail are kept, stored per
    // fixture session like the Worker stores it in users.prefs.
    if (isSpamRetention) {
      if (req.method === 'PUT') {
        const body = await readBody(req)
        const days = Number(body?.spamRetentionDays)
        if (!Number.isInteger(days) || days < 1 || days > 365) {
          res.statusCode = 400
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ error: 'spamRetentionDays must be 1 to 365' }))
          return
        }
        state.spamRetentionDays = days
      }
      res.setHeader('Content-Type', 'application/json')
      res.end(
        JSON.stringify({
          spamRetentionDays: state.spamRetentionDays ?? 30,
          defaultDays: 30,
          minDays: 1,
          maxDays: 365,
        }),
      )
      return
    }
    const { schedules, archived, summaries, stars, messageLabels, messageCategories, followUps } =
      state
    const now = Date.now()
    // Stars and labels changed through the messages Worker fixture override
    // the static row, so a list reflects what the test just did to it.
    const withState = (email) => ({
      ...email,
      is_archived: archived.has(email.id),
      screening_status: state.screeningStates.get(email.id) || 'allowed',
      is_starred: stars.get(email.id) ?? email.is_starred,
      labels: messageLabels.get(email.id) ?? email.labels,
      category: messageCategories.has(email.id)
        ? messageCategories.get(email.id)
        : (email.category ?? null),
      has_ai_summary: email.has_ai_summary || summaries.has(fixtureThreadId(email.id)),
      follow_up_at: followUps.get(email.id) ?? email.follow_up_at ?? null,
      // message_expires_at() is null for starred mail.
      expires_at:
        (stars.get(email.id) ?? email.is_starred)
          ? null
          : fixtureExpiry(state, email.id).expires_at,
    })
    const allInbox = fixtureEmails().map((email) => ({
      ...withState(email),
      scheduled_for: schedules.get(email.id) ?? null,
      smart_snooze: state.smartSnoozes.get(email.id) ?? null,
    }))
    const inbox = allInbox.filter((email) => email.screening_status === 'allowed')
    const sent = fixtureSentEmails().map(withState)
    const byNewest = (rows) =>
      [...rows].sort((a, b) => Date.parse(b.sent_at) - Date.parse(a.sent_at))
    if (isJournal) {
      const from = Date.parse(url.searchParams.get('from'))
      const to = Date.parse(url.searchParams.get('to'))
      const hours = (to - from) / 3_600_000
      if (!(hours >= 22 && hours <= 26)) {
        return json(res, { error: 'Expected one local day in UTC' }, 400)
      }
      const highlights = byNewest(
        inbox.filter((email) => {
          const sent = Date.parse(email.sent_at)
          return (
            sent >= from &&
            sent < to &&
            email.spam_verdict !== 'spam' &&
            !(Date.parse(email.scheduled_for) > now) &&
            (email.is_starred ||
              email.priority === 'high' ||
              email.category?.name?.trim().toLowerCase() === 'important')
          )
        }),
      )
      return json(res, {
        emails: highlights
          .slice(0, 50)
          .map(({ id, subject, from_name, from_address, sent_at }) => ({
            id,
            subject,
            from_name,
            from_address,
            sent_at,
          })),
        truncated: highlights.length > 50,
      })
    }
    // Mirrors api/emails.js's folderPredicate. Starred and label became
    // folders of their own, and both span every non-deleted message —
    // archived and sent rows included — rather than filtering the inbox.
    const selectFolder = () => {
      if (folder === 'screening' || folder === 'blocked')
        return allInbox.filter(
          (email) => email.screening_status === (folder === 'screening' ? 'held' : 'blocked'),
        )
      if (folder === 'sent') return sent
      if (folder === 'done') return inbox.filter((email) => archived.has(email.id))
      if (folder === 'spam') return []
      if (folder === 'starred') {
        return byNewest([...inbox, ...sent].filter((email) => email.is_starred))
      }
      if (folder === 'label') {
        return byNewest(
          [...inbox, ...sent].filter((email) =>
            (email.labels || []).some((label) => label.name === labelName),
          ),
        )
      }
      if (folder === 'snoozed') {
        return inbox.filter(
          (email) => !archived.has(email.id) && Date.parse(email.scheduled_for) > now,
        )
      }
      const dueFollowUps = sent
        .filter((email) => email.follow_up_at && Date.parse(email.follow_up_at) <= now)
        .sort((a, b) => Date.parse(b.follow_up_at) - Date.parse(a.follow_up_at))
      return [
        ...dueFollowUps,
        ...inbox.filter(
          (email) =>
            !archived.has(email.id) &&
            (!email.scheduled_for || Date.parse(email.scheduled_for) <= now),
        ),
      ]
    }
    const emails = selectFolder()
    // The sidebar lists Spam and Snoozed only while they hold something, so
    // both counts ride along with the state and first-page payloads exactly
    // as the Worker sends them. Spam has no fixture mail (see selectFolder).
    const spamCount = 0
    // Mail the classifier has not finished with; fixture mail never waits.
    const processingCount = 0
    const snoozedCount = inbox.filter(
      (email) => !archived.has(email.id) && Date.parse(email.scheduled_for) > now,
    ).length
    const scheduledCount = state.scheduledSends.length
    // Starred, New senders and Blocked are likewise listed only while they
    // hold mail (cookie-web-emails fetchPresenceCounts).
    const starredCount = [...inbox, ...sent].filter((email) => email.is_starred).length
    const screeningCount = allInbox.filter((email) => email.screening_status === 'held').length
    const blockedCount = allInbox.filter((email) => email.screening_status === 'blocked').length
    const presenceCounts = { starredCount, screeningCount, blockedCount }
    res.setHeader('Content-Type', 'application/json')
    if (isState) {
      res.end(
        JSON.stringify({
          unreadCount: inbox.filter((email) => email.is_unread).length,
          spamCount,
          snoozedCount,
          processingCount,
          scheduledCount,
          ...presenceCounts,
          userId: '11111111-1111-4111-8111-111111111111',
        }),
      )
      return
    }
    const list = emails.map(({ body_text: _bodyText, ...email }) => email)
    res.end(
      JSON.stringify({
        emails: list,
        nextCursor: null,
        unreadCount: emails.filter((e) => e.is_unread).length,
        spamCount,
        snoozedCount,
        processingCount,
        scheduledCount,
        ...presenceCounts,
        userId: '11111111-1111-4111-8111-111111111111',
        readReceiptsAvailable: folder === 'sent',
      }),
    )
  }
  // Same-origin adapter for the legacy /api/emails[?resource=state] shape
  // (not-yet-refreshed SPA bundles) — production traffic goes straight to the
  // emails Worker.
  const handleEmails = (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const resource = url.searchParams.get('resource')
    url.searchParams.delete('resource')
    req.url = `/emails${resource === 'state' ? '/state' : ''}${url.search}`
    return handleWorkerEmailsApi(req, res)
  }

  return { handleEmails, handleWorkerEmailsApi }
}
