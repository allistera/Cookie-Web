// Pure tree & state helpers for a document's tabs, nested subtabs, and
// active-tab heading outline (Doc Tabs List).

export const DEFAULT_TAB_ID = 'main'
const DEFAULT_TAB_TITLE = 'Tab 1'
export const MAX_DOCUMENT_TABS = 50
export const MAX_TAB_DEPTH = 3

/**
 * Returns the document's normalized tab list. Legacy single-tab documents
 * (`tabs` absent or empty) present one implicit root tab backed by `doc.blocks`.
 */
export function resolveDocumentTabs(doc) {
  const raw = Array.isArray(doc?.tabs) ? doc.tabs : []
  if (!raw.length) {
    return [
      {
        id: DEFAULT_TAB_ID,
        parentId: null,
        title: DEFAULT_TAB_TITLE,
        blocks: Array.isArray(doc?.blocks) ? doc.blocks : [],
      },
    ]
  }
  const tabs = []
  const seen = new Set()
  for (const entry of raw) {
    if (!entry || Array.isArray(entry) || Object(entry) !== entry) continue
    const id = String(entry.id ?? '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    tabs.push({
      id,
      parentId: entry.parentId ? String(entry.parentId).trim() : null,
      title: String(entry.title ?? '').trim() || 'Untitled tab',
      blocks: Array.isArray(entry.blocks) ? entry.blocks : [],
    })
  }
  if (!tabs.length) {
    return [
      {
        id: DEFAULT_TAB_ID,
        parentId: null,
        title: DEFAULT_TAB_TITLE,
        blocks: Array.isArray(doc?.blocks) ? doc.blocks : [],
      },
    ]
  }
  const byId = new Map(tabs.map((tab) => [tab.id, tab]))
  return tabs.map((tab) => {
    if (!tab.parentId || !byId.has(tab.parentId) || tab.parentId === tab.id) {
      return { ...tab, parentId: null }
    }
    const visited = new Set([tab.id])
    let cursor = tab.parentId
    while (cursor) {
      if (visited.has(cursor)) return { ...tab, parentId: null }
      visited.add(cursor)
      cursor = byId.get(cursor)?.parentId ?? null
    }
    return tab
  })
}

/**
 * Builds a hierarchical tree of tabs (`{ ...tab, depth, children }`) preserving
 * sibling order from the flat array.
 */
export function buildTabTree(tabs) {
  const childrenByParent = new Map()
  for (const tab of tabs) {
    const key = tab.parentId ?? null
    if (!childrenByParent.has(key)) childrenByParent.set(key, [])
    childrenByParent.get(key).push(tab)
  }
  const visit = (parentId, depth) =>
    (childrenByParent.get(parentId) ?? []).map((tab) => ({
      ...tab,
      depth,
      children: visit(tab.id, depth + 1),
    }))
  return visit(null, 0)
}

/**
 * Flattens visible tabs in display order, respecting collapsed parent ids.
 */
export function flattenTabTree(tree, collapsedIds = new Set()) {
  const rows = []
  const walk = (nodes) => {
    for (const node of nodes) {
      rows.push(node)
      if (node.children.length && !collapsedIds.has(node.id)) walk(node.children)
    }
  }
  walk(tree)
  return rows
}

/** Returns ancestor tab ids (parent -> root) so an active subtab is always revealed. */
export function tabAncestorIds(tabs, tabId) {
  const byId = new Map(tabs.map((tab) => [tab.id, tab]))
  const ancestors = []
  let cursor = byId.get(tabId)?.parentId ?? null
  const seen = new Set([tabId])
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor)
    ancestors.push(cursor)
    cursor = byId.get(cursor)?.parentId ?? null
  }
  return ancestors
}

/** Picks the next default title (`Tab 2`, `Tab 3`, ... or `Subtab 1`, ...). */
function nextTabTitle(tabs, parentId = null) {
  const existing = new Set(tabs.map((tab) => tab.title.toLowerCase()))
  const prefix = parentId ? 'Subtab' : 'Tab'
  let n = parentId ? 1 : tabs.length + 1
  while (existing.has(`${prefix} ${n}`.toLowerCase())) n += 1
  return `${prefix} ${n}`
}

export function addDocumentTab(tabs, { id, parentId = null, title, blocks = [] }) {
  if (tabs.length >= MAX_DOCUMENT_TABS) return tabs
  const validParent = parentId && tabs.some((tab) => tab.id === parentId) ? parentId : null
  const depth = validParent ? tabAncestorIds(tabs, validParent).length + 1 : 0
  if (depth >= MAX_TAB_DEPTH) return tabs
  const next = {
    id,
    parentId: validParent,
    title: String(title ?? '').trim() || nextTabTitle(tabs, validParent),
    blocks: Array.isArray(blocks) ? blocks : [],
  }
  return [...tabs, next]
}

export function renameDocumentTab(tabs, tabId, title) {
  const cleaned = String(title ?? '').trim()
  if (!cleaned) return tabs
  return tabs.map((tab) => (tab.id === tabId ? { ...tab, title: cleaned } : tab))
}

export function updateDocumentTabBlocks(tabs, tabId, blocks) {
  return tabs.map((tab) => (tab.id === tabId ? { ...tab, blocks } : tab))
}

/** Removes `tabId` and any descendant subtabs, refusing to remove the last tab. */
export function removeDocumentTab(tabs, tabId) {
  const toRemove = new Set([tabId])
  let grew = true
  while (grew) {
    grew = false
    for (const tab of tabs) {
      if (tab.parentId && toRemove.has(tab.parentId) && !toRemove.has(tab.id)) {
        toRemove.add(tab.id)
        grew = true
      }
    }
  }
  const remaining = tabs.filter((tab) => !toRemove.has(tab.id))
  return remaining.length ? remaining : tabs
}

/** Returns the first root tab's blocks, kept mirrored in `documents.blocks`. */
export function primaryTabBlocks(tabs) {
  const firstRoot = tabs.find((tab) => tab.parentId === null) ?? tabs[0]
  return firstRoot?.blocks ?? []
}

/**
 * Every tab for an AI read, with the open tab's live editor blocks in place
 * of the last saved copy. Later tabs keep the blocks already on the document.
 */
export function tabsForAiRead(doc, activeTabId, activeBlocks) {
  return resolveDocumentTabs(doc).map((tab) => ({
    id: tab.id,
    parentId: tab.parentId,
    title: tab.title,
    blocks: tab.id === activeTabId ? activeBlocks : tab.blocks,
  }))
}

/**
 * A PATCH body without the `blocks` its tabs already hold: the Worker works
 * them out from the tabs, and ignores any sent beside them.
 */
export function withoutMirroredBlocks(body) {
  if (!body.tabs?.length) return body
  const { blocks: _blocks, ...rest } = body
  return rest
}

/**
 * Normalizes active-tab headings for the outline: only shown when the active
 * tab has at least 2 headings, with relative depth starting at 0.
 */
export function outlineHeadingsForTab(headings) {
  if (!Array.isArray(headings) || headings.length < 2) return []
  const topLevel = Math.min(...headings.map((entry) => entry.level))
  const seen = new Map()
  return headings.map((entry) => {
    const key = `${entry.level}:${entry.text}`
    const occurrence = seen.get(key) ?? 0
    seen.set(key, occurrence + 1)
    return {
      ...entry,
      depth: Math.max(0, entry.level - topLevel),
      occurrence,
      key: `${entry.id || key}:${occurrence}`,
    }
  })
}
