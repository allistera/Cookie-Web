import { TASKS_API_URL } from './apiWorkers'
import { authHeaders } from './authHeaders'
import { cookieLinkHref, parseCookieLink } from './documentLinks'

// Cookie link chips in an open document: which targets still exist, where a
// click goes, and the deleted style. Loaded by the editor on document open,
// so none of it sits in the editor's own chunk.

const MISSING_CLASS = 'cookie-link-missing'
const key = ({ type, id }) => `${type}:${id}`

/**
 * The document's outgoing links with existence flags (GET /documents/links),
 * keyed `${type}:${id}`. Any failure gives an empty map, so every chip then
 * behaves as existing.
 *
 * @param {string} documentId
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<Map<string, { exists: boolean, projectId: string | null }>>}
 * @internal
 */
export async function fetchOutgoingLinks(documentId, { signal } = {}) {
  const links = new Map()
  try {
    const headers = await authHeaders()
    const response = await fetch(
      `${TASKS_API_URL}/documents/links?document=${encodeURIComponent(documentId)}`,
      { headers, signal },
    )
    if (!response.ok) return links
    const data = await response.json()
    for (const link of Array.isArray(data?.links) ? data.links : []) {
      if (Object(link) !== link) continue
      links.set(key(link), { exists: link.exists !== false, projectId: link.projectId ?? null })
    }
  } catch {
    links.clear()
  }
  return links
}

/**
 * Where a click on a chip goes: a router location, or null when the target
 * is gone. A link with no known status counts as existing.
 *
 * @param {{ type: string, id: string, date: string | null }} parsed
 * @param {{ exists: boolean, projectId: string | null } | undefined} [status]
 * @internal
 */
export function cookieLinkRoute(parsed, status) {
  if (status?.exists === false) return null
  if (parsed.type === 'task') {
    // With no status (a chip inserted after the document opened) the task's
    // project is unknown: leave `project` off and let the tasks view resolve it.
    const query = status
      ? { project: status.projectId ?? 'inbox', task: parsed.id }
      : { task: parsed.id }
    return { path: '/tasks', query }
  }
  return cookieLinkHref(parsed)
}

/**
 * Wires the chips of one mounted document: once `ready` settles, chips whose
 * target is gone get the deleted class (DOM only: the editor's save and load
 * sanitisers keep nothing but `href`), and the holder's clicks and middle
 * clicks on chips are handled until `dispose`.
 */
export function createLinkChips({ documentId, holder, ready, router, notify }) {
  const controller = new AbortController()
  let statuses = new Map()

  Promise.all([fetchOutgoingLinks(documentId, { signal: controller.signal }), ready])
    .then(([links]) => {
      if (controller.signal.aborted) return
      statuses = links
      for (const anchor of holder.querySelectorAll('a[href]')) {
        const parsed = parseCookieLink(anchor.getAttribute('href'))
        if (parsed && statuses.get(key(parsed))?.exists === false) {
          anchor.classList.add(MISSING_CLASS)
        }
      }
    })
    .catch(() => {})

  function click(event) {
    // Only the primary button and the middle one; a right click keeps its menu.
    if (event.button !== 0 && event.button !== 1) return
    const target =
      event.target?.nodeType === Node.TEXT_NODE ? event.target.parentElement : event.target
    const anchor = target?.closest?.('a[href]')
    const parsed = anchor && parseCookieLink(anchor.getAttribute('href'))
    // A drag that selects a chip's text is an edit, not a click on it.
    if (!parsed || document.getSelection()?.isCollapsed === false) return
    event.preventDefault()
    const route = cookieLinkRoute(parsed, statuses.get(key(parsed)))
    if (!route) notify('This item no longer exists')
    else if (event.button === 1 || event.ctrlKey || event.metaKey) {
      window.open(anchor.getAttribute('href'), '_blank', 'noopener')
    } else router.push(route)
  }

  // On Linux a middle press pastes the primary selection into the editor
  // before the auxclick fires; stop it on Cookie chips. mouseup is covered
  // too, in case a browser pastes on release.
  function mousedown(event) {
    if (event.button !== 1) return
    const target =
      event.target?.nodeType === Node.TEXT_NODE ? event.target.parentElement : event.target
    const anchor = target?.closest?.('a[href]')
    if (anchor && parseCookieLink(anchor.getAttribute('href'))) event.preventDefault()
  }

  const events = ['click', 'auxclick']
  for (const type of events) holder.addEventListener(type, click, true)
  holder.addEventListener('mousedown', mousedown, true)
  holder.addEventListener('mouseup', mousedown, true)
  return {
    click,
    mousedown,
    dispose() {
      controller.abort()
      for (const type of events) holder.removeEventListener(type, click, true)
      holder.removeEventListener('mousedown', mousedown, true)
      holder.removeEventListener('mouseup', mousedown, true)
    },
  }
}
