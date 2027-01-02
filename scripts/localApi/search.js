import { URL } from 'node:url'
import { FIXTURE_FLOOR_PLAN_DOCUMENT_ID } from './fixtures/documents.js'
import { fixtureMessageId, fixtureSentMessageId, fixtureThreadId } from './fixtures/ids.js'
import { readBody } from './http.js'
import { fixtureExpiry } from './emails.js'
import { ensureCalendarEvents } from './calendar.js'

export function createSearchHandlers(fixtureMailboxState) {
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

  return { handleSearch, handleAsk, handleWorkerSearchApi }
}
