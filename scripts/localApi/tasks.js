import { randomUUID } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { URL } from 'node:url'
import { taskTemplateResponse } from './taskTemplates.js'
import { taskHabitResponse } from './taskHabits.js'
import { queryError } from '../../src/features/tasks/taskFilters.js'
import { readBody, json } from './http.js'
import { isTaskUuid } from './taskValidation.js'
import { handleDocuments } from './documents.js'
import { handleTaskDependencies, handleTaskItems } from './taskItems.js'
import { handleToday } from './today.js'

export function createTasksHandlers(fixtureMailboxState) {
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
    if (segments[0] === 'documents') return handleDocuments(req, res, state, url, segments)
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
    if (segments[0] === 'task-dependencies') return handleTaskDependencies(req, res, state, url)
    if (segments[0] === 'task-items') return handleTaskItems(req, res, state, url, segments)
    if (segments[0] !== 'tasks') return json(res, { error: 'Not Found' }, 404)
    return handleToday(req, res, state, url, segments)
  }

  return { handleWorkerTasksApi }
}
