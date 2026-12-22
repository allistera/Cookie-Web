// `[[` link autocomplete in the document editor: spotting the trigger at the
// caret, merging search rows and calendar events into one short list, and
// swapping the typed `[[query` for a Cookie link. Loaded on the first `[[`,
// never with the editor itself.
import { cookieLinkHref, parseCookieLink, LINK_TYPES } from './documentLinks'
import { fileKind, formatBytes } from './documentFiles'
import { formatDay, toIso } from '../tasks/taskSchedule'

export const MAX_SUGGESTIONS = 8
const MIN_QUERY = 2

// The query is everything after the last `[[` before the caret, as long as it
// holds no `]]` (the link was closed by hand) and no line break.
/** @internal */
export function detectLinkTrigger(textBeforeCaret) {
  const text = String(textBeforeCaret ?? '')
  const start = text.lastIndexOf('[[')
  if (start === -1) return null
  const query = text.slice(start + 2)
  if (query.trim().length < MIN_QUERY || query.includes(']]') || /[\r\n]/.test(query)) return null
  return { query, start }
}

// Only a paragraph, a header or a List item's own text may hold a link: never
// the inside of a code, table, kanban, Excalidraw or contents block, even when
// one of those happens to use paragraph-like markup inside itself.
const EDITABLE = '.ce-paragraph, .ce-header, .cdx-list__item-content'

function linkableRoot(node) {
  const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement
  const root = element?.closest(EDITABLE)
  const tool = root?.closest('.ce-block')?.querySelector(':scope > .ce-block__content > *')
  if (!tool) return null
  if (root === tool) return root.matches('.ce-paragraph, .ce-header') ? root : null
  return tool.matches('.cdx-list') && root.matches('.cdx-list__item-content') ? root : null
}

// Text from the start of `root` to the caret, with a <br> read as a line break
// so a query can't run across one.
function textBefore(root, caret) {
  const before = document.createRange()
  before.selectNodeContents(root)
  before.setEnd(caret.startContainer, caret.startOffset)
  const walker = document.createTreeWalker(
    before.cloneContents(),
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
  )
  let text = ''
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) text += node.data
    else if (node.nodeName === 'BR') text += '\n'
  }
  return text
}

function caretRect(caret, root) {
  const rect = caret.getBoundingClientRect?.()
  return rect && (rect.width || rect.height || rect.left || rect.top)
    ? rect
    : root.getBoundingClientRect()
}

// The open trigger at the selection, or null.
export function linkTriggerAt(selection) {
  if (!selection?.rangeCount || !selection.isCollapsed) return null
  const caret = selection.getRangeAt(0)
  const root = linkableRoot(caret.startContainer)
  if (!root) return null
  const trigger = detectLinkTrigger(textBefore(root, caret))
  if (!trigger) return null
  const { left, top, bottom } = caretRect(caret, root)
  return { root, trigger, rect: { left, top, bottom } }
}

const localDay = (timestamp) => {
  const date = new Date(timestamp)
  return Number.isNaN(date.getTime()) ? '' : toIso(date)
}

function searchSuggestion(row, today, projectName) {
  switch (row?.type) {
    case 'document':
      return { type: 'document', id: row.id, date: null, title: row.title || 'Untitled', hint: '' }
    case 'email': {
      const day = formatDay(localDay(row.sent_at), today)
      const sender = row.from_name || row.from_address || ''
      return {
        type: 'email',
        id: row.id,
        date: null,
        title: row.subject || '(no subject)',
        hint: [sender, day].filter(Boolean).join(' · '),
      }
    }
    case 'task':
      return {
        type: 'task',
        id: row.id,
        date: null,
        title: row.content || 'Untitled task',
        hint: row.projectId ? (projectName?.(row.projectId) ?? '') : 'Inbox',
        projectId: row.projectId ?? null,
      }
    default:
      return null
  }
}

function eventSuggestion(event, today) {
  const time = event.allDay ? 'All day' : event.start ? String(event.start).slice(0, 5) : ''
  return {
    type: 'event',
    id: String(event.id),
    date: event.date,
    title: event.title || 'Untitled event',
    hint: [formatDay(event.date, today), time].filter(Boolean).join(' · '),
  }
}

const dayNumber = (iso) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000

// Every row that can become a link, grouped document → email → task → event → file
// and at most MAX_SUGGESTIONS in all. Places are dealt round-robin across the
// groups first, so a full page of documents can't hide every matching event.
export function mergeSuggestions({
  search = [],
  events = [],
  files = [],
  query = '',
  excludeDocumentId = null,
  today = new Date(),
  projectName,
}) {
  const todayIso = toIso(today)
  const needle = String(query).trim().toLowerCase()
  const linkable = (item) =>
    item &&
    parseCookieLink(cookieLinkHref(item)) &&
    !(item.type === 'document' && item.id === excludeDocumentId)
  const fromSearch = search.map((row) => searchSuggestion(row, todayIso, projectName))
  for (const file of files) {
    const kind = fileKind(file.mime_type)
    fromSearch.push({
      type: 'file',
      id: file.id,
      title: file.name,
      date: null,
      hint: file.size_bytes == null ? kind : `${kind} · ${formatBytes(file.size_bytes)}`,
    })
  }
  const seen = new Set()
  const fromEvents = events
    .filter((event) =>
      String(event?.title ?? '')
        .toLowerCase()
        .includes(needle),
    )
    .filter((event) => !seen.has(event.id) && seen.add(event.id))
    .map((event) => eventSuggestion(event, todayIso))
    .filter(linkable)
    .sort(
      (left, right) =>
        Math.abs(dayNumber(left.date) - dayNumber(todayIso)) -
          Math.abs(dayNumber(right.date) - dayNumber(todayIso)) ||
        left.date.localeCompare(right.date),
    )
  const groups = LINK_TYPES.map((type) =>
    (type === 'event' ? fromEvents : fromSearch.filter((item) => item?.type === type))
      .filter(linkable)
      .map((item) => ({ projectId: null, ...item })),
  )
  const taken = groups.map(() => 0)
  for (let total = 0, progress = true; total < MAX_SUGGESTIONS && progress;) {
    progress = false
    groups.forEach((group, index) => {
      if (total < MAX_SUGGESTIONS && taken[index] < group.length) {
        taken[index] += 1
        total += 1
        progress = true
      }
    })
  }
  return groups.flatMap((group, index) => group.slice(0, taken[index]))
}

// Replaces the `[[query` that ends at the collapsed `range` with a link to
// `suggestion` and a trailing space, and leaves the caret after the space.
export function insertCookieLink(range, trigger, suggestion) {
  const root = linkableRoot(range.startContainer) ?? range.startContainer.parentElement
  const caret = document.createRange()
  caret.setStart(range.startContainer, range.startOffset)
  const before = document.createRange()
  before.selectNodeContents(root)
  before.setEnd(caret.startContainer, caret.startOffset)
  // Text nodes up to the caret, cut at the caret; the `[[query` is their last
  // query.length + 2 characters (it holds no line break, so no <br> either).
  const pieces = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!before.intersectsNode(node)) continue
    pieces.push({ node, end: node === caret.startContainer ? caret.startOffset : node.length })
  }
  let remaining = trigger.query.length + 2
  let start = null
  for (let index = pieces.length - 1; index >= 0 && remaining > 0; index -= 1) {
    const { node, end } = pieces[index]
    const used = Math.min(end, remaining)
    remaining -= used
    start = { node, offset: end - used }
  }
  if (!start) return

  // Inline wrappers (bold, italic) around either end of the cut, which it
  // may leave empty.
  const wrappers = new Set()
  for (const end of [start.node, caret.startContainer]) {
    for (let node = end.parentElement; node && node !== root; node = node.parentElement) {
      wrappers.add(node)
    }
  }
  const replaced = document.createRange()
  replaced.setStart(start.node, start.offset)
  replaced.setEnd(caret.startContainer, caret.startOffset)
  replaced.deleteContents()
  const anchor = document.createElement('a')
  anchor.setAttribute('href', cookieLinkHref(suggestion))
  anchor.textContent = suggestion.title
  const space = document.createTextNode('\u00a0')
  replaced.insertNode(space)
  replaced.insertNode(anchor)
  for (const element of wrappers) {
    if (element.isConnected && !element.textContent && !element.querySelector('br, img')) {
      element.remove()
    }
  }

  const after = document.createRange()
  after.setStart(space, 1)
  after.collapse(true)
  const selection = document.getSelection()
  selection.removeAllRanges()
  selection.addRange(after)
}
