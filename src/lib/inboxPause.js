import { ref } from 'vue'

// Each account's pause, as { [userId]: { at, shown } }: the ISO time it began,
// and the ids of mail already in the inbox then that is dated later still (a
// sender's clock can run fast) and so must not be taken for new. Kept in this
// browser only (no cross-device sync), and shared by its open tabs.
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

/** This account's pause as { at, shown }, with `at` in milliseconds, or null. */
export function inboxPauseOf(userId) {
  const pause = pauses.value[userId]
  const at = Date.parse(pause?.at)
  return Number.isNaN(at) ? null : { at, shown: new Set(pause.shown) }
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

/** Pauses the inbox now; `emails` is the mail already in it. */
export function pauseInbox(userId, emails) {
  const now = Date.now()
  const shown = emails.filter(({ sentAt }) => Date.parse(sentAt) > now).map(({ id }) => id)
  store(userId, { at: new Date(now).toISOString(), shown })
}

export function resumeInbox(userId) {
  store(userId, null)
}
