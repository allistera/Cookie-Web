import { ref } from 'vue'

// Pause is per account in this browser, shared by its open tabs. Keep the
// same timestamp format so a pause set by an older version still works.
const STORAGE_KEY = 'cookie:inbox-pause'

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

/** This account's pause as { at }, with `at` in milliseconds, or null. */
export function inboxPauseOf(userId) {
  const pause = pauses.value[userId]
  const at = Date.parse(pause?.at)
  return Number.isNaN(at) ? null : { at }
}

function store(userId, pause) {
  const next = readStored()
  if (pause) next[userId] = pause
  else delete next[userId]
  pauses.value = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Blocked or full storage: the pause lasts until the page is reloaded.
  }
}

export function pauseInbox(userId) {
  store(userId, { at: new Date().toISOString() })
}

export function resumeInbox(userId) {
  store(userId, null)
}
