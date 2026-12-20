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

// A plain click opens its chip after this long, so a second click (a
// double-click, to select the chip's text) can cancel it first.
const OPEN_DELAY = 250

const chipAnchor = (event) => {
  const target =
    event.target?.nodeType === Node.TEXT_NODE ? event.target.parentElement : event.target
  return target?.closest?.('a[href]') ?? null
}

/**
 * Wires the chips of one mounted document: once `ready` settles, chips whose
 * target is gone get the deleted class (DOM only: the editor's save and load
 * sanitisers keep nothing but `href`), again whenever blocks are re-rendered
 * (undo, redo, history restore), and the holder's clicks and middle clicks
 * on chips are handled until `dispose`.
 */
export function createLinkChips({ documentId, holder, ready, router, notify }) {
  const controller = new AbortController()
  let statuses = new Map()
  let pendingOpen = null

  function mark(root) {
    const anchors = root.matches?.('a[href]') ? [root] : (root.querySelectorAll?.('a[href]') ?? [])
    for (const anchor of anchors) {
      const parsed = parseCookieLink(anchor.getAttribute('href'))
      // Only add: an unchanged class write would still be a DOM mutation.
      if (
        parsed &&
        statuses.get(key(parsed))?.exists === false &&
        !anchor.classList.contains(MISSING_CLASS)
      ) {
        anchor.classList.add(MISSING_CLASS)
      }
    }
  }

  // Re-rendered blocks are fresh markup without the runtime class.
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType === Node.ELEMENT_NODE) mark(node)
      }
    }
  })

  Promise.all([fetchOutgoingLinks(documentId, { signal: controller.signal }), ready])
    .then(([links]) => {
      if (controller.signal.aborted) return
      statuses = links
      if (![...statuses.values()].some((status) => status.exists === false)) return
      mark(holder)
      observer.observe(holder, { childList: true, subtree: true })
    })
    .catch(() => {})

  function cancelOpen() {
    clearTimeout(pendingOpen)
    pendingOpen = null
  }

  function click(event) {
    // Only the primary button and the middle one; a right click keeps its menu.
    if (event.button !== 0 && event.button !== 1) return
    const anchor = chipAnchor(event)
    const parsed = anchor && parseCookieLink(anchor.getAttribute('href'))
    if (!parsed) return
    // A second click in the window is a double-click: it selects, not opens.
    cancelOpen()
    if (event.button === 0 && event.detail >= 2) {
      event.preventDefault()
      return
    }
    // A drag that selects a chip's text is an edit, not a click on it.
    if (document.getSelection()?.isCollapsed === false) return
    event.preventDefault()
    const route = cookieLinkRoute(parsed, statuses.get(key(parsed)))
    if (!route) notify('This item no longer exists')
    else if (event.button === 1 || event.ctrlKey || event.metaKey) {
      window.open(anchor.getAttribute('href'), '_blank', 'noopener')
    } else {
      pendingOpen = setTimeout(() => {
        pendingOpen = null
        router.push(route)
      }, OPEN_DELAY)
    }
  }

  // On Linux a middle press pastes the primary selection into the editor
  // before the auxclick fires; stop it on Cookie chips. mouseup is covered
  // too, in case a browser pastes on release.
  function mousedown(event) {
    if (event.button !== 1) return
    const anchor = chipAnchor(event)
    if (anchor && parseCookieLink(anchor.getAttribute('href'))) event.preventDefault()
  }

  const events = ['click', 'auxclick']
  for (const type of events) holder.addEventListener(type, click, true)
  holder.addEventListener('dblclick', cancelOpen, true)
  holder.addEventListener('mousedown', mousedown, true)
  holder.addEventListener('mouseup', mousedown, true)
  return {
    click,
    mousedown,
    dispose() {
      controller.abort()
      observer.disconnect()
      cancelOpen()
      for (const type of events) holder.removeEventListener(type, click, true)
      holder.removeEventListener('dblclick', cancelOpen, true)
      holder.removeEventListener('mousedown', mousedown, true)
      holder.removeEventListener('mouseup', mousedown, true)
    },
  }
}
