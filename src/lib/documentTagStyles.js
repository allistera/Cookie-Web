// A document tag's icon and colour. They belong to the tag, not to a
// document: set once, shown on every chip and in the sidebar's Tags list.
// The tasks Worker lists them with the workspace metadata and saves one with
// PATCH /documents { kind: 'tag', name, icon?, color? }.
//
// Kept out of the documents store, which only holds the map and delegates
// here, so the store stays within the entry bundle's budget.

import { normalizeDocumentTag } from './documentTags'

// Latest save per tag, per store: an older answer or failure must not undo a
// newer choice for the same tag.
const latestSaves = new WeakMap()

// The Worker's [{ name, icon, color }] as { [name]: { icon, color } }. An
// older Worker sends no list at all.
export function readTagStyles(list) {
  const styles = {}
  if (!Array.isArray(list)) return styles
  for (const entry of list) {
    const name = normalizeDocumentTag(entry?.name)
    if (name) styles[name] = { icon: entry.icon ?? null, color: entry.color ?? null }
  }
  return styles
}

function applyStyle(store, name, style) {
  const { [name]: _replaced, ...rest } = store.tagStyles
  store.tagStyles = style?.icon || style?.color ? { ...rest, [name]: style } : rest
}

// Sets a tag's icon and/or colour. `patch` holds only what changes; null
// clears. The new look shows at once and is put back if the save fails.
export async function saveTagStyle(store, name, patch) {
  const saves = latestSaves.get(store) ?? new Map()
  latestSaves.set(store, saves)
  const seq = (saves.get(name) ?? 0) + 1
  saves.set(name, seq)
  const isLatest = () => saves.get(name) === seq

  const previous = store.tagStyles[name]
  applyStyle(store, name, { icon: null, color: null, ...previous, ...patch })
  try {
    const { tag } = await store.request('PATCH', { body: { kind: 'tag', name, ...patch } })
    if (isLatest()) applyStyle(store, name, { icon: tag.icon ?? null, color: tag.color ?? null })
  } catch (error) {
    console.error('Failed to update the tag style:', error)
    if (isLatest()) applyStyle(store, name, previous)
    store.notify('Failed to update the tag.', 'error')
  }
}
