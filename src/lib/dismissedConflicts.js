// Scheduling conflicts the user has dismissed from the calendar's insight
// card, remembered in this browser so a dismissed overlap stays hidden.
const STORAGE_KEY = 'cookie:calendar:dismissed-conflicts'
// Oldest keys fall off first; far more than anyone has live at once.
const MAX_DISMISSED = 200

/**
 * One key per pair of overlapping events, the same whichever way round they
 * are given. The date is part of it so that dismissing one occurrence of a
 * repeating event leaves the others to be reported.
 *
 * @param {{ id: string, date: string }} a
 * @param {{ id: string, date: string }} b
 */
export function conflictKey(a, b) {
  return [`${a.id}@${a.date}`, `${b.id}@${b.date}`].sort().join('|')
}

/** @returns {Set<string>} */
export function loadDismissedConflicts() {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
    return new Set(Array.isArray(stored) ? stored.map(String) : [])
  } catch {
    return new Set()
  }
}

/** @param {Set<string>} dismissed */
export function saveDismissedConflicts(dismissed) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...dismissed].slice(-MAX_DISMISSED)))
  } catch {
    // Blocked or full storage: the conflict stays dismissed for this visit.
  }
}
