// @vitest-environment node
//
// The fake API (scripts/localApi/plugin.js) stands in for the Cookie Workers
// in every e2e test, so it has to answer in their shapes. Cookie-Worker
// publishes those shapes as a JSON Schema bundle, vendored in contracts/
// (npm run contracts:sync, docs/api-contracts.md). This suite serves the
// plugin over HTTP in-process, calls every route that has a contract and
// checks the body against it.
//
// CASES below is the one list of what is checked. Every response contract in
// the bundle must have a case or an entry in NOT_SERVED saying why it has
// none, so a contract added on the Worker side fails here until someone
// decides what the fake API does about it.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import Ajv2020 from 'ajv/dist/2020.js'
import { localApiPlugin } from '../plugin.js'

const bundleText = readFileSync(new URL('../../../contracts/api.schema.json', import.meta.url))
const bundle = JSON.parse(bundleText)
const sidecar = JSON.parse(
  readFileSync(new URL('../../../contracts/api.schema.source.json', import.meta.url), 'utf8'),
)

// Formats are not checked by name: every one the bundle uses (uuid, date,
// date-time) carries a pattern that says the same thing, and the patterns are
// checked.
const ajv = new Ajv2020({ allErrors: true, strict: true, validateFormats: false })
// The bundle's route table is data about the schemas, not a keyword.
ajv.addKeyword('routes')
ajv.addSchema(bundle, 'contracts')
const validator = (name) => ajv.getSchema(`contracts#/$defs/${name}`)

/** Where e2e/workerFixtures.js routes each Worker's origin. */
const MOUNTS = {
  'cookie-web-emails': '/__e2e__/emails-api',
  'cookie-web-search': '/__e2e__/search-api',
  'cookie-web-messages': '/__e2e__/messages-api',
  'cookie-web-drafts': '/__e2e__/drafts-api',
  'cookie-web-tasks': '/__e2e__/tasks-api',
  'cookie-web-calendar': '/__e2e__/calendar-api',
}

// --- the plugin, served the way Vite serves it -----------------------------

let server
let origin

beforeAll(async () => {
  const stack = []
  localApiPlugin().configureServer({
    middlewares: { use: (...args) => stack.push(args.length === 1 ? ['', args[0]] : args) },
  })
  // connect's prefix matching: the mount is stripped from req.url.
  server = createServer(async (req, res) => {
    const original = req.url
    for (const [prefix, handle] of stack) {
      const pathname = new URL(original, 'http://localhost').pathname
      if (prefix && pathname !== prefix && !pathname.startsWith(`${prefix}/`)) continue
      req.url = original.slice(prefix.length) || '/'
      if (!req.url.startsWith('/')) req.url = `/${req.url}`
      let next = false
      await handle(req, res, () => (next = true))
      if (!next) return
    }
    res.statusCode = 404
    res.end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${server.address().port}`
})

afterAll(() => new Promise((resolve) => server.close(resolve)))

/** A client for one fixture session: its own mailbox, tasks and documents. */
function session() {
  const cookie = `cookie_fixture_session=contracts-${Math.random().toString(36).slice(2)}`
  const call = async (worker, method, path, body) => {
    const headers = { cookie }
    if (body !== undefined) headers['content-type'] = 'application/json'
    const response = await fetch(`${origin}${MOUNTS[worker]}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    return { status: response.status, body: text ? JSON.parse(text) : null, worker, method, path }
  }
  return {
    get: (worker, path) => call(worker, 'GET', path),
    post: (worker, path, body) => call(worker, 'POST', path, body),
    patch: (worker, path, body) => call(worker, 'PATCH', path, body),
    put: (worker, path, body) => call(worker, 'PUT', path, body),
  }
}

const EMAILS = 'cookie-web-emails'
const SEARCH = 'cookie-web-search'
const MESSAGES = 'cookie-web-messages'
const DRAFTS = 'cookie-web-drafts'
const TASKS = 'cookie-web-tasks'
const CALENDAR = 'cookie-web-calendar'

const TODAY = new Date().toISOString().slice(0, 10)
const inDays = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)

// Request bodies are checked against the request contracts too, so the cases
// send what the Worker would accept.
const requests = new Map()
const send = (name, body) => {
  requests.set(name, [...(requests.get(name) ?? []), body])
  return body
}

const firstEmail = async (api) => (await api.get(EMAILS, '/emails')).body.emails[0]
const newDraft = async (api) =>
  (
    await api.post(
      DRAFTS,
      '/drafts',
      send('drafts.save.request', { to: 'ada@example.com', subject: 'Hello', text: 'Body' }),
    )
  ).body.draft
const newTask = async (api, fields = {}) =>
  (
    await api.post(
      TASKS,
      '/task-items',
      send('taskItems.create.request', { content: 'Write the report', dueDate: TODAY, ...fields }),
    )
  ).body.item
const someDocument = async (api) => (await api.get(TASKS, '/documents')).body.documents[0]
// A document whose blocks link to an email, a task, another document and an
// event, the way the editor writes Cookie links.
const linkingDocument = async (api) => {
  const { documents } = (await api.get(TASKS, '/documents')).body
  const [source, target] = documents
  const email = await firstEmail(api)
  const task = await newTask(api)
  const anchor = (href, text) => `<a href="${href}">${text}</a>`
  await api.patch(
    TASKS,
    '/documents',
    send('documents.update.request', {
      id: source.id,
      blocks: [
        {
          type: 'paragraph',
          data: {
            text: `${anchor(`/documents/${target.id}`, 'Plan')} and ${anchor(`/inbox?open=${email.id}`, 'mail')}`,
          },
        },
        {
          type: 'list',
          data: {
            style: 'unordered',
            meta: {},
            items: [
              { content: anchor(`/tasks?task=${task.id}`, 'Task'), meta: {}, items: [] },
              {
                content: anchor(`/calendar?date=${TODAY}&amp;event=google%3Aprimary%3Aabc`, 'Call'),
                meta: {},
                items: [],
              },
            ],
          },
        },
      ],
    }),
  )
  return { source, target, email, task }
}
const namedVersion = async (api) => {
  const document = await someDocument(api)
  const { body } = await api.post(TASKS, '/documents/versions', {
    document: document.id,
    name: 'First draft',
  })
  return { document, version: body.version }
}

/**
 * Contract name → cases. Each case makes the requests it needs on a fresh
 * session and returns the response the contract describes.
 */
const CASES = {
  'emails.list': {
    inbox: (api) => api.get(EMAILS, '/emails'),
    sent: (api) => api.get(EMAILS, '/emails?folder=sent'),
    starred: (api) => api.get(EMAILS, '/emails?folder=starred'),
    label: (api) => api.get(EMAILS, '/emails?folder=label&label=School'),
    'done, after archiving': async (api) => {
      const { id } = await firstEmail(api)
      await api.patch(
        MESSAGES,
        '/messages',
        send('messages.patch.request', { id, is_archived: true }),
      )
      return api.get(EMAILS, '/emails?folder=done')
    },
    'with expiry on': async (api) => {
      await api.put(
        EMAILS,
        '/emails/expiry',
        send('emails.expiry.update.request', { expiry: { promotion: { enabled: true, days: 3 } } }),
      )
      return api.get(EMAILS, '/emails')
    },
  },
  'emails.journal': {
    highlights: async (api) => {
      const { sent_at } = await firstEmail(api)
      const from = new Date(Date.parse(sent_at) - 12 * 3_600_000).toISOString()
      const to = new Date(Date.parse(sent_at) + 12 * 3_600_000).toISOString()
      return api.get(EMAILS, `/emails/journal?from=${from}&to=${to}`)
    },
  },
  'emails.state': { state: (api) => api.get(EMAILS, '/emails/state') },
  'emails.expiry': { settings: (api) => api.get(EMAILS, '/emails/expiry') },
  'emails.expiry.update': {
    'one type': (api) =>
      api.put(
        EMAILS,
        '/emails/expiry',
        send('emails.expiry.update.request', { expiry: { code: { enabled: true, days: 2 } } }),
      ),
  },
  'search.emails': {
    'by ids': async (api) => {
      const { body } = await api.get(EMAILS, '/emails')
      const ids = body.emails.slice(0, 3).map((email) => email.id)
      return api.get(SEARCH, `/search?ids=${ids.join(',')}`)
    },
  },
  'search.results': {
    all: async (api) => {
      await newTask(api, { content: 'Invoice the client' })
      return api.get(SEARCH, '/search?scope=all&q=the')
    },
    documents: async (api) => {
      const response = await api.get(SEARCH, '/search?scope=documents&q=plan')
      expect(response.body.results.length).toBeGreaterThan(0)
      return response
    },
    events: async (api) => {
      const holiday = await api.get(SEARCH, '/search?scope=events&q=holiday')
      expect(holiday.body.results).toMatchObject([{ type: 'event', id: 'holiday', allDay: true }])
      const response = await api.get(SEARCH, '/search?scope=events&q=coffee')
      expect(response.body.results).toMatchObject([
        { type: 'event', id: 'coffee', date: '2026-07-24' },
      ])
      return response
    },
    files: async (api) => {
      const response = await api.get(SEARCH, '/search?scope=files&q=skylight')
      expect(response.body.results).toMatchObject([
        { type: 'file', page: 2, title: 'Revised-Floor-Plan.pdf' },
      ])
      return response
    },
    'verified mail page': (api) =>
      api.get(SEARCH, '/search?scope=mail&mode=keyword&pagination=verified&q=the&limit=2'),
    'richer mail operators': async (api) => {
      const get = (q) => api.get(SEARCH, `/search?scope=mail&q=${encodeURIComponent(q)}`)
      const pdf = await get('filename:pdf')
      expect(pdf.body.results.length).toBeGreaterThan(0)
      // The floor plan's PDF is 240 KB, so it is larger than 200K, not 300K.
      const ids = (response) => response.body.results.map((row) => row.id)
      expect(ids(await get('filename:floor')).length).toBeGreaterThan(0)
      expect(ids(await get('larger:200K filename:pdf'))).toEqual(
        expect.arrayContaining(ids(await get('filename:floor'))),
      )
      expect(ids(await get('larger:300K filename:floor'))).toEqual([])
      const either = await get('filename:floor OR filename:contract')
      expect(either.body.results.length).toBeGreaterThanOrEqual(
        (await get('filename:floor')).body.results.length,
      )
      return either
    },
  },

  'messages.get': {
    message: async (api) => api.get(MESSAGES, `/messages?id=${(await firstEmail(api)).id}`),
    'every inbox and sent row': async (api) => {
      const inbox = (await api.get(EMAILS, '/emails')).body.emails
      const sent = (await api.get(EMAILS, '/emails?folder=sent')).body.emails
      // The first row the contract refuses, or the last one.
      let answer
      for (const { id } of [...inbox, ...sent]) {
        answer = await api.get(MESSAGES, `/messages?id=${id}`)
        if (contractProblems('messages.get', answer).length) break
      }
      return answer
    },
    'earlier message in a thread': async (api) => {
      const { FIXTURE_EARLIER_MESSAGE_ID } = await import('../fixtures/ids.js')
      return api.get(MESSAGES, `/messages?id=${FIXTURE_EARLIER_MESSAGE_ID}`)
    },
  },
  'messages.calendarInvite': {
    invitation: async (api) => {
      const { FIXTURE_INVITATION_MESSAGE_ID } = await import('../fixtures/invitations.js')
      return api.get(MESSAGES, `/messages/calendar-invite?id=${FIXTURE_INVITATION_MESSAGE_ID}`)
    },
    'no invitation': async (api) =>
      api.get(MESSAGES, `/messages/calendar-invite?id=${(await firstEmail(api)).id}`),
  },
  'messages.expiry': {
    expiry: async (api) => api.get(MESSAGES, `/messages/expiry?id=${(await firstEmail(api)).id}`),
  },
  'messages.snoozeTasks': {
    open: async (api) => {
      await newTask(api)
      return api.get(MESSAGES, `/messages/snooze-tasks?message=${(await firstEmail(api)).id}`)
    },
  },
  'messages.patch': {
    'smart snooze': async (api) => {
      const { id } = await firstEmail(api)
      return api.patch(
        MESSAGES,
        '/messages',
        send('messages.patch.request', {
          id,
          smart_snooze: { kind: 'reply', target: 'ada@example.org' },
        }),
      )
    },
    star: async (api) => {
      const { id } = await firstEmail(api)
      return api.patch(
        MESSAGES,
        '/messages',
        send('messages.patch.request', { id, is_starred: true }),
      )
    },
    snooze: async (api) => {
      const { id } = await firstEmail(api)
      const scheduled_for = new Date(Date.now() + 86_400_000).toISOString()
      return api.patch(MESSAGES, '/messages', send('messages.patch.request', { id, scheduled_for }))
    },
    'many by ids': async (api) => {
      const { body } = await api.get(EMAILS, '/emails')
      const ids = body.emails.slice(0, 2).map((email) => email.id)
      return api.patch(
        MESSAGES,
        '/messages',
        send('messages.patch.request', { ids, is_unread: false }),
      )
    },
  },

  'drafts.list': {
    summaries: async (api) => {
      await newDraft(api)
      return api.get(DRAFTS, '/drafts?view=summary')
    },
  },
  'drafts.get': {
    draft: async (api) => api.get(DRAFTS, `/drafts/${(await newDraft(api)).id}`),
  },
  'drafts.create': {
    create: (api) =>
      api.post(DRAFTS, '/drafts', send('drafts.save.request', { to: 'ada@example.com' })),
  },
  'drafts.update': {
    save: async (api) => {
      const { id, updatedAt } = await newDraft(api)
      return api.patch(
        DRAFTS,
        `/drafts/${id}`,
        send('drafts.save.request', { subject: 'Changed', expectedUpdatedAt: updatedAt }),
      )
    },
  },
  'drafts.update.conflict': {
    'stale save': async (api) => {
      const { id } = await newDraft(api)
      return api.patch(
        DRAFTS,
        `/drafts/${id}`,
        send('drafts.save.request', {
          subject: 'Changed',
          expectedUpdatedAt: '2020-01-01T00:00:00.000Z',
        }),
      )
    },
  },
  'drafts.star': {
    star: async (api) =>
      api.put(
        DRAFTS,
        `/drafts/${(await newDraft(api)).id}/star`,
        send('drafts.star.request', { starred: true }),
      ),
  },

  'timeline.items': {
    week: async (api) => api.get(SEARCH, '/timeline?from=2026-12-21&to=2026-12-28'),
  },
  'tasks.evening': {
    review: async (api) => {
      await newTask(api)
      return api.get(TASKS, `/tasks/evening?date=${TODAY}&timeZone=UTC`)
    },
  },
  'taskItems.list': {
    inbox: async (api) => {
      await newTask(api)
      return api.get(TASKS, '/task-items?project=inbox')
    },
    today: async (api) => {
      await newTask(api)
      return api.get(TASKS, `/task-items?project=today&date=${TODAY}`)
    },
  },
  'taskItems.page': {
    page: async (api) => {
      await newTask(api, { description: 'x'.repeat(400) })
      return api.get(TASKS, '/task-items?project=inbox&view=page')
    },
  },
  'taskItems.detail': {
    detail: async (api) => {
      const parent = await newTask(api)
      await newTask(api, { content: 'Sub-task', parentId: parent.id })
      return api.get(TASKS, `/task-items?view=detail&id=${parent.id}`)
    },
  },
  'taskItems.calendar': {
    window: async (api) => {
      await newTask(api, { dueTime: '09:30', durationMinutes: 30, timeZone: 'Europe/London' })
      return api.get(TASKS, `/task-items?view=calendar&from=${inDays(-7)}&to=${inDays(7)}`)
    },
  },
  'taskItems.create': {
    task: (api) =>
      api.post(
        TASKS,
        '/task-items',
        send('taskItems.create.request', { content: 'Call the plumber', priority: 2 }),
      ),
  },
  'taskItems.update': {
    complete: async (api) => {
      const { id } = await newTask(api)
      return api.patch(
        TASKS,
        '/task-items',
        send('taskItems.update.request', { id, completed: true }),
      )
    },
    reschedule: async (api) => {
      const { id } = await newTask(api)
      return api.patch(
        TASKS,
        '/task-items',
        send('taskItems.update.request', { id, dueDate: inDays(3), dueTime: '' }),
      )
    },
  },

  'documents.workspace': { workspace: (api) => api.get(TASKS, '/documents') },
  'documents.get': {
    document: async (api) => api.get(TASKS, `/documents?id=${(await someDocument(api)).id}`),
  },
  'documents.page': {
    all: (api) => api.get(TASKS, '/documents?view=page'),
    root: (api) => api.get(TASKS, '/documents?view=page&folder=root'),
    folder: async (api) => {
      const { folders } = (await api.get(TASKS, '/documents')).body
      return api.get(TASKS, `/documents?view=page&folder=${folders.at(-1).id}`)
    },
    starred: (api) => api.get(TASKS, '/documents?view=page&starred=1'),
    tag: (api) => api.get(TASKS, '/documents?view=page&tag=notes'),
  },
  'documents.meta': {
    meta: (api) => api.get(TASKS, '/documents?view=meta'),
    unchanged: async (api) => {
      const { body } = await api.get(TASKS, '/documents?view=meta')
      return api.get(TASKS, `/documents?view=meta&version=${encodeURIComponent(body.version)}`)
    },
  },
  'documents.search': {
    search: async (api) => {
      const response = await api.get(TASKS, '/documents?q=plan')
      expect(response.body.documents.length).toBeGreaterThan(0)
      return response
    },
  },
  'documents.create': {
    create: (api) => api.post(TASKS, '/documents', { title: 'Meeting notes' }),
  },
  'documents.update': {
    save: async (api) => {
      const { id, updated_at } = await someDocument(api)
      return api.patch(
        TASKS,
        '/documents',
        send('documents.update.request', {
          id,
          title: 'Renamed',
          blocks: [{ type: 'paragraph', data: { text: 'Hello' } }],
          updatedAt: updated_at,
        }),
      )
    },
  },
  'documents.versions.list': {
    versions: async (api) => {
      const { document } = await namedVersion(api)
      return api.get(TASKS, `/documents/versions?document=${document.id}`)
    },
  },
  'documents.versions.get': {
    version: async (api) => {
      const { version } = await namedVersion(api)
      return api.get(TASKS, `/documents/versions?id=${version.id}`)
    },
  },
  'documents.versions.name': {
    name: async (api) => {
      const document = await someDocument(api)
      return api.post(TASKS, '/documents/versions', { document: document.id, name: 'Kept' })
    },
  },
  'documents.versions.rename': {
    rename: async (api) => {
      const { version } = await namedVersion(api)
      return api.patch(TASKS, '/documents/versions', { id: version.id, name: 'Renamed' })
    },
  },
  'documents.versions.restore': {
    restore: async (api) => {
      const { version } = await namedVersion(api)
      return api.post(TASKS, '/documents/versions/restore', { id: version.id })
    },
  },
  'documents.related': {
    'shared tags': async (api) => {
      const [source, target] = (await api.get(TASKS, '/documents')).body.documents
      await api.patch(
        TASKS,
        '/documents',
        send('documents.update.request', {
          id: source.id,
          tags: target.tags,
        }),
      )
      const response = await api.get(TASKS, `/documents/related?document=${source.id}`)
      expect(response.body.suggestions).toMatchObject([
        { documentId: target.id, sharedTags: target.tags },
      ])
      return response
    },
    'already linked': async (api) => {
      const { source, target } = await linkingDocument(api)
      for (const { id } of [source, target]) {
        await api.patch(
          TASKS,
          '/documents',
          send('documents.update.request', { id, tags: ['same'] }),
        )
      }
      const response = await api.get(TASKS, `/documents/related?document=${target.id}`)
      expect(response.body.suggestions).toEqual([])
      return response
    },
  },
  'documents.links.mentions': {
    none: async (api) => {
      const task = await newTask(api)
      return api.get(TASKS, `/documents/links?type=task&id=${task.id}`)
    },
    email: async (api) => {
      const { email } = await linkingDocument(api)
      const response = await api.get(TASKS, `/documents/links?type=email&id=${email.id}`)
      expect(response.body.mentions).toHaveLength(1)
      return response
    },
  },
  'documents.links.outgoing': {
    none: async (api) =>
      api.get(TASKS, `/documents/links?document=${(await someDocument(api)).id}`),
    'every type': async (api) => {
      const { source } = await linkingDocument(api)
      const response = await api.get(TASKS, `/documents/links?document=${source.id}`)
      expect(response.body.links.map((link) => [link.type, link.exists])).toEqual([
        ['document', true],
        ['email', true],
        ['task', true],
        ['event', true],
      ])
      return response
    },
  },

  'calendarEvents.list': {
    // The fixture's events sit in July 2026 whatever today is. A window
    // around today would hold none, and an empty list checks no row.
    window: async (api) => {
      const response = await api.get(CALENDAR, '/calendar-events?from=2026-07-01&to=2026-07-31')
      expect(response.body.events.length).toBeGreaterThan(0)
      return response
    },
  },
}

/**
 * Response contracts the fake API deliberately has no case for, and why. An
 * entry here is a decision, not a to-do list.
 */
const NOT_SERVED = {
  // Every error body is checked against it below instead: see ERROR_CASES.
  error: 'checked on every 4xx the cases and ERROR_CASES produce',
}

/** 4xx answers the cases do not otherwise reach, checked against `error`. */
const ERROR_CASES = {
  'unknown document': (api) => api.get(TASKS, '/documents?id=00000000-0000-4000-8000-000000000000'),
  'unknown draft': (api) => api.get(DRAFTS, '/drafts/00000000-0000-4000-8000-000000000000'),
  'invalid task id': (api) => api.get(TASKS, '/task-items?view=detail&id=nope'),
  'search without q': (api) => api.get(SEARCH, '/search?scope=all&q='),
}

const describeErrors = (errors) =>
  errors.map((error) => `${error.instancePath || '/'} ${error.message}`).join('\n')

// What is wrong with `body` as the contract `name` sees it; '' when nothing.
function contractErrors(name, body) {
  const validate = validator(name)
  return validate(body) ? '' : describeErrors(validate.errors ?? [])
}

// What is wrong with a response as the contract `name` sees it: a line per
// problem, none when it is the Worker's answer.
function contractProblems(name, response) {
  const route = bundle.routes[name]
  const problems = []
  if (response.method !== route.method) problems.push(`${name} is a ${route.method}`)
  if (response.worker !== route.worker) problems.push(`${name} belongs to ${route.worker}`)
  if (response.status !== route.status) {
    problems.push(
      `status ${response.status}, not ${route.status}: ${JSON.stringify(response.body)}`,
    )
  }
  const errors = contractErrors(name, response.body)
  if (errors) problems.push(errors)
  return problems
}

describe('vendored contract bundle', () => {
  it('is the file its sidecar describes', () => {
    expect(createHash('sha256').update(bundleText).digest('hex')).toBe(sidecar.sha256)
    expect(sidecar.commit).toMatch(/^[0-9a-f]{40}$/)
    expect(sidecar.modified).toBe(false)
  })

  it('compiles, and every route points at a schema', () => {
    expect(bundle.$schema).toBe('https://json-schema.org/draft/2020-12/schema')
    expect(Object.keys(bundle.routes).length).toBeGreaterThan(0)
    const routes = Object.entries(bundle.routes)
    for (const [name, route] of routes) {
      expect(route.$ref).toBe(`#/$defs/${name}`)
      expect(['request', 'response']).toContain(route.kind)
      expect(validator(name)).toBeInstanceOf(Function)
    }
    // Every Worker a contract names is one e2e routes to the fake API.
    const workers = routes.map(([, route]) => route.worker).filter((worker) => worker !== '*')
    expect(workers.filter((worker) => !Object.hasOwn(MOUNTS, worker))).toEqual([])
  })

  it('has a case, or a reason for none, for every response contract', () => {
    const responses = Object.entries(bundle.routes)
      .filter(([, route]) => route.kind === 'response')
      .map(([name]) => name)
    const handled = [...Object.keys(CASES), ...Object.keys(NOT_SERVED)]
    expect(responses.filter((name) => !handled.includes(name))).toEqual([])
    expect(handled.filter((name) => !responses.includes(name))).toEqual([])
  })
})

describe('fake API responses', () => {
  const cases = Object.entries(CASES).flatMap(([name, byLabel]) =>
    Object.entries(byLabel).map(([label, run]) => [name, label, run]),
  )
  it.each(cases)('%s (%s)', async (name, _label, run) => {
    expect(contractProblems(name, await run(session()))).toEqual([])
  })

  it.each(Object.entries(ERROR_CASES))('error body: %s', async (_label, run) => {
    const response = await run(session())
    expect(response.status).toBeGreaterThanOrEqual(400)
    expect(response.status).toBeLessThan(500)
    expect(contractErrors('error', response.body)).toBe('')
  })

  // Runs after the cases, which recorded what they sent.
  it('sends request bodies the Workers accept', () => {
    const requestContracts = Object.entries(bundle.routes)
      .filter(([, route]) => route.kind === 'request')
      .map(([name]) => name)
    // Every request contract has a case that sends such a body.
    expect(requestContracts.filter((name) => !requests.get(name)?.length)).toEqual([])
    const refused = requestContracts.flatMap((name) =>
      requests
        .get(name)
        .map((body) => contractErrors(name, body))
        .filter(Boolean)
        .map((errors) => `${name}: ${errors}`),
    )
    expect(refused).toEqual([])
  })
})

// Mirrors updateDocument in Cookie-Worker: `blocks` is the first root tab's.
describe('fake API document tabs', () => {
  const text = (value) => [{ type: 'paragraph', data: { text: value } }]
  const tab = (id, blocks, parentId = null) => ({ id, parentId, title: id, blocks })

  it('works blocks out from the tabs, and puts blocks sent alone in the first', async () => {
    const api = session()
    const { id } = await someDocument(api)
    const save = (body) => api.patch(TASKS, '/documents', { id, ...body })
    const read = async () => (await api.get(TASKS, `/documents?id=${id}`)).body.document

    await save({
      blocks: text('stale'),
      tabs: [tab('sub', text('b'), 'main'), tab('main', text('a'))],
    })
    expect((await read()).blocks).toMatchObject(text('a'))

    await save({ blocks: text('c') })
    const { blocks, tabs } = await read()
    expect(blocks).toMatchObject(text('c'))
    expect(tabs).toMatchObject([tab('sub', text('b'), 'main'), tab('main', text('c'))])

    await save({ blocks: text('d'), tabs: [] })
    expect(await read()).toMatchObject({
      blocks: text('d'),
      tabs: [{ id: 'main', parentId: null, title: 'Tab 1', blocks: text('d') }],
    })
  })
})

// `blocks` is the first tab; a Cookie link that lives only on a later tab
// still belongs in GET /documents/links.
describe('fake API document links across tabs', () => {
  const text = (value) => [{ type: 'paragraph', data: { text: value } }]
  const tab = (id, blocks, parentId = null) => ({ id, parentId, title: id, blocks })

  it('finds a link that lives only on a later tab', async () => {
    const api = session()
    const { documents } = (await api.get(TASKS, '/documents')).body
    const [source, target] = documents
    const href = `/documents/${target.id}`
    await api.patch(TASKS, '/documents', {
      id: source.id,
      tabs: [tab('main', text('First tab')), tab('later', text(`<a href="${href}">Plan</a>`))],
    })

    const outgoing = await api.get(TASKS, `/documents/links?document=${source.id}`)
    expect(outgoing.body.links).toEqual([
      { type: 'document', id: target.id, date: null, exists: true, projectId: null },
    ])

    const mentions = await api.get(TASKS, `/documents/links?type=document&id=${target.id}`)
    expect(mentions.body.mentions.map((row) => row.documentId)).toContain(source.id)
  })
})
