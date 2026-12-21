// A document tag's icon and colour. They belong to the tag, not to a
// document: set once, shown on every chip and in the sidebar's Tags list.
// The tasks Worker lists them with the workspace metadata and saves one with
// PATCH /documents { kind: 'tag', name, icon?, color? }.
//
// Kept out of the documents store, which only holds the map and delegates
// here, so the store stays within the entry bundle's budget.

import { normalizeDocumentTag } from './documentTags'

// Per store, per tag: the number of the latest save, how many saves are
// still waiting for the Worker, and the style the Worker last confirmed.
// An older answer or failure must not undo a newer choice, and a failure
// goes back to what is stored rather than to another unsaved guess.
const saveState = new WeakMap()

function tagState(store, name) {
  const tags = saveState.get(store) ?? new Map()
  saveState.set(store, tags)
  if (!tags.has(name)) tags.set(name, { seq: 0, pending: 0, stored: undefined, storedSeq: 0 })
  return tags.get(name)
}

function applyTagStyle(store, name, style) {
  const { [name]: _replaced, ...rest } = store.tagStyles
  store.tagStyles = style?.icon || style?.color ? { ...rest, [name]: style } : rest
}

// Starts a save of a tag's style: the new look shows at once, and a
// workspace read answered meanwhile keeps it. Returns the save's number.
function beginTagStyleSave(store, name, patch) {
  const state = tagState(store, name)
  if (state.pending === 0) state.stored = store.tagStyles[name]
  state.pending++
  applyTagStyle(store, name, { icon: null, color: null, ...store.tagStyles[name], ...patch })
  return ++state.seq
}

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

// A workspace read's styles, keeping the look of each tag whose save has
// not been answered yet: the read may have left before the save did.
export function withPendingTagStyles(store, styles) {
  const result = { ...styles }
  for (const [name, state] of saveState.get(store) ?? []) {
    if (state.pending === 0) continue
    delete result[name]
    if (store.tagStyles[name]) result[name] = store.tagStyles[name]
  }
  return result
}

// The styles the Worker has stored: a tag with a save still out shows its
// new look, but only its stored style goes into the offline copy.
function storedTagStyles(store) {
  const styles = { ...store.tagStyles }
  for (const [name, state] of saveState.get(store) ?? []) {
    if (state.pending === 0) continue
    delete styles[name]
    if (state.stored) styles[name] = state.stored
  }
  return styles
}

// Sets a tag's icon and/or colour. `patch` holds only what changes; null
// clears. The new look shows at once. The latest save to fail puts back
// the style the Worker last stored, and once every save of the tag has
// answered, the tag shows exactly that.
export async function saveTagStyle(store, name, patch) {
  const seq = beginTagStyleSave(store, name, patch)
  const state = tagState(store, name)
  try {
    const { tag } = await store.request('PATCH', { body: { kind: 'tag', name, ...patch } })
    // An older save answering late does not replace a newer stored style.
    if (seq > state.storedSeq) {
      state.stored = { icon: tag.icon ?? null, color: tag.color ?? null }
      state.storedSeq = seq
    }
  } catch (error) {
    console.error('Failed to update the tag style:', error)
    if (state.seq === seq) {
      applyTagStyle(store, name, state.stored)
      store.notify('Failed to update the tag.', 'error')
    }
  } finally {
    state.pending--
    if (state.pending === 0 || state.storedSeq === state.seq) {
      applyTagStyle(store, name, state.stored)
    }
    store.cacheTagStyles?.(storedTagStyles(store))
  }
}
