// Loaded with the inbox reader and bulk bar. The startup store only needs
// the underlying PATCH transport for outbox replay.
import { snoozeLabel } from '../features/mail/smartSnooze'
import { cacheMailSchedule, offlineOwner } from '../lib/offlineCache'
import { matchingEmailCopies } from './mailboxModel'
import {
  isWithheld,
  isInboxRow,
  isSnoozedAt,
  untrackInboxRemoval,
  reversibleMessageUpdate,
  trackInboxRemoval,
} from './messageUpdates'

// A condition starts when accepted by the server. Never replay a wait
// from the offline outbox after the reply or completion already happened.
export async function smartSnoozeEmail(store, email, condition) {
  const generation = store.composeGeneration
  try {
    const { message } = await store.sendMessagePatch(
      email.id,
      { smart_snooze: condition },
      offlineOwner(),
      isSnoozedAt(email.scheduledFor),
    )
    if (generation !== store.composeGeneration) return false
    if (
      condition.kind === 'event' &&
      (!store.nextMeetingWake ||
        Date.parse(message.scheduled_for) < Date.parse(store.nextMeetingWake))
    ) {
      store.nextMeetingWake = message.scheduled_for
    }
    return scheduleEmail(
      store,
      email,
      message.scheduled_for,
      snoozeLabel(message.smart_snooze),
      true,
      null,
      null,
      message.smart_snooze,
    )
  } catch (error) {
    if (generation === store.composeGeneration)
      store.notify(
        error.userMessage || 'Could not snooze this email. Check your connection and try again.',
        'error',
      )
    return false
  }
}

export async function unsnoozeEmail(store, email) {
  const generation = store.composeGeneration
  try {
    await store.sendMessagePatch(email.id, { smart_snooze: null }, offlineOwner(), true)
    if (generation !== store.composeGeneration) return
    store.releaseEmail(email.id)
    await Promise.all([
      store.isInboxLoaded ? store.refreshInboxEmails() : store.loadInboxState({ force: true }),
      store.isSnoozedLoaded ? store.loadSnoozedEmails() : Promise.resolve(),
    ])
    store.notify('Returned to Inbox.', 'info')
  } catch {
    if (generation === store.composeGeneration)
      store.notify('Could not return this email to Inbox.', 'error')
  }
}

// Moves an inbox message out of sight until its scheduled time. Future
// messages live in the Snoozed folder; the inbox API returns them again
// once due, when the view places them in the Due Today group.
export async function scheduleEmail(
  store,
  email,
  scheduledFor,
  label,
  shouldNotify = true,
  undoActions = null,
  persist = null,
  condition = null,
) {
  if (!email) return false
  const inboxIndex = store.traditionalEmails.findIndex((item) => item.id === email.id)
  const inboxItem = inboxIndex > -1 ? store.traditionalEmails[inboxIndex] : null
  const snoozedIndex = store.snoozedEmails.findIndex((item) => item.id === email.id)
  const previousScheduledFor = email.scheduledFor
  const previousCondition = email.smartSnooze
  const wasUnreadInbox = inboxIndex > -1 && email.unread && isInboxRow(store, email)
  const eligible = !email.isSent && !email.isSpam && !email.isArchived && !isWithheld(email)
  const previouslySnoozed = eligible && isSnoozedAt(previousScheduledFor)
  const willBeSnoozed = eligible && isSnoozedAt(scheduledFor)
  const snoozedDelta = Number(willBeSnoozed) - Number(previouslySnoozed)
  let applied = false

  const apply = () => {
    if (applied) return
    applied = true
    for (const copy of matchingEmailCopies(store, email)) {
      copy.scheduledFor = scheduledFor
      copy.smartSnooze = condition
    }
    store.snoozedCount = Math.max(0, store.snoozedCount + snoozedDelta)
    if (inboxIndex > -1) {
      const currentIndex = store.traditionalEmails.findIndex((item) => item.id === email.id)
      if (currentIndex > -1) store.traditionalEmails.splice(currentIndex, 1)
    }
    store.releaseEmail(email.id)
    if (wasUnreadInbox) store.unreadInboxCount = Math.max(0, store.unreadInboxCount - 1)
    if (
      willBeSnoozed &&
      store.isSnoozedLoaded &&
      snoozedIndex === -1 &&
      !store.snoozedEmails.some((item) => item.id === email.id)
    ) {
      store.snoozedEmails.unshift(email)
    }
  }
  const restore = () => {
    if (!applied) return
    applied = false
    untrackInboxRemoval(email.id)
    for (const copy of matchingEmailCopies(store, email)) {
      copy.scheduledFor = previousScheduledFor
      copy.smartSnooze = previousCondition
    }
    store.snoozedCount = Math.max(0, store.snoozedCount - snoozedDelta)
    if (inboxIndex > -1 && !store.traditionalEmails.some((item) => item.id === email.id)) {
      store.traditionalEmails.splice(
        Math.min(inboxIndex, store.traditionalEmails.length),
        0,
        inboxItem ?? email,
      )
    }
    if (snoozedIndex === -1) {
      const currentIndex = store.snoozedEmails.findIndex((item) => item.id === email.id)
      if (currentIndex > -1) store.snoozedEmails.splice(currentIndex, 1)
    }
    if (wasUnreadInbox) store.unreadInboxCount++
  }

  const owner = offlineOwner()
  const changes = { scheduled_for: scheduledFor }
  const { persistence, undo } = reversibleMessageUpdate(store, {
    email,
    apply,
    restore,
    changes,
    undoChanges: previousCondition
      ? { smart_snooze: previousCondition }
      : { scheduled_for: previousScheduledFor },
    message: condition ? `Snoozed · ${label}` : `Scheduled for ${label}.`,
    errorMessage: 'Failed to schedule email.',
    shouldNotify,
    persist: (next) => {
      // Smart Snooze already persisted the initial change above.
      if (condition && next === changes) return Promise.resolve()
      // Undo has already restored the local row. Capture the transition
      // from the operation, even when neither cached page contains it.
      const wasWaiting = !eligible ? null : next === changes ? previouslySnoozed : willBeSnoozed
      if (next.smart_snooze) return store.sendMessagePatch(email.id, next, owner, wasWaiting)
      if (!persist || next !== changes) return store.updateMessage(email.id, next, wasWaiting)
      return persist(email, next).then(async (result) => {
        if (eligible && result?.ids?.includes(email.id)) {
          await cacheMailSchedule(email.id, next, owner, wasWaiting)
        }
        return result
      })
    },
  })
  if (inboxIndex > -1) trackInboxRemoval(email.id, persistence)
  const success = await persistence
  if (success && undoActions) undoActions.push(undo)
  return success
}
