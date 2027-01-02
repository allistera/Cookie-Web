import { randomUUID } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { jsonbOrder } from './jsonb.js'
import { relatedDocuments } from './relatedDocuments.js'
import { parseCookieLink } from '../../src/features/documents/documentLinks.js'
import { primaryTabBlocks, resolveDocumentTabs } from '../../src/features/documents/documentTabs.js'
import { readBody, json } from './http.js'
import { isTaskUuid } from './taskValidation.js'
import { ensureCalendarEvents } from './calendar.js'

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
    if (Boolean(documentId) === Boolean(id)) return json(res, { error: 'Pass document or id' }, 400)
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
    if (!isTaskUuid(documentId)) return json(res, { error: 'A valid document id is required' }, 400)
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

export async function handleDocuments(req, res, state, url, segments) {
  if (segments[1] === 'related') {
    if (req.method !== 'GET') return json(res, { error: 'Method not allowed' }, 405)
    const id = (url.searchParams.get('document') ?? '').toLowerCase()
    if (!isTaskUuid(id)) return json(res, { error: 'A valid document id is required' }, 400)
    await ensureStubDocuments(state)
    const source = state.documents.find((doc) => doc.id === id)
    if (!source) return json(res, { error: 'Document not found' }, 404)
    return json(res, { suggestions: relatedDocuments(source, state.documents, documentLinks) })
  }
  if (segments[1] === 'links') {
    await handleWorkerDocumentLinks(req, res, state, url)
    return
  }
  if (segments[1] === 'versions') {
    await handleWorkerDocumentVersions(req, res, state, url, segments)
    return
  }
  return handleWorkerDocuments(req, res, state, url)
}
