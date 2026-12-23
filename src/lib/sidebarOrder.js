// Store only stable built-in IDs. Ignore stale entries and duplicates, and
// include new links even if the user saved an order before they existed.
export function orderedItems(items, ids) {
  if (!Array.isArray(ids)) return items
  const remaining = new Map(items.map((item) => [item.id, item]))
  const ordered = []
  for (const id of ids) {
    if (remaining.has(id)) {
      ordered.push(remaining.get(id))
      remaining.delete(id)
    }
  }
  return [...ordered, ...remaining.values()]
}

export function readSidebarOrder(key, sections) {
  try {
    const saved = JSON.parse(globalThis.localStorage.getItem(key))
    const groups = ['sections', ...sections.map((section) => section.id)]
    return Object.fromEntries(
      groups.filter((id) => Array.isArray(saved?.[id])).map((id) => [id, saved[id]]),
    )
  } catch {
    return {}
  }
}
