import { ref } from 'vue'

// When each account's inbox was paused, as { [userId]: ISO time }. Kept in
// this browser only (no cross-device sync), and shared by its open tabs.
const STORAGE_KEY = 'cookie:inbox-paused-at'

function readStored() {
  try {
    return { ...JSON.parse(localStorage.getItem(STORAGE_KEY)) }
  } catch {
    return {}
  }
}

const pauses = ref(readStored())

globalThis.addEventListener?.('storage', (event) => {
  // A null key means the whole storage was cleared.
  if (event.key === STORAGE_KEY || event.key === null) pauses.value = readStored()
})

/** The time this account's inbox was paused, in milliseconds, or null. */
export function inboxPausedAt(userId) {
  const time = Date.parse(pauses.value[userId])
  return Number.isNaN(time) ? null : time
}

export function setInboxPaused(userId, paused) {
  if (!userId) return
  const next = readStored()
  if (paused) next[userId] = new Date().toISOString()
  else delete next[userId]
  pauses.value = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Blocked or full storage: the pause lasts until the page is reloaded.
  }
}
