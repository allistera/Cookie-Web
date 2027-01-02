import { ref } from 'vue'

// Away presence is per account in this browser, shared across open tabs.
// After 12+ hours without activity, the user is marked as returning so Today
// offers "Catch up on time away" until they open the briefing or sign out.
const STORAGE_KEY = 'cookie:away-presence'
const AWAY_THRESHOLD_MS = 12 * 60 * 60 * 1000
const ACTIVITY_THROTTLE_MS = 60 * 1000

function readStored() {
  try {
    return { ...JSON.parse(localStorage.getItem(STORAGE_KEY)) }
  } catch {
    return {}
  }
}

const presence = ref(readStored())

globalThis.addEventListener?.('storage', (event) => {
  // A null key means the whole storage was cleared.
  if (event.key === STORAGE_KEY || event.key === null) presence.value = readStored()
})

function writeStored(next) {
  presence.value = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Blocked or full storage: the state lasts until the page is reloaded.
  }
}

/** Timestamp (ms) of the last activity before an absence of 12+ hours, or null. */
export function awaySinceOf(owner) {
  if (!owner) return null
  const at = Date.parse(presence.value[owner]?.awaySince)
  return Number.isNaN(at) ? null : at
}

export function recordActivity(owner, now = Date.now()) {
  if (!owner || !Number.isFinite(now)) return
  const all = readStored()
  const entry = all[owner]
  const last = Date.parse(entry?.lastActiveAt)
  const away = Date.parse(entry?.awaySince)
  const iso = new Date(now).toISOString()

  if (Number.isNaN(last)) {
    all[owner] = { lastActiveAt: iso, awaySince: null }
    writeStored(all)
    return
  }

  const elapsed = now - last
  if (elapsed >= AWAY_THRESHOLD_MS) {
    const awaySince = Number.isNaN(away)
      ? new Date(last).toISOString()
      : new Date(away).toISOString()
    all[owner] = { lastActiveAt: iso, awaySince }
    writeStored(all)
    return
  }

  if (elapsed >= ACTIVITY_THROTTLE_MS) {
    all[owner] = {
      lastActiveAt: iso,
      awaySince: Number.isNaN(away) ? null : new Date(away).toISOString(),
    }
    writeStored(all)
    return
  }

  presence.value = all
}

export function acknowledgeAway(owner, now = Date.now()) {
  if (!owner || !Number.isFinite(now)) return
  const all = readStored()
  all[owner] = { lastActiveAt: new Date(now).toISOString(), awaySince: null }
  writeStored(all)
}

export function clearAwayPresence(owner) {
  if (!owner) return
  const all = readStored()
  delete all[owner]
  writeStored(all)
}
