import { localToday } from '../../lib/localDate'

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/** @internal */
export function noteBlocksFromText(body) {
  const normalized = String(body ?? '')
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .trim()
  if (!normalized) return []
  return normalized
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => ({ type: 'paragraph', data: { text: escapeHtml(line) } }))
}

export async function runDesktopQuickAdd(payload, deps) {
  if (!deps.isAuthenticated) {
    return { ok: false, error: 'Sign in to Cookie first.' }
  }
  const kind = payload?.kind === 'note' ? 'note' : payload?.kind === 'task' ? 'task' : ''
  const title = String(payload?.title ?? '')
    .replaceAll(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
  if (!kind || !title) {
    return { ok: false, error: 'Enter a title first.' }
  }
  const body = String(payload?.body ?? '').trim()

  if (kind === 'task') {
    const dueToday = payload?.dueToday === true
    const today = deps.today ? deps.today() : localToday()
    const fields = { content: title }
    if (body) fields.description = body
    if (dueToday) fields.dueDate = today
    const taskItemsStore = await deps.getTaskItemsStore()
    const item = await taskItemsStore.createItem(fields)
    if (!item?.id) return { ok: false, error: 'Could not add the task.' }
    return {
      ok: true,
      id: item.id,
      title: item.content ?? title,
      path: dueToday ? '/tasks?project=today' : '/tasks?project=inbox',
    }
  }

  const documentsStore = await deps.getDocumentsStore()
  const doc = await documentsStore.createDocument({ title })
  if (!doc?.id) return { ok: false, error: 'Could not save the note.' }
  const blocks = noteBlocksFromText(body)
  if (blocks.length) {
    try {
      await documentsStore.request('PATCH', { body: { id: doc.id, blocks } })
    } catch {
      return {
        ok: false,
        id: doc.id,
        title: doc.title ?? title,
        path: `/documents/${encodeURIComponent(doc.id)}`,
        error: 'Note created, but its body could not be saved.',
      }
    }
  }
  return {
    ok: true,
    id: doc.id,
    title: doc.title ?? title,
    path: `/documents/${encodeURIComponent(doc.id)}`,
  }
}
