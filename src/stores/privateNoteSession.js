// Keep unfinished notes across reader navigation, outside serializable store
// state. A late save can only change the maps from its own sign-in.
const sessions = new WeakMap()

export function privateNoteSession(store) {
  if (!sessions.has(store)) sessions.set(store, { drafts: new Map(), saving: new Map() })
  return sessions.get(store)
}

export function resetPrivateNoteSession(store) {
  sessions.delete(store)
}
