import { snoozeLabel } from '../features/mail/smartSnooze'
import { cacheMailSchedule, offlineOwner } from '../lib/offlineCache'
import { isNetworkError, noteNetworkFailure } from '../lib/connectivity'
import { OUTBOX_STORE, getOfflineDb } from '../lib/offlineDb'
import { enqueueOutbox, enqueueOutboxBatch, refreshOutboxPending, stillQueued } from '../lib/outbox'
import { MESSAGE_PATCH, matchingEmailCopies } from './mailboxModel'
import { MESSAGES_API_URL } from '../lib/apiWorkers'
import { jsonRequest } from '../lib/jsonRequest'
import {
  pendingStarUpdates,
  pendingUnreadUpdates,
  serializePerMessage,
  latestStarAction,
  isWithheld,
  syncFolderMembership,
  isInboxRow,
  isSnoozedAt,
  untrackInboxRemoval,
  reversibleMessageUpdate,
  trackInboxRemoval,
  captureListPositions,
  removeFromCapturedLists,
  restoreCapturedLists,
  latestSpamAction,
  pendingSpamUpdates,
  pendingReadActions,
  adjustUnreadCount,
  finishReadChange,
} from './messageUpdates'

function writeMessages(headers, method, body) {
  return jsonRequest(`${MESSAGES_API_URL}/messages`, { method, headers, body })
}

let starActionSeq = 0
let spamActionSeq = 0

// Capture ownership before waiting behind an earlier click. A batch has its
// own owner check after all of its per-message reservations are ready.
function serializeFlag(pending, id, run) {
  const owner = offlineOwner()
  return serializePerMessage(pending, id, () => (owner === offlineOwner() ? run() : undefined))
}

function startReadChange(id, unread) {
  const action = { unread, delta: 0, settledSeq: Infinity }
  pendingReadActions.set(id, action)
  return action
}

// Replace older reads durably before sending. Even if cleanup fails or the
// tab closes after the PATCH, replay then sends the user's latest choice.
async function stageQueuedReads(db, owner, ids, unread) {
  const entries = await Promise.all(ids.map((id) => db.outboxEntry(owner, MESSAGE_PATCH, id)))
  const queued = new Map(
    entries
      .filter((entry) => entry?.payload.is_unread !== undefined)
      .map((entry) => [entry.seq, entry]),
  )
  if (!queued.size) return []
  const staged = []
  const keys = [...queued.values()].map(({ key }) => [owner, MESSAGE_PATCH, key])
  const stored = await db.updateOutbox(keys, (current) => {
    const writes = []
    for (const entry of current) {
      const original = queued.get(entry.seq)
      if (!original || original.readRevision !== entry.readRevision) continue
      const revision = (entry.revision ?? 1) + 1
      staged.push({ original, revision })
      writes.push({
        ...entry,
        revision,
        readRevision: revision,
        payload: { ...entry.payload, is_unread: unread },
      })
    }
    return writes
  })
  if (!stored) throw new Error('Could not replace the queued read')
  return staged
}

// A refusal restores the previous flag. A newer read owns its own revision,
// while other queued edits to the same message survive either outcome.
async function settleQueuedRead(db, { original, revision }, accepted) {
  const settle = (current) => {
    if (current?.owner !== original.owner || current.readRevision !== revision) return
    const payload = { ...current.payload }
    if (accepted) delete payload.is_unread
    else payload.is_unread = original.payload.is_unread
    if (Object.keys(payload).length === 1) return null
    const next = current.revision + 1
    return { ...current, payload, revision: next, readRevision: next }
  }
  // null means the transaction failed. false means a newer edit won.
  const commit = () => db.mutate(OUTBOX_STORE, original.seq, settle)
  return (await commit()) ?? commit()
}

async function writeWithQueuedReads(owner, ids, changes, send) {
  if (changes.is_unread === undefined) return send()
  const db = getOfflineDb()
  const staged = await stageQueuedReads(db, owner, ids, changes.is_unread)
  let updated
  try {
    if (owner !== offlineOwner()) throw new Error('The signed-in account changed')
    const result = await send()
    if (staged.length) updated = new Set(result?.ids ?? ids)
    return result
  } finally {
    if (staged.length) {
      const settled = await Promise.all(
        staged.map((entry) => settleQueuedRead(db, entry, updated?.has(entry.original.key))),
      )
      if (settled.some(Boolean)) await refreshOutboxPending()
    }
  }
}

export const messageActions = {
  // Persists a flag change. When the messages Worker cannot be reached the
  // change is queued in the outbox instead and resolves { queued: true }:
  // the optimistic state stays on screen and the PATCH goes out on
  // reconnect (replayMessagePatch). HTTP failures still reject, so the
  // callers' rollbacks run for a change the server actually refused.
  async updateMessage(id, changes, wasWaiting) {
    const owner = offlineOwner()
    try {
      return await writeWithQueuedReads(owner, [id], changes, () =>
        this.sendMessagePatch(id, changes, owner, wasWaiting),
      )
    } catch (error) {
      if (!isNetworkError(error)) throw error
      noteNetworkFailure()
      // A queue that cannot be written rejects here, so the caller rolls
      // the change back and says it failed rather than keeping a change
      // nothing will ever send.
      await enqueueOutbox({ kind: MESSAGE_PATCH, key: id, payload: { id, ...changes } }, owner)
      return { queued: true }
    }
  },

  async sendMessagePatch(id, changes, owner = offlineOwner(), wasWaiting) {
    const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
    if (owner !== offlineOwner()) throw new Error('The signed-in account changed')
    const result = await writeMessages(headers, 'PATCH', { id, ...changes })
    // Digest and outbox replay may know only the id. In that case the
    // cache can infer membership from its own pages. Null means excluded.
    if (
      result?.message &&
      wasWaiting !== null &&
      ('smart_snooze' in changes || 'scheduled_for' in changes)
    ) {
      await cacheMailSchedule(id, result.message, owner, wasWaiting)
    }
    return result
  },

  async sendMessagesPatch(ids, changes, owner = offlineOwner()) {
    try {
      const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
      if (owner !== offlineOwner()) throw new Error('The signed-in account changed')
      return await writeWithQueuedReads(owner, ids, changes, () =>
        writeMessages(headers, 'PATCH', { ids, ...changes }),
      )
    } catch (error) {
      if (!isNetworkError(error)) throw error
      noteNetworkFailure()
      await enqueueOutboxBatch(
        ids.map((id) => ({
          kind: MESSAGE_PATCH,
          key: id,
          payload: { id, ...changes },
        })),
        owner,
      )
      return { queued: true }
    }
  },

  // Holds each message's ordinary single-row update queue while one batch
  // request runs, preserving click order without splitting the request.
  async sendMessagesPatchSerialized(ids, changes) {
    const owner = offlineOwner()
    const pending =
      changes.is_starred !== undefined
        ? pendingStarUpdates
        : changes.is_unread !== undefined
          ? pendingUnreadUpdates
          : null
    if (!pending) return this.sendMessagesPatch(ids, changes)

    const uniqueIds = [...new Set(ids)]
    if (!uniqueIds.length) return { updated: 0, ids: [] }
    // A refresh may have already captured the old queued flags. Give a
    // bulk read the same ordering against that request as a single toggle.
    const reads =
      changes.is_unread === undefined
        ? []
        : uniqueIds.map((id) => [id, startReadChange(id, changes.is_unread)])
    let release
    const hold = new Promise((resolve) => {
      release = resolve
    })
    let readyCount = 0
    let markAllReady
    const allReady = new Promise((resolve) => {
      markAllReady = resolve
    })
    const reservations = uniqueIds.map((id) =>
      serializePerMessage(pending, id, async () => {
        readyCount++
        if (readyCount === uniqueIds.length) markAllReady()
        await hold
      }),
    )
    let updated
    try {
      await allReady
      const result = await this.sendMessagesPatch(uniqueIds, changes, owner)
      updated = new Set(result?.ids ?? uniqueIds)
      return result
    } finally {
      for (const [id, action] of reads) {
        if (updated?.has(id) && owner === offlineOwner()) finishReadChange(id, action)
        else if (pendingReadActions.get(id) === action) pendingReadActions.delete(id)
      }
      release()
      await Promise.all(reservations)
    }
  },

  async sendMessagesPost(ids, action, extra = {}) {
    const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
    return await writeMessages(headers, 'POST', { ids, action, ...extra })
  },

  replayMessagePatch({ id, ...changes }, { owner = offlineOwner(), entry, acknowledge } = {}) {
    const send = () => this.sendMessagePatch(id, changes, owner)
    if (changes.is_unread === undefined) return send()
    // A live toggle may have already superseded this replay snapshot by
    // the time its turn arrives. Check inside the same per-message queue.
    return serializePerMessage(pendingUnreadUpdates, id, async () => {
      if (entry && !(await stillQueued(entry))) return
      await send()
      const removed = await acknowledge?.()
      // A fetch can start before replay and read the outbox after the
      // acknowledgement, even while a newer click waits in this queue.
      if (removed && owner === offlineOwner()) finishReadChange(id, { unread: changes.is_unread })
    })
  },

  // Optimistically flips starred state and persists it; reverts on failure.
  // PATCHes are serialized per message (see pendingStarUpdates) so two rapid
  // toggles can't reach the server out of click order.
  adjustStarredCount(delta) {
    this.starredCount = Math.max(0, this.starredCount + delta)
  },

  toggleStar(email) {
    const generation = this.composeGeneration
    const seq = ++starActionSeq
    latestStarAction.set(email.id, seq)
    const nextStarred = !email.starred
    for (const copy of matchingEmailCopies(this, email)) {
      copy.starred = nextStarred
    }
    if (!isWithheld(email)) this.adjustStarredCount(nextStarred ? 1 : -1)
    if (this.isStarredLoaded && !isWithheld(email))
      syncFolderMembership(this.starredEmails, email, nextStarred)
    serializeFlag(pendingStarUpdates, email.id, () =>
      this.updateMessage(email.id, { is_starred: nextStarred }).catch((error) => {
        if (generation !== this.composeGeneration) return
        console.error('Failed to update starred state:', error)
        // Only revert if a later toggle hasn't already moved past this one.
        if (latestStarAction.get(email.id) === seq) {
          for (const copy of matchingEmailCopies(this, email)) {
            copy.starred = !nextStarred
          }
          if (!isWithheld(email)) this.adjustStarredCount(nextStarred ? -1 : 1)
          if (this.isStarredLoaded && !isWithheld(email))
            syncFolderMembership(this.starredEmails, email, !nextStarred)
        }
        this.notify('Failed to update starred state.', 'error')
      }),
    )
  },

  // A condition starts when accepted by the server. Never replay a wait
  // from the offline outbox after the reply or completion already happened.
  async smartSnoozeEmail(email, condition) {
    const generation = this.composeGeneration
    try {
      const { message } = await this.sendMessagePatch(
        email.id,
        { smart_snooze: condition },
        offlineOwner(),
        isSnoozedAt(email.scheduledFor),
      )
      if (generation !== this.composeGeneration) return false
      if (
        condition.kind === 'event' &&
        (!this.nextMeetingWake ||
          Date.parse(message.scheduled_for) < Date.parse(this.nextMeetingWake))
      ) {
        this.nextMeetingWake = message.scheduled_for
      }
      return this.scheduleEmail(
        email,
        message.scheduled_for,
        snoozeLabel(message.smart_snooze),
        true,
        null,
        null,
        message.smart_snooze,
      )
    } catch (error) {
      if (generation === this.composeGeneration)
        this.notify(
          error.userMessage || 'Could not snooze this email. Check your connection and try again.',
          'error',
        )
      return false
    }
  },

  async unsnoozeEmail(email) {
    const generation = this.composeGeneration
    try {
      await this.sendMessagePatch(email.id, { smart_snooze: null }, offlineOwner(), true)
      if (generation !== this.composeGeneration) return
      this.releaseEmail(email.id)
      await this.refreshInbox()
      this.notify('Returned to Inbox.', 'info')
    } catch {
      if (generation === this.composeGeneration)
        this.notify('Could not return this email to Inbox.', 'error')
    }
  },

  // Moves an inbox message out of sight until its scheduled time. Future
  // messages live in the Snoozed folder; the inbox API returns them again
  // once due, when the view places them in the Due Today group.
  async scheduleEmail(
    email,
    scheduledFor,
    label,
    shouldNotify = true,
    undoActions = null,
    persist = null,
    condition = null,
  ) {
    if (!email) return false
    const inboxIndex = this.traditionalEmails.findIndex((item) => item.id === email.id)
    const inboxItem = inboxIndex > -1 ? this.traditionalEmails[inboxIndex] : null
    const snoozedIndex = this.snoozedEmails.findIndex((item) => item.id === email.id)
    const previousScheduledFor = email.scheduledFor
    const previousCondition = email.smartSnooze
    const wasUnreadInbox = inboxIndex > -1 && email.unread && isInboxRow(this, email)
    const eligible = !email.isSent && !email.isSpam && !email.isArchived && !isWithheld(email)
    const previouslySnoozed = eligible && isSnoozedAt(previousScheduledFor)
    const willBeSnoozed = eligible && isSnoozedAt(scheduledFor)
    const snoozedDelta = Number(willBeSnoozed) - Number(previouslySnoozed)
    let applied = false

    const apply = () => {
      if (applied) return
      applied = true
      for (const copy of matchingEmailCopies(this, email)) {
        copy.scheduledFor = scheduledFor
        copy.smartSnooze = condition
      }
      this.snoozedCount = Math.max(0, this.snoozedCount + snoozedDelta)
      if (inboxIndex > -1) {
        const currentIndex = this.traditionalEmails.findIndex((item) => item.id === email.id)
        if (currentIndex > -1) this.traditionalEmails.splice(currentIndex, 1)
      }
      this.releaseEmail(email.id)
      if (wasUnreadInbox) this.unreadInboxCount = Math.max(0, this.unreadInboxCount - 1)
      if (
        willBeSnoozed &&
        this.isSnoozedLoaded &&
        snoozedIndex === -1 &&
        !this.snoozedEmails.some((item) => item.id === email.id)
      ) {
        this.snoozedEmails.unshift(email)
      }
    }
    const restore = () => {
      if (!applied) return
      applied = false
      untrackInboxRemoval(email.id)
      for (const copy of matchingEmailCopies(this, email)) {
        copy.scheduledFor = previousScheduledFor
        copy.smartSnooze = previousCondition
      }
      this.snoozedCount = Math.max(0, this.snoozedCount - snoozedDelta)
      if (inboxIndex > -1 && !this.traditionalEmails.some((item) => item.id === email.id)) {
        this.traditionalEmails.splice(
          Math.min(inboxIndex, this.traditionalEmails.length),
          0,
          inboxItem ?? email,
        )
      }
      if (snoozedIndex === -1) {
        const currentIndex = this.snoozedEmails.findIndex((item) => item.id === email.id)
        if (currentIndex > -1) this.snoozedEmails.splice(currentIndex, 1)
      }
      if (wasUnreadInbox) this.unreadInboxCount++
    }

    const owner = offlineOwner()
    const changes = { scheduled_for: scheduledFor }
    const { persistence, undo } = reversibleMessageUpdate(this, {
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
        if (next.smart_snooze) return this.sendMessagePatch(email.id, next, owner, wasWaiting)
        if (!persist || next !== changes) return this.updateMessage(email.id, next, wasWaiting)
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
  },

  // Optimistically removes the email from the list (closing the reader if
  // it was open) and persists the archive flag.
  archiveEmail(email, shouldNotify = true, undoActions = null, persist = null) {
    if (!email) return null
    const positions = captureListPositions(email, [
      this.traditionalEmails,
      this.starredEmails,
      this.labelFolderKeepsDone ? [] : this.labelEmails,
      this.snoozedEmails,
      this.spamEmails,
    ])
    const wasUnread = email.unread
    const wasUnreadInbox = positions[0].index > -1 && wasUnread && isInboxRow(this, email)
    // Starred and label lists include Done, where Done again is a no-op
    // for the Spam and Snoozed folders (both exclude archived mail).
    const wasArchived = Boolean(email.isArchived)
    const leavesSpam = Boolean(email.isSpam) && !wasArchived && !isWithheld(email)
    const leavesSnoozed =
      !email.isSpam && isSnoozedAt(email.scheduledFor) && !wasArchived && !isWithheld(email)
    const addToDone =
      !isWithheld(email) &&
      this.isDoneLoaded &&
      this.donePageIndex === 0 &&
      !this.doneEmails.some((item) => item.id === email.id)
    let applied = false

    const apply = () => {
      if (applied) return
      applied = true
      removeFromCapturedLists(email, positions)
      email.unread = false
      email.isArchived = true
      this.releaseEmail(email.id)
      if (wasUnreadInbox) this.unreadInboxCount = Math.max(0, this.unreadInboxCount - 1)
      if (leavesSpam) this.spamCount = Math.max(0, this.spamCount - 1)
      if (leavesSnoozed) this.snoozedCount = Math.max(0, this.snoozedCount - 1)
      if (addToDone && !this.doneEmails.includes(email)) this.doneEmails.unshift(email)
    }
    const restore = () => {
      if (!applied) return
      applied = false
      untrackInboxRemoval(email.id)
      restoreCapturedLists(email, positions)
      email.unread = wasUnread
      email.isArchived = wasArchived
      if (wasUnreadInbox) this.unreadInboxCount++
      if (leavesSpam) this.spamCount++
      if (leavesSnoozed) this.snoozedCount++
      if (addToDone) {
        const doneIndex = this.doneEmails.indexOf(email)
        if (doneIndex > -1) this.doneEmails.splice(doneIndex, 1)
      }
    }

    const { persistence, undo } = reversibleMessageUpdate(this, {
      email,
      apply,
      restore,
      changes: { is_archived: true, is_unread: false },
      undoChanges: { is_archived: wasArchived, is_unread: wasUnread },
      message: 'Marked done.',
      errorMessage: 'Failed to archive email.',
      shouldNotify,
      persist: persist ? (next) => persist(email, next) : undefined,
    })
    if (positions[0].index > -1) trackInboxRemoval(email.id, persistence)
    if (undoActions) undoActions.push(undo)
    return undo
  },

  // Records the user's spam verdict. Reporting moves the email out of the
  // inbox and Snoozed into Spam; clearing the report moves it back (to
  // Snoozed while its scheduled time is still ahead, otherwise the inbox).
  // Starred and label lists show spam too, so they are left alone. Read
  // state is untouched — only the inbox unread badge follows the move.
  setSpam(email, spam, shouldNotify = true, undoActions = null) {
    if (!email || email.isSpam === spam) return null
    const wasSpam = email.isSpam
    const snoozed = isSnoozedAt(email.scheduledFor)
    const seq = ++spamActionSeq
    latestSpamAction.set(email.id, seq)
    // During a search traditionalEmails holds results from every folder
    // (search includes spam), so it is neither the inbox nor a list the
    // email should leave. Archived mail is outside both Spam and Snoozed,
    // so its verdict changes no folder count.
    const searching = Boolean(this.activeSearchQuery)
    const live = !email.isArchived && !isWithheld(email)
    const leaving = spam
      ? searching
        ? [this.snoozedEmails]
        : [this.traditionalEmails, this.snoozedEmails]
      : [this.spamEmails]
    const positions = captureListPositions(email, leaving)
    const inboxPosition = positions.find(({ list }) => list === this.traditionalEmails)
    // A search result stays put, but the badge still follows the server's
    // count: it drops when an unread inbox row becomes spam and rises when
    // an unread, live, unsnoozed email leaves spam.
    const wasUnreadInbox = searching
      ? this.traditionalEmails.includes(email) && email.unread && isInboxRow(this, email)
      : Boolean(inboxPosition && inboxPosition.index > -1 && email.unread)
    let destination = null
    if (!live) destination = null
    else if (spam && this.isSpamLoaded) destination = this.spamEmails
    else if (!spam && snoozed && this.isSnoozedLoaded) destination = this.snoozedEmails
    else if (!spam && !snoozed && this.isInboxLoaded && !searching) {
      destination = this.traditionalEmails
    }
    const entersInbox =
      destination === this.traditionalEmails ||
      (searching && !spam && live && !snoozed && !email.isSent)
    let applied = false

    const apply = () => {
      if (applied) return
      applied = true
      for (const copy of matchingEmailCopies(this, email)) copy.isSpam = spam
      for (const { item } of positions) if (item) item.isSpam = spam
      removeFromCapturedLists(email, positions)
      if (destination && !destination.some((item) => item.id === email.id))
        destination.unshift(email)
      this.releaseEmail(email.id)
      if (wasUnreadInbox) this.unreadInboxCount = Math.max(0, this.unreadInboxCount - 1)
      if (entersInbox && email.unread) this.unreadInboxCount++
      if (live) {
        this.spamCount = Math.max(0, this.spamCount + (spam ? 1 : -1))
        if (snoozed) this.snoozedCount = Math.max(0, this.snoozedCount + (spam ? -1 : 1))
      }
    }
    const restore = () => {
      if (!applied) return
      applied = false
      if (spam) untrackInboxRemoval(email.id)
      for (const copy of matchingEmailCopies(this, email)) copy.isSpam = wasSpam
      for (const { item } of positions) if (item) item.isSpam = wasSpam
      if (destination) {
        const index = destination.findIndex((item) => item.id === email.id)
        if (index > -1) destination.splice(index, 1)
      }
      restoreCapturedLists(email, positions)
      if (wasUnreadInbox) this.unreadInboxCount++
      if (entersInbox && email.unread) {
        this.unreadInboxCount = Math.max(0, this.unreadInboxCount - 1)
      }
      if (live) {
        this.spamCount = Math.max(0, this.spamCount + (spam ? -1 : 1))
        if (snoozed) this.snoozedCount = Math.max(0, this.snoozedCount + (spam ? 1 : -1))
      }
    }

    const { persistence, undo } = reversibleMessageUpdate(this, {
      email,
      apply,
      restore,
      changes: { is_spam: spam },
      undoChanges: { is_spam: wasSpam },
      message: spam ? 'Reported as spam.' : 'Marked not spam.',
      errorMessage: spam ? 'Failed to report spam.' : 'Failed to mark not spam.',
      shouldNotify,
      persist: (next) =>
        serializeFlag(pendingSpamUpdates, email.id, () => this.updateMessage(email.id, next)),
      isCurrent: () => latestSpamAction.get(email.id) === seq,
    })
    if (spam && inboxPosition && inboxPosition.index > -1) {
      trackInboxRemoval(email.id, persistence)
    }
    if (undoActions) undoActions.push(undo)
    return undo
  },

  // Soft-deletes an email: optimistically removes it from every visible
  // list (including Done) and persists the is_deleted flag.
  deleteEmail(email, shouldNotify = true, undoActions = null, persist = null) {
    if (!email) return null
    const positions = captureListPositions(email, [
      this.traditionalEmails,
      this.starredEmails,
      this.labelEmails,
      this.snoozedEmails,
      this.spamEmails,
      this.doneEmails,
      this.sentEmails,
      this.screeningEmails,
      this.blockedEmails,
    ])
    const wasUnreadInbox = positions[0].index > -1 && email.unread && isInboxRow(this, email)
    // Done hides spam and snoozed mail too, so only a live row lowers
    // either count.
    const live = !email.isArchived && !isWithheld(email)
    const leavesStarred = Boolean(email.starred) && !isWithheld(email)
    const leavesScreening = email.screeningStatus === 'held'
    const leavesBlocked = email.screeningStatus === 'blocked'
    const leavesSpam = Boolean(email.isSpam) && live
    const leavesSnoozed = !email.isSpam && isSnoozedAt(email.scheduledFor) && live
    let applied = false

    const apply = () => {
      if (applied) return
      applied = true
      removeFromCapturedLists(email, positions)
      this.releaseEmail(email.id)
      if (wasUnreadInbox) this.unreadInboxCount = Math.max(0, this.unreadInboxCount - 1)
      if (leavesStarred) this.adjustStarredCount(-1)
      if (leavesScreening) this.screeningCount = Math.max(0, this.screeningCount - 1)
      if (leavesBlocked) this.blockedCount = Math.max(0, this.blockedCount - 1)
      if (leavesSpam) this.spamCount = Math.max(0, this.spamCount - 1)
      if (leavesSnoozed) this.snoozedCount = Math.max(0, this.snoozedCount - 1)
    }
    const restore = () => {
      if (!applied) return
      applied = false
      untrackInboxRemoval(email.id)
      restoreCapturedLists(email, positions)
      if (wasUnreadInbox) this.unreadInboxCount++
      if (leavesStarred) this.adjustStarredCount(1)
      if (leavesScreening) this.screeningCount++
      if (leavesBlocked) this.blockedCount++
      if (leavesSpam) this.spamCount++
      if (leavesSnoozed) this.snoozedCount++
    }

    const { persistence, undo } = reversibleMessageUpdate(this, {
      email,
      apply,
      restore,
      changes: { is_deleted: true },
      undoChanges: { is_deleted: false },
      message: 'Deleted.',
      errorMessage: 'Failed to delete email.',
      shouldNotify,
      persist: persist ? (next) => persist(email, next) : undefined,
    })
    if (positions[0].index > -1) trackInboxRemoval(email.id, persistence)
    if (undoActions) undoActions.push(undo)
    return undo
  },

  // Optimistically flips read state and persists it; reverts on failure.
  // The count adjusts incrementally: with pagination (and during search)
  // the loaded list is a subset, so recounting it would be wrong. PATCHes
  // are serialized per message (see pendingUnreadUpdates) so two rapid
  // toggles can't reach the server out of click order. Resolves once the
  // PATCH has settled (digest callers need errors for their own rollback);
  // a no-op still waits for a write in flight, so a reload can't outrun it.
  setUnread(email, unread, { digest = false } = {}) {
    const generation = this.composeGeneration
    if (email.unread === unread) return pendingUnreadUpdates.get(email.id) ?? Promise.resolve()
    const action = startReadChange(email.id, unread)
    const countsTowardInbox =
      digest ||
      (this.traditionalEmails.some((item) => item.id === email.id) && isInboxRow(this, email))
    for (const copy of matchingEmailCopies(this, email)) {
      copy.unread = unread
    }
    if (countsTowardInbox) adjustUnreadCount(this, action)
    return serializeFlag(pendingUnreadUpdates, email.id, () =>
      this.updateMessage(email.id, { is_unread: unread })
        .then((result) => {
          if (generation === this.composeGeneration) finishReadChange(email.id, action)
          return result
        })
        .catch((error) => {
          if (generation !== this.composeGeneration) return
          // Only revert if a later toggle hasn't already moved past this one.
          if (pendingReadActions.get(email.id) === action) {
            pendingReadActions.delete(email.id)
            for (const copy of matchingEmailCopies(this, email)) {
              copy.unread = !unread
            }
            this.unreadInboxCount = Math.max(0, this.unreadInboxCount - action.delta)
          }
          if (digest) throw error
          console.error('Failed to update read state:', error)
          this.notify('Failed to update read state.', 'error')
        }),
    )
  },
}
