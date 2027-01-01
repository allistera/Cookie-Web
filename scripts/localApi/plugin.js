import healthHandler from '../../api/health.js'
import { randomBytes, randomUUID } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { URL } from 'node:url'
import { fixtureSubscriptionUrl } from './fixtures/calendars.js'
import { FIXTURE_FLOOR_PLAN_DOCUMENT_ID } from './fixtures/documents.js'
import {
  FIXTURE_EARLIER_MESSAGE_ID,
  fixtureAttachmentId,
  fixtureCategoryId,
  fixtureMessageId,
  fixtureSentMessageId,
  fixtureThreadId,
} from './fixtures/ids.js'
import { jsonbOrder } from './jsonb.js'
import { relatedDocuments } from './relatedDocuments.js'
import { taskTemplateResponse } from './taskTemplates.js'
import { taskHabitResponse } from './taskHabits.js'

import {
  outOfOfficeDefaults,
  outOfOfficeError,
  outOfOfficeStatus,
} from '../../src/features/mail/outOfOffice.js'
import {
  isQueryFilter,
  queryError,
  taskMatchesFilter,
} from '../../src/features/tasks/taskFilters.js'
import { parseCookieLink } from '../../src/features/documents/documentLinks.js'
import { primaryTabBlocks, resolveDocumentTabs } from '../../src/features/documents/documentTabs.js'
import { parseTaskRecurrence, taskOccurrence } from './taskRecurrence.js'

// Mirrors the validation in cookie-web-tasks/src/taskItems.js so the /task-items
// fixture rejects what the real Worker handler rejects. See cleanText/isUuid there.
const TASK_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TASK_MAX_CONTENT_LENGTH = 500

function isTaskUuid(value) {
  return value === String(value ?? '') && TASK_UUID_RE.test(value)
}

// Mirrors isCalendarDate in cookie-web-tasks/src/taskItems.js, so the fixture
// refuses the dates the real Worker refuses.
function isTaskCalendarDate(value) {
  const text = String(value ?? '')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false
  const date = new Date(`${text}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text
}

function cleanTaskText(value, max) {
  if (!(value?.trim instanceof Function)) return null
  const text = value.trim().slice(0, max)
  return text || null
}

// Serves the local fixture API and the /__e2e__/* Worker fixtures, answered
// from per-session fixture state.
export function localApiPlugin() {
  // The patio furniture sale expires whenever promotions are set to. The
  // messages Worker sends this with the body and from /messages/expiry, the
  // emails Worker sends the date on each /emails row.
  const fixtureExpiry = (state, id) =>
    id === fixtureMessageId(11) && state.emailExpiry.promotion.enabled
      ? {
          expiry_type: 'promotion',
          expires_at: state.keptMessages.has(id)
            ? null
            : new Date(Date.now() + 2.5 * 86_400_000).toISOString(),
        }
      : { expiry_type: null, expires_at: null }

  // Fixture mutations are scoped by a same-origin cookie so separate browser
  // contexts (including parallel Playwright projects) never leak state.
  const stubMailboxState = new Map()
  const fixtureMailboxState = (req, res) => {
    const match = /(?:^|;\s*)cookie_fixture_session=([^;]+)/.exec(req.headers.cookie || '')
    const sessionId = match?.[1] || randomUUID()
    if (!match) {
      res.setHeader('Set-Cookie', `cookie_fixture_session=${sessionId}; Path=/; SameSite=Lax`)
    }
    if (!stubMailboxState.has(sessionId)) {
      stubMailboxState.set(sessionId, {
        schedules: new Map(),
        smartSnoozes: new Map(),
        archived: new Set(),
        summaries: new Map(),
        stars: new Map(),
        messageLabels: new Map(),
        messageCategories: new Map(),
        calendarEvents: null,
        calendars: null,
        calendarFeeds: new Set(),
        defaultCalendarId: null,
        workingHours: { days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00' },
        googleCalendar: null,
        labels: null,
        categories: null,
        rules: [],
        scheduledSends: [],
        outboundUploads: new Map(),
        followUps: new Map(),
        invitationAnswers: new Map(),
        contactInsights: new Map(),
        projects: [],
        taskItems: [],
        taskDependencies: [],
        taskComments: [],
        taskLabels: [],
        taskFilters: { revision: 0, filters: [] },
        todoist: null,
        automations: [],
        automationRuns: [],
        mcpConnections: {},
        drafts: [],
        composePreferences: { revision: 0, signatureHtml: '', snippets: [] },
        savedViews: { revision: 0, views: [] },
        outOfOffice: outOfOfficeDefaults(),
        senderScreening: false,
        senderDecisions: new Map(),
        screeningStates: new Map(),
        unsubscribedSenders: new Map(),
        emailExpiry: {
          code: { enabled: false, days: 1 },
          promotion: { enabled: false, days: 14 },
          other: { enabled: false, days: 7 },
        },
        keptMessages: new Set(),
      })
    }
    return stubMailboxState.get(sessionId)
  }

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
  // cookie-web-receipts: /read-receipts (?token= pixel | ?messageIds= status).
  // Fixture-only, like the other migrated Workers — the real handler lives in
  // Cookie-Worker now.
  const handleWorkerReceiptsApi = (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    if (url.pathname !== '/read-receipts') {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: 'Not Found' }))
      return
    }
    if (url.searchParams.has('token')) {
      res.statusCode = 200
      res.setHeader('Content-Type', 'image/gif')
      res.end(Buffer.from('R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=', 'base64'))
      return
    }
    const ids = (url.searchParams.get('messageIds') || '').split(',')
    const firstId = ids.find(Boolean)
    const openedAt = new Date(Date.now() - 30 * 60 * 1000).toISOString()
    res.setHeader('Content-Type', 'application/json')
    res.end(
      JSON.stringify({
        receipts: firstId
          ? [
              {
                message_id: firstId,
                first_opened_at: openedAt,
                last_opened_at: openedAt,
                open_count: 1,
              },
            ]
          : [],
      }),
    )
  }
  // Same-origin adapter for the legacy /api/read-receipts shape (dev-sent
  // pixels and not-yet-refreshed SPA bundles) — production forwards this path
  // to the receipts Worker with a vercel.json redirect instead.
  const handleReadReceipts = (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    req.url = `/read-receipts${url.search}`
    return handleWorkerReceiptsApi(req, res)
  }
  // cookie-web-search fixtures: the real /search and /ask handlers live in
  // Cookie-Worker now; these answer from the shared per-session fixture state.
  //
  // Mirrors the search Worker's folder handling: `in:` scopes results to one
  // folder, and without it a search covers everything except Done (sent
  // copies included). No fixture mail is classified as spam. Shared by both
  // handleSearch (the legacy, mail-only shape) and handleCombinedSearch (the
  // scoped mail+documents shape) below.
  // Mail matching for both search endpoints: the query tree from
  // mailQuery.js, evaluated leaf by leaf against fixture mail. With no in:
  // anywhere in the query, Done mail stays out, as the fixture always did.
  function matchFixtureEmails({
    emails,
    ast,
    schedules,
    archived,
    matchesMailQuery,
    usesFolder,
    attachmentFixtures,
  }) {
    const now = Date.now()
    const inFolder = (email, folder) => {
      const scheduledFor = schedules.get(email.id)
      const snoozed = Boolean(scheduledFor) && Date.parse(scheduledFor) > now
      if (folder === 'all') return true
      if (folder === 'done') return archived.has(email.id)
      if (folder === 'sent') return Boolean(email.is_sent)
      if (folder === 'spam') return false
      if (folder === 'snoozed') return !archived.has(email.id) && snoozed
      if (folder === 'inbox') {
        return !archived.has(email.id) && !email.is_sent && !snoozed
      }
      return !archived.has(email.id)
    }
    const defaultFolder = !usesFolder(ast)
    // Fixture mail rows carry no attachment names or sizes; the attachments
    // fixture has both, keyed by message. Size falls back to the attachments'
    // total, as the Worker's index does when raw_size is missing.
    const files = new Map()
    for (const file of attachmentFixtures) {
      files.set(file.messageId, [...(files.get(file.messageId) ?? []), file])
    }
    return emails.filter((email) => {
      if (defaultFolder && !inFolder(email)) return false
      const sender = [email.from_name, email.from_address].join(' ').toLowerCase()
      const haystack = [sender, email.subject, email.body_text].join(' ').toLowerCase()
      const attached = files.get(email.id) ?? []
      const filenames = attached.map((file) => String(file.filename || '').toLowerCase())
      const size =
        email.size_bytes ?? attached.reduce((total, file) => total + (file.sizeBytes ?? 0), 0)
      return matchesMailQuery(ast, (leaf) => {
        // Text and from:/to:/tag: compare case-insensitively; the parser
        // already lowercases in: and filename: values.
        const value = String(leaf.value).toLowerCase()
        if (leaf.type === 'text') {
          if (leaf.phrase) return haystack.includes(value)
          const words = value.match(/[\p{L}\p{N}]+/gu) || []
          return words.every((word) => haystack.includes(word))
        }
        switch (leaf.key) {
          case 'from':
            return sender.includes(value)
          case 'to':
            return JSON.stringify(email.recipients || {})
              .toLowerCase()
              .includes(value)
          case 'tag':
            return email.labels.some((label) => label.name.toLowerCase().includes(value))
          case 'has':
            return Boolean(email.has_attachments)
          case 'before':
            return email.sent_at < `${leaf.value}T00:00:00.000Z`
          case 'after':
            return email.sent_at >= `${leaf.value}T00:00:00.000Z`
          case 'in':
            return inFolder(email, value)
          case 'starred':
            return Boolean(email.is_starred)
          case 'unread':
            return Boolean(email.is_unread) === leaf.value
          case 'larger':
            return size > leaf.value
          case 'smaller':
            return size < leaf.value
          default: // filename
            return filenames.some(
              (name) =>
                name === value ||
                name.split(/[^\p{L}\p{N}]+/u).includes(value) ||
                name.endsWith(`.${value}`),
            )
        }
      })
    })
  }

  const invalidQuery = (res, error) => {
    res.statusCode = 400
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error, code: 'invalid_query' }))
  }

  // Combined header search. Event matches use the calendar fixture and
  // accept date bounds. Other operators omit events, as on the Worker.
  const handleCombinedSearch = async (req, res, url) => {
    const rawQuery = (url.searchParams.get('q') || '').trim()
    if (!rawQuery) {
      res.statusCode = 400
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: 'q is required' }))
      return
    }
    const scope = url.searchParams.get('scope') || 'all'
    const limit = Number(url.searchParams.get('limit')) || 20
    const offset = Number(url.searchParams.get('offset')) || 0
    const verifiedPagination = url.searchParams.get('pagination') === 'verified'
    if (verifiedPagination) {
      const rawOffset = url.searchParams.get('offset') ?? '0'
      if (
        scope !== 'mail' ||
        url.searchParams.get('mode') !== 'keyword' ||
        !/^(0|[1-9]\d*)$/.test(rawOffset) ||
        Number(rawOffset) >= 1000
      ) {
        res.statusCode = 400
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ error: 'Invalid verified mail pagination' }))
        return
      }
    }

    const { matchesMailQuery, planMailQuery, usesFolder } = await import('./mailQuery.js')
    const plan = planMailQuery(rawQuery)
    if (!plan.ok) return invalidQuery(res, plan.error)
    if (plan.empty) {
      res.setHeader('Content-Type', 'application/json')
      res.end(
        JSON.stringify({ query: rawQuery, results: [], estimatedTotalHits: 0, limit, offset }),
      )
      return
    }
    // As on the Worker: legs other than mail run only for a plain AND of the
    // older operators (plan.simple).
    const { text, filters } = plan.simple ?? { text: '', filters: {} }
    const terms = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []
    const hasMailOnlyOperator = Boolean(
      !plan.simple ||
      filters.from ||
      filters.to ||
      filters.hasAttachment ||
      filters.before ||
      filters.after ||
      filters.in,
    )

    const state = fixtureMailboxState(req, res)
    let emailResults = []
    if (scope === 'all' || scope === 'mail') {
      const { fixtureEmails, fixtureSentEmails } = await import('./fixtures/emails.js')
      const { summaries, archived, schedules, followUps } = state
      emailResults = matchFixtureEmails({
        emails: [...fixtureEmails(), ...fixtureSentEmails()].map((email) => ({
          ...email,
          is_starred: state.stars.get(email.id) ?? email.is_starred,
        })),
        ast: plan.ast,
        matchesMailQuery,
        usesFolder,
        attachmentFixtures: (
          await import('./fixtures/emailAttachments.js')
        ).fixtureEmailAttachments({ embedded: true }).attachments,
        schedules,
        archived,
      }).map((email) => ({
        type: 'email',
        ...email,
        is_archived: archived.has(email.id),
        scheduled_for: schedules.get(email.id) ?? null,
        has_ai_summary: email.has_ai_summary || summaries.has(fixtureThreadId(email.id)),
        follow_up_at: followUps.get(email.id) ?? email.follow_up_at ?? null,
        // As on /emails rows: message_expires_at() is null for starred mail.
        expires_at: email.is_starred ? null : fixtureExpiry(state, email.id).expires_at,
      }))
    }

    let docResults = []
    if ((scope === 'all' || scope === 'documents') && !hasMailOnlyOperator) {
      if (!state.documents) {
        const { fixtureDocumentFolders, fixtureDocuments, fixtureDocumentTemplates } =
          await import('./fixtures/documents.js')
        state.docFolders = fixtureDocumentFolders()
        state.documents = fixtureDocuments()
        state.docTemplates = fixtureDocumentTemplates()
      }
      docResults = state.documents
        .filter((doc) => {
          if (filters.starred && !doc.starred) return false
          const haystack = `${doc.title} ${JSON.stringify(doc.blocks)}`.toLowerCase()
          if (!terms.every((term) => haystack.includes(term))) return false
          if (
            filters.tag &&
            !doc.tags?.some((tag) => tag.toLowerCase() === filters.tag.toLowerCase())
          ) {
            return false
          }
          return true
        })
        .map((doc) => ({
          type: 'document',
          id: doc.id,
          title: doc.title,
          tags: doc.tags,
          starred: doc.starred,
          updated_at: doc.updated_at,
        }))
    }

    // Only top-level, uncompleted tasks are searchable — a sub-task title
    // matches through its parent, which is the row a person can open.
    let taskResults = []
    if (
      (scope === 'all' || scope === 'tasks') &&
      plan.simple &&
      Object.keys(filters).length === 0
    ) {
      taskResults = state.taskItems
        .filter((item) => item.kind !== 'divider' && !item.parentId && !item.completedAt)
        .filter((item) => {
          const subtaskTitles = state.taskItems
            .filter((row) => row.parentId === item.id)
            .map((row) => row.content)
          const haystack =
            `${item.content} ${item.description ?? ''} ${subtaskTitles.join(' ')}`.toLowerCase()
          return terms.every((term) => haystack.includes(term))
        })
        .map((item) => ({
          type: 'task',
          id: item.id,
          content: item.content,
          description: item.description ?? null,
          projectId: item.projectId ?? null,
          dueDate: item.dueDate ?? null,
          completedAt: item.completedAt ?? null,
        }))
    }

    const combined = [...emailResults, ...docResults, ...taskResults]
    if (
      (scope === 'files' || scope === 'all') &&
      plan.simple &&
      !Object.keys(filters).length &&
      terms.length
    ) {
      const { fixtureFileMatches } = await import('./fixtures/emailAttachments.js')
      fixtureFileMatches(terms, state.docFiles ?? []).forEach((file, index) =>
        combined.splice(1 + 4 * index, 0, file),
      )
    }
    if (
      (scope === 'events' || scope === 'all') &&
      plan.simple &&
      Object.keys(filters).every((key) => ['before', 'after'].includes(key))
    ) {
      await ensureCalendarEvents(state)
      const { expandEventsPage } = await import('./recurrence.js')
      const { events } = expandEventsPage(state.calendarEvents)
      const words = Array.from(
        text.toLowerCase().matchAll(/"([^"]+)"|(\S+)/g),
        (match) => match[1] ?? match[2],
      )
      const matching = events.filter((event) => {
        if (filters.before && event.date >= filters.before) return false
        if (filters.after && event.date < filters.after) return false
        const haystack = [event.title, event.location, event.description].join(' ').toLowerCase()
        return words.every((term) => haystack.includes(term))
      })
      matching.forEach(({ id, title, date, start, allDay, duration, location }, index) => {
        combined.splice(1 + 4 * index, 0, {
          type: 'event',
          id,
          title,
          date,
          start,
          allDay: allDay === true || (start === '00:00' && duration >= 1440),
          location: location ?? null,
        })
      })
    }
    const results = combined.slice(offset, offset + limit)
    const payload = {
      query: rawQuery,
      results,
      estimatedTotalHits: combined.length,
      limit,
      offset,
    }
    if (verifiedPagination) {
      payload.nextOffset = offset + limit < combined.length ? offset + limit : null
      payload.scanLimitReached = false
    }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(payload))
  }

  const handleSearch = async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    if (url.searchParams.has('scope')) return handleCombinedSearch(req, res, url)

    const { fixtureEmails, fixtureSentEmails } = await import('./fixtures/emails.js')
    // Rows by id, in the order asked, for the assistant's listed emails
    // (stores/inbox.js showAssistantEmails).
    if (url.searchParams.has('ids')) {
      const { fixtureCommitments } = await import('./fixtures/commitments.js')
      const linked = fixtureCommitments().map((entry) => entry.message)
      const all = new Map(
        [...fixtureEmails(), ...fixtureSentEmails(), ...linked].map((e) => [e.id, e]),
      )
      const emails = url.searchParams
        .get('ids')
        .split(',')
        .map((id) => all.get(id))
        .filter(Boolean)
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ emails }))
      return
    }
    const { matchesMailQuery, planMailQuery, usesFolder } = await import('./mailQuery.js')
    const rawQuery = url.searchParams.get('q') || ''
    const plan = planMailQuery(rawQuery)
    if (!plan.ok) return invalidQuery(res, plan.error)
    if (plan.empty) {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ emails: [] }))
      return
    }
    const { summaries, archived, schedules, followUps, stars } = fixtureMailboxState(req, res)
    const emails = matchFixtureEmails({
      emails: [...fixtureEmails(), ...fixtureSentEmails()].map((email) => ({
        ...email,
        is_starred: stars.get(email.id) ?? email.is_starred,
      })),
      ast: plan.ast,
      matchesMailQuery,
      usesFolder,
      attachmentFixtures: (await import('./fixtures/emailAttachments.js')).fixtureEmailAttachments({
        embedded: true,
      }).attachments,
      schedules,
      archived,
    }).map((email) => ({
      ...email,
      has_ai_summary: email.has_ai_summary || summaries.has(fixtureThreadId(email.id)),
      follow_up_at: followUps.get(email.id) ?? email.follow_up_at ?? null,
    }))
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ emails }))
  }
  const handleAsk = async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.end(
      JSON.stringify({
        answer:
          'Here is a summary of your Kitchen Renovation updates:\n\n1. **City Construction**: Sent a revised floor plan this morning.\n2. **Insurance Claim**: Your claim has been processed.',
        sources: [
          {
            id: fixtureMessageId(1),
            subject: 'Revised Floor Plan - Natural Light adjustments',
            from_name: 'City Construction',
          },
        ],
      }),
    )
  }
  // The assistant drawer's POST /chat (Meilisearch conversational search in
  // the real Worker): the same canned answer as /ask, in the Worker's event
  // stream — the model searches mail, cites the floor-plan email, answers.
  const handleChat = (req, res) => {
    if (req.method !== 'POST') {
      res.statusCode = 405
      res.end()
      return
    }
    const events = [
      { type: 'searching', index: 'messages', q: 'kitchen renovation' },
      {
        type: 'message',
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            { id: 'call-1', type: 'function', function: { name: 'search', arguments: '{}' } },
          ],
        },
      },
      {
        type: 'sources',
        sources: [
          {
            index: 'messages',
            id: 'msg-1',
            title: 'Revised Floor Plan - Natural Light adjustments',
            subtitle: 'City Construction',
          },
        ],
      },
      { type: 'message', message: { role: 'tool', tool_call_id: 'call-1', content: 'one email' } },
      {
        type: 'token',
        text: 'Update from **City Construction**: the floor plan was revised for natural light.',
      },
      { type: 'done' },
    ]
    res.statusCode = 200
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache')
    res.end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''))
  }
  // Worker-origin dispatcher for cookie-web-search (e2e/workerFixtures.js
  // routes search-api.infinitywave.online back here).
  const handleWorkerSearchApi = (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    if (url.pathname === '/search') return handleSearch(req, res)
    if (url.pathname === '/ask') return handleAsk(req, res)
    if (url.pathname === '/chat') return handleChat(req, res)
    if (url.pathname === '/saved-views') return handleSavedViews(req, res)
    if (url.pathname === '/timeline') return handleTimeline(req, res)
    res.statusCode = 404
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error: 'Not Found' }))
  }
  // GET /timeline: the spec's example day on Wednesday 23 December 2026
  // (e2e/timeline.spec.js fixes the clock there), nothing in other weeks.
  // Mail and the document are real fixture rows, so their links open; the
  // fixture starts with no tasks, so the task rows are ones deleted since.
  // Honours types, person and project the way the Worker does.
  const handleTimeline = (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const at = (hour, minute) => new Date(2026, 11, 23, hour, minute).toISOString()
    const builder = { name: 'City Construction', address: 'updates@cityconstruction.com' }
    const tiler = { name: null, address: 'info@citytileandstone.com' }
    const website = { id: 'project-website', name: 'Website' }
    const day = [
      {
        id: 'task:t2',
        kind: 'task_completed',
        at: at(12, 0),
        title: 'Review proposal',
        person: null,
        project: website,
        ai: false,
        ref: null,
      },
      {
        id: 'mail:m2',
        kind: 'mail_sent',
        at: at(11, 45),
        title: 'Re: Kitchen Renovation - Tile Selection Due',
        person: tiler,
        project: null,
        ai: false,
        ref: fixtureSentMessageId(1),
      },
      {
        id: 'document:d1',
        kind: 'document_edited',
        at: at(10, 30),
        title: 'Floor plan notes',
        person: null,
        project: null,
        ai: false,
        ref: FIXTURE_FLOOR_PLAN_DOCUMENT_ID,
      },
      {
        id: 'task:t1',
        kind: 'task_created',
        at: at(9, 15),
        title: 'Review proposal',
        person: null,
        project: website,
        ai: false,
        ref: null,
      },
      {
        id: 'mail:m1',
        kind: 'mail_received',
        at: at(9, 0),
        title: 'Revised Floor Plan - Natural Light adjustments',
        person: builder,
        project: null,
        ai: false,
        ref: fixtureMessageId(1),
      },
    ]
    const types = url.searchParams.get('types')?.split(',')
    const person = url.searchParams.get('person')
    const project = url.searchParams.get('project')
    const inWeek =
      url.searchParams.get('from') <= '2026-12-23' && url.searchParams.get('to') > '2026-12-23'
    const items = inWeek
      ? day.filter(
          (item) =>
            (!types || types.includes(item.kind)) &&
            (!person || (item.kind.startsWith('mail_') && item.person?.address === person)) &&
            (!project || item.project?.id === project),
        )
      : []
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ items, truncated: false }))
  }
  const handleSavedViews = async (req, res) => {
    const state = fixtureMailboxState(req, res)
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('Content-Type', 'application/json')
    if (req.method === 'GET') {
      res.end(JSON.stringify(state.savedViews))
      return
    }
    if (req.method !== 'PUT') {
      res.statusCode = 405
      res.setHeader('Allow', 'GET, PUT')
      res.end(JSON.stringify({ error: 'Method not allowed' }))
      return
    }
    const { savedQueryError } = await import('./mailQuery.js')
    let body
    try {
      body = await readBody(req)
    } catch {
      res.statusCode = 400
      res.end(JSON.stringify({ error: 'Invalid JSON body' }))
      return
    }
    const allowedScopes = ['all', 'mail', 'documents', 'tasks', 'events', 'files']
    const allowedFolders = ['all', 'inbox', 'sent', 'spam', 'snoozed', 'done']
    if (
      !Number.isSafeInteger(body?.revision) ||
      body.revision < 0 ||
      !Array.isArray(body.views) ||
      body.views.length > 30 ||
      body.views.some((view) => {
        const scope = view?.scope === undefined ? 'mail' : view.scope
        return (
          !view?.id ||
          !view?.name?.trim() ||
          !view?.query?.trim() ||
          !allowedScopes.includes(scope) ||
          (scope === 'mail' && !allowedFolders.includes(view.folder))
        )
      })
    ) {
      res.statusCode = 400
      res.end(JSON.stringify({ error: 'Invalid saved view' }))
      return
    }
    const seenNames = new Set()
    for (const view of body.views) {
      const normalized = view.name.trim().toLocaleLowerCase()
      if (seenNames.has(normalized)) {
        res.statusCode = 400
        res.end(JSON.stringify({ error: 'Saved-view names must be unique.' }))
        return
      }
      seenNames.add(normalized)
    }
    // As on the Worker, a query it can't save answers with the reason.
    const queryError = body.views
      .map((view) => savedQueryError(view.query, view.scope ?? 'mail'))
      .find(Boolean)
    if (queryError) {
      res.statusCode = 400
      res.end(JSON.stringify({ error: queryError }))
      return
    }
    if (body.revision !== state.savedViews.revision) {
      res.statusCode = 409
      res.end(
        JSON.stringify({
          error: 'Saved views changed in another session',
          current: state.savedViews,
        }),
      )
      return
    }
    state.savedViews = {
      revision: body.revision + 1,
      views: body.views.map(({ id, name, query, folder, scope }) =>
        !scope || scope === 'mail' ? { id, name, query, folder } : { id, name, query, scope },
      ),
    }
    res.end(JSON.stringify(state.savedViews))
  }
  // cookie-web-ai: /compose, /compose-suggest, /reply-coverage, /meeting-follow-through and /summarize. Fixture-only, like the other
  // migrated Workers — the real handlers live in Cookie-Worker now.
  const handleWorkerAiApi = async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw || '{}')
    res.setHeader('Content-Type', 'application/json')
    if (url.pathname === '/compose') {
      if (body.mode === 'snippet') {
        res.end(JSON.stringify({ snippet: { name: 'hello-world', text: 'Hello world!' } }))
        return
      }
      res.end(
        JSON.stringify({
          draft: { subject: 'AI draft', text: 'A reviewable AI-generated draft.' },
        }),
      )
      return
    }
    if (url.pathname === '/compose-suggest') {
      // One fixed continuation of one fixed phrase, so only a test that types
      // those words is ever offered a suggestion.
      const suggestion = String(body.text ?? '').endsWith('Thanks for') ? ' your email.' : ''
      res.end(JSON.stringify({ suggestion }))
      return
    }
    if (url.pathname === '/reply-coverage') {
      // The floor plan email asks one thing. Only a reply opening with the
      // e2e's own words is found to leave it open, and naming the placement
      // answers it, so every other test's reply goes straight out. The quote
      // runs across an <em> in the email's HTML.
      const reply = String(body.text ?? '')
      const open =
        body.replyToMessageId === fixtureMessageId(1) &&
        reply.startsWith('Thanks, this looks great.') &&
        !/placement/i.test(reply)
      res.end(
        JSON.stringify({
          unanswered: open ? ['Can you confirm the window placement by Friday?'] : [],
        }),
      )
      return
    }
    if (url.pathname === '/meeting-follow-through') {
      // Only notes that mention the e2e's own meeting get suggestions, so no
      // other test's document does. As the Worker does, it leaves out tasks
      // already made from the document and decisions the notes already hold.
      const text = JSON.stringify(body.document?.blocks ?? [])
      if (!text.includes('Thursday practice review')) {
        res.end(JSON.stringify({ tasks: [], decisions: [], emails: [] }))
        return
      }
      const added = new Set(
        (fixtureMailboxState(req, res).taskItems ?? [])
          .filter((item) => item.sourceDocument?.id === body.document.id)
          .map((item) => item.content),
      )
      res.end(
        JSON.stringify({
          tasks: [
            { title: 'Send the practice schedule', owner: null, mine: true, dueDate: null },
            { title: 'Confirm the pitch booking', owner: 'Coach Mike', mine: false, dueDate: null },
          ].filter((task) => !added.has(task.title)),
          decisions: ['Practice moves to Thursdays.'].filter(
            (decision) => !text.includes(decision),
          ),
          emails: [
            {
              to: ['Coach Mike', 'Dana'],
              subject: 'Practice moves to Thursdays',
              body: 'Hi Mike,\n\nWe agreed practice moves to Thursdays. Could you confirm the pitch booking?',
            },
          ],
        }),
      )
      return
    }
    if (url.pathname === '/summarize') {
      const summary =
        'City Construction shared a revised kitchen plan and needs approval for the updated room dimensions.'
      const { summaries } = fixtureMailboxState(req, res)
      const threadId = fixtureThreadId(body.id)
      const inFirstThread = [fixtureMessageId(1), FIXTURE_EARLIER_MESSAGE_ID].includes(body.id)
      const latestMessageId = inFirstThread ? fixtureMessageId(1) : body.id
      summaries.set(threadId, summary)
      res.end(
        JSON.stringify({
          summary,
          threadId,
          latestMessageId,
          messageCount: inFirstThread ? 2 : 1,
          model: 'fixture',
        }),
      )
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: 'Not Found' }))
  }
  // Same-origin adapters for the legacy /api/compose and /api/summarize
  // shapes (not-yet-refreshed SPA bundles) — production traffic goes straight
  // to the AI Worker.
  const handleCompose = (req, res) => {
    req.url = `/compose${new URL(req.url, 'http://localhost').search}`
    return handleWorkerAiApi(req, res)
  }
  const handleSummarize = (req, res) => {
    req.url = `/summarize${new URL(req.url, 'http://localhost').search}`
    return handleWorkerAiApi(req, res)
  }
  const ensureCalendarEvents = async (state) => {
    if (!state.calendarEvents) {
      const { fixtureCalendarEvents } = await import('./fixtures/calendarEvents.js')
      state.calendarEvents = fixtureCalendarEvents()
    }
    return state
  }
  // Subscription sync makes a real outbound ICS fetch in production; the
  // fixture stubs it out with one fake synced event, replacing whatever that
  // calendar already held, so the UI can be exercised offline and
  // deterministically.
  const stubSubscriptionSync = async (state, calendar) => {
    const { fixtureSubscribedEvent } = await import('./fixtures/calendarEvents.js')
    await ensureCalendarEvents(state)
    state.calendarEvents = [
      ...state.calendarEvents.filter((event) => event.calendar !== calendar.id),
      fixtureSubscribedEvent(calendar.id),
    ]
    calendar.subscriptionSyncedAt = new Date().toISOString()
    calendar.subscriptionError = null
  }
  // cookie-web-calendar fixtures: the real /calendar-events and /calendars
  // handlers live in Cookie-Worker now; these answer from the shared
  // per-session fixture state, expanding recurrence via ./recurrence.js
  // (the kept copy of the Worker's expansion logic).
  const handleCalendarEvents = async (req, res) => {
    const resource = new URL(req.url, 'http://localhost').searchParams.get('resource')
    if (resource === 'calendars') {
      await handleCalendars(req, res)
      return
    }
    {
      const { expandEventsPage, parseRangeParams, buildRecurrenceRule } =
        await import('./recurrence.js')
      const state = await ensureCalendarEvents(fixtureMailboxState(req, res))
      const google = await ensureGoogleCalendar(state)
      res.setHeader('Content-Type', 'application/json')
      if (req.method === 'GET') {
        // Like the Worker, the selected Google calendars' events ride along
        // with the stored ones, windowed by from/to when given.
        const params = new URL(req.url, 'http://localhost').searchParams
        const from = params.get('from')
        const to = params.get('to')
        const googleRows = google.connected
          ? google.events.filter(
              (event) =>
                google.selected.includes(event.googleCalendarId) &&
                (!from || !to || (event.date >= from && event.date <= to)),
            )
          : []
        const { range, error } = parseRangeParams(params)
        if (error) return json(res, { error: 'Invalid calendar range' }, 400)
        // A stored event is a database row on the Worker, so each one has
        // every column, null or false where the fixture leaves it out.
        const stored = state.calendarEvents
          .filter(
            (event) => event.recurrenceRule || (event.date >= range.from && event.date <= range.to),
          )
          .map((event) => ({
            description: null,
            location: null,
            tone: null,
            recurrenceRule: null,
            allDay: false,
            autoScheduled: false,
            ...event,
          }))
        const page = expandEventsPage(stored, new Date(), range)
        res.end(
          JSON.stringify({ events: [...page.events, ...googleRows], truncated: page.truncated }),
        )
        return
      }
      let raw = ''
      for await (const chunk of req) raw += chunk
      const body = JSON.parse(raw || '{}')
      if (String(body.calendar ?? body.id ?? '').startsWith('google:')) {
        await handleGoogleEventWrite(req, res, google, body)
        return
      }
      if (req.method === 'POST' && body.action === 'interpret') {
        res.end(
          JSON.stringify({
            draft: {
              title: 'Dinner with Sam',
              description: null,
              location: null,
              date: '2026-07-25',
              start: '19:00',
              duration: 120,
              repeat: 'none',
              repeatUntil: null,
              repeatDays: null,
            },
            model: 'fixture',
          }),
        )
        return
      }
      // Mirrors api/calendar-events.js: the wire format sends
      // repeat/repeatUntil/repeatDays, the stored/expanded shape uses recurrenceRule.
      const { repeat, repeatUntil, repeatDays, repeatInterval, repeatMonthly, ...rest } = body
      const slot = body.id?.match(/^([^:]+):(\d{4}-\d{2}-\d{2})$/)
      if (slot && (req.method === 'PATCH' || req.method === 'DELETE')) {
        const [, id, date] = slot
        const master = state.calendarEvents.find((item) => item.id === id)
        if (
          !master ||
          expandEventsPage([master], new Date(), { from: date, to: date }).events[0]?.id !== body.id
        ) {
          res.statusCode = 409
          res.end(JSON.stringify({ error: 'This occurrence no longer exists.' }))
          return
        }
        master.excludedDates = [...(master.excludedDates ?? []), date]
        if (req.method === 'DELETE') {
          res.end(JSON.stringify({ ok: true }))
          return
        }
        const event = { ...rest, id: `stub-event-${randomUUID()}`, recurrenceRule: null }
        state.calendarEvents.push(event)
        res.end(JSON.stringify({ event }))
        return
      }
      if (req.method === 'POST') {
        const event = {
          id: `stub-event-${randomUUID()}`,
          ...rest,
          recurrenceRule: buildRecurrenceRule(
            repeat ?? 'none',
            repeatUntil,
            repeatDays,
            repeatInterval,
            repeatMonthly,
          ),
        }
        state.calendarEvents.push(event)
        res.statusCode = 201
        res.end(JSON.stringify({ event }))
        return
      }
      if (req.method === 'PATCH') {
        const index = state.calendarEvents.findIndex((event) => event.id === body.id)
        if (index === -1) {
          res.statusCode = 404
          res.end(JSON.stringify({ error: 'Event not found' }))
          return
        }
        state.calendarEvents[index] = {
          ...state.calendarEvents[index],
          ...rest,
          recurrenceRule: buildRecurrenceRule(
            repeat ?? 'none',
            repeatUntil,
            repeatDays,
            repeatInterval,
            repeatMonthly,
          ),
        }
        if (repeat === 'none') state.calendarEvents[index].excludedDates = []
        res.end(JSON.stringify({ event: state.calendarEvents[index] }))
        return
      }
      if (req.method === 'DELETE') {
        const before = state.calendarEvents.length
        state.calendarEvents = state.calendarEvents.filter((event) => event.id !== body.id)
        if (state.calendarEvents.length === before) {
          res.statusCode = 404
          res.end(JSON.stringify({ error: 'Event not found' }))
          return
        }
        res.end(JSON.stringify({ ok: true }))
        return
      }
      res.statusCode = 405
      res.end(JSON.stringify({ error: 'Method not allowed' }))
    }
  }
  const handleCalendars = async (req, res) => {
    {
      const state = fixtureMailboxState(req, res)
      if (!state.calendars) {
        const { fixtureCalendars } = await import('./fixtures/calendars.js')
        state.calendars = fixtureCalendars()
      }
      res.setHeader('Content-Type', 'application/json')
      // Like the Worker, the saved default is only reported while it still
      // names a calendar an event can be filed in.
      const writableCalendarIds = async () => {
        const google = await ensureGoogleCalendar(state)
        return [...state.calendars, ...googleCalendarEntries(google)]
          .filter((calendar) => !calendar.subscriptionUrl && !calendar.readOnly)
          .map((calendar) => calendar.id)
      }
      if (req.method === 'GET') {
        const google = await ensureGoogleCalendar(state)
        const writable = await writableCalendarIds()
        res.end(
          JSON.stringify({
            calendars: [...state.calendars, ...googleCalendarEntries(google)],
            defaultCalendarId: writable.includes(state.defaultCalendarId)
              ? state.defaultCalendarId
              : null,
            workingHours: state.workingHours ?? {
              days: [1, 2, 3, 4, 5],
              start: '09:00',
              end: '17:00',
            },
          }),
        )
        return
      }
      let raw = ''
      for await (const chunk of req) raw += chunk
      const body = JSON.parse(raw || '{}')
      if (req.method === 'PATCH' && 'workingHours' in body) {
        const defaultHours = { days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00' }
        if (body.workingHours === null) {
          state.workingHours = { ...defaultHours, days: [...defaultHours.days] }
          res.end(JSON.stringify({ workingHours: state.workingHours }))
          return
        }
        const candidate = body.workingHours
        const validTime = /^([01]\d|2[0-3]):[0-5]\d$/
        const days = Array.isArray(candidate?.days)
          ? [...new Set(candidate.days)].sort((a, b) => a - b)
          : []
        if (
          !days.length ||
          days.some((d) => !Number.isInteger(d) || d < 1 || d > 7) ||
          !validTime.test(String(candidate?.start ?? '')) ||
          !validTime.test(String(candidate?.end ?? '')) ||
          candidate.start >= candidate.end
        ) {
          res.statusCode = 400
          res.end(
            JSON.stringify({
              error: 'workingHours must include non-empty days (1–7) and start < end (HH:MM)',
            }),
          )
          return
        }
        state.workingHours = { days, start: candidate.start, end: candidate.end }
        res.end(JSON.stringify({ workingHours: state.workingHours }))
        return
      }
      if (req.method === 'PATCH' && 'defaultCalendarId' in body) {
        if (body.defaultCalendarId === null) {
          state.defaultCalendarId = null
          res.end(JSON.stringify({ defaultCalendarId: null }))
          return
        }
        const id = String(body.defaultCalendarId ?? '')
        if (!(await writableCalendarIds()).includes(id)) {
          res.statusCode = 404
          res.end(JSON.stringify({ error: 'Calendar not found or not writable' }))
          return
        }
        state.defaultCalendarId = id
        res.end(JSON.stringify({ defaultCalendarId: id }))
        return
      }
      if (req.method === 'POST' && body.action === 'sync') {
        const calendar = state.calendars.find((item) => item.id === body.id)
        if (!calendar?.subscriptionUrl) {
          res.statusCode = 404
          res.end(JSON.stringify({ error: 'Subscribed calendar not found' }))
          return
        }
        await stubSubscriptionSync(state, calendar)
        res.end(
          JSON.stringify({
            ok: true,
            subscriptionSyncedAt: calendar.subscriptionSyncedAt,
            subscriptionError: null,
          }),
        )
        return
      }
      if (req.method === 'POST') {
        const subscriptionUrl = body.subscriptionUrl
          ? fixtureSubscriptionUrl(body.subscriptionUrl)
          : null
        if (body.subscriptionUrl && !subscriptionUrl) {
          res.statusCode = 400
          res.end(
            JSON.stringify({ error: 'A valid https:// or webcal:// calendar URL is required' }),
          )
          return
        }
        if (state.calendars.some((calendar) => calendar.name === body.name)) {
          res.statusCode = 409
          res.end(JSON.stringify({ error: 'A calendar with that name already exists' }))
          return
        }
        const calendar = { id: `stub-calendar-${randomUUID()}`, name: body.name, color: body.color }
        if (body.subscriptionUrl) {
          calendar.subscriptionUrl = subscriptionUrl
          await stubSubscriptionSync(state, calendar)
        }
        state.calendars.push(calendar)
        res.statusCode = 201
        res.end(JSON.stringify({ calendar }))
        return
      }
      if (req.method === 'PATCH') {
        const index = state.calendars.findIndex((calendar) => calendar.id === body.id)
        if (index === -1) {
          res.statusCode = 404
          res.end(JSON.stringify({ error: 'Calendar not found' }))
          return
        }
        if (
          state.calendars.some((calendar) => calendar.id !== body.id && calendar.name === body.name)
        ) {
          res.statusCode = 409
          res.end(JSON.stringify({ error: 'A calendar with that name already exists' }))
          return
        }
        state.calendars[index] = {
          ...state.calendars[index],
          name: body.name ?? state.calendars[index].name,
          color: body.color ?? state.calendars[index].color,
        }
        res.end(JSON.stringify({ calendar: state.calendars[index] }))
        return
      }
      if (req.method === 'DELETE') {
        const target = state.calendars.find((calendar) => calendar.id === body.id)
        if (!target) {
          res.statusCode = 404
          res.end(JSON.stringify({ error: 'Calendar not found' }))
          return
        }
        await ensureCalendarEvents(state)
        const eventCount = state.calendarEvents.filter((event) => event.calendar === body.id).length
        if (eventCount > 0 && !target.subscriptionUrl) {
          res.statusCode = 409
          res.end(
            JSON.stringify({
              error: `This calendar has ${eventCount} event${eventCount === 1 ? '' : 's'}. Delete or move them first.`,
            }),
          )
          return
        }
        state.calendarEvents = state.calendarEvents.filter((event) => event.calendar !== body.id)
        state.calendars = state.calendars.filter((calendar) => calendar.id !== body.id)
        res.end(JSON.stringify({ ok: true }))
        return
      }
      res.statusCode = 405
      res.end(JSON.stringify({ error: 'Method not allowed' }))
    }
  }
  // --- Google Calendar fixtures ---------------------------------------------
  //
  // Stands in for cookie-web-calendar's /google-calendar routes and its live
  // Google reads. Google is never contacted: "Connect Google Calendar" is sent
  // to this server's own callback, which stages a fresh handle. The SPA must
  // complete the transaction with the verifier it saved before navigation.
  const ensureGoogleCalendar = async (state) => {
    if (!state.googleCalendar) {
      const { FIXTURE_GOOGLE_EMAIL, fixtureGoogleCalendars, fixtureGoogleEvents } =
        await import('./fixtures/googleCalendar.js')
      state.googleCalendar = {
        connected: false,
        email: null,
        fixtureEmail: FIXTURE_GOOGLE_EMAIL,
        returnTo: null,
        selected: [],
        calendars: fixtureGoogleCalendars(),
        events: fixtureGoogleEvents(),
      }
    }
    return state.googleCalendar
  }
  const googleCalendarEntries = (google) =>
    google.connected
      ? google.calendars
          .filter((calendar) => google.selected.includes(calendar.id))
          .map((calendar) => ({
            id: `google:${calendar.id}`,
            name: calendar.name,
            color: calendar.customColor ?? calendar.color,
            source: 'google',
            googleCalendarId: calendar.id,
            readOnly: calendar.readOnly,
          }))
      : []
  const googleStatus = (google) => ({
    configured: true,
    connected: google.connected,
    email: google.email,
    needsReauth: false,
    calendars: google.calendars.map(({ customColor, ...calendar }) => ({
      ...calendar,
      color: customColor ?? calendar.color,
      googleColor: calendar.color,
      selected: google.selected.includes(calendar.id),
    })),
  })
  const handleGoogleEventWrite = async (req, res, google, body) => {
    const { googleEventRow } = await import('./fixtures/googleCalendar.js')
    const writable = (calendarKey) => {
      const calendar = google.calendars.find((item) => `google:${item.id}` === calendarKey)
      if (!google.connected || !calendar || !google.selected.includes(calendar.id)) {
        res.statusCode = 404
        res.end(JSON.stringify({ error: 'Calendar not found' }))
        return null
      }
      if (calendar.readOnly) {
        res.statusCode = 403
        res.end(JSON.stringify({ error: 'This Google calendar is read-only.' }))
        return null
      }
      return calendar
    }
    const {
      repeat,
      repeatUntil: _repeatUntil,
      repeatDays: _repeatDays,
      timeZone: _timeZone,
      tone: _tone,
      ...fields
    } = body
    if (repeat && repeat !== 'none') {
      res.statusCode = 400
      res.end(
        JSON.stringify({
          error: 'Repeating Google Calendar events can only be created in Google Calendar.',
        }),
      )
      return
    }
    if (req.method === 'POST') {
      const calendar = writable(body.calendar)
      if (!calendar) return
      const event = googleEventRow(calendar.id, `stub-${randomUUID()}`, fields)
      google.events.push(event)
      res.statusCode = 201
      res.end(JSON.stringify({ event }))
      return
    }
    const index = google.events.findIndex((event) => event.id === body.id)
    if (index === -1) {
      res.statusCode = 404
      res.end(JSON.stringify({ error: 'Google Calendar event not found' }))
      return
    }
    if (!writable(google.events[index].calendar)) return
    if (req.method === 'PATCH') {
      const calendar = writable(body.calendar)
      if (!calendar) return
      google.events[index] = {
        ...google.events[index],
        ...fields,
        googleCalendarId: calendar.id,
      }
      res.end(JSON.stringify({ event: google.events[index] }))
      return
    }
    if (req.method === 'DELETE') {
      google.events.splice(index, 1)
      res.end(JSON.stringify({ ok: true }))
      return
    }
    res.statusCode = 405
    res.end(JSON.stringify({ error: 'Method not allowed' }))
  }
  const handleGoogleCalendar = async (req, res) => {
    const state = fixtureMailboxState(req, res)
    const google = await ensureGoogleCalendar(state)
    const url = new URL(req.url, 'http://localhost')
    if (url.pathname === '/google-calendar/callback') {
      if (!google.pending || google.pending.state !== url.searchParams.get('state')) {
        res.statusCode = 400
        res.end('Google sign-in expired')
        return
      }
      google.pending.completion = randomBytes(32).toString('base64url')
      const back = new URL(google.returnTo || '/settings/calendar', `http://${req.headers.host}`)
      back.hash = `google_completion=${google.pending.completion}`
      res.statusCode = 302
      res.setHeader('Location', back.toString())
      res.end()
      return
    }
    res.setHeader('Content-Type', 'application/json')
    if (req.method === 'GET') {
      res.end(
        JSON.stringify(
          google.connected ? googleStatus(google) : { configured: true, connected: false },
        ),
      )
      return
    }
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw || '{}')
    if (req.method === 'POST' && body.action === 'authorize') {
      google.returnTo = body.returnTo
      google.pending = {
        state: randomBytes(32).toString('base64url'),
        verifier: randomBytes(32).toString('base64url'),
      }
      res.end(
        JSON.stringify({
          url: `http://${req.headers.host}/__e2e__/calendar-api/google-calendar/callback?state=${google.pending.state}`,
          verifier: google.pending.verifier,
        }),
      )
      return
    }
    if (req.method === 'POST' && body.action === 'complete') {
      if (
        !google.pending?.completion ||
        body.completion !== google.pending.completion ||
        body.verifier !== google.pending.verifier
      ) {
        res.statusCode = 400
        res.end(JSON.stringify({ error: 'Google sign-in could not be verified' }))
        return
      }
      google.pending = null
      google.connected = true
      google.email = google.fixtureEmail
      // Mirrors finishGoogleAuthorization: a connection with nothing chosen
      // starts with every calendar on the account showing.
      const selectedAll = google.selected.length === 0
      if (selectedAll) google.selected = google.calendars.map((calendar) => calendar.id)
      res.end(JSON.stringify({ connected: true, selectedAll }))
      return
    }
    if (req.method === 'PATCH' && 'calendarId' in body) {
      // Mirrors updateGoogleCalendarColor: a colour of Cookie's own for a
      // shown calendar, or null for the one it has in Google.
      const calendar = google.calendars.find(
        (item) => item.id === body.calendarId && google.selected.includes(item.id),
      )
      const valid = body.color === null || /^#[0-9a-f]{6}$/i.test(String(body.color))
      if (!calendar || !valid) {
        res.statusCode = calendar ? 400 : 404
        res.end(JSON.stringify({ error: 'Calendar colour could not be saved' }))
        return
      }
      const color = body.color === null ? null : String(body.color).toLowerCase()
      if (color && color !== calendar.color) calendar.customColor = color
      else delete calendar.customColor
      res.end(
        JSON.stringify({
          calendar: {
            id: calendar.id,
            color: calendar.customColor ?? calendar.color,
            googleColor: calendar.color,
          },
        }),
      )
      return
    }
    if (req.method === 'PATCH') {
      const ids = Array.isArray(body.calendarIds) ? body.calendarIds : []
      google.selected = google.calendars
        .map((calendar) => calendar.id)
        .filter((id) => ids.includes(id))
      // Like the Worker, a colour only lasts while its calendar is shown.
      for (const calendar of google.calendars) {
        if (!google.selected.includes(calendar.id)) delete calendar.customColor
      }
      res.end(JSON.stringify({ calendars: googleStatus(google).calendars }))
      return
    }
    if (req.method === 'DELETE') {
      google.connected = false
      google.email = null
      google.selected = []
      for (const calendar of google.calendars) delete calendar.customColor
      res.end(JSON.stringify({ ok: true }))
      return
    }
    res.statusCode = 405
    res.end(JSON.stringify({ error: 'Method not allowed' }))
  }
  const handleCalendarFeeds = async (req, res) => {
    const state = fixtureMailboxState(req, res)
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Cache-Control', 'no-store')
    if (req.method === 'GET') {
      res.end(
        JSON.stringify({ feeds: [...state.calendarFeeds].map((calendarId) => ({ calendarId })) }),
      )
      return
    }
    let raw = ''
    for await (const chunk of req) raw += chunk
    const { calendarId } = JSON.parse(raw || '{}')
    if (req.method === 'DELETE') {
      state.calendarFeeds.delete(calendarId)
      res.end(JSON.stringify({ ok: true }))
      return
    }
    const calendar = state.calendars?.find(
      (item) => item.id === calendarId && !item.subscriptionUrl,
    )
    if (req.method !== 'POST' || !calendar) {
      res.statusCode = 404
      res.end(JSON.stringify({ error: 'Calendar not found' }))
      return
    }
    state.calendarFeeds.add(calendarId)
    res.statusCode = 201
    res.end(
      JSON.stringify({ calendarId, token: `${randomUUID()}${randomUUID()}`.replaceAll('-', '') }),
    )
  }
  // Worker-origin dispatcher for cookie-web-calendar (e2e/workerFixtures.js
  // routes calendar-api.infinitywave.online back here).
  const handleWorkerCalendarApi = (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    if (url.pathname === '/calendar-events') return handleCalendarEvents(req, res)
    if (url.pathname === '/calendars') return handleCalendars(req, res)
    if (url.pathname === '/calendar-feeds') return handleCalendarFeeds(req, res)
    if (url.pathname.startsWith('/google-calendar')) return handleGoogleCalendar(req, res)
    res.statusCode = 404
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error: 'Not Found' }))
  }
  // --- Cloudflare Worker fixtures (e2e only) -------------------------------
  //
  // The frontend calls cookie-web-tasks/labels/messages/receipts at absolute
  // cross-origin URLs (src/lib/apiWorkers.js), so no same-origin middleware can
  // intercept them and e2e mode has no bearer token to offer — every such
  // request used to reach the real Worker and 401. e2e/workerFixtures.js routes
  // those three origins back here instead, preserving method, path, query and
  // body, so the handlers below can answer from the same per-session
  // fixture state /api/emails and /api/search already share (schedules,
  // archived, summaries, messageLabels). Keeping one state bucket is the point:
  // a label added through the messages Worker has to show up in the next
  // /api/emails list, and a schedule set here has to hide the mail there.
  //
  // Paths mirror each Worker's own router (Cookie-Worker/workers/*/src/worker.js)
  // rather than the old `?resource=` shapes those routers replaced.
  const readBody = async (req) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    return JSON.parse(raw || '{}')
  }
  const json = (res, payload, status = 200) => {
    res.statusCode = status
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(payload))
  }

  const ensureStubLabels = async (state) => {
    if (!state.labels) {
      const { fixtureEmails } = await import('./fixtures/emails.js')
      const byName = new Map()
      for (const email of fixtureEmails()) {
        for (const label of email.labels || []) byName.set(label.name, label)
      }
      state.labels = [...byName.values()]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((label, i) => ({
          id: `stub-label-${i + 1}`,
          name: label.name,
          color: label.color,
          kind: 'user',
          description: null,
          auto_apply: true,
          message_count: 0,
        }))
    }
    return state.labels
  }

  const ensureStubCategories = (state) => {
    if (!state.categories) {
      state.categories = [
        {
          id: fixtureCategoryId(1),
          name: 'Projects',
          color: '#1a73e8',
          description: 'Active project mail',
          notifications_enabled: true,
          message_count: 1,
        },
        {
          id: fixtureCategoryId(2),
          name: 'Personal',
          color: '#7048e8',
          description: null,
          notifications_enabled: true,
          message_count: 0,
        },
      ]
    }
    return state.categories
  }

  // GET/POST/PATCH/DELETE /documents — mirrors the wire shape of
  // cookie-web-tasks's documents.js (folders + documents lists without blocks;
  // a single fetch by id carries blocks).
  const ensureStubDocuments = async (state) => {
    if (!state.documents) {
      const { fixtureDocumentFolders, fixtureDocuments, fixtureDocumentTemplates } =
        await import('./fixtures/documents.js')
      state.docFolders = fixtureDocumentFolders()
      state.documents = fixtureDocuments()
      state.docTemplates = fixtureDocumentTemplates()
    }
  }

  // The workspace revision GET /documents?view=meta reports. The Worker bumps
  // it on every change to documents, folders or tag styles; so does this.
  const bumpWorkspace = (state) => {
    state.docRevision = (state.docRevision ?? 0) + 1
  }
  const byUpdatedDesc = (a, b) =>
    b.updated_at.localeCompare(a.updated_at) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)

  const handleWorkerDocuments = async (req, res, state, url) => {
    await ensureStubDocuments(state)
    const stripBlocks = ({ blocks: _blocks, tabs: _tabs, ...doc }) => doc
    // As in the Worker: every row carries its colour, but the properties
    // only come with the document itself and with what a save returns.
    const listRow = ({ blocks: _blocks, tabs: _tabs, properties: _properties, ...doc }) => ({
      ...doc,
      color: doc.color ?? null,
    })
    // content_source decides version snapshots on the Worker; it is not sent.
    const withProperties = ({ content_source: _source, ...doc }) => ({
      ...doc,
      color: doc.color ?? null,
      properties: doc.properties ?? [],
    })
    state.docTagStyles ??= new Map()
    if (req.method === 'GET') {
      const rawQuery = url.searchParams.get('q')
      if (rawQuery && rawQuery.trim()) {
        // A simplified stand-in for the Worker's hybrid (keyword+semantic)
        // search — full-text substring matching over title+blocks rather than
        // tsvector/pgvector, the same fidelity level as handleSearch's email
        // fixture. Good enough for e2e, not a ranking model.
        const { parseDocumentSearchQuery } = await import('./query-parse.js')
        const { text, filters } = parseDocumentSearchQuery(rawQuery.trim())
        const terms = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []
        const documents = state.documents
          .filter((doc) => {
            if (filters.starred && !doc.starred) return false
            const haystack = `${doc.title} ${JSON.stringify(doc.blocks)}`.toLowerCase()
            if (!terms.every((term) => haystack.includes(term))) return false
            if (
              filters.tag &&
              !doc.tags?.some((tag) => tag.toLowerCase() === filters.tag.toLowerCase())
            ) {
              return false
            }
            if (filters.starred && !doc.starred) return false
            return true
          })
          .map(listRow)
        json(res, { documents })
        return
      }
      const templateId = url.searchParams.get('templateId')
      if (templateId) {
        const template = state.docTemplates.find((item) => item.id === templateId)
        if (!template) return json(res, { error: 'Template not found' }, 404)
        return json(res, { template })
      }
      if (url.searchParams.has('templates')) {
        return json(res, { templates: state.docTemplates.map(stripBlocks) })
      }
      const view = url.searchParams.get('view')
      // Mirrors getDocumentMetadata: navigation metadata and the revision it
      // belongs to, or `unchanged` when the client already holds that one.
      if (view === 'meta') {
        const version = String(state.docRevision ?? 0)
        if (url.searchParams.get('version') === version) {
          return json(res, { unchanged: true, version })
        }
        const counts = new Map()
        for (const doc of state.documents) {
          for (const tag of doc.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1)
        }
        const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
        return json(res, {
          folders: [...state.docFolders].sort(
            (a, b) =>
              byText(a.title, b.title) || byText(a.created_at, b.created_at) || byText(a.id, b.id),
          ),
          tags: [...counts]
            .sort(([a], [b]) => byText(a, b))
            .map(([name, count]) => ({ name, count })),
          tagStyles: [...state.docTagStyles]
            .sort(([a], [b]) => byText(a, b))
            .map(([name, style]) => ({ name, icon: null, color: null, ...style })),
          counts: {
            total: state.documents.length,
            starred: state.documents.filter((doc) => doc.starred).length,
          },
          version,
        })
      }
      // Mirrors getDocumentPage: one folder's (or the starred, or one tag's)
      // documents, most recently updated first, 100 a page.
      if (view === 'page') {
        const folder = url.searchParams.get('folder')
        const starred = url.searchParams.get('starred') === '1'
        const tag = url.searchParams.get('tag')
        if ((folder && folder !== 'root' && !isTaskUuid(folder)) || (tag && tag.length > 100)) {
          return json(res, { error: 'Invalid document filter' }, 400)
        }
        let before = null
        try {
          const raw = url.searchParams.get('before')
          before = raw ? JSON.parse(Buffer.from(raw, 'base64url').toString()) : null
        } catch {
          return json(res, { error: 'Invalid document cursor' }, 400)
        }
        const rows = state.documents
          .filter(
            (doc) =>
              (folder === 'root' ? doc.folder_id === null : !folder || doc.folder_id === folder) &&
              (!starred || doc.starred) &&
              (!tag || (doc.tags ?? []).includes(tag)) &&
              (!before || byUpdatedDesc(doc, { updated_at: before[0], id: before[1] }) > 0),
          )
          .sort(byUpdatedDesc)
        const documents = rows.slice(0, 100).map(listRow)
        const last = documents.at(-1)
        return json(res, {
          documents,
          nextCursor:
            rows.length > 100
              ? Buffer.from(JSON.stringify([last.updated_at, last.id])).toString('base64url')
              : null,
        })
      }
      const id = url.searchParams.get('id')
      if (id) {
        const document = state.documents.find((doc) => doc.id === id)
        if (!document) return json(res, { error: 'Document not found' }, 404)
        return json(res, { document: withProperties(document) })
      }
      return json(res, {
        folders: state.docFolders,
        documents: state.documents.map(listRow),
        tagStyles: [...state.docTagStyles].map(([name, style]) => ({ name, ...style })),
      })
    }
    const body = await readBody(req)
    const now = () => new Date().toISOString()
    if (['POST', 'PATCH', 'DELETE'].includes(req.method)) bumpWorkspace(state)
    if (req.method === 'POST') {
      if (body.kind === 'folder') {
        const folder = {
          id: randomUUID(),
          parent_id: body.parentId ?? null,
          title: body.title,
          emoji: body.emoji || '📁',
          created_at: now(),
        }
        state.docFolders.push(folder)
        return json(res, { folder }, 201)
      }
      if (body.kind === 'template') {
        const template = {
          id: randomUUID(),
          title: body.title,
          emoji: body.emoji || '📄',
          blocks: jsonbOrder(body.blocks || []),
          created_at: now(),
          updated_at: now(),
        }
        state.docTemplates.unshift(template)
        return json(res, { template }, 201)
      }
      const template = body.templateId
        ? state.docTemplates.find((item) => item.id === body.templateId)
        : null
      if (body.templateId && !template) return json(res, { error: 'Template not found' }, 400)
      const document = {
        id: randomUUID(),
        folder_id: body.folderId ?? null,
        title: Object.hasOwn(body, 'title') ? body.title : (template?.title ?? ''),
        emoji: template?.emoji ?? '🔹',
        starred: false,
        tags: [],
        color: null,
        properties: [],
        blocks: structuredClone(template?.blocks ?? []),
        tabs: resolveDocumentTabs({ blocks: structuredClone(template?.blocks ?? []) }),
        created_at: now(),
        updated_at: now(),
      }
      state.documents.unshift(document)
      return json(res, { document }, 201)
    }
    if (req.method === 'PATCH') {
      if (body.kind === 'folder') {
        const folder = state.docFolders.find((item) => item.id === body.id)
        if (!folder) return json(res, { error: 'Folder not found' }, 404)
        folder.title = body.title
        return json(res, { folder })
      }
      if (body.kind === 'template') {
        const template = state.docTemplates.find((item) => item.id === body.id)
        if (!template) return json(res, { error: 'Template not found' }, 404)
        template.title = body.title
        template.blocks = jsonbOrder(body.blocks)
        template.updated_at = now()
        return json(res, { template })
      }
      if (body.kind === 'tag') {
        // A tag's icon and colour: a key left out is kept, null clears it,
        // and a style holding neither is removed.
        const style = { icon: null, color: null, ...state.docTagStyles.get(body.name) }
        if (Object.hasOwn(body, 'icon')) style.icon = body.icon
        if (Object.hasOwn(body, 'color')) style.color = body.color
        if (style.icon || style.color) state.docTagStyles.set(body.name, style)
        else state.docTagStyles.delete(body.name)
        return json(res, { tag: { name: body.name, ...style } })
      }
      const document = state.documents.find((item) => item.id === body.id)
      if (!document) return json(res, { error: 'Document not found' }, 404)
      // The Worker's optimistic-concurrency check: a save carrying the
      // updatedAt it last saw is refused once the row has moved on (compared
      // at millisecond precision, as there), so e2e can reach the 409 path.
      if (body.updatedAt && Date.parse(body.updatedAt) !== Date.parse(document.updated_at)) {
        return json(res, { error: 'Document was updated elsewhere — reload and retry' }, 409)
      }
      const previousUpdatedAt = document.updated_at
      if (Object.hasOwn(body, 'title')) document.title = body.title
      if (Object.hasOwn(body, 'emoji')) document.emoji = body.emoji
      if (Object.hasOwn(body, 'starred')) document.starred = body.starred
      if (Object.hasOwn(body, 'folderId')) document.folder_id = body.folderId
      // blocks, tabs and properties are jsonb columns: they come back in its key order.
      if (Object.hasOwn(body, 'blocks')) document.blocks = jsonbOrder(body.blocks)
      if (Object.hasOwn(body, 'tabs')) document.tabs = jsonbOrder(body.tabs)
      // As in the Worker: `blocks` is the first root tab's, whatever was sent
      // beside the tabs, and blocks sent alone replace that tab's.
      // Without any tabs, the blocks go in one.
      if (!document.tabs?.length) document.tabs = resolveDocumentTabs({ blocks: document.blocks })
      else {
        if (Object.hasOwn(body, 'tabs')) document.blocks = primaryTabBlocks(document.tabs)
        else if (Object.hasOwn(body, 'blocks')) {
          const main = document.tabs.find((tab) => tab.parentId === null) ?? document.tabs[0]
          main.blocks = document.blocks
        }
      }
      if (Object.hasOwn(body, 'tags')) document.tags = [...new Set(body.tags)]
      if (Object.hasOwn(body, 'properties')) document.properties = jsonbOrder(body.properties)
      if (Object.hasOwn(body, 'color')) document.color = body.color
      // Version history labels a version by who wrote it. Unlike the Worker,
      // a save here never snapshots: e2e seeds versions through
      // POST /documents/versions.
      if (['title', 'blocks', 'tabs', 'emoji', 'color'].some((key) => Object.hasOwn(body, key)))
        document.content_source = body.source ?? 'you'
      document.updated_at = now()
      return json(res, { document: withProperties(stripBlocks(document)), previousUpdatedAt })
    }
    if (req.method === 'DELETE') {
      if (body.kind === 'folder') {
        // Mirrors the schema: sub-folders cascade, their documents fall back
        // to the root.
        const doomed = new Set([body.id])
        let grew = true
        while (grew) {
          grew = false
          for (const folder of state.docFolders) {
            if (folder.parent_id && doomed.has(folder.parent_id) && !doomed.has(folder.id)) {
              doomed.add(folder.id)
              grew = true
            }
          }
        }
        if (!state.docFolders.some((folder) => folder.id === body.id)) {
          return json(res, { error: 'Folder not found' }, 404)
        }
        state.docFolders = state.docFolders.filter((folder) => !doomed.has(folder.id))
        for (const doc of state.documents) {
          if (doomed.has(doc.folder_id)) doc.folder_id = null
        }
        return json(res, { ok: true })
      }
      if (body.kind === 'template') {
        const before = state.docTemplates.length
        state.docTemplates = state.docTemplates.filter((template) => template.id !== body.id)
        if (state.docTemplates.length === before) {
          return json(res, { error: 'Template not found' }, 404)
        }
        return json(res, { ok: true })
      }
      const before = state.documents.length
      state.documents = state.documents.filter((doc) => doc.id !== body.id)
      if (state.documents.length === before) return json(res, { error: 'Document not found' }, 404)
      return json(res, { ok: true })
    }
    return json(res, { error: 'Method not allowed' }, 405)
  }

  // /documents/versions and /documents/versions/restore — Version history,
  // in cookie-web-tasks's wire shapes. Versions live in state.docVersions with
  // their blocks; lists leave the blocks out.
  const handleWorkerDocumentVersions = async (req, res, state, url, segments) => {
    await ensureStubDocuments(state)
    state.docVersions ??= []
    const versionRow = ({ blocks: _blocks, tabs: _tabs, ...version }) => version
    const snapshot = (document, name = null) => {
      const version = {
        id: randomUUID(),
        document_id: document.id,
        title: document.title,
        emoji: document.emoji,
        color: document.color ?? null,
        source: document.content_source ?? 'you',
        name,
        edited_at: document.updated_at,
        blocks: jsonbOrder(document.blocks ?? []),
        tabs: jsonbOrder(document.tabs ?? []),
      }
      state.docVersions.unshift(version)
      return version
    }
    if (segments[2] === 'restore') {
      if (segments.length !== 3) return json(res, { error: 'Not Found' }, 404)
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST')
        return json(res, { error: 'Method not allowed' }, 405)
      }
      const { id } = await readBody(req)
      const version = state.docVersions.find((item) => item.id === id)
      const document = version && state.documents.find((item) => item.id === version.document_id)
      if (!document) return json(res, { error: 'Version not found' }, 404)
      // The current state is kept first, so a restore can be undone.
      snapshot(document)
      document.title = version.title
      document.emoji = version.emoji
      document.color = version.color
      document.blocks = jsonbOrder(version.blocks)
      document.tabs = jsonbOrder(version.tabs)
      document.content_source = 'restore'
      document.updated_at = new Date().toISOString()
      bumpWorkspace(state)
      const { content_source: _source, ...restored } = document
      return json(res, {
        document: {
          ...restored,
          color: document.color ?? null,
          properties: document.properties ?? [],
        },
      })
    }
    if (segments.length !== 2) return json(res, { error: 'Not Found' }, 404)
    if (req.method === 'GET') {
      const documentId = url.searchParams.get('document')
      const id = url.searchParams.get('id')
      if (Boolean(documentId) === Boolean(id))
        return json(res, { error: 'Pass document or id' }, 400)
      if (id) {
        const version = state.docVersions.find((item) => item.id === id)
        if (!version) return json(res, { error: 'Version not found' }, 404)
        return json(res, { version })
      }
      if (!state.documents.some((item) => item.id === documentId))
        return json(res, { error: 'Document not found' }, 404)
      const versions = state.docVersions
        .filter((item) => item.document_id === documentId)
        .sort((a, b) => b.edited_at.localeCompare(a.edited_at))
        .map(versionRow)
      return json(res, { versions })
    }
    const cleanName = (value) => String(value ?? '').trim()
    if (req.method === 'POST') {
      const body = await readBody(req)
      const name = cleanName(body.name)
      if (!name || name.length > 100)
        return json(res, { error: 'A name of 1 to 100 characters is required' }, 400)
      const document = state.documents.find((item) => item.id === body.document)
      if (!document) return json(res, { error: 'Document not found' }, 404)
      return json(res, { version: versionRow(snapshot(document, name)) }, 201)
    }
    if (req.method === 'PATCH') {
      const body = await readBody(req)
      const version = state.docVersions.find((item) => item.id === body.id)
      if (!version) return json(res, { error: 'Version not found' }, 404)
      const name = cleanName(body.name)
      if (name.length > 100)
        return json(res, { error: 'A name of 1 to 100 characters is required' }, 400)
      version.name = name || null
      return json(res, { version: versionRow(version) })
    }
    res.setHeader('Allow', 'GET, POST, PATCH')
    return json(res, { error: 'Method not allowed' }, 405)
  }

  // GET /documents/links — mirrors documentLinksApi.js. The Worker keeps an
  // index of the Cookie links in each document's tabs; this reads them from
  // every tab on every request, which gives the same answer. `blocks` is only
  // the first tab.
  const LINK_TYPES = ['document', 'email', 'task', 'event']
  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
  const documentLinks = (document) => {
    const links = new Map()
    const add = (text) => {
      if (String(text) !== text) return
      for (const [, raw] of text.matchAll(/<a\b[^>]*?\shref="([^"]*)"/gi)) {
        const href = raw.replace(/&(amp|lt|gt|quot|apos);/g, (_, name) => ENTITIES[name])
        const link = parseCookieLink(href)
        // File previews open directly and are outside the backlinks index.
        if (
          !link ||
          !LINK_TYPES.includes(link.type) ||
          (link.type === 'document' && link.id === document.id)
        )
          continue
        links.set(`${link.type}\u0000${link.id}`, links.get(`${link.type}\u0000${link.id}`) ?? link)
      }
    }
    const blocks = resolveDocumentTabs(document).flatMap((tab) => tab.blocks ?? [])
    for (const block of blocks) {
      const data = block?.data
      if (Object(data) !== data) continue
      if (block.type === 'paragraph' || block.type === 'header') add(data.text)
      else if (block.type === 'list' && Array.isArray(data.items)) {
        const stack = [...data.items].reverse()
        while (stack.length) {
          const item = stack.pop()
          if (String(item) === item) add(item)
          else if (Object(item) === item) {
            add(item.content)
            add(item.text)
            if (Array.isArray(item.items)) stack.push(...[...item.items].reverse())
          }
        }
      }
    }
    return [...links.values()]
  }
  const handleWorkerDocumentLinks = async (req, res, state, url) => {
    await ensureStubDocuments(state)
    if (req.method !== 'GET') return json(res, { error: 'Method not allowed' }, 405)
    if (url.searchParams.has('document')) {
      const documentId = (url.searchParams.get('document') ?? '').toLowerCase()
      if (!isTaskUuid(documentId))
        return json(res, { error: 'A valid document id is required' }, 400)
      const document = state.documents.find((doc) => doc.id === documentId)
      if (!document) return json(res, { error: 'Document not found' }, 404)
      const { fixtureEmails, fixtureSentEmails } = await import('./fixtures/emails.js')
      const emails = new Set([...fixtureEmails(), ...fixtureSentEmails()].map((row) => row.id))
      const { calendarEvents: events } = await ensureCalendarEvents(state)
      const links = documentLinks(document).map(({ type, id, date }) => {
        const task = type === 'task' ? state.taskItems.find((row) => row.id === id) : null
        const exists =
          type === 'document'
            ? state.documents.some((doc) => doc.id === id)
            : type === 'email'
              ? emails.has(id)
              : type === 'task'
                ? Boolean(task)
                : id.startsWith('google:') ||
                  events.some((event) => event.id.toLowerCase() === id.split(':')[0].toLowerCase())
        return { type, id, date: date ?? null, exists, projectId: task?.projectId ?? null }
      })
      return json(res, { links })
    }
    const type = url.searchParams.get('type') ?? ''
    let id = url.searchParams.get('id') ?? ''
    if (!LINK_TYPES.includes(type)) {
      return json(res, { error: 'type must be document, email, task or event' }, 400)
    }
    if (!id || id.length > 512) return json(res, { error: 'id is required' }, 400)
    if (type === 'document' || type === 'email') {
      if (!isTaskUuid(id)) return json(res, { error: 'A valid id is required' }, 400)
      id = id.toLowerCase()
    }
    const mentions = state.documents
      .filter((doc) => documentLinks(doc).some((link) => link.type === type && link.id === id))
      .sort(byUpdatedDesc)
      .slice(0, 50)
      .map((doc) => ({
        documentId: doc.id,
        title: doc.title,
        emoji: doc.emoji,
        updatedAt: doc.updated_at,
      }))
    return json(res, { mentions })
  }

  // Held three hours back so AI Today's staleness line is deterministic. Built-in
  // task rows carry no gathered_at (the Worker sends null for them), so the
  // staleness comes from the email task, digest and news.
  const fixtureTasksPayload = () => {
    const gatheredAt = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString()
    return {
      tasks: [
        {
          id: 'stub-task-1',
          source: 'task',
          content: 'Renew car insurance',
          description: 'Policy lapses on Friday — compare two quotes first.',
          due_date: null,
          due_time: null,
          duration_minutes: 30,
          time_zone: null,
          priority: null,
          url: null,
          message_id: null,
          gathered_at: null,
        },
        {
          id: 'stub-task-2',
          source: 'task',
          content: 'Book dentist appointment',
          description: 'Six-month check-up for the whole family.',
          due_date: null,
          due_time: null,
          duration_minutes: 30,
          time_zone: null,
          priority: null,
          url: null,
          message_id: null,
          gathered_at: null,
        },
        {
          id: 'stub-email-task-1',
          source: 'email',
          content: 'Confirm the revised floor plan',
          description: 'Follow up with City Construction before the framing crew is booked.',
          due_date: null,
          priority: 3,
          url: null,
          message_id: fixtureMessageId(1),
          reply_to: 'updates@cityconstruction.com',
          message_subject: 'Revised Floor Plan - Natural Light adjustments',
          gathered_at: gatheredAt,
        },
      ],
      digest: {
        overview: 'Two messages need action and one is worth reviewing.',
        created_at: gatheredAt,
        topics: [
          {
            emoji: '↩️',
            title: 'Reply Needed',
            items: [
              {
                message_id: fixtureMessageId(1),
                headline: 'Contractor needs the floor-plan choice',
                note: 'The bay-window option needs a decision. Suggested: confirm the revised plan.',
                unread: true,
                done: false,
              },
              {
                message_id: fixtureMessageId(3),
                headline: 'Marketplace buyer is waiting',
                note: 'The coat bundle sold. Suggested: contact the buyer within three days.',
                unread: true,
                done: false,
              },
            ],
          },
          {
            emoji: '👀',
            title: 'Review',
            items: [
              {
                message_id: fixtureMessageId(2),
                headline: 'Insurance claim was processed',
                note: 'The carrier expects to send the outcome within a week.',
                unread: false,
                done: false,
              },
              // Marked done within the last 24 hours: the Worker keeps it,
              // flagged, rather than dropping it.
              {
                message_id: fixtureMessageId(4),
                headline: 'Parcel delivered',
                note: 'The courier left it in the porch.',
                unread: false,
                done: true,
              },
            ],
          },
        ],
        noise: {
          count: 4,
          categories: [
            { category: 'marketing', count: 3 },
            { category: 'automated', count: 1 },
          ],
        },
      },
      news: {
        created_at: gatheredAt,
        sections: [
          {
            emoji: '📰',
            title: 'UK headlines',
            items: [
              {
                title: 'Rail strike talks resume',
                url: 'https://www.bbc.co.uk/news/uk-00000001',
                description: 'Unions and operators return to the table.',
                note: '',
                meta: '08:12',
              },
            ],
          },
          {
            emoji: '💻',
            title: 'GitHub',
            items: [
              {
                title: 'acme/rocket',
                url: 'https://github.com/acme/rocket',
                description: 'A tiny edge runtime.',
                note: 'Matches your interest in Cloudflare Workers.',
                meta: 'Rust · ★ 1200',
              },
            ],
          },
          {
            emoji: '🚀',
            title: 'Product Hunt',
            items: [
              {
                title: 'Hearth',
                url: 'https://www.producthunt.com/posts/hearth',
                description: 'Self-hosted dashboards without the yak-shaving.',
                note: 'You follow self-hosting.',
                meta: '▲ 340',
              },
            ],
          },
          {
            emoji: '✨',
            title: 'Picked for you',
            items: [
              {
                title: 'A faster way to build containers',
                url: 'https://news.example/containers',
                description:
                  'The new builder reuses layers between projects, cutting builds by half.',
                note: '',
                meta: 'Hacker News · ▲ 412',
              },
            ],
          },
        ],
      },
      live: { codes: [], mail: [] },
    }
  }

  // cookie-web-tasks: /documents and task resources used by the browser.
  const handleWorkerTasksApi = async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const segments = url.pathname.split('/').filter(Boolean)
    const state = fixtureMailboxState(req, res)
    if (segments[0] === 'recycle-bin') {
      state.recycleBin ??= []
      const nowMs = Date.now()
      const deletedEmails = (state.messages ?? [])
        .filter((msg) => msg.is_deleted)
        .map((msg) => {
          const deletedAt = msg.deleted_at || msg.sent_at || new Date(nowMs).toISOString()
          return {
            id: msg.id,
            type: 'email',
            title: msg.subject || '(No subject)',
            subtitle: `${msg.from_name || msg.from_address || 'Unknown sender'} · Inbox`,
            deletedAt,
            expiresAt: new Date(Date.parse(deletedAt) + 30 * 86_400_000).toISOString(),
          }
        })
      if (segments.length === 1 && req.method === 'GET') {
        const type = url.searchParams.get('type') || 'all'
        const all = [...deletedEmails, ...state.recycleBin].sort(
          (a, b) => Date.parse(b.deletedAt) - Date.parse(a.deletedAt),
        )
        const counts = {
          all: all.length,
          email: 0,
          document: 0,
          file: 0,
          task: 0,
          event: 0,
          project: 0,
        }
        for (const item of all) if (counts[item.type] !== undefined) counts[item.type] += 1
        const items = type === 'all' ? all : all.filter((item) => item.type === type)
        return json(res, { items, counts, retentionDays: 30 })
      }
      if (segments[1] === 'restore' && req.method === 'POST') {
        const body = await readBody(req)
        if (body?.type === 'email') {
          const msg = (state.messages ?? []).find(
            (entry) => entry.id === body.id && entry.is_deleted,
          )
          if (!msg) return json(res, { error: 'Email not found in recycle bin' }, 404)
          msg.is_deleted = false
          return json(res, {
            restored: {
              id: msg.id,
              type: 'email',
              title: msg.subject || '(No subject)',
              destination: `/inbox?open=${encodeURIComponent(msg.id)}`,
              fallback: null,
            },
          })
        }
        const index = state.recycleBin.findIndex(
          (entry) => entry.id === body?.id && entry.type === body?.type,
        )
        if (index === -1) return json(res, { error: 'Item not found in recycle bin' }, 404)
        const [entry] = state.recycleBin.splice(index, 1)
        return json(res, {
          restored: {
            id: entry.originalId || entry.id,
            type: entry.type,
            title: entry.title,
            destination: entry.destination || '/inbox',
            fallback: null,
          },
        })
      }
      if (segments.length === 1 && req.method === 'DELETE') {
        const body = await readBody(req)
        if (body?.empty) {
          const scope = body.type || 'all'
          let deleted = 0
          if (scope === 'all' || scope === 'email') {
            const before = (state.messages ?? []).length
            state.messages = (state.messages ?? []).filter((msg) => !msg.is_deleted)
            deleted += before - state.messages.length
          }
          if (scope === 'all' || scope !== 'email') {
            const before = state.recycleBin.length
            state.recycleBin =
              scope === 'all' ? [] : state.recycleBin.filter((entry) => entry.type !== scope)
            deleted += before - state.recycleBin.length
          }
          return json(res, { deleted })
        }
        if (body?.type === 'email') {
          const before = (state.messages ?? []).length
          state.messages = (state.messages ?? []).filter(
            (msg) => !(msg.id === body.id && msg.is_deleted),
          )
          if (state.messages.length === before) return json(res, { error: 'Email not found' }, 404)
          return json(res, { deleted: 1 })
        }
        const before = state.recycleBin.length
        state.recycleBin = state.recycleBin.filter(
          (entry) => !(entry.id === body?.id && entry.type === body?.type),
        )
        if (state.recycleBin.length === before) return json(res, { error: 'Item not found' }, 404)
        return json(res, { deleted: 1 })
      }
      return json(res, { error: 'Method not allowed' }, 405)
    }
    if (segments[0] === 'documents' && segments[1] === 'related') {
      if (req.method !== 'GET') return json(res, { error: 'Method not allowed' }, 405)
      const id = (url.searchParams.get('document') ?? '').toLowerCase()
      if (!isTaskUuid(id)) return json(res, { error: 'A valid document id is required' }, 400)
      await ensureStubDocuments(state)
      const source = state.documents.find((doc) => doc.id === id)
      if (!source) return json(res, { error: 'Document not found' }, 404)
      return json(res, { suggestions: relatedDocuments(source, state.documents, documentLinks) })
    }
    if (segments[0] === 'documents' && segments[1] === 'links') {
      await handleWorkerDocumentLinks(req, res, state, url)
      return
    }
    if (segments[0] === 'documents' && segments[1] === 'versions') {
      await handleWorkerDocumentVersions(req, res, state, url, segments)
      return
    }
    if (segments[0] === 'documents') {
      await handleWorkerDocuments(req, res, state, url)
      return
    }
    if (segments[0] === 'files') {
      // Uploaded files: metadata rows plus in-memory bytes, mirroring
      // cookie-web-tasks/src/files.js's wire shapes.
      state.docFiles ??= []
      // A file saved from an email attachment (Save to Documents) answers
      // with the email it came from; every other file with null.
      const publicRow = ({ bytes: _bytes, source_attachment_id: _source, ...row }) => ({
        ...row,
        source_email: row.source_email ?? null,
      })
      if (segments.length === 1 && req.method === 'GET') {
        const folder = url.searchParams.get('folder')
        // ?q=<words>: files from every folder whose name contains the words,
        // newest first. The fixture never has more than the Worker returns.
        const words = (url.searchParams.get('q') ?? '').trim().toLowerCase()
        if (words) {
          if (folder) return json(res, { error: 'q cannot be combined with folder' }, 400)
          return json(res, {
            files: state.docFiles
              .filter((row) => row.name.toLowerCase().includes(words))
              .toReversed()
              .map(publicRow),
            truncated: false,
          })
        }
        const wanted = folder && folder !== 'root' ? folder : null
        return json(res, {
          files: state.docFiles.filter((row) => (row.folder_id ?? null) === wanted).map(publicRow),
        })
      }
      if (segments.length === 1 && req.method === 'POST') {
        const { Readable } = await import('node:stream')
        const upload = new Request('http://localhost/files', {
          method: 'POST',
          headers: { 'content-type': req.headers['content-type'] || '' },
          body: Readable.toWeb(req),
          duplex: 'half',
        })
        const form = await upload.formData()
        const file = form.get('file')
        if (!(file instanceof File)) return json(res, { error: 'No file provided' }, 400)
        if (file.size > 25 * 1024 * 1024) {
          return json(res, { error: 'File is larger than 25 MB' }, 413)
        }
        // source_attachment: the email attachment this file is a copy of.
        // It must be one the mailbox holds, and is kept once per folder.
        const sourceId = form.get('source_attachment') || null
        let sourceEmail = null
        if (sourceId) {
          const { fixtureEmailAttachments } = await import('./fixtures/emailAttachments.js')
          const source = fixtureEmailAttachments({ embedded: true }).attachments.find(
            (attachment) => attachment.id === sourceId,
          )
          if (!source) return json(res, { error: 'Attachment not found' }, 404)
          const saved = state.docFiles.find(
            (candidate) =>
              candidate.source_attachment_id === sourceId &&
              (candidate.folder_id ?? null) === (form.get('folder') || null),
          )
          if (saved) return json(res, { error: 'Already saved there', file: publicRow(saved) }, 409)
          const sent = source.direction === 'sent'
          const person = source.correspondent
          sourceEmail = {
            message_id: source.messageId,
            subject: source.subject,
            from_name: sent ? null : (person?.name ?? null),
            from_address: sent ? null : (person?.address ?? null),
            sent_to: sent && person ? [{ name: person.name ?? null, address: person.address }] : [],
            sent_at: source.date,
            is_sent: sent,
            is_unread: Boolean(source.unread),
            is_starred: Boolean(source.starred),
            is_archived: Boolean(source.archived),
          }
        }
        const now = new Date().toISOString()
        const row = {
          id: randomUUID(),
          source_attachment_id: sourceId,
          source_email: sourceEmail,
          folder_id: form.get('folder') || null,
          name: file.name,
          mime_type: file.type || 'application/octet-stream',
          size_bytes: file.size,
          created_at: now,
          updated_at: now,
          bytes: Buffer.from(await file.arrayBuffer()),
        }
        state.docFiles.push(row)
        return json(res, { file: publicRow(row) }, 201)
      }
      const row = state.docFiles.find((candidate) => candidate.id === segments[1])
      if (!row) return json(res, { error: 'File not found' }, 404)
      if (segments[2] === 'content') {
        res.statusCode = 200
        res.setHeader('Content-Type', row.mime_type)
        res.setHeader('Content-Length', String(row.bytes.length))
        res.setHeader('Content-Disposition', `inline; filename="${row.name}"`)
        res.end(row.bytes)
        return
      }
      if (req.method === 'GET') return json(res, { file: publicRow(row) })
      if (req.method === 'PATCH') {
        const body = await readBody(req)
        if (body.name !== undefined) row.name = body.name
        if (Object.hasOwn(body, 'folder')) row.folder_id = body.folder
        row.updated_at = new Date().toISOString()
        return json(res, { file: publicRow(row) })
      }
      if (req.method === 'DELETE') {
        state.docFiles = state.docFiles.filter((candidate) => candidate !== row)
        res.statusCode = 204
        res.end()
        return
      }
      return json(res, { error: 'Method not allowed' }, 405)
    }
    if (segments[0] === 'task-comments') {
      // A task's discussion thread, mirroring cookie-web-tasks/src/
      // taskComments.js: rows plus in-memory bytes for attachments, oldest
      // first, 100 per page.
      const publicRow = ({ bytes: _bytes, ...row }) => row
      if (segments.length === 1 && req.method === 'GET') {
        const taskId = url.searchParams.get('task')
        if (!isTaskUuid(taskId)) return json(res, { error: 'Invalid task id' }, 400)
        const owned = state.taskItems.some((item) => item.id === taskId)
        const all = owned ? state.taskComments.filter((row) => row.taskId === taskId) : []
        const after = url.searchParams.get('after')
        const start = after ? all.findIndex((row) => row.id === after) + 1 : 0
        const page = all.slice(start, start + 100)
        const last = page.at(-1)
        return json(res, {
          comments: page.map(publicRow),
          nextCursor: last && start + 100 < all.length ? last.id : null,
        })
      }
      if (segments.length === 1 && req.method === 'POST') {
        const { Readable } = await import('node:stream')
        const upload = new Request('http://localhost/task-comments', {
          method: 'POST',
          headers: { 'content-type': req.headers['content-type'] || '' },
          body: Readable.toWeb(req),
          duplex: 'half',
        })
        let form
        try {
          form = await upload.formData()
        } catch {
          return json(res, { error: 'Content-Type must be multipart/form-data' }, 400)
        }
        const taskId = String(form.get('task') ?? '')
        if (!isTaskUuid(taskId)) return json(res, { error: 'A valid task id is required' }, 400)
        const text = String(form.get('body') ?? '').trim()
        const file = form.get('file')
        if (!text && !(file instanceof File)) {
          return json(res, { error: 'A comment needs text or an attachment' }, 400)
        }
        if (file instanceof File && file.size > 25 * 1024 * 1024) {
          return json(res, { error: 'File is larger than 25 MB' }, 413)
        }
        if (!state.taskItems.some((item) => item.id === taskId)) {
          return json(res, { error: 'Task not found' }, 404)
        }
        const now = new Date().toISOString()
        const row = {
          id: randomUUID(),
          taskId,
          body: text,
          attachment:
            file instanceof File
              ? {
                  name: file.name,
                  mimeType: file.type || 'application/octet-stream',
                  sizeBytes: file.size,
                }
              : null,
          mine: true,
          editedAt: null,
          createdAt: now,
          updatedAt: now,
          bytes: file instanceof File ? Buffer.from(await file.arrayBuffer()) : null,
        }
        state.taskComments.push(row)
        return json(res, { comment: publicRow(row) }, 201)
      }
      if (segments.length === 1) return json(res, { error: 'Method not allowed' }, 405)
      const row = state.taskComments.find((candidate) => candidate.id === segments[1])
      if (segments[2] === 'attachment') {
        if (!row?.attachment) return json(res, { error: 'Attachment not found' }, 404)
        res.statusCode = 200
        res.setHeader('Content-Type', row.attachment.mimeType)
        res.setHeader('Content-Length', String(row.bytes.length))
        res.setHeader('Content-Disposition', `attachment; filename="${row.attachment.name}"`)
        res.end(row.bytes)
        return
      }
      if (!row) return json(res, { error: 'Comment not found' }, 404)
      if (req.method === 'PATCH') {
        const body = await readBody(req)
        const hasBody = Object.hasOwn(body, 'body')
        const dropsFile = Object.hasOwn(body, 'attachment') && body.attachment === null
        if (!hasBody && !dropsFile) return json(res, { error: 'Nothing to update' }, 400)
        const text = hasBody ? String(body.body ?? '').trim() : row.body
        if (!text && (dropsFile || !row.attachment)) {
          return json(res, { error: 'A comment needs text or an attachment' }, 400)
        }
        row.body = text
        if (dropsFile) {
          row.attachment = null
          row.bytes = null
        }
        row.editedAt = new Date().toISOString()
        row.updatedAt = row.editedAt
        return json(res, { comment: publicRow(row) })
      }
      if (req.method === 'DELETE') {
        state.taskComments = state.taskComments.filter((candidate) => candidate !== row)
        res.statusCode = 204
        res.end()
        return
      }
      return json(res, { error: 'Method not allowed' }, 405)
    }
    if (segments[0] === 'task-habits') {
      const body = req.method === 'GET' ? null : await readBody(req)
      return taskHabitResponse(state, req.method, segments, body, (data, status) =>
        json(res, data, status),
      )
    }
    if (segments[0] === 'task-templates') {
      const body = req.method === 'GET' ? null : await readBody(req)
      return taskTemplateResponse(state, req.method, segments, body, (data, status) =>
        json(res, data, status),
      )
    }
    if (segments[0] === 'task-labels') {
      if (req.method === 'GET') return json(res, { labels: state.taskLabels })
      const body = await readBody(req)
      if (req.method === 'POST') {
        const label = { id: `stub-label-${randomUUID()}`, name: body.name, color: body.color }
        state.taskLabels.push(label)
        return json(res, { label })
      }
      if (req.method === 'PATCH') {
        const label = state.taskLabels.find((row) => row.id === body.id)
        if (!label) return json(res, { error: 'Not Found' }, 404)
        const { id: _id, ...changes } = body
        Object.assign(label, changes)
        return json(res, { label })
      }
      if (req.method === 'DELETE') {
        state.taskLabels = state.taskLabels.filter((row) => row.id !== body.id)
        return json(res, { ok: true })
      }
      return json(res, { error: 'Method not allowed' }, 405)
    }
    // Saved task filters: one revisioned document, replaced whole, as
    // cookie-web-tasks/src/taskFilters.js keeps it in users.prefs.
    if (segments[0] === 'task-filters') {
      if (segments.length > 1) return json(res, { error: 'Not Found' }, 404)
      if (req.method === 'GET') return json(res, state.taskFilters)
      if (req.method !== 'PUT') return json(res, { error: 'Method not allowed' }, 405)
      const body = await readBody(req)
      if (!Array.isArray(body.filters)) {
        return json(res, { error: 'Invalid saved-filter document.' }, 400)
      }
      const filters = []
      for (const filter of body.filters) {
        const name = String(filter?.name ?? '').trim()
        if (!name) return json(res, { error: 'Filter names must be 1–60 characters.' }, 400)
        // A query filter keeps its query alone, as the Worker stores it.
        if (filter.query !== undefined) {
          const query = String(filter.query ?? '').trim()
          const problem = queryError(query)
          if (problem) return json(res, { error: `“${name}”: ${problem}` }, 400)
          filters.push({ id: filter.id, name, query })
          continue
        }
        if (!Array.isArray(filter.rules) || !filter.rules.length) {
          return json(res, { error: 'A filter needs 1–10 rules.' }, 400)
        }
        filters.push({
          id: filter.id,
          name,
          match: filter.match === 'any' ? 'any' : 'all',
          rules: filter.rules.map(({ field, value, negate }) => ({
            field,
            value,
            negate: negate === true,
          })),
        })
      }
      if (body.revision !== state.taskFilters.revision) {
        return json(
          res,
          { error: 'Saved filters changed in another session', current: state.taskFilters },
          409,
        )
      }
      state.taskFilters = { revision: state.taskFilters.revision + 1, filters }
      return json(res, state.taskFilters)
    }
    if (segments[0] === 'projects') {
      if (req.method === 'POST' && segments[1] === 'reorder') {
        const body = await readBody(req)
        const ids = Array.isArray(body?.ids) ? body.ids : null
        if (!ids?.length || new Set(ids).size !== ids.length) {
          return json(res, { error: 'ids must be a list of unique project ids' }, 400)
        }
        const owned = ids.map((id) => state.projects.find((row) => row.id === id)).filter(Boolean)
        const slots = owned
          .map((row, idx) => Number(row.position ?? (idx + 1) * 1000))
          .sort((a, b) => a - b)
        for (let i = 1; i < slots.length; i++) {
          if (slots[i] <= slots[i - 1]) slots[i] = slots[i - 1] + 0.001
        }
        owned.forEach((row, i) => {
          row.position = slots[i]
        })
        return json(res, {
          projects: owned.map((row) => ({ id: row.id, position: row.position })),
        })
      }
      if (req.method === 'GET') {
        return json(res, {
          projects: [...state.projects]
            .map((row, idx) => ({
              ...row,
              position: row.position ?? (idx + 1) * 1000,
            }))
            .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.name.localeCompare(b.name)),
        })
      }
      const body = await readBody(req)
      if (req.method === 'POST') {
        const maxPos = state.projects.reduce(
          (max, row) => Math.max(max, Number(row.position ?? 0)),
          0,
        )
        const project = {
          id: randomUUID(),
          parentId: body.parentId ?? null,
          name: String(body.name || '').slice(0, 120),
          description: body.description ?? null,
          position: maxPos + 1000,
          createdAt: new Date().toISOString(),
        }
        state.projects.push(project)
        return json(res, { project }, 201)
      }
      if (req.method === 'PATCH') {
        const project = state.projects.find((row) => row.id === body.id)
        if (!project) return json(res, { error: 'Project not found' }, 404)
        if (Object.hasOwn(body, 'parentId') && body.parentId !== null) {
          if (body.parentId === project.id) {
            return json(res, { error: 'A project cannot be its own parent' }, 400)
          }
          let walk = state.projects.find((row) => row.id === body.parentId)
          if (!walk) return json(res, { error: 'Project not found' }, 404)
          while (walk) {
            if (walk.id === project.id) {
              return json(res, { error: 'A project cannot become its own descendant' }, 400)
            }
            walk = walk.parentId ? state.projects.find((row) => row.id === walk.parentId) : null
          }
        }
        if (body.name !== undefined) project.name = body.name
        if (Object.hasOwn(body, 'parentId')) project.parentId = body.parentId
        if (Object.hasOwn(body, 'description')) project.description = body.description
        if (Object.hasOwn(body, 'isFavorite')) {
          if (![true, false].includes(body.isFavorite))
            return json(res, { error: 'isFavorite must be a boolean' }, 400)
          project.isFavorite = body.isFavorite
        }
        return json(res, { project })
      }
      if (req.method === 'DELETE') {
        const doomed = new Set([body.id])
        let grew = true
        while (grew) {
          grew = false
          for (const project of state.projects) {
            if (!doomed.has(project.id) && doomed.has(project.parentId)) {
              doomed.add(project.id)
              grew = true
            }
          }
        }
        state.projects = state.projects.filter((project) => !doomed.has(project.id))
        // Mirrors the schema's project_id ... ON DELETE CASCADE: every task
        // in the deleted project or any of its descendants goes with it,
        // not just the project rows.
        const doomedTasks = new Set(
          state.taskItems.filter((item) => doomed.has(item.projectId)).map((item) => item.id),
        )
        state.taskItems = state.taskItems.filter((item) => !doomed.has(item.projectId))
        // ...and their threads (task_comments.task_id ON DELETE CASCADE).
        state.taskComments = state.taskComments.filter((row) => !doomedTasks.has(row.taskId))
        return json(res, { ok: true })
      }
      return json(res, { error: 'Method not allowed' }, 405)
    }
    // Mirrors cookie-web-tasks/src/taskDependencies.js: `taskId` waits on
    // `blockerId`. Every row carries blockedBy (its open blockers) and
    // isBlocking, worked out afresh before each read.
    const refreshTaskBlockers = () => {
      const byId = new Map(state.taskItems.map((row) => [row.id, row]))
      state.taskDependencies = state.taskDependencies.filter(
        (link) => byId.has(link.taskId) && byId.has(link.blockerId),
      )
      for (const row of state.taskItems) {
        row.blockedBy = state.taskDependencies
          .filter((link) => link.taskId === row.id && !byId.get(link.blockerId).completedAt)
          .map((link) => ({ id: link.blockerId, content: byId.get(link.blockerId).content }))
        row.isBlocking =
          !row.completedAt &&
          state.taskDependencies.some(
            (link) => link.blockerId === row.id && !byId.get(link.taskId).completedAt,
          )
      }
    }
    if (segments[0] === 'task-dependencies') {
      refreshTaskBlockers()
      const find = (id) => state.taskItems.find((row) => row.id === id && row.kind !== 'divider')
      const brief = ({ id, content, projectId, completedAt }) => ({
        id,
        content,
        projectId: projectId ?? null,
        completedAt: completedAt ?? null,
      })
      if (req.method === 'GET') {
        const task = find(url.searchParams.get('task'))
        if (!task) return json(res, { error: 'Task not found' }, 404)
        const search = url.searchParams.get('search')
        if (search !== null) {
          const text = search.trim().toLowerCase()
          const linked = new Set(
            state.taskDependencies
              .filter((link) => link.taskId === task.id)
              .map((link) => link.blockerId),
          )
          return json(res, {
            tasks: state.taskItems
              .filter(
                (row) =>
                  row.kind !== 'divider' &&
                  !row.completedAt &&
                  row.id !== task.id &&
                  !linked.has(row.id) &&
                  String(row.content ?? '')
                    .toLowerCase()
                    .includes(text),
              )
              .slice(0, 20)
              .map(({ id, content, projectId }) => ({ id, content, projectId: projectId ?? null })),
          })
        }
        return json(res, {
          blockedBy: state.taskDependencies
            .filter((link) => link.taskId === task.id)
            .map((link) => brief(find(link.blockerId))),
          blocking: state.taskDependencies
            .filter((link) => link.blockerId === task.id)
            .map((link) => brief(find(link.taskId))),
        })
      }
      if (req.method !== 'POST' && req.method !== 'DELETE') {
        return json(res, { error: 'Method not allowed' }, 405)
      }
      const { taskId, blockerId } = (await readBody(req)) ?? {}
      if (req.method === 'DELETE') {
        state.taskDependencies = state.taskDependencies.filter(
          (link) => link.taskId !== taskId || link.blockerId !== blockerId,
        )
        return json(res, { ok: true })
      }
      if (taskId === blockerId) {
        return json(res, { error: 'A task cannot be blocked by itself' }, 400)
      }
      const task = find(taskId)
      const blocker = find(blockerId)
      if (!task || !blocker) return json(res, { error: 'Task not found' }, 404)
      if (blocker.completedAt) return json(res, { error: 'That task is already completed' }, 400)
      const ancestors = (row) => {
        const found = []
        for (let at = find(row.parentId); at && found.length < 50; at = find(at.parentId)) {
          found.push(at.id)
        }
        return found
      }
      if (ancestors(task).includes(blocker.id) || ancestors(blocker).includes(task.id)) {
        return json(res, { error: 'A task cannot be blocked by its own parent or sub-task' }, 400)
      }
      const waits = new Set([blocker.id])
      for (const id of waits) {
        for (const link of state.taskDependencies) if (link.taskId === id) waits.add(link.blockerId)
      }
      if (waits.has(task.id)) {
        return json(
          res,
          { error: 'That task is already waiting on this one, so neither could start' },
          409,
        )
      }
      if (
        !state.taskDependencies.some(
          (link) => link.taskId === taskId && link.blockerId === blockerId,
        )
      ) {
        state.taskDependencies.push({ taskId, blockerId })
      }
      return json(res, { ok: true }, 201)
    }
    if (segments[0] === 'task-items') {
      refreshTaskBlockers()
      if (req.method === 'GET' && url.searchParams.get('view') === 'tree') {
        const items = state.taskItems
          .filter((item) => item.kind !== 'divider')
          .sort(
            (a, b) =>
              (a.position ?? 0) - (b.position ?? 0) ||
              String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')),
          )
        return json(res, { items })
      }
      if (req.method === 'POST' && segments[1] === 'batch-complete') {
        const body = await readBody(req)
        const ids = Array.isArray(body?.ids) ? body.ids : null
        if (
          !ids?.length ||
          new Set(ids).size !== ids.length ||
          ![true, false].includes(body?.completed)
        ) {
          return json(res, { error: 'ids and boolean completed are required' }, 400)
        }
        const stamp = body.completed ? new Date().toISOString() : null
        const idSet = new Set(ids)
        const items = []
        for (const row of state.taskItems) {
          if (row.kind !== 'divider' && idSet.has(row.id)) {
            row.completedAt = stamp
            items.push({ id: row.id, completedAt: row.completedAt })
          }
        }
        refreshTaskBlockers()
        return json(res, { items })
      }
      if (req.method === 'GET' && url.searchParams.get('view') === 'count') {
        const ids = new Set((url.searchParams.get('projects') ?? '').split(','))
        return json(res, {
          count: state.taskItems.filter(
            (item) => ids.has(item.projectId) && item.kind !== 'divider',
          ).length,
        })
      }
      if (req.method === 'GET' && url.searchParams.get('view') === 'detail') {
        // Mirrors getTaskDetail: one task, whichever list it is in, with its
        // sub-tasks. The fixture never holds enough of them to page.
        const id = url.searchParams.get('id')
        if (!isTaskUuid(id)) return json(res, { error: 'Invalid task id' }, 400)
        const item = state.taskItems.find((row) => row.id === id)
        if (!item) return json(res, { error: 'Task not found' }, 404)
        // A detail read is the one that names the source document, or null.
        const detailed = (row) => ({
          ...row,
          sourceDocument: row.sourceDocument ?? null,
          sourceCommitment: row.sourceCommitment ?? null,
        })
        const subtasks = state.taskItems
          .filter((row) => row.parentId === id)
          .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
          .map(detailed)
        return json(res, {
          item: { ...detailed(item), summary: false },
          subtasks,
          counts: {
            total: subtasks.length,
            done: subtasks.filter((row) => row.completedAt !== null).length,
          },
          nextCursor: null,
        })
      }
      if (req.method === 'GET' && url.searchParams.get('view') === 'calendar') {
        // Mirrors getCalendarTaskItems: every open task due inside the
        // window, across every project, for Cookie Calendar, and with
        // completed=1 the done ones too.
        const from = url.searchParams.get('from')
        const to = url.searchParams.get('to')
        if (!isTaskCalendarDate(from) || !isTaskCalendarDate(to)) {
          return json(res, { error: 'calendar requires from=YYYY-MM-DD and to=YYYY-MM-DD' }, 400)
        }
        const includeCompleted = url.searchParams.get('completed') === '1'
        const items = state.taskItems
          .filter(
            (item) =>
              item.kind !== 'divider' &&
              (includeCompleted || item.completedAt === null) &&
              Boolean(item.dueDate) &&
              item.dueDate >= from &&
              item.dueDate <= to,
          )
          .sort(
            (a, b) =>
              String(a.dueDate).localeCompare(String(b.dueDate)) ||
              String(a.dueTime ?? '99:99').localeCompare(String(b.dueTime ?? '99:99')),
          )
          .map(
            ({
              id,
              projectId,
              parentId,
              content,
              dueDate,
              dueTime,
              timeZone,
              durationMinutes,
              priority,
              recurrence,
              completedAt,
              blockedBy,
              isBlocking,
            }) => ({
              id,
              projectId,
              parentId,
              content,
              dueDate,
              dueTime,
              durationMinutes: durationMinutes ?? null,
              timeZone,
              priority,
              recurrence: recurrence ?? null,
              completedAt: completedAt ?? null,
              blockedBy: blockedBy ?? [],
              isBlocking: Boolean(isBlocking),
            }),
          )
        return json(res, { items })
      }
      // view=page (getTaskPage): the same rows as summaries, descriptions cut
      // to 240 characters. The fixture never holds more than one page.
      const page = url.searchParams.get('view') === 'page'
      const summaries = (items) => ({
        items: items.map((row) => ({
          ...row,
          description: row.description?.slice(0, 240) ?? null,
          summary: true,
        })),
        nextCursor: null,
      })
      if (req.method === 'GET' && (url.searchParams.get('project') ?? '').startsWith('filter:')) {
        // Mirrors getTaskPage with a saved filter: the open tasks its rules
        // fit, across every project, by due date with undated rows last,
        // judged on the caller's own date. Sub-tasks ride along with a
        // listed parent, as Today's do; a query filter instead lists the
        // sub-tasks it fits itself, unless their parent is done.
        const date = url.searchParams.get('date')
        if (!isTaskCalendarDate(date)) return json(res, { error: 'Invalid date' }, 400)
        const id = url.searchParams.get('project').slice('filter:'.length)
        const filter = state.taskFilters.filters.find((row) => row.id === id)
        if (!filter) return json(res, { error: 'Filter not found' }, 404)
        const { projects } = state
        const fits = (item) =>
          item.completedAt === null && taskMatchesFilter(item, filter, date, { projects })
        const items = state.taskItems
          .filter((item) => {
            if (item.parentId === null) return fits(item)
            const parent = state.taskItems.find((row) => row.id === item.parentId)
            if (!parent) return false
            return isQueryFilter(filter) ? !parent.completedAt && fits(item) : fits(parent)
          })
          .sort(
            (a, b) =>
              String(a.dueDate ?? '9999-12-31').localeCompare(String(b.dueDate ?? '9999-12-31')) ||
              (a.position ?? 0) - (b.position ?? 0),
          )
        if (page) {
          // A page lists sub-tasks only for a query filter, as the Worker does.
          return json(
            res,
            summaries(items.filter((item) => isQueryFilter(filter) || item.parentId === null)),
          )
        }
        return json(res, { items })
      }
      if (req.method === 'GET') {
        const project = url.searchParams.get('project') ?? 'inbox'
        const today = project === 'today'
        if (project !== 'inbox' && !today && !isTaskUuid(project)) {
          return json(res, { error: 'project must be a project id, "inbox" or "today"' }, 400)
        }
        const date = url.searchParams.get('date')
        if (today && !isTaskCalendarDate(date)) {
          return json(res, { error: 'today requires a date=YYYY-MM-DD' }, 400)
        }
        const includeCompleted = url.searchParams.get('completed') === '1'
        const dueToday = (item) => Boolean(item.dueDate) && item.dueDate <= date
        const items = state.taskItems
          .filter((item) => {
            // Today spans every project and carries overdue tasks forward,
            // so it matches on or before the date. ISO dates compare as
            // strings. It also carries the sub-tasks of every task it lists,
            // since the panel resolves sub-tasks out of the loaded list. The
            // others filter by one project.
            if (today) {
              const parent = state.taskItems.find((row) => row.id === item.parentId)
              return dueToday(item) || (parent && dueToday(parent))
            }
            return project === 'inbox' ? item.projectId === null : item.projectId === project
          })
          // Completed sub-tasks stay listed so the panel can count them into
          // its "done/total" progress; only completed top-level tasks hide.
          .filter((item) => includeCompleted || item.completedAt === null || item.parentId !== null)
          // Project and Inbox lists come back in arranged order (position,
          // migration 0062); Today orders by due date first.
          .sort((a, b) => {
            if (today) {
              const byDue = String(a.dueDate ?? '').localeCompare(String(b.dueDate ?? ''))
              if (byDue) return byDue
              // Today's own arrangement (migration 0063); never-arranged last.
              const at = a.todayPosition ?? Number.POSITIVE_INFINITY
              const bt = b.todayPosition ?? Number.POSITIVE_INFINITY
              if (at !== bt) return at < bt ? -1 : 1
            }
            return (a.position ?? 0) - (b.position ?? 0)
          })
        // A page is top-level rows only; sub-tasks come with a detail read.
        if (page) {
          return json(
            res,
            summaries(
              items.filter(
                (item) => item.parentId === null && (includeCompleted || !item.completedAt),
              ),
            ),
          )
        }
        return json(res, { items })
      }
      const body = await readBody(req)
      // The browser suite cannot call OpenAI. This fixture keeps the same
      // route and response contract while deterministically handling the
      // shortcuts and date phrase used by the end-to-end quick-add flow.
      if (segments[1] === 'interpret') {
        if (req.method !== 'POST') return json(res, { error: 'Method not allowed' }, 405)
        const input = String(body.text ?? '').trim()
        if (!input) return json(res, { error: 'Describe a task' }, 400)

        const priorityToken = input.match(/(?:^|\s)p([1-4])(?=\s|$)/i)
        const projectToken = input.match(/(?:^|\s)#(?:"([^"]+)"|([^\s]+))(?=\s|$)/)
        const labels = [
          ...new Set(
            [...input.matchAll(/(?:^|\s)@([^\s]+)(?=\s|$)/g)].map((match) =>
              match[1].toLowerCase(),
            ),
          ),
        ]
        const projectName = projectToken?.[1] ?? projectToken?.[2] ?? null
        const project = projectName
          ? state.projects.find((row) => row.name.toLowerCase() === projectName.toLowerCase())
          : null
        if (projectName && !project) {
          return json(
            res,
            { error: 'Project not found. Choose an existing project in Advanced.' },
            400,
          )
        }

        const timeMatch = input.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i)
        let dueTime = null
        if (timeMatch) {
          let hour = Number(timeMatch[1]) % 12
          if (timeMatch[3].toLowerCase() === 'pm') hour += 12
          dueTime = `${String(hour).padStart(2, '0')}:${timeMatch[2] ?? '00'}`
        }
        let dueDate = null
        if (/\bfriday\b/i.test(input)) {
          const next = new Date()
          const days = (5 - next.getUTCDay() + 7) % 7
          next.setUTCDate(next.getUTCDate() + days)
          dueDate = next.toISOString().slice(0, 10)
        } else if (dueTime) {
          dueDate = new Date().toISOString().slice(0, 10)
        }
        const content = input
          .replace(/(^|\s)(p[1-4]|#(?:"[^"]+"|[^\s]+)|@[^\s]+)(?=\s|$)/gi, '$1')
          .replace(/\bfriday\b/gi, '')
          .replace(/\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/gi, '')
          .replace(/\s+/g, ' ')
          .trim()
        return json(res, {
          draft: {
            content,
            description: null,
            projectId: project?.id ?? null,
            dueDate,
            dueTime,
            timeZone: dueTime ? body.timeZone : null,
            priority: priorityToken ? Number(priorityToken[1]) : 4,
            recurrence: null,
            labels,
          },
        })
      }
      // POST /task-items/reorder: rows in their new order; their existing
      // positions are dealt back out in that order, as the Worker does.
      if (segments[1] === 'reorder') {
        if (req.method !== 'POST') return json(res, { error: 'Method not allowed' }, 405)
        const ids = Array.isArray(body.ids) ? body.ids : null
        if (!ids?.length || !ids.every(isTaskUuid)) {
          return json(res, { error: 'ids must be a list of task ids' }, 400)
        }
        const rows = ids.map((id) => state.taskItems.find((row) => row.id === id)).filter(Boolean)
        if (body.view === 'today') {
          const updated = rows.map((row, index) => {
            row.todayPosition = index + 1
            return { id: row.id, todayPosition: row.todayPosition }
          })
          return json(res, { items: updated })
        }
        const slots = rows.map((row) => row.position ?? 0).sort((a, b) => a - b)
        for (let i = 1; i < slots.length; i += 1) {
          if (slots[i] <= slots[i - 1]) slots[i] = slots[i - 1] + 0.001
        }
        const updated = rows.map((row, index) => {
          row.position = slots[index]
          return { id: row.id, position: row.position }
        })
        return json(res, { items: updated })
      }
      if (segments[1]) return json(res, { error: 'Not Found' }, 404)
      if (req.method === 'POST') {
        // A divider (kind: 'divider', migration 0064) has no content and
        // is never a sub-task; it lands last like any new row.
        const kind = body.kind ?? 'task'
        if (kind !== 'task' && kind !== 'divider') {
          return json(res, { error: 'kind must be "task" or "divider"' }, 400)
        }
        const content =
          kind === 'divider' ? '' : cleanTaskText(body.content, TASK_MAX_CONTENT_LENGTH)
        if (kind === 'task' && !content) {
          return json(res, { error: 'Task content is required' }, 400)
        }
        if (kind === 'divider' && (body.parentId ?? null) !== null) {
          return json(res, { error: 'A divider cannot be a sub-task' }, 400)
        }

        // A sub-task lives in its parent's project; any projectId in the
        // body is ignored, mirroring the real handler.
        const parentId = body.parentId ?? null
        const parent = parentId === null ? null : state.taskItems.find((row) => row.id === parentId)
        if (parentId !== null && !parent) return json(res, { error: 'Task not found' }, 404)

        const projectId = parent ? parent.projectId : (body.projectId ?? null)
        if (!parent && projectId !== null && !state.projects.some((row) => row.id === projectId)) {
          return json(res, { error: 'Project not found' }, 404)
        }

        const hasDue = body.dueDate !== undefined && body.dueDate !== null && body.dueDate !== ''
        if (hasDue && !isTaskCalendarDate(body.dueDate)) {
          return json(res, { error: 'dueDate must be a YYYY-MM-DD date' }, 400)
        }

        const item = {
          id: randomUUID(),
          kind,
          projectId,
          parentId,
          content,
          description: body.description ?? null,
          dueDate: hasDue ? String(body.dueDate) : null,
          // '' clears the time, as null does.
          dueTime: body.dueTime || null,
          // As the real handler: 30 minutes unless the body mentions an estimate.
          durationMinutes:
            kind === 'task' && !Object.hasOwn(body, 'durationMinutes')
              ? 30
              : (body.durationMinutes ?? null),
          timeZone: body.dueTime ? (body.timeZone ?? null) : null,
          labels: Array.isArray(body.labels) ? [...new Set(body.labels)] : [],
          priority: body.priority ?? 4,
          recurrence: body.recurrence ?? null,
          // New rows go last, as the column default does.
          position: Date.now() / 1000 + state.taskItems.length,
          // Never placed on Today until someone drags it there.
          todayPosition: null,
          completedAt: null,
          createdAt: new Date().toISOString(),
        }
        if (body.sourceCommitmentId) {
          const source = state.commitments?.find((entry) => entry.id === body.sourceCommitmentId)
          if (!source) return json(res, { error: 'Commitment not found' }, 404)
          if (
            source.status !== 'open' ||
            state.taskItems.some((task) => task.sourceCommitment?.id === source.id)
          ) {
            return json(res, { error: 'Commitment unavailable' }, 409)
          }
          item.sourceCommitment = {
            id: source.id,
            messageId: source.message.id,
            subject: source.message.subject,
          }
        }
        // Mirrors sourceDocumentId: the notes a task was suggested from,
        // which the detail read names.
        if (body.sourceDocumentId) {
          const source = (state.documents ?? []).find((doc) => doc.id === body.sourceDocumentId)
          if (!source) return json(res, { error: 'Document not found' }, 404)
          // Read each time the row is sent, as the Worker's join is, so a
          // document renamed since is named as it is today.
          Object.defineProperty(item, 'sourceDocument', {
            enumerable: true,
            get: () => {
              const current = state.documents.find((doc) => doc.id === source.id)
              return current ? { id: current.id, title: current.title } : null
            },
          })
        }
        if (kind === 'divider' && body.afterId !== undefined) {
          const rows = state.taskItems
            .filter((row) => !row.parentId && row.projectId === item.projectId)
            .sort(
              (a, b) =>
                a.position - b.position ||
                a.createdAt.localeCompare(b.createdAt) ||
                a.id.localeCompare(b.id),
            )
          const anchor = rows.findIndex((row) => row.id === body.afterId)
          if (anchor < 0) return json(res, { error: 'Anchor task not found' }, 404)
          rows.splice(anchor + 1, 0, item)
          rows.forEach((row, index) => {
            row.position = index + 1
          })
        }
        state.taskItems.push(item)
        return json(res, { item }, 201)
      }
      if (req.method === 'PATCH') {
        const item = state.taskItems.find((row) => row.id === body.id)
        if (!item) return json(res, { error: 'Task not found' }, 404)

        if (
          body.ifUnscheduled &&
          (item.completedAt ||
            item.dueTime ||
            item.recurrence ||
            item.blockedBy?.length ||
            item.dueDate !== body.ifDueDate)
        ) {
          return json(res, { error: 'Task has changed' }, 409)
        }
        const hasContent = Object.hasOwn(body, 'content')
        const hasDescription = Object.hasOwn(body, 'description')
        let hasProject = Object.hasOwn(body, 'projectId')
        const hasParent = Object.hasOwn(body, 'parentId')
        const hasDueDate = Object.hasOwn(body, 'dueDate')
        const hasTime = Object.hasOwn(body, 'dueTime') || Object.hasOwn(body, 'timeZone')
        const hasLabels = Object.hasOwn(body, 'labels')
        const hasDuration = Object.hasOwn(body, 'durationMinutes')
        const hasPriority = Object.hasOwn(body, 'priority')
        const hasRecurrence = Object.hasOwn(body, 'recurrence')
        const hasCompleted = Object.hasOwn(body, 'completed')
        if (
          !hasContent &&
          !hasDescription &&
          !hasProject &&
          !hasParent &&
          !hasDueDate &&
          !hasTime &&
          !hasLabels &&
          !hasDuration &&
          !hasPriority &&
          !hasRecurrence &&
          !hasCompleted
        ) {
          return json(res, { error: 'At least one change is required' }, 400)
        }

        // A repeating task's schedule and completion, checked before anything
        // is written, as the Worker's updateTaskItemUnlocked does: a
        // completion names the occurrence it completes, and is refused beside
        // a schedule change in the same request.
        const clearsDueDate = hasDueDate && (body.dueDate === null || body.dueDate === '')
        let recurrence = hasRecurrence ? body.recurrence || null : (item.recurrence ?? null)
        if (recurrence !== null) {
          const rule = parseTaskRecurrence(recurrence)
          if (!rule) {
            return json(
              res,
              {
                error:
                  'Use a repeat schedule such as every Monday, every 2nd Tuesday, or every 3 days',
              },
              400,
            )
          }
          recurrence = rule.text
        }
        if (clearsDueDate) {
          if (hasRecurrence && recurrence) {
            return json(res, { error: 'A repeat schedule requires a due date' }, 400)
          }
          recurrence = null
        }
        const advances = body.completed === true && recurrence !== null && !item.completedAt
        if (advances && (hasRecurrence || hasDueDate)) {
          return json(res, { error: 'Save schedule changes before completing the task' }, 400)
        }
        if (
          advances &&
          (!isTaskCalendarDate(body.today) || !isTaskCalendarDate(body.expectedDueDate))
        ) {
          return json(
            res,
            {
              error: 'Completing a recurring task requires today and expectedDueDate as YYYY-MM-DD',
            },
            400,
          )
        }
        if (
          body.completed === true &&
          Object.hasOwn(body, 'expectedDueDate') &&
          (recurrence === null || body.expectedDueDate !== item.dueDate)
        ) {
          return json(res, { error: 'This occurrence has already changed. Reload the tasks.' }, 409)
        }
        // The dates the schedule leads to, worked out before anything is
        // written; a schedule past the supported dates is refused.
        let scheduledDueDate
        let nextDueDate
        try {
          if (hasRecurrence && recurrence !== null) {
            const start = clearsDueDate ? null : hasDueDate ? String(body.dueDate) : item.dueDate
            scheduledDueDate = taskOccurrence(recurrence, start ?? body.today)
          }
          if (advances) nextDueDate = taskOccurrence(recurrence, item.dueDate, body.today)
        } catch {
          return json(res, { error: 'Schedule exceeds supported dates' }, 400)
        }

        if (hasContent) {
          const content = cleanTaskText(body.content, TASK_MAX_CONTENT_LENGTH)
          if (!content) return json(res, { error: 'Task content is required' }, 400)
          item.content = content
        }
        if (hasDescription) item.description = body.description ?? null
        const wasCompleted = Boolean(item.completedAt)
        if (hasParent) {
          const nextParentId = body.parentId ?? null
          if (nextParentId !== null) {
            if (nextParentId === item.id) {
              return json(res, { error: 'A task cannot be its own parent' }, 400)
            }
            const target = state.taskItems.find((row) => row.id === nextParentId)
            if (!target) return json(res, { error: 'Task not found' }, 404)
            let walk = target
            while (walk) {
              if (walk.id === item.id) {
                return json(res, { error: 'A task cannot become its own descendant' }, 400)
              }
              walk = walk.parentId ? state.taskItems.find((row) => row.id === walk.parentId) : null
            }
            item.parentId = nextParentId
            item.projectId = target.projectId ?? null
            hasProject = true
            body.projectId = item.projectId
          } else {
            item.parentId = null
          }
        }
        if (hasProject) {
          const projectId = body.projectId ?? null
          if (projectId !== null && !state.projects.some((row) => row.id === projectId)) {
            return json(res, { error: 'Project not found' }, 404)
          }
          if (!hasParent && item.parentId) {
            const parent = state.taskItems.find((row) => row.id === item.parentId)
            if (parent && (parent.projectId ?? null) !== projectId) {
              return json(res, { error: 'Move the parent task or detach this sub-task first' }, 400)
            }
          }
          item.projectId = projectId
          const queue = [item.id]
          for (let i = 0; i < queue.length; i++) {
            for (const row of state.taskItems) {
              if (row.parentId === queue[i]) {
                row.projectId = projectId
                queue.push(row.id)
              }
            }
          }
        }
        if (hasDueDate) {
          const clears = body.dueDate === null || body.dueDate === ''
          if (!clears && !isTaskCalendarDate(body.dueDate)) {
            return json(res, { error: 'dueDate must be a YYYY-MM-DD date' }, 400)
          }
          item.dueDate = clears ? null : String(body.dueDate)
          if (clears) {
            item.dueTime = null
            item.timeZone = null
            item.recurrence = null
          }
        }
        if (hasTime) {
          item.dueTime = body.dueTime || null
          item.timeZone = item.dueTime ? (body.timeZone ?? item.timeZone ?? null) : null
        }
        if (hasDuration) item.durationMinutes = body.durationMinutes
        if (hasLabels) item.labels = Array.isArray(body.labels) ? [...new Set(body.labels)] : []
        if (hasPriority) item.priority = body.priority ?? 4
        if (hasRecurrence || clearsDueDate) item.recurrence = recurrence
        // A new repeat starts on its first day on or after the task's date.
        if (scheduledDueDate) item.dueDate = scheduledDueDate
        // Completion stamps a time; it never deletes, matching the real
        // handler. A repeating task moves on to its next day instead.
        if (advances) {
          item.dueDate = nextDueDate
          item.completedAt = null
        } else if (hasCompleted) {
          item.completedAt = body.completed ? new Date().toISOString() : null
        }
        if (hasCompleted && body.completed) {
          for (const [id, condition] of state.smartSnoozes) {
            if (condition.kind !== 'task' || condition.target !== item.id) continue
            state.smartSnoozes.delete(id)
            state.schedules.set(id, new Date().toISOString())
          }
        }
        if (hasCompleted && item.sourceCommitment) {
          const source = state.commitments.find((entry) => entry.id === item.sourceCommitment.id)
          if (
            (body.completed && source.status === 'open') ||
            (!body.completed && source.completedByTask)
          ) {
            source.status = body.completed ? 'completed' : 'open'
            source.completedByTask = body.completed
          }
        }
        let changedIds
        if (body.cascade === true && hasCompleted && !advances) {
          changedIds = []
          if (body.completed) {
            if (!wasCompleted) changedIds.push(item.id)
            const stamp = item.completedAt
            const queue = [item.id]
            for (let i = 0; i < queue.length; i++) {
              for (const row of state.taskItems) {
                if (row.parentId === queue[i] && row.kind !== 'divider') {
                  queue.push(row.id)
                  if (!row.completedAt) {
                    row.completedAt = stamp
                    changedIds.push(row.id)
                  }
                }
              }
            }
          } else {
            if (wasCompleted) changedIds.push(item.id)
            let parentId = item.parentId
            while (parentId) {
              const parent = state.taskItems.find((row) => row.id === parentId)
              if (!parent) break
              if (parent.completedAt) {
                parent.completedAt = null
                changedIds.push(parent.id)
              }
              parentId = parent.parentId
            }
          }
        }
        refreshTaskBlockers()
        return json(res, changedIds ? { item, changedIds } : { item })
      }
      if (req.method === 'DELETE') {
        const item = state.taskItems.find((row) => row.id === body.id)
        if (!item) return json(res, { error: 'Task not found' }, 404)
        // Mirrors parent_id ... ON DELETE CASCADE: sub-tasks go with it,
        // and task_comments.task_id cascades too, so their threads follow.
        const doomed = new Set(
          state.taskItems
            .filter((row) => row.id === body.id || row.parentId === body.id)
            .map((row) => row.id),
        )
        state.taskItems = state.taskItems.filter((row) => !doomed.has(row.id))
        state.taskComments = state.taskComments.filter((row) => !doomed.has(row.taskId))
        return json(res, { ok: true })
      }
      return json(res, { error: 'Method not allowed' }, 405)
    }
    if (segments[0] !== 'tasks') return json(res, { error: 'Not Found' }, 404)
    const sub = segments[1]
    if (sub === 'evening') {
      const day = url.searchParams.get('date')
      if (!isTaskCalendarDate(day)) return json(res, { error: 'Invalid day' }, 400)
      const dateAfter = (offset) =>
        new Date(Date.parse(day) + offset * 86400000).toISOString().slice(0, 10)
      const tomorrow = dateAfter(1)
      refreshTaskBlockers()
      const { fixtureCommitments } = await import('./fixtures/commitments.js')
      state.commitments ??= fixtureCommitments()
      const promises = state.commitments.filter((item) => item.status === 'open')
      const open = state.taskItems.filter(
        (item) => item.kind === 'task' && !item.completedAt && item.dueDate,
      )
      const reminders = [
        ...open.map((task) => ({ title: task.content, date: task.dueDate })),
        ...promises.map((item) => ({ title: item.quote, date: item.dueOn })),
      ]
        .filter((item) => item.date >= tomorrow && item.date <= dateAfter(7))
        .sort((a, b) => a.date.localeCompare(b.date))
      return json(res, {
        completed: state.taskItems.filter((item) => item.completedAt?.slice(0, 10) === day).length,
        cleared: state.archived.size,
        outstanding: promises.length,
        reminder:
          reminders.find((item) => /bill|invoice|payment/i.test(item.title)) ??
          reminders[0] ??
          null,
        reserved: open
          .filter((task) => task.dueTime && [day, tomorrow].includes(task.dueDate))
          .map(({ dueDate, dueTime, durationMinutes }) => ({ dueDate, dueTime, durationMinutes })),
        candidates: open
          .filter(
            (task) =>
              task.dueDate <= tomorrow &&
              !task.dueTime &&
              !task.recurrence &&
              !task.blockedBy.length,
          )
          .sort((a, b) => a.priority - b.priority || a.dueDate.localeCompare(b.dueDate))
          .slice(0, 50)
          .map(({ id, content, dueDate, durationMinutes }) => ({
            id,
            content,
            dueDate,
            durationMinutes,
          })),
      })
    }
    if (sub === 'todoist') {
      // Todoist sync (cookie-web-tasks/src/todoistSettings.js + todoistSync.js)
      // with the fixture standing in for Todoist: any token but "bad-token"
      // connects a fixture account, and each sync mirrors the same small
      // workspace — one project with a section, two tasks under it and one
      // Inbox task — upserting by todoistId the way the Worker does. A task
      // completed here stays completed across a sync: the Worker tells
      // Todoist about it (todoistPush.js), which then stops listing it as
      // open.
      const emptyTodoist = () => ({
        configured: true,
        connected: false,
        enabled: false,
        email: null,
        tokenHint: '',
        timeZone: null,
        lastSyncedAt: null,
        lastSyncStatus: null,
        lastSyncError: null,
        lastSyncSummary: null,
      })
      const connected = state.todoist?.connected ? state.todoist : null
      if (segments.length === 3 && segments[2] === 'sync') {
        if (req.method !== 'POST') return json(res, { error: 'Method not allowed' }, 405)
        if (!connected) return json(res, { error: 'Connect Todoist first' }, 404)
        const upsertProject = (todoistId, name) => {
          let project = state.projects.find((row) => row.todoistId === todoistId)
          if (!project) {
            project = {
              id: randomUUID(),
              parentId: null,
              name,
              description: null,
              createdAt: new Date().toISOString(),
              todoistId,
            }
            state.projects.push(project)
          }
          project.name = name
          return project
        }
        const upsertItem = (todoistId, fields) => {
          let item = state.taskItems.find((row) => row.todoistId === todoistId)
          if (!item) {
            item = {
              id: randomUUID(),
              kind: 'task',
              parentId: null,
              description: null,
              dueDate: null,
              dueTime: null,
              timeZone: null,
              labels: [],
              priority: 4,
              recurrence: null,
              todayPosition: null,
              completedAt: null,
              createdAt: new Date().toISOString(),
              todoistId,
            }
            state.taskItems.push(item)
          }
          Object.assign(item, fields)
          return item
        }
        const work = upsertProject('td-project-1', 'Todoist Work')
        upsertItem('td-task-1', {
          projectId: work.id,
          content: 'Write the quarterly report',
          priority: 1,
          labels: ['reports'],
          position: 1,
        })
        upsertItem('section:td-section-1', {
          kind: 'divider',
          projectId: work.id,
          content: 'Next up',
          position: 2,
        })
        upsertItem('td-task-2', {
          projectId: work.id,
          content: 'Book the team lunch',
          position: 3,
        })
        upsertItem('td-task-3', {
          projectId: null,
          content: 'Reply to the landlord',
          dueDate: new Date().toISOString().slice(0, 10),
          position: 1,
        })
        if (!state.taskLabels.some((row) => row.name === 'reports')) {
          state.taskLabels.push({
            id: randomUUID(),
            name: 'reports',
            color: '#64748b',
            createdAt: new Date().toISOString(),
          })
        }
        state.todoist = {
          ...connected,
          lastSyncedAt: new Date().toISOString(),
          lastSyncStatus: 'ok',
          lastSyncError: null,
          lastSyncSummary: {
            projects: 1,
            sections: 1,
            tasks: 3,
            completed: 0,
            removed: 0,
            skipped: 0,
            pushed: 0,
          },
        }
        return json(res, { todoist: state.todoist })
      }
      if (segments.length !== 2) return json(res, { error: 'Not Found' }, 404)
      if (req.method === 'GET') return json(res, { todoist: connected ?? emptyTodoist() })
      if (req.method === 'DELETE') {
        if (!connected) return json(res, { error: 'Todoist is not connected' }, 404)
        state.todoist = null
        return json(res, { ok: true })
      }
      if (req.method !== 'PUT') return json(res, { error: 'Method not allowed' }, 405)
      const body = await readBody(req)
      const hasToken = Object.hasOwn(body, 'token')
      const hasEnabled = Object.hasOwn(body, 'enabled')
      // What a run mirrors, switched separately (Settings > Tasks > Todoist).
      const hasSyncTasks = Object.hasOwn(body, 'syncTasks')
      if (!hasToken && !hasEnabled && !hasSyncTasks) {
        return json(res, { error: 'A token or an enabled flag is required' }, 400)
      }
      if (hasToken) {
        const token = String(body.token ?? '').trim()
        if (!token || /\s/.test(token)) {
          return json(res, { error: 'That does not look like a Todoist API token' }, 400)
        }
        if (token === 'bad-token') return json(res, { error: 'Todoist rejected that token' }, 400)
        state.todoist = {
          ...emptyTodoist(),
          ...connected,
          connected: true,
          enabled: hasEnabled ? Boolean(body.enabled) : (connected?.enabled ?? true),
          email: 'person@example.com',
          tokenHint: token.slice(-4),
          timeZone: 'Europe/London',
          lastSyncStatus: null,
          lastSyncError: null,
        }
        return json(res, { todoist: state.todoist })
      }
      if (!connected) return json(res, { error: 'Connect Todoist first' }, 404)
      state.todoist = { ...connected }
      if (hasEnabled) state.todoist.enabled = Boolean(body.enabled)
      if (hasSyncTasks) state.todoist.syncTasks = Boolean(body.syncTasks)
      return json(res, { todoist: state.todoist })
    }
    if (sub === 'refresh') {
      // No enricher Worker locally: pretend the digest rebuild succeeded so
      // the refresh control still exercises its real path.
      return json(res, { ok: true })
    }
    if (sub === 'image-upload') {
      // Like the real Worker: a private-store URL the browser cannot load
      // directly, so the editor has to ask the API for the bytes (below).
      return json(res, {
        url: `https://fixture.private.blob.vercel-storage.com/documents/fixture-user/${randomUUID()}.png`,
      })
    }
    if (sub === 'document-image-content') {
      const requested = new URL(req.url, 'http://localhost').searchParams.get('url') ?? ''
      if (!requested.startsWith('https://fixture.private.blob.vercel-storage.com/documents/'))
        return json(res, { error: 'Image not found' }, 404)
      // Any stored image reads back as this 1x1 PNG.
      res.statusCode = 200
      res.setHeader('Content-Type', 'image/png')
      res.end(
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
          'base64',
        ),
      )
      return
    }
    if (sub === 'interests') {
      state.interests ??= ['Cloudflare Workers', 'Vue', 'self-hosting']
      if (req.method === 'PUT') {
        const body = await readBody(req)
        state.interests = Array.isArray(body.interests) ? body.interests : []
      }
      return json(res, { interests: state.interests })
    }
    if (sub === 'enrichment-settings') {
      state.enrichmentSettings ??= {
        model: 'gpt-6-luna',
        schedule: {
          enabled: true,
          days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
          startHour: 9,
          endHour: 19,
          intervalHours: 1,
          timezone: 'Europe/London',
        },
      }
      if (req.method === 'PUT') {
        const body = await readBody(req)
        state.enrichmentSettings = body.enrichmentSettings
      }
      return json(res, { enrichmentSettings: state.enrichmentSettings })
    }
    if (sub === 'daily-note-seed') {
      state.dailyNoteSeed ??= []
      if (req.method === 'PUT') {
        const body = await readBody(req)
        state.dailyNoteSeed = Array.isArray(body.blocks) ? body.blocks : []
      }
      return json(res, { blocks: state.dailyNoteSeed })
    }
    if (sub) return json(res, { error: 'Not Found' }, 404)
    if (req.method === 'POST') {
      // Completing/rescheduling a task: pretend the Tasks-app update succeeded.
      return json(res, { ok: true })
    }
    return json(res, fixtureTasksPayload())
  }

  // cookie-web-labels: /labels, /labels/rules and /categories
  const handleWorkerLabelsApi = async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const segments = url.pathname.split('/').filter(Boolean)
    const state = fixtureMailboxState(req, res)
    if (segments[0] === 'categories' && segments.length === 1) {
      const categories = ensureStubCategories(state)
      if (req.method === 'GET') return json(res, { categories })
      const body = await readBody(req)
      if (req.method === 'POST') {
        const category = {
          id: randomUUID(),
          name: body.name,
          color: body.color,
          description: body.description || null,
          notifications_enabled: true,
          message_count: 0,
        }
        categories.push(category)
        return json(res, { category }, 201)
      }
      const category = categories.find((item) => item.id === body.id)
      if (!category) return json(res, { error: 'Category not found' }, 404)
      if (req.method === 'PATCH') {
        if (Object.hasOwn(body, 'name')) category.name = body.name
        if (Object.hasOwn(body, 'color')) category.color = body.color
        if (Object.hasOwn(body, 'description')) category.description = body.description || null
        if (Object.hasOwn(body, 'notifications_enabled')) {
          category.notifications_enabled = body.notifications_enabled
        }
        for (const assigned of state.messageCategories.values()) {
          if (assigned?.id === category.id) Object.assign(assigned, category)
        }
        return json(res, { category })
      }
      if (req.method === 'DELETE') {
        state.categories = categories.filter((item) => item.id !== body.id)
        const { fixtureEmails } = await import('./fixtures/emails.js')
        for (const email of fixtureEmails()) {
          const assigned = state.messageCategories.has(email.id)
            ? state.messageCategories.get(email.id)
            : email.category
          if (assigned?.id === body.id) state.messageCategories.set(email.id, null)
        }
        return json(res, { ok: true })
      }
      return json(res, { error: 'Method not allowed' }, 405)
    }
    if (segments[0] !== 'labels') return json(res, { error: 'Not Found' }, 404)
    if (segments[1] === 'rules') {
      if (segments[2] === 'preview' && req.method === 'POST') {
        const { previewFixtureRule } = await import('./rulePreview.js')
        return json(
          res,
          previewFixtureRule(await readBody(req), state, await ensureStubLabels(state)),
        )
      }
      const { actionsFromLegacy, legacyColumns, parseActions, unownedError, validTimeZone } =
        await import('./ruleActions.js')
      // Rules made before actions existed (or by older fixtures) get theirs
      // from the legacy pair when they are read.
      const present = (rule) => {
        const actions = rule.actions ?? actionsFromLegacy(rule.action, rule.label_id)
        return { ...rule, actions, time_zone: rule.time_zone ?? 'UTC' }
      }
      if (req.method === 'GET') return json(res, { rules: state.rules.map(present) })
      const body = await readBody(req)
      const known = async () => ({
        labelIds: new Set((await ensureStubLabels(state)).map((label) => label.id)),
        categoryIds: new Set(ensureStubCategories(state).map((category) => category.id)),
      })
      const badTimeZone = () =>
        json(res, { error: 'time_zone must be an IANA time zone name' }, 400)
      if (req.method === 'POST') {
        const kind = body.kind === 'ai' ? 'ai' : 'conditions'
        let actions
        if (Object.hasOwn(body, 'actions')) {
          const parsed = parseActions(body.actions, await known())
          if (parsed.error) return json(res, { error: parsed.error }, parsed.status)
          actions = parsed.actions
        } else {
          const action = ['apply_label', 'mark_done'].includes(body.action)
            ? body.action
            : 'apply_label'
          const labelId = body.label_id || null
          if ((action === 'apply_label' && !labelId) || (action === 'mark_done' && labelId)) {
            return json(
              res,
              {
                error:
                  'A valid action (with label_id for apply_label) and either 1-10 valid conditions or an AI prompt (max 500 chars) are required',
              },
              400,
            )
          }
          actions = actionsFromLegacy(action, labelId)
          const unowned = unownedError(actions, await known())
          if (unowned) return json(res, { error: unowned.error }, unowned.status)
        }
        const timeZone = Object.hasOwn(body, 'time_zone') ? validTimeZone(body.time_zone) : 'UTC'
        if (!timeZone) return badTimeZone()
        const rule = {
          id: `stub-rule-${randomUUID()}`,
          name: body.name ?? null,
          ...legacyColumns(actions),
          actions,
          time_zone: timeZone,
          kind,
          prompt: kind === 'ai' ? (body.prompt ?? null) : null,
          match_type: body.match_type || 'all',
          enabled: body.enabled ?? true,
          conditions:
            kind === 'ai'
              ? []
              : body.conditions.map((condition, i) => ({ ...condition, position: i })),
        }
        state.rules.push(rule)
        return json(res, { rule }, 201)
      }
      const index = state.rules.findIndex((rule) => rule.id === body.id)
      if (index === -1) return json(res, { error: 'Rule not found' }, 404)
      if (req.method === 'DELETE') {
        state.rules.splice(index, 1)
        return json(res, { ok: true })
      }
      if (req.method === 'PATCH') {
        const current = present(state.rules[index])
        // body.id repeats the rule's own id, so spreading it changes nothing.
        const rule = { ...current, ...body }
        // Matches the real handler: actions replace the stored ones when
        // present, and a legacy action/label_id is translated into them. A
        // body with neither keeps what the rule has.
        if (Object.hasOwn(body, 'actions')) {
          const parsed = parseActions(body.actions, await known())
          if (parsed.error) return json(res, { error: parsed.error }, parsed.status)
          rule.actions = parsed.actions
        } else if (Object.hasOwn(body, 'action') || Object.hasOwn(body, 'label_id')) {
          const invalid = () => json(res, { error: 'id and a valid rule update are required' }, 400)
          const hasAction = Object.hasOwn(body, 'action')
          const hasLabelId = Object.hasOwn(body, 'label_id')
          if (hasAction && !['apply_label', 'mark_done'].includes(body.action)) return invalid()
          if (hasLabelId && !body.label_id) return invalid()
          const action = hasAction ? body.action : current.action
          // mark_done clears any label the rule carried.
          const labelId =
            action === 'mark_done' ? null : hasLabelId ? body.label_id : current.label_id
          if ((action === 'apply_label' && !labelId) || (action === 'mark_done' && hasLabelId)) {
            return json(
              res,
              { error: 'apply_label requires label_id; mark_done cannot set one' },
              400,
            )
          }
          rule.actions = actionsFromLegacy(action, labelId)
          const unowned = unownedError(rule.actions, await known())
          if (unowned) return json(res, { error: unowned.error }, unowned.status)
        }
        if (Object.hasOwn(body, 'time_zone')) {
          const timeZone = validTimeZone(body.time_zone)
          if (!timeZone) return badTimeZone()
          rule.time_zone = timeZone
        }
        Object.assign(rule, legacyColumns(rule.actions))
        // An AI rule keeps a prompt and no conditions (and vice versa), and
        // conditions are renumbered whenever they are replaced.
        if (rule.kind === 'ai') {
          rule.conditions = []
        } else {
          rule.kind = 'conditions'
          rule.prompt = null
          rule.conditions = (rule.conditions ?? []).map((condition, i) => ({
            ...condition,
            position: i,
          }))
        }
        state.rules[index] = rule
        return json(res, { rule })
      }
      return json(res, { error: 'Method not allowed' }, 405)
    }
    if (segments.length > 1) return json(res, { error: 'Not Found' }, 404)
    const labels = await ensureStubLabels(state)
    if (req.method === 'POST') {
      const body = await readBody(req)
      const label = {
        id: `stub-label-${Date.now()}`,
        name: body.name,
        color: body.color,
        kind: 'user',
        description: body.description || null,
        auto_apply: true,
        message_count: 0,
      }
      labels.push(label)
      return json(res, { label }, 201)
    }
    if (req.method === 'DELETE') {
      const body = await readBody(req)
      state.labels = labels.filter((l) => l.id !== body.id)
      return json(res, { ok: true })
    }
    if (req.method === 'PATCH') {
      const body = await readBody(req)
      const label = labels.find((item) => item.id === body.id)
      if (label && Object.hasOwn(body, 'name')) label.name = body.name
      if (label && Object.hasOwn(body, 'auto_apply')) label.auto_apply = body.auto_apply
      return json(res, { label })
    }
    return json(res, { labels })
  }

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

  // cookie-web-automations: the person's automations and their runs
  // (Cookie-Worker/workers/cookie-web-automations). An automation is a name,
  // an AI Task (`instruction`) and a cron trigger read in its own time zone,
  // refused with the Worker's own words for the mistakes the tests make.
  // Nothing here runs on a schedule: a run happens only through
  // POST /automations/run, and the model is stood in for by the AI Task's
  // words: "overdue" moves overdue tasks the way the Worker's job does (today
  // is the date in the automation's zone, and a Todoist mirror is left alone
  // while the connection syncs tasks), "Todoist" syncs the fixture account
  // and "AI Today" rebuilds it.
  //
  // The two automations Cookie sets up itself are listed after the person's
  // own: one for a connected Todoist account and one for AI Today (the
  // fixture mailbox is the owner). They start on the Worker's schedules, can
  // be changed like any other, and cannot be deleted.
  const MAX_AUTOMATIONS = 20
  const KEPT_BY_COOKIE = 'Cookie sets this automation up itself. Switch it off instead.'
  const CRON_DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
  class FixtureTriggerError extends Error {}
  // The numbers one cron field names, as the Worker's schedule.js reads them.
  const cronField = (field, name, min, max, words = []) => {
    const refuse = () => new FixtureTriggerError(`The ${name} "${field}" is not a cron value`)
    const number = (text) => {
      if (words.includes(text)) return min + words.indexOf(text)
      if (!/^\d{1,2}$/.test(text)) throw refuse()
      return Number(text)
    }
    const values = new Set()
    for (const part of field.split(',')) {
      const [range, stepText, ...rest] = part.split('/')
      if (rest.length || stepText === '') throw refuse()
      const step = stepText === undefined ? 1 : number(stepText)
      let [low, high] = [min, max]
      if (range !== '*') {
        const ends = range.split('-')
        if (ends.length > 2) throw refuse()
        low = number(ends[0])
        high = ends.length === 2 ? number(ends[1]) : stepText === undefined ? low : max
      }
      if (step < 1 || low < min || high > max || low > high) throw refuse()
      for (let value = low; value <= high; value += step) values.add(value)
    }
    return values
  }
  const parseFixtureCron = (expression) => {
    const fields = expression.split(' ')
    if (fields.length !== 5) {
      throw new FixtureTriggerError(
        'A schedule is five cron fields: minute, hour, day of month, month and day of week',
      )
    }
    const [minute, hour, dayOfMonth, month, dayOfWeek] = fields
    if (!/^\d{1,2}$/.test(minute) || Number(minute) > 59) {
      throw new FixtureTriggerError(
        'The minute must be one number from 0 to 59: an automation runs at most once an hour',
      )
    }
    return {
      minute: Number(minute),
      hours: cronField(hour, 'hour', 0, 23),
      daysOfMonth: cronField(dayOfMonth, 'day of the month', 1, 31),
      months: cronField(month, 'month', 1, 12),
      daysOfWeek: new Set(
        [...cronField(dayOfWeek, 'day of the week', 0, 7, CRON_DAYS)].map((day) => day % 7),
      ),
      anyDayOfMonth: dayOfMonth.startsWith('*'),
      anyDayOfWeek: dayOfWeek.startsWith('*'),
    }
  }
  // The first instant after now that the trigger falls on: the first minute
  // whose wall clock shows the cron minute, then forward an hour at a time.
  // Close enough for a "Next run" line; the Worker also handles clock
  // changes exactly.
  const fixtureNextRun = (trigger, after = new Date()) => {
    const cron = parseFixtureCron(trigger.expression)
    const format = new Intl.DateTimeFormat('en-CA', {
      timeZone: trigger.timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23',
    })
    const wall = (instant) =>
      Object.fromEntries(
        format
          .formatToParts(instant)
          .filter((part) => part.type !== 'literal')
          .map((part) => [part.type, Number(part.value)]),
      )
    let instant = Math.floor(after.getTime() / 60_000) * 60_000 + 60_000
    for (let step = 0; step < 60 && wall(instant).minute !== cron.minute; step += 1) {
      instant += 60_000
    }
    // Four years and a day reaches 29 February from any date.
    for (let step = 0; step < (4 * 366 + 1) * 24; step += 1, instant += 3_600_000) {
      const { year, month, day, hour } = wall(instant)
      const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay()
      const dayOfMonth = cron.daysOfMonth.has(day)
      const dayOfWeek = cron.daysOfWeek.has(weekday)
      const runs =
        cron.anyDayOfMonth || cron.anyDayOfWeek ? dayOfMonth && dayOfWeek : dayOfMonth || dayOfWeek
      if (cron.months.has(month) && runs && cron.hours.has(hour)) {
        return new Date(instant).toISOString()
      }
    }
    throw new FixtureTriggerError('That schedule never falls on a real date')
  }
  const isFixtureEventTrigger = (trigger) => trigger?.type === 'event'
  const isFixtureChainTrigger = (trigger) =>
    isFixtureEventTrigger(trigger) && trigger?.event === 'automation_succeeded'
  const fixtureTrigger = (input) => {
    if (input?.type === 'event') {
      const timeZone = String(input.timeZone ?? '').trim()
      try {
        new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'invalid' })
      } catch {
        throw new FixtureTriggerError(
          'trigger.timeZone must be an IANA time zone such as Europe/London',
        )
      }
      if (input.event === 'automation_succeeded') {
        const sourceAutomationId = String(input.sourceAutomationId ?? '').trim()
        if (!sourceAutomationId) {
          throw new FixtureTriggerError('Choose the automation that triggers this one')
        }
        return {
          type: 'event',
          event: 'automation_succeeded',
          sourceAutomationId,
          timeZone,
        }
      }
      if (input.event !== 'email_received') {
        throw new FixtureTriggerError(
          'trigger.event must be email_received or automation_succeeded',
        )
      }
      const trigger = { type: 'event', event: 'email_received', timeZone }
      const from = String(input.from ?? '').trim()
      const subject = String(input.subject ?? '').trim()
      const label = String(input.label ?? '').trim()
      if (from) trigger.from = from
      if (subject) trigger.subject = subject
      if (label) trigger.label = label
      return trigger
    }
    const expression = String(input?.expression ?? '')
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .join(' ')
    if (input?.type !== 'cron' || !expression) {
      throw new FixtureTriggerError('trigger must be a cron schedule')
    }
    const timeZone = String(input.timeZone ?? '').trim()
    try {
      new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'invalid' })
    } catch {
      throw new FixtureTriggerError(
        'trigger.timeZone must be an IANA time zone such as Europe/London',
      )
    }
    const trigger = { type: 'cron', expression, timeZone }
    fixtureNextRun(trigger)
    return trigger
  }
  const validateFixtureChain = (state, selfId, sourceAutomationId) => {
    if (selfId && sourceAutomationId === selfId) {
      throw new FixtureTriggerError('An automation cannot trigger itself')
    }
    const byId = new Map(state.automations.map((row) => [row.id, row.trigger]))
    if (!byId.has(sourceAutomationId)) {
      throw new FixtureTriggerError('The selected automation could not be found')
    }
    const visited = new Set(selfId ? [selfId] : [])
    let current = sourceAutomationId
    let depth = 0
    while (current) {
      if (visited.has(current)) {
        throw new FixtureTriggerError('That would create a loop between automations')
      }
      visited.add(current)
      depth += 1
      if (depth > 5) {
        throw new FixtureTriggerError('Automations can be chained at most 5 steps deep')
      }
      const trigger = byId.get(current)
      current = isFixtureChainTrigger(trigger) ? trigger.sourceAutomationId : null
    }
  }
  const cleanName = (value) =>
    String(value ?? '')
      .trim()
      .slice(0, 120)
  const cleanInstruction = (value) => {
    const text = String(value ?? '').trim()
    return text && text.length <= 2000 ? text : null
  }
  const INSTRUCTION_RULE = 'instruction must be 1 to 2000 characters'
  const MCP_SERVERS_RULE = 'mcpServers must be a list of servers from Connections'
  const COOKIE_MCP_RULE = 'useCookieMcp must be a boolean'
  // The MCP connections a request gives an automation, each once: Todoist
  // plus any custom MCP servers the fixture session added.
  const fixtureMcpServers = (value, state) => {
    if (!Array.isArray(value)) return null
    const customIds = new Set((state?.customMcpServers ?? []).map((row) => row.id))
    return value.every((id) => id === 'todoist' || customIds.has(id)) ? [...new Set(value)] : null
  }
  const SYSTEM_JOBS = {
    todoist_sync: {
      id: 'system-todoist-sync',
      name: 'Todoist Sync',
      instruction: 'Sync my Todoist account with Cookie.',
      expression: '0 7-20 * * *',
    },
    ai_today: {
      id: 'system-ai-today',
      name: 'AI Today Refresh',
      instruction: 'Rebuild AI Today.',
      expression: '0 9-19 * * *',
    },
    news_picks: {
      id: 'system-news-picks',
      name: 'News Picks',
      instruction: 'Refresh my news picks.',
      expression: '0 * * * *',
    },
  }
  // Added once there is a reason for it and kept as the person changes it;
  // the Todoist one goes with the connection.
  const fixtureSystemAutomations = (state) => {
    state.systemAutomations ??= {}
    const wanted = [...(state.todoist?.connected ? ['todoist_sync'] : []), 'ai_today', 'news_picks']
    for (const handler of Object.keys(state.systemAutomations)) {
      if (!wanted.includes(handler)) delete state.systemAutomations[handler]
    }
    for (const handler of wanted) {
      if (state.systemAutomations[handler]) continue
      const job = SYSTEM_JOBS[handler]
      const timeZone =
        handler === 'todoist_sync' ? state.todoist.timeZone || 'Europe/London' : 'Europe/London'
      const trigger = { type: 'cron', expression: job.expression, timeZone }
      // News Picks starts switched off.
      const enabled =
        handler === 'todoist_sync' ? state.todoist.enabled !== false : handler === 'ai_today'
      state.systemAutomations[handler] = {
        id: job.id,
        name: job.name,
        handler,
        instruction: job.instruction,
        trigger,
        enabled,
        nextRunAt: enabled ? fixtureNextRun(trigger) : null,
        createdAt: '2026-01-01T00:00:00.000Z',
        system: true,
      }
    }
    return wanted.map((handler) => state.systemAutomations[handler])
  }
  // Runs another fixture route for the same session and hands back its
  // answer, the way the Worker's jobs call cookie-web-tasks.
  const callTasksFixture = async (req, method, path) => {
    let status = 200
    let raw = ''
    const answer = {
      get statusCode() {
        return status
      },
      set statusCode(value) {
        status = value
      },
      setHeader() {},
      end(chunk = '') {
        raw = String(chunk)
      },
    }
    const call = { url: path, method, headers: req.headers, async *[Symbol.asyncIterator]() {} }
    await handleWorkerTasksApi(call, answer)
    return { status, body: raw ? JSON.parse(raw) : null }
  }
  const counted = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`
  // The overdue job: today is the date in the automation's own zone.
  const rescheduleOverdue = (state, automation) => {
    // en-CA writes a date as YYYY-MM-DD.
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: automation.trigger.timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date())
    const overdue = state.taskItems.filter(
      (item) =>
        item.kind !== 'divider' && !item.completedAt && item.dueDate && item.dueDate < today,
    )
    const syncsTasks = Boolean(state.todoist?.connected) && state.todoist.syncTasks !== false
    const mirrored = overdue.filter((item) => item.todoistId && syncsTasks)
    const own = overdue.filter((item) => !mirrored.includes(item))
    for (const item of own) item.dueDate = today
    const moved = own.length
      ? `I moved ${counted(own.length, 'overdue task')} to today.`
      : 'Nothing was overdue.'
    if (!mirrored.length) return moved
    const left = mirrored.length === 1 ? 'it is' : 'they are'
    return `${moved} I left ${counted(mirrored.length, 'Todoist task')} as ${left}.`
  }
  const previewOverdue = (state, automation) => {
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: automation.trigger.timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date())
    const overdue = state.taskItems.filter(
      (item) =>
        item.kind !== 'divider' && !item.completedAt && item.dueDate && item.dueDate < today,
    )
    const syncsTasks = Boolean(state.todoist?.connected) && state.todoist.syncTasks !== false
    const mirrored = overdue.filter((item) => item.todoistId && syncsTasks)
    const own = overdue.filter((item) => !mirrored.includes(item))
    const lead = own.length
      ? `Would move ${counted(own.length, 'overdue task')} to today (${today}).`
      : 'Nothing is overdue, so no tasks would be moved.'
    if (!mirrored.length) return lead
    const left = mirrored.length === 1 ? 'it is' : 'they are'
    return `${lead} Would leave ${counted(mirrored.length, 'Todoist task')} as ${left}.`
  }
  const dryRunAutomationFixture = (state, automation, automationId) => {
    const task = automation.instruction.toLowerCase()
    const said = []
    const logs = []
    const plannedActions = []
    if (task.includes('overdue')) {
      const preview = previewOverdue(state, automation)
      said.push(preview)
      logs.push({ tool: 'cookie_reschedule_overdue_tasks', failed: false, simulated: true })
      plannedActions.push({
        tool: 'cookie_reschedule_overdue_tasks',
        arguments: {},
        preview,
      })
    }
    if (task.includes('todoist')) {
      said.push('Would sync your Todoist account with Cookie.')
      logs.push({ tool: 'cookie_sync_todoist', failed: false, simulated: true })
      plannedActions.push({ tool: 'cookie_sync_todoist', arguments: {} })
    }
    if (task.includes('ai today')) {
      said.push('Would rebuild AI Today.')
      logs.push({ tool: 'cookie_refresh_ai_today', failed: false, simulated: true })
      plannedActions.push({ tool: 'cookie_refresh_ai_today', arguments: {} })
    }
    if (task.includes('news picks')) {
      said.push('Would refresh your news picks.')
      logs.push({ tool: 'cookie_refresh_news_picks', failed: false, simulated: true })
      plannedActions.push({ tool: 'cookie_refresh_news_picks', arguments: {} })
    }
    if (!said.length) said.push('Would make no changes.')
    const nowIso = new Date().toISOString()
    const chainedAutomations = automationId
      ? state.automations
          .filter(
            (row) =>
              row.enabled &&
              isFixtureChainTrigger(row.trigger) &&
              row.trigger.sourceAutomationId === automationId,
          )
          .map((row) => ({ id: row.id, name: row.name }))
      : []
    const details = {
      output: '',
      logs,
      plannedActions,
      model: 'gpt-6-luna',
      inputs: {
        instruction: automation.instruction,
        trigger: 'dry_run',
        timeZone: automation.trigger?.timeZone,
        connections: automation.useCookieMcp === false ? [] : ['Cookie'],
      },
    }
    if (chainedAutomations.length) details.chainedAutomations = chainedAutomations
    return {
      dryRun: true,
      automationId,
      automationName: automation.name,
      trigger: 'dry_run',
      status: 'succeeded',
      summary: said.join(' '),
      model: 'gpt-6-luna',
      startedAt: nowIso,
      finishedAt: nowIso,
      details,
    }
  }
  // What the model would do with the AI Task, worked out from its words.
  const runAutomation = async (req, state, automation, depth = 0) => {
    const task = automation.instruction.toLowerCase()
    const said = []
    const logs = []
    let failed = false
    if (task.includes('overdue')) {
      said.push(rescheduleOverdue(state, automation))
      logs.push({ tool: 'cookie_reschedule_overdue_tasks', failed: false })
    }
    if (task.includes('todoist')) {
      const sync = await callTasksFixture(req, 'POST', '/tasks/todoist/sync')
      if (sync.status === 200) {
        const { tasks = 0, projects = 0 } = sync.body.todoist.lastSyncSummary ?? {}
        said.push(
          `I synced ${counted(tasks, 'task')} and ${counted(projects, 'project')} from Todoist.`,
        )
      } else {
        failed = true
        said.push(`The Todoist sync failed: ${sync.body?.error ?? 'Todoist did not answer.'}`)
      }
      logs.push({ tool: 'cookie_sync_todoist', failed })
    }
    if (task.includes('ai today')) {
      said.push('I rebuilt AI Today.')
      logs.push({ tool: 'cookie_refresh_ai_today', failed: false })
    }
    if (task.includes('news picks')) {
      said.push('Picked 8 stories.')
      logs.push({ tool: 'cookie_refresh_news_picks', failed: false })
    }
    if (!said.length) said.push('I read your tasks and found nothing that needed doing.')
    const run = {
      id: randomUUID(),
      automationId: automation.id,
      automationName: automation.name,
      trigger: 'manual',
      status: failed ? 'failed' : 'succeeded',
      summary: said.join(' '),
      model: 'gpt-6-luna',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
    }
    state.automationRuns.unshift({
      ...run,
      details: {
        output: '',
        logs,
        model: 'gpt-6-luna',
        inputs: {
          instruction: automation.instruction,
          trigger: 'manual',
          timeZone: automation.trigger?.timeZone,
          connections: automation.useCookieMcp === false ? [] : ['Cookie'],
        },
      },
    })
    if (!failed && depth < 5) {
      const followers = state.automations.filter(
        (row) =>
          row.enabled &&
          isFixtureChainTrigger(row.trigger) &&
          row.trigger.sourceAutomationId === automation.id,
      )
      for (const child of followers) {
        await runAutomation(req, state, child, depth + 1)
      }
    }
    return run
  }
  // At most five runs per automation and thirty in all, newest first.
  const listedRuns = (state) => {
    const seen = new Map()
    return state.automationRuns
      .filter((run) => {
        const count = (seen.get(run.automationId) ?? 0) + 1
        seen.set(run.automationId, count)
        return count <= 5
      })
      .slice(0, 30)
      .map(({ details: _details, ...run }) => run)
  }
  // The MCP connection routes of cookie-web-automations (src/mcpConnections.js).
  // Todoist is the one server, and it offers an OAuth sign-in. No service is
  // reached: the sign-in address leads straight back to the connection page
  // with a code, as Todoist would send the person back after they agree.
  const FIXTURE_MCP_TOOLS = [
    {
      name: 'find-tasks',
      title: '',
      description: 'Finds tasks by text, project or date.',
      readOnly: true,
    },
    { name: 'add-tasks', title: '', description: 'Adds tasks to a project.', readOnly: false },
    { name: 'complete-tasks', title: '', description: 'Completes tasks.', readOnly: false },
  ]
  const FIXTURE_CUSTOM_MCP_TOOLS = [
    {
      name: 'search-docs',
      title: 'Search docs',
      description: 'Searches documentation.',
      readOnly: true,
    },
  ]
  const handleWorkerMcpConnectionsApi = async (req, res, url, state) => {
    state.customMcpServers ??= []
    const connection = (server) => {
      const saved = state.mcpConnections[server]
      return {
        server: 'todoist',
        name: 'Todoist',
        url: 'https://ai.todoist.net/mcp',
        configured: true,
        auth: 'oauth',
        connected: Boolean(saved?.connectedAt),
        connectedAt: saved?.connectedAt ?? null,
        tools: saved?.connectedAt ? FIXTURE_MCP_TOOLS : null,
        toolsError: null,
      }
    }
    const customConnection = (custom) => {
      const saved = state.mcpConnections[custom.id]
      const isConnected = custom.auth === 'none' || Boolean(saved?.connectedAt)
      return {
        server: custom.id,
        name: custom.name,
        url: custom.url,
        custom: true,
        configured: true,
        auth: custom.auth,
        connected: isConnected,
        connectedAt: saved?.connectedAt ?? null,
        tools: isConnected ? FIXTURE_CUSTOM_MCP_TOOLS : null,
        toolsError: null,
      }
    }
    if (url.pathname === '/mcp-connections/custom') {
      const body = await readBody(req)
      if (req.method === 'POST') {
        const rawUrl = String(body.url ?? '').trim()
        let parsed
        try {
          parsed = new URL(rawUrl)
        } catch {
          return json(res, { error: 'Enter a valid public https:// MCP server address.' }, 400)
        }
        if (
          parsed.protocol !== 'https:' ||
          parsed.username ||
          parsed.password ||
          !parsed.hostname.includes('.') ||
          parsed.hostname.endsWith('.local') ||
          parsed.hostname.endsWith('.localhost')
        ) {
          return json(res, { error: 'Enter a valid public https:// MCP server address.' }, 400)
        }
        parsed.hash = ''
        const normalizedUrl = parsed.href
        if (state.customMcpServers.some((row) => row.url === normalizedUrl)) {
          return json(res, { error: 'This MCP server is already added.' }, 409)
        }
        const name =
          String(body.name ?? '')
            .trim()
            .slice(0, 80) || parsed.hostname.replace(/^(?:www|mcp)\./i, '')
        const id = `mcp_${randomUUID().replaceAll('-', '').slice(0, 8)}`
        const auth = parsed.pathname.includes('token') ? 'token' : 'none'
        const created = { id, name, url: normalizedUrl, auth }
        state.customMcpServers.push(created)
        return json(res, { connection: customConnection(created) }, 201)
      }
      if (req.method === 'DELETE') {
        const before = state.customMcpServers.length
        state.customMcpServers = state.customMcpServers.filter((row) => row.id !== body.server)
        if (state.customMcpServers.length === before) {
          return json(res, { error: 'Unknown server' }, 404)
        }
        delete state.mcpConnections[body.server]
        return json(res, { ok: true })
      }
      return json(res, { error: 'Method not allowed' }, 405)
    }
    if (url.pathname === '/mcp-connections' && req.method === 'GET') {
      const server = url.searchParams.get('server')
      if (server === null) {
        const { connected } = connection('todoist')
        return json(res, {
          connections: [
            { server: 'cookie', name: 'Cookie', connected: true },
            { server: 'todoist', name: 'Todoist', connected },
            ...state.customMcpServers.map((custom) => ({
              server: custom.id,
              name: custom.name,
              url: custom.url,
              custom: true,
              auth: custom.auth,
              connected:
                custom.auth === 'none' || Boolean(state.mcpConnections[custom.id]?.connectedAt),
            })),
          ],
        })
      }
      if (server === 'cookie') {
        return json(res, {
          connection: {
            server: 'cookie',
            name: 'Cookie',
            configured: true,
            auth: 'none',
            connected: true,
            tools: [{ name: 'cookie_list_emails', title: 'List emails', readOnly: true }],
          },
        })
      }
      if (server === 'todoist') return json(res, { connection: connection(server) })
      const custom = state.customMcpServers.find((row) => row.id === server)
      if (!custom) return json(res, { error: 'Unknown server' }, 404)
      return json(res, { connection: customConnection(custom) })
    }
    const body = await readBody(req)
    if (url.pathname === '/mcp-connections' && req.method === 'PUT') {
      const custom = state.customMcpServers.find((row) => row.id === body.server)
      if (!custom) return json(res, { error: 'Unknown server' }, 404)
      const token = String(body.token ?? '').trim()
      if (!token)
        return json(res, { error: 'token must be 1 to 500 characters without spaces' }, 400)
      state.mcpConnections[custom.id] = { connectedAt: new Date().toISOString() }
      return json(res, { connection: customConnection(custom) })
    }
    if (url.pathname === '/mcp-connections/oauth/start' && req.method === 'POST') {
      if (body.server !== 'todoist') return json(res, { error: 'Unknown server' }, 404)
      const pendingState = randomUUID()
      state.mcpConnections.todoist = { ...state.mcpConnections.todoist, pendingState }
      return json(res, {
        authorizationUrl: `/automations/connection?code=fixture-code&state=${pendingState}`,
      })
    }
    if (url.pathname === '/mcp-connections/oauth/finish' && req.method === 'POST') {
      const saved = state.mcpConnections.todoist
      if (!body.code || !saved?.pendingState || saved.pendingState !== body.state) {
        return json(
          res,
          { error: 'This sign-in is not one Cookie started, or it was already used. Start again.' },
          400,
        )
      }
      state.mcpConnections.todoist = { connectedAt: new Date().toISOString() }
      return json(res, { server: 'todoist' })
    }
    if (url.pathname === '/mcp-connections' && req.method === 'DELETE') {
      delete state.mcpConnections[body.server]
      return json(res, { ok: true })
    }
    return json(res, { error: 'Method not allowed' }, 405)
  }
  const handleWorkerAutomationsApi = async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const state = fixtureMailboxState(req, res)
    if (url.pathname.startsWith('/mcp-connections')) {
      return handleWorkerMcpConnectionsApi(req, res, url, state)
    }
    const system = fixtureSystemAutomations(state)
    if (url.pathname === '/automation-runs') {
      if (req.method !== 'GET') return json(res, { error: 'Method not allowed' }, 405)
      // A system automation whose reason is gone takes its runs with it.
      const listed = new Set([...state.automations, ...system].map((row) => row.id))
      state.automationRuns = state.automationRuns.filter((run) => listed.has(run.automationId))
      const id = url.searchParams.get('id')
      if (id !== null) {
        const run = state.automationRuns.find((row) => row.id === id)
        return run ? json(res, { run }) : json(res, { error: 'Run not found' }, 404)
      }
      const automationId = url.searchParams.get('automationId')
      if (automationId !== null) {
        return json(res, {
          runs: state.automationRuns
            .filter((row) => row.automationId === automationId)
            .slice(0, 10),
        })
      }
      return json(res, { runs: listedRuns(state) })
    }
    if (url.pathname === '/automations/run') {
      if (req.method !== 'POST') return json(res, { error: 'Method not allowed' }, 405)
      const { id } = await readBody(req)
      const automation = [...state.automations, ...system].find((row) => row.id === id)
      if (!automation) return json(res, { error: 'Automation not found' }, 404)
      return json(res, { run: await runAutomation(req, state, automation) })
    }
    if (url.pathname === '/automations/dry-run') {
      if (req.method !== 'POST') return json(res, { error: 'Method not allowed' }, 405)
      const body = await readBody(req)
      if (body.id) {
        const automation = [...state.automations, ...system].find((row) => row.id === body.id)
        if (!automation) return json(res, { error: 'Automation not found' }, 404)
        return json(res, { run: dryRunAutomationFixture(state, automation, automation.id) })
      }
      const instruction = cleanInstruction(body.instruction)
      if (!instruction) return json(res, { error: INSTRUCTION_RULE }, 400)
      try {
        const trigger = fixtureTrigger(body.trigger)
        const draft = {
          name: cleanName(body.name) || 'Draft automation',
          instruction,
          trigger,
        }
        return json(res, { run: dryRunAutomationFixture(state, draft, null) })
      } catch (error) {
        if (error instanceof FixtureTriggerError) return json(res, { error: error.message }, 400)
        throw error
      }
    }
    if (url.pathname !== '/automations') return json(res, { error: 'Not Found' }, 404)
    if (req.method === 'GET') {
      return json(res, {
        automations: [...state.automations.map((row) => ({ ...row, system: false })), ...system],
      })
    }
    if (!['POST', 'PATCH', 'DELETE'].includes(req.method)) {
      return json(res, { error: 'Method not allowed' }, 405)
    }
    const body = await readBody(req)
    try {
      if (
        req.method !== 'DELETE' &&
        Object.hasOwn(body, 'useCookieMcp') &&
        ![true, false].includes(body.useCookieMcp)
      ) {
        return json(res, { error: COOKIE_MCP_RULE }, 400)
      }
      if (req.method === 'POST') {
        const name = cleanName(body.name)
        if (!name) return json(res, { error: 'name cannot be empty' }, 400)
        const instruction = cleanInstruction(body.instruction)
        if (!instruction) return json(res, { error: INSTRUCTION_RULE }, 400)
        const trigger = fixtureTrigger(body.trigger)
        if (isFixtureChainTrigger(trigger)) {
          validateFixtureChain(state, null, trigger.sourceAutomationId)
        }
        if (state.automations.length >= MAX_AUTOMATIONS) {
          return json(res, { error: `An account can have ${MAX_AUTOMATIONS} automations` }, 409)
        }
        const automation = {
          id: randomUUID(),
          name,
          handler: 'agent',
          instruction,
          trigger,
          enabled: true,
          nextRunAt: isFixtureEventTrigger(trigger) ? null : fixtureNextRun(trigger),
          createdAt: new Date().toISOString(),
          mcpServers: fixtureMcpServers(body.mcpServers ?? [], state),
          useCookieMcp: body.useCookieMcp ?? true,
        }
        if (!automation.mcpServers) return json(res, { error: MCP_SERVERS_RULE }, 400)
        state.automations.push(automation)
        return json(res, { automation: { ...automation, system: false } }, 201)
      }
      const automation = [...state.automations, ...system].find((row) => row.id === body.id)
      if (!automation) return json(res, { error: 'Automation not found' }, 404)
      if (req.method === 'DELETE') {
        if (automation.system) return json(res, { error: KEPT_BY_COOKIE }, 409)
        state.automations = state.automations.filter((row) => row !== automation)
        state.automationRuns = state.automationRuns.filter(
          (run) => run.automationId !== automation.id,
        )
        res.statusCode = 204
        return res.end()
      }
      // Field by field, as the Worker writes it: the next run moves only when
      // the schedule changes or the automation is switched back on.
      const has = (field) => Object.hasOwn(body, field)
      if (!['name', 'instruction', 'enabled', 'trigger', 'mcpServers', 'useCookieMcp'].some(has)) {
        return json(res, { error: 'At least one change is required' }, 400)
      }
      if (has('name') && !cleanName(body.name)) {
        return json(res, { error: 'name cannot be empty' }, 400)
      }
      if (has('instruction') && !cleanInstruction(body.instruction)) {
        return json(res, { error: INSTRUCTION_RULE }, 400)
      }
      if (has('mcpServers') && !fixtureMcpServers(body.mcpServers, state)) {
        return json(res, { error: MCP_SERVERS_RULE }, 400)
      }
      const trigger = has('trigger') ? fixtureTrigger(body.trigger) : null
      if (trigger && isFixtureChainTrigger(trigger)) {
        validateFixtureChain(state, automation.id, trigger.sourceAutomationId)
      }
      const wasEnabled = automation.enabled
      if (has('mcpServers')) automation.mcpServers = fixtureMcpServers(body.mcpServers, state)
      if (has('useCookieMcp')) automation.useCookieMcp = body.useCookieMcp
      if (has('name')) automation.name = cleanName(body.name)
      if (has('instruction')) automation.instruction = cleanInstruction(body.instruction)
      if (has('enabled')) automation.enabled = Boolean(body.enabled)
      if (trigger) automation.trigger = trigger
      if (!automation.enabled || isFixtureEventTrigger(automation.trigger)) {
        automation.nextRunAt = null
      } else if (trigger || !wasEnabled) {
        automation.nextRunAt = fixtureNextRun(automation.trigger)
      }
      return json(res, { automation: { ...automation, system: Boolean(automation.system) } })
    } catch (error) {
      if (error instanceof FixtureTriggerError) return json(res, { error: error.message }, 400)
      throw error
    }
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

  const mount = (server) => {
    server.middlewares.use((req, res, next) => {
      if (new URL(req.url, 'http://localhost').pathname !== '/api/health') return next()
      return healthHandler(req, res)
    })
    server.middlewares.use('/api/messages', handleLegacyMessagesApi)
    server.middlewares.use('/api/read-receipts', handleReadReceipts)
    server.middlewares.use('/api/calendar-events', handleCalendarEvents)
    server.middlewares.use('/api/emails', handleEmails)
    server.middlewares.use('/api/search', handleSearch)
    server.middlewares.use('/api/ask', handleAsk)
    server.middlewares.use('/api/compose', handleCompose)
    server.middlewares.use('/api/summarize', handleSummarize)
    // Worker origins, reached via e2e/workerFixtures.js's request routing.
    server.middlewares.use('/__e2e__/tasks-api', handleWorkerTasksApi)
    server.middlewares.use('/__e2e__/labels-api', handleWorkerLabelsApi)
    server.middlewares.use('/__e2e__/messages-api', handleWorkerMessagesApi)
    server.middlewares.use('/__e2e__/send-api', handleWorkerSendApi)
    server.middlewares.use('/__e2e__/receipts-api', handleWorkerReceiptsApi)
    server.middlewares.use('/__e2e__/emails-api', handleWorkerEmailsApi)
    server.middlewares.use('/__e2e__/ai-api', handleWorkerAiApi)
    server.middlewares.use('/__e2e__/search-api', handleWorkerSearchApi)
    server.middlewares.use('/__e2e__/calendar-api', handleWorkerCalendarApi)
    server.middlewares.use('/__e2e__/drafts-api', handleWorkerDraftsApi)
    server.middlewares.use('/__e2e__/automations-api', handleWorkerAutomationsApi)
  }
  return {
    name: 'local-api',
    configureServer: mount,
    configurePreviewServer: mount,
  }
}
