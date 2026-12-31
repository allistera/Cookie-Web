import { toRaw } from 'vue'
import {
  loadDraftRecoveries,
  newRecoveryId,
  writeDraftRecovery,
  removeDraftRecovery,
} from '../features/mail/draftRecovery'
import { DRAFTS_API_URL } from '../lib/apiWorkers'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { serializePerMessage } from './messageUpdates'

// Autosave cadence. Short enough that a crashed tab loses at most a phrase,
// long enough that ordinary typing produces one write per pause rather than
// one per keystroke. The composer and the inline reply box each get their own
// timer: both can be open at once, on different drafts.
const DRAFT_AUTOSAVE_DELAY_MS = 800
// Typing writes the local recovery copy at most this often; closing, hiding,
// leaving the window and sending write it at once (flushRecovery).
const RECOVERY_WRITE_DELAY_MS = 200
// The newest unwritten recovery of each surface ('composer', 'reply'):
// { snapshot, session, timer }.
const pendingRecoveries = new Map()
// A write or discard of a recovery copy supersedes its queued write.
function dropPendingRecovery(recoveryId) {
  if (!recoveryId) return
  for (const [surface, pending] of pendingRecoveries) {
    if (pending.snapshot.recoveryId !== recoveryId) continue
    clearTimeout(pending.timer)
    pendingRecoveries.delete(surface)
  }
}
let composerDraftTimer = null
let replyDraftTimer = null
// Autosaves for one surface run one at a time. Without this, the debounce
// firing and a flush-on-close can be in flight together with no draft id yet,
// and both POST — two rows for one message — or an older PATCH can land after
// a newer one and undo it.
let composerSaveChain = Promise.resolve()
let replySaveChain = Promise.resolve()
// The id each surface's most recent save produced, and the session it was
// for. A send takes over a message the moment it starts; if the first save of
// that message is still in flight there is no id to take yet, and the row it
// goes on to create would be nobody's — a sent message left in Drafts for
// good. consumeComposerDraft/consumeReplyDraft therefore record the save that
// was pending at handoff, so the send can collect the id once it lands
// (settleComposerHandoff/settleReplyHandoff).
let lastComposerSave = { session: -1, draftId: null }
let lastReplySave = { session: -1, draftId: null }
let composerHandoff = null
let replyHandoff = null
// Saves queued or running on each chain. A handoff is only worth recording
// while one of these is non-zero.
let composerSavesPending = 0
let replySavesPending = 0
// The newest save queued on each surface. A queued save that a newer one for
// the same message has overtaken is skipped when its turn comes: the newer
// one carries everything it would have written (coalescing typing pauses
// into one write rather than a backlog of stale ones).
let composerSaveTicket = 0
let latestComposerSave = { ticket: 0, session: -1 }
let replySaveTicket = 0
let latestReplySave = { ticket: 0, session: -1 }
// Bumped when a conflict replaces a surface's content with the server's
// draft: saves queued before that carry the content it replaced.
let composerAdoptions = 0
let replyAdoptions = 0
// The content a draft had when openDraft() put it in the composer, and that
// session. Until something differs, saving it again would only bump the
// row's updated_at and reorder Drafts. Cleared by the first real change.
let composerLoaded = null

// The user-visible content of a draft snapshot, for comparing two of them.
export function draftContentKey(draft) {
  return JSON.stringify([
    draft.to ?? '',
    draft.cc ?? '',
    draft.bcc ?? '',
    draft.subject ?? '',
    draft.text ?? '',
    draft.html ?? '',
    draft.replyToMessageId ?? null,
    draft.followUpAt ?? null,
    (draft.attachments ?? []).map((attachment) => attachment.id),
  ])
}

function unchangedSinceLoad(session, draft) {
  if (!composerLoaded || !draft) return false
  if (composerLoaded.session === session && composerLoaded.key === draftContentKey(draft))
    return true
  if (composerLoaded.session === session) composerLoaded = null
  return false
}
let recoveryRevision = 0
// Optimistic concurrency for PATCH /drafts/:id: the updatedAt of the version
// this client last received for each draft, sent back as expectedUpdatedAt so
// a save cannot silently overwrite an edit made in another tab. Writes to one
// draft run one at a time (draftWrites) so each sends the version the
// previous one returned, whichever surface (composer or reply box) sent it.
// Kept per store, so a fresh store (a new account) starts with none.
const draftSyncs = new WeakMap()
function draftSyncFor(store) {
  store = toRaw(store)
  if (!draftSyncs.has(store)) draftSyncs.set(store, { versions: new Map(), writes: new Map() })
  return draftSyncs.get(store)
}

// A save refused because the draft changed elsewhere; carries the server's
// current draft, which the caller adopts.
class DraftConflictError extends Error {
  constructor(draft) {
    super('Draft changed elsewhere')
    this.draft = draft
  }
}

// A GET /drafts in flight while autosave or a discard changes the list would
// otherwise replace those changes with an older snapshot. Edits made during a
// load are logged and replayed over its response; a load that a newer load
// superseded is dropped.
let draftsLoadSeq = 0
const DRAFTS_FRESH_MS = 30_000
const pendingDraftsLoads = new WeakMap()
let draftEditsDuringLoad = null

// Newest-first upsert or removal, shared by the live list and the replay in
// loadDrafts. `index` places a restored entry back where it was.
function applyDraftEdit(list, edit) {
  if (edit.kind === 'drop') return list.filter((draft) => draft.id !== edit.id)
  const rest = list.filter((draft) => draft.id !== edit.entry.id)
  rest.splice(Math.min(edit.index ?? 0, rest.length), 0, edit.entry)
  return rest
}

// Once the save that was running at handoff finishes, the id it produced —
// provided it was for that session and not an earlier message's.
function lateDraftIdFor(chain, session, surface) {
  return chain.then(() => {
    const last = surface === 'composer' ? lastComposerSave : lastReplySave
    return last.session === session ? last.draftId : null
  })
}

export function resetDraftRequests(store) {
  draftEditsDuringLoad = null
  draftSyncs.delete(toRaw(store))
  draftsLoadSeq += 1
  pendingDraftsLoads.delete(store)
  clearTimeout(composerDraftTimer)
  clearTimeout(replyDraftTimer)
}

export const drafts = {
  // --- Drafts ---------------------------------------------------------
  // Local recovery is written before the debounced server save. It is
  // acknowledged by revision, so an older save cannot erase newer typing.
  async loadDraftRecoveries() {
    const owner = this.composeOwnerSub
    const generation = this.composeGeneration
    if (!owner) return
    const records = await loadDraftRecoveries(owner)
    if (owner !== this.composeOwnerSub || generation !== this.composeGeneration) return
    const current = new Map(this.draftRecoveries.map((entry) => [entry.id, entry]))
    for (const record of records) {
      if (record.revision <= (this.settledRecoveryRevisions.get(record.id) ?? 0)) continue
      if (record.revision > (current.get(record.id)?.revision ?? 0)) {
        current.set(record.id, { ...record, durable: true })
      }
    }
    this.draftRecoveries = [...current.values()]
  },

  persistComposerRecovery(snapshot, session = this.composerSessionId) {
    if (!snapshot) return Promise.resolve(null)
    // This write is at least as new as a queued one for the same copy.
    dropPendingRecovery(snapshot.recoveryId)
    const owner = snapshot.owner ?? this.composeOwnerSub
    if (!owner || owner !== this.composeOwnerSub) return Promise.resolve(null)
    const generation = this.composeGeneration
    const hadRecoveryId = Boolean(snapshot.recoveryId)
    const id = snapshot.recoveryId || newRecoveryId()
    snapshot.recoveryId = id
    snapshot.owner = owner
    if (
      session === this.composerSessionId &&
      this.isComposerActive &&
      (!hadRecoveryId || this.composerRecoveryId === id)
    )
      this.composerRecoveryId = id
    const previous = this.draftRecoveries.find((entry) => entry.id === id)
    const revision = Math.max(Date.now(), recoveryRevision + 1, (previous?.revision ?? 0) + 1)
    recoveryRevision = revision
    snapshot.recoveryRevision = revision
    const record = {
      id,
      owner,
      revision,
      savedAt: Date.now(),
      durable: false,
      snapshot: JSON.parse(JSON.stringify(snapshot)),
    }
    this.draftRecoveries = [record, ...this.draftRecoveries.filter((entry) => entry.id !== id)]
    const isCurrent = () => owner === this.composeOwnerSub && generation === this.composeGeneration
    if (this.composerRecoveryId === id) this.composerSaveState = 'saving'
    return writeDraftRecovery(record, isCurrent).then((stored) => {
      if (!isCurrent()) return null
      record.durable = stored === true
      const current = this.draftRecoveries.find((entry) => entry.id === id)
      if (current?.revision !== revision) return record
      current.durable = stored === true
      if (this.composerRecoveryId === id) {
        this.composerSaveState = current.durable ? 'local' : 'error'
      }
      return current
    })
  },

  async acknowledgeDraftRecovery(snapshot) {
    if (!snapshot?.recoveryId || snapshot.owner !== this.composeOwnerSub) return
    // The drafts API does not store delivery identities. Keep a submitted
    // message's retry identity until delivery is confirmed, even when its
    // editable text has since autosaved successfully.
    if (snapshot.sendIdentity?.requestId) return
    this.settledRecoveryRevisions.set(snapshot.recoveryId, snapshot.recoveryRevision)
    await removeDraftRecovery(snapshot.owner, snapshot.recoveryId, snapshot.recoveryRevision)
    if (snapshot.owner !== this.composeOwnerSub) return
    this.draftRecoveries = this.draftRecoveries.filter(
      (entry) => entry.id !== snapshot.recoveryId || entry.revision !== snapshot.recoveryRevision,
    )
    if (
      this.composerRecoveryId === snapshot.recoveryId &&
      !this.draftRecoveries.some((entry) => entry.id === snapshot.recoveryId)
    )
      this.composerSaveState = 'saved'
  },

  async discardComposerRecovery(recoveryId, owner = this.composeOwnerSub, revision) {
    if (!recoveryId || !owner) return
    dropPendingRecovery(recoveryId)
    if (owner === this.composeOwnerSub) {
      const settled =
        revision ?? this.draftRecoveries.find((entry) => entry.id === recoveryId)?.revision
      if (settled) this.settledRecoveryRevisions.set(recoveryId, settled)
    }
    await removeDraftRecovery(owner, recoveryId, revision)
    if (owner === this.composeOwnerSub) {
      this.draftRecoveries = this.draftRecoveries.filter(
        (entry) =>
          entry.id !== recoveryId || (revision !== undefined && entry.revision !== revision),
      )
    }
  },

  async openRecoveredDraft(record) {
    if (record.owner !== this.composeOwnerSub) return
    if (this.isComposerActive && this.composerRecoveryId === record.id) return
    // A recovery opens as a copy: saving it must not overwrite a newer
    // server version or another tab's recovery. Retain the source until
    // the independent copy is durable; a newer source revision survives.
    this.restoreComposerMessage({ ...record.snapshot, recoveryId: newRecoveryId() }, null)
    const copy = await this.persistComposerRecovery(this.composerDraftSnapshot())
    if (copy?.durable) {
      await this.discardComposerRecovery(record.id, record.owner, record.revision)
    }
  },

  // silent: the sign-in bootstrap that decides whether the sidebar shows a
  // Drafts folder at all. A failure there should not toast — the folder
  // simply stays hidden until the next save or the Drafts view loads.
  //
  // The reader asks for drafts on every open and the Realtime refresh on
  // every ping, so without a freshness window this is a full collection
  // fetch per email read. Concurrent callers share the in-flight request;
  // a successful load counts as fresh for DRAFTS_FRESH_MS unless the
  // caller passes force (the Drafts view, autosave reconciliation).
  async loadDrafts({ silent = false, force = false } = {}) {
    const pending = pendingDraftsLoads.get(this)
    if (pending && !force) return pending
    if (!force && Date.now() - this.draftsLoadedAt < DRAFTS_FRESH_MS) return
    const request = this.loadDraftsUncached({ silent }).finally(() => {
      if (pendingDraftsLoads.get(this) === request) pendingDraftsLoads.delete(this)
    })
    pendingDraftsLoads.set(this, request)
    return request
  },

  async loadDraftsUncached({ silent }) {
    const seq = ++draftsLoadSeq
    draftEditsDuringLoad = []
    this.isDraftsLoading = true
    try {
      const headers = await this.authHeaders()
      if (seq !== draftsLoadSeq) return
      const { drafts } = await jsonRequest(`${DRAFTS_API_URL}/drafts`, {
        ...UNTRACKED,
        headers,
        params: { view: 'summary' },
      })
      if (seq !== draftsLoadSeq) return
      // The response predates whatever autosave and discard did while it
      // was on its way; replay those so a draft saved a moment ago (and the
      // sidebar folder it brought with it) is not undone by the fetch.
      let list = Array.isArray(drafts) ? drafts : []
      for (const edit of draftEditsDuringLoad ?? []) list = applyDraftEdit(list, edit)
      this.drafts = list
      this.draftsLoadedAt = Date.now()
    } catch (error) {
      if (seq !== draftsLoadSeq) return
      console.error('Failed to load drafts:', error)
      if (!silent) this.notify('Could not load your drafts.', 'error')
    } finally {
      if (seq === draftsLoadSeq) {
        draftEditsDuringLoad = null
        this.isDraftsLoading = false
      }
    }
  },

  // Keeps the in-memory Drafts list — and so the sidebar folder — in step
  // with what autosave just wrote, without another round trip. Newest
  // first, matching GET /drafts.
  rememberDraft(draft) {
    // What a save does not send stays as the list already has it.
    const known = this.drafts.find((entry) => entry.id === draft.id)
    const entry = {
      id: draft.id,
      to: draft.to ?? '',
      cc: draft.cc ?? '',
      bcc: draft.bcc ?? '',
      subject: draft.subject ?? '',
      text: draft.text ?? '',
      html: draft.html ?? null,
      replyToMessageId: draft.replyToMessageId ?? null,
      isAiGenerated: draft.isAiGenerated ?? known?.isAiGenerated ?? false,
      isStarred: draft.isStarred ?? known?.isStarred ?? false,
      followUpAt: draft.followUpAt ?? null,
      attachments: (draft.attachments ?? []).map((attachment) => ({ ...attachment })),
      updatedAt: draft.updatedAt ?? new Date().toISOString(),
    }
    this.applyDraftEdit({ kind: 'keep', entry, index: 0 })
  },

  forgetDraft(draftId) {
    if (!draftId) return
    draftSyncFor(this).versions.delete(draftId)
    this.applyDraftEdit({ kind: 'drop', id: draftId })
  },

  applyDraftEdit(edit) {
    draftEditsDuringLoad?.push(edit)
    this.drafts = applyDraftEdit(this.drafts, edit)
  },

  // Creates the row on first save and replaces it on every save after.
  // Returns the draft id, or null when the save left nothing worth keeping
  // (the worker deletes a draft that has been emptied out). Throws a
  // DraftConflictError (with the server's draft, already listed) when the
  // draft changed in another tab since this client last saw it.
  persistDraft(draftId, draft) {
    if (!draftId) return this.writeDraft(null, draft)
    return serializePerMessage(draftSyncFor(this).writes, draftId, () =>
      this.writeDraft(draftId, draft),
    )
  },

  // The version of a draft this client's content is based on, as last
  // received from the server (a save's response, or opening the draft).
  noteDraftVersion(draft) {
    if (draft?.id && draft.updatedAt) draftSyncFor(this).versions.set(draft.id, draft.updatedAt)
  },

  async writeDraft(draftId, draft) {
    const owner = this.composeOwnerSub
    const generation = this.composeGeneration
    if (draft.owner && draft.owner !== owner) throw new Error('The signed-in account changed')
    const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
    const isCurrent = () => owner === this.composeOwnerSub && generation === this.composeGeneration
    if (!isCurrent()) throw new Error('The signed-in account changed')
    const payload = {
      to: draft.to ?? '',
      cc: draft.cc ?? '',
      bcc: draft.bcc ?? '',
      subject: draft.subject ?? '',
      text: draft.text ?? '',
      html: draft.html ?? null,
      replyToMessageId: draft.replyToMessageId ?? null,
      followUpAt: draft.followUpAt ?? null,
      attachmentIds: (draft.attachments ?? []).map(({ id }) => id),
    }
    const expectedUpdatedAt = draftId ? draftSyncFor(this).versions.get(draftId) : null
    if (expectedUpdatedAt) payload.expectedUpdatedAt = expectedUpdatedAt
    let result
    try {
      result = await jsonRequest(
        draftId
          ? `${DRAFTS_API_URL}/drafts/${encodeURIComponent(draftId)}`
          : `${DRAFTS_API_URL}/drafts`,
        { ...UNTRACKED, method: draftId ? 'PATCH' : 'POST', headers, body: payload },
      )
    } catch (error) {
      const { status, body } = error
      if (!status) throw error
      if (!isCurrent()) throw new Error('The signed-in account changed', { cause: error })
      // Only the explicit empty-draft response acknowledges an untouched
      // composer. Other 400s (invalid attachment, recipient, or payload)
      // must leave the recoverable local copy in place.
      if (status === 400 && !draftId) {
        if (body?.error === 'Draft is empty') return null
        throw new Error('Draft save responded 400', { cause: error })
      }
      // A draft deleted elsewhere (another tab, the Drafts view) should start
      // a fresh row rather than resurrect a dead id.
      if (status === 404 && draftId) {
        this.forgetDraft(draftId)
        return this.persistDraft(null, draft)
      }
      // Changed in another tab: nothing was written. The server's version
      // becomes the one this client holds.
      const current = status === 409 && draftId ? body?.draft : null
      if (current?.id) {
        this.noteDraftVersion(current)
        this.rememberDraft(current)
        throw new DraftConflictError(current)
      }
      throw new Error(`Draft save responded ${status}`, { cause: error })
    }
    if (!isCurrent()) throw new Error('The signed-in account changed')
    // 204: the server acknowledged an untouched composer.
    if (result === null) {
      this.forgetDraft(draftId)
      return null
    }
    const { draft: saved } = result
    if (!saved?.id) throw new Error('Draft save returned no saved draft')
    this.noteDraftVersion(saved)
    this.rememberDraft({ ...draft, id: saved.id, updatedAt: saved.updatedAt })
    return saved.id
  },

  // What a save writes, taken when it is queued; null once the composer
  // has closed, since there is nothing left on screen to save.
  composerDraftSnapshot() {
    if (!this.isComposerActive) return null
    return {
      to: this.composerTo,
      cc: this.composerCc,
      bcc: this.composerBcc,
      subject: this.composerSubject,
      text: this.composerTextArea,
      html: this.composerHtml,
      replyToMessageId: this.composerReplyToMessageId,
      followUpAt: this.composerFollowUpAt,
      attachments: [...this.composerAttachments],
      draftId: this.composerDraftId,
      recoveryId: this.composerRecoveryId,
      sendIdentity: this.composerSendIdentity,
      owner: this.composeOwnerSub,
      adoption: composerAdoptions,
    }
  },

  // A composer save found its draft changed in another tab. If that draft
  // is still the one on screen, the composer takes the server's version
  // Local edits remain in a recovery copy in Drafts.
  adoptConflictingComposerDraft(session, draft, closing) {
    const onScreen =
      !closing &&
      this.isComposerActive &&
      session === this.composerSessionId &&
      this.composerDraftId === draft.id
    if (!onScreen) {
      this.notify('This draft changed in another tab. Your local edits are kept in Drafts.')
      return
    }
    if (this.composerSendIdentity?.requestId) {
      this.notify('This draft changed elsewhere. Confirm its previous delivery before editing.')
      return
    }
    composerAdoptions += 1
    // Keep the local version under its own recovery id before showing
    // the server version. Subsequent typing must not replace that copy.
    this.composerRecoveryId = null
    this.composerSendIdentity = null
    this.composerTo = draft.to ?? ''
    this.composerCc = draft.cc ?? ''
    this.composerBcc = draft.bcc ?? ''
    this.composerSubject = draft.subject ?? ''
    this.composerTextArea = draft.text ?? ''
    this.composerHtml = draft.html ?? ''
    this.composerReplyToMessageId = draft.replyToMessageId ?? null
    this.composerFollowUpAt = draft.followUpAt ?? null
    this.composerAttachments = draft.attachments ?? []
    this.composerConflictAdoptions += 1
    this.notify(
      'This draft changed in another tab. Showing the latest version; your local edits are kept in Drafts.',
    )
  },

  // Autosave is best-effort: a failed save must never interrupt typing or
  // steal focus with a toast, so it is logged and retried on the next pause.
  async writeComposerDraft(session, draft) {
    if (!draft) return
    // A close's save outlives its session by design; it is dropped only if
    // the account changed. Any other save is for the message on screen.
    if (draft.closing ? draft.owner !== this.composeOwnerSub : session !== this.composerSessionId)
      return
    // Taken before a conflict replaced the composer's content.
    if (draft.adoption !== undefined && draft.adoption !== composerAdoptions) return
    // The row this message already has. A close cleared composerDraftId;
    // when the snapshot had no id yet, a save queued ahead of this one may
    // have created the row since.
    let rowId = this.composerDraftId
    if (draft.closing) {
      rowId =
        draft.draftId ?? (lastComposerSave.session === session ? lastComposerSave.draftId : null)
    }
    try {
      const draftId = await this.persistDraft(rowId, draft)
      await this.acknowledgeDraftRecovery(draft)
      lastComposerSave = { session, draftId }
      // A minimised message keeps its row with its tab. Reopened before
      // this save landed, it is in the composer with no row yet and takes
      // this one, ahead of its own first save.
      if (draft.tabKey) {
        const tab = this.dockTabs.find((entry) => entry.key === draft.tabKey)
        if (tab?.snapshot) tab.snapshot.draftId ??= draftId
        else if (draft.tabKey === this.composerTabKey) this.composerDraftId ??= draftId
      }
      // A send, a close, or another draft opening while this was in flight
      // means the id belongs to a message that is no longer the one on
      // screen. A send that took the message collects the id through
      // settleComposerHandoff; otherwise the row keeps its content in Drafts.
      if (session !== this.composerSessionId || !this.isComposerActive) return true
      this.composerDraftId = draftId
      return true
    } catch (error) {
      if (error instanceof DraftConflictError) {
        lastComposerSave = { session, draftId: rowId }
        this.adoptConflictingComposerDraft(session, error.draft, draft.closing)
        return false
      }
      console.error('Draft autosave failed:', error)
      if (draft.closing && draft.owner === this.composeOwnerSub) {
        this.notify('Your draft could not sync. A recovery copy is available in Drafts.', 'error')
      }
      return false
    }
  },

  saveComposerDraft(session = this.composerSessionId, draft = this.composerDraftSnapshot()) {
    if (unchangedSinceLoad(session, draft)) return composerSaveChain
    const recovery = this.persistComposerRecovery(draft, session)
    composerSavesPending += 1
    const ticket = ++composerSaveTicket
    if (draft) latestComposerSave = { ticket, session }
    composerSaveChain = composerSaveChain
      .then(async () => {
        await recovery
        // Overtaken by a newer save of the same message: that one writes.
        // A close's save is never skipped; it is the message's last word.
        if (
          draft &&
          !draft.closing &&
          latestComposerSave.session === session &&
          latestComposerSave.ticket > ticket
        )
          return
        return this.writeComposerDraft(session, draft)
      })
      .finally(() => {
        composerSavesPending -= 1
      })
    return composerSaveChain
  },

  scheduleComposerDraftSave() {
    // Captured now, not when the timer fires: by then the composer may hold
    // a different message entirely.
    const session = this.composerSessionId
    const snapshot = this.composerDraftSnapshot()
    if (unchangedSinceLoad(session, snapshot)) return
    this.queueRecovery('composer', snapshot, session)
    if (snapshot?.recoveryId) this.composerRecoveryId = snapshot.recoveryId
    clearTimeout(composerDraftTimer)
    composerDraftTimer = setTimeout(() => this.saveComposerDraft(session), DRAFT_AUTOSAVE_DELAY_MS)
  },

  // Queues the recovery write for one surface. The id is fixed now, so
  // every snapshot until the write names the same recovery copy.
  queueRecovery(surface, snapshot, session) {
    clearTimeout(pendingRecoveries.get(surface)?.timer)
    pendingRecoveries.delete(surface)
    if (!snapshot) return
    if (!snapshot.recoveryId && this.composeOwnerSub) snapshot.recoveryId = newRecoveryId()
    pendingRecoveries.set(surface, {
      snapshot,
      session,
      timer: setTimeout(() => this.flushRecovery(surface), RECOVERY_WRITE_DELAY_MS),
    })
  },

  // Writes a surface's queued recovery copy now.
  flushRecovery(surface) {
    const pending = pendingRecoveries.get(surface)
    if (!pending) return Promise.resolve(null)
    clearTimeout(pending.timer)
    pendingRecoveries.delete(surface)
    return this.persistComposerRecovery(pending.snapshot, pending.session)
  },

  // The composer window lost focus.
  flushComposerRecovery() {
    return this.flushRecovery('composer')
  },

  // The reply box lost focus, or the page is being hidden.
  flushReplyRecovery() {
    return this.flushRecovery('reply')
  },

  // Called when the composer closes or the tab is hidden: the pending
  // debounce would otherwise never fire.
  flushComposerDraft() {
    clearTimeout(composerDraftTimer)
    return this.saveComposerDraft()
  },

  async writeReplyDraft(draft, session, adoption = replyAdoptions) {
    if (session !== this.replySessionId || adoption !== replyAdoptions) return
    const rowId = this.replyDraftId
    try {
      const draftId = await this.persistDraft(rowId, draft)
      await this.acknowledgeDraftRecovery(draft)
      lastReplySave = { session, draftId }
      if (session !== this.replySessionId) return true
      this.replyDraftId = draftId
      return true
    } catch (error) {
      if (error instanceof DraftConflictError) {
        lastReplySave = { session, draftId: rowId }
        if (draft.sendIdentity?.requestId) {
          this.notify('This draft changed elsewhere. Confirm its previous delivery before editing.')
          return false
        }
        if (session === this.replySessionId && this.replyDraftId === error.draft.id) {
          replyAdoptions += 1
          this.replyRecoveryId = null
          this.replyDraftConflict = { session, draft: error.draft }
          this.notify('This draft was changed in another tab. Showing the latest version.')
        } else {
          this.notify('This draft was changed in another tab, so your latest edits were not saved.')
        }
        return false
      }
      console.error('Reply draft autosave failed:', error)
      return false
    }
  },

  saveReplyDraft(draft, session = this.replySessionId) {
    draft = { ...draft, recoveryId: this.replyRecoveryId, draftId: this.replyDraftId }
    const recovery = this.persistComposerRecovery(draft, -1)
    if (session === this.replySessionId) this.replyRecoveryId = draft.recoveryId ?? null
    replySavesPending += 1
    const ticket = ++replySaveTicket
    const adoption = replyAdoptions
    latestReplySave = { ticket, session }
    replySaveChain = replySaveChain
      .then(async () => {
        await recovery
        if (latestReplySave.session === session && latestReplySave.ticket > ticket) return
        return this.writeReplyDraft(draft, session, adoption)
      })
      .finally(() => {
        replySavesPending -= 1
      })
    return replySaveChain
  },

  scheduleReplyDraftSave(draft) {
    const session = this.replySessionId
    const snapshot = { ...draft, recoveryId: this.replyRecoveryId, draftId: this.replyDraftId }
    this.queueRecovery('reply', snapshot, -1)
    this.replyRecoveryId = snapshot.recoveryId ?? null
    clearTimeout(replyDraftTimer)
    replyDraftTimer = setTimeout(() => this.saveReplyDraft(draft, session), DRAFT_AUTOSAVE_DELAY_MS)
  },

  // Saves the reply now rather than when the queued autosave fires, which
  // would otherwise supersede this save. Resolves to false when the row
  // could not be written (writeReplyDraft).
  flushReplyDraft(draft) {
    clearTimeout(replyDraftTimer)
    return this.saveReplyDraft(draft)
  },

  // Navigation captures the departing draft before the next reader adopts
  // another row. Drain its autosaves, then persist the last edit to that row.
  async leaveReplyDraft(draft) {
    draft = { ...draft, recoveryId: this.replyRecoveryId, draftId: this.replyDraftId }
    const recovery = this.persistComposerRecovery(draft, -1)
    const draftId = this.consumeReplyDraft()
    const handoff = this.settleReplyHandoff()
    const saves = replySaveChain
    try {
      await recovery
      await saves
      const savedId = draftId || (handoff ? await handoff : null)
      if (draft.owner && draft.owner !== this.composeOwnerSub) return
      await this.persistDraft(savedId, draft)
      await this.acknowledgeDraftRecovery(draft)
    } catch (error) {
      if (error instanceof DraftConflictError) {
        this.notify('This draft was changed in another tab, so your latest edits were not saved.')
        return
      }
      console.error('Reply draft autosave failed:', error)
      this.notify('Could not save your reply draft.', 'error')
    }
  },

  // Hands the draft row off to a send: cancels any queued autosave and
  // returns the id so the caller can delete it once the mail is really
  // gone (or hand it back on undo).
  consumeComposerDraft() {
    clearTimeout(composerDraftTimer)
    const session = this.composerSessionId
    this.composerSessionId += 1
    const draftId = this.composerDraftId
    this.composerDraftId = null
    // No id yet: a first save may still be in flight, and its row belongs
    // to whoever just took the message.
    composerHandoff =
      !draftId && composerSavesPending > 0
        ? lateDraftIdFor(composerSaveChain, session, 'composer')
        : null
    return draftId
  },

  // A promise of the id a still-pending save creates for the message the
  // last consumeComposerDraft() took, or null when no save was pending —
  // so the common case costs the caller no await at all.
  settleComposerHandoff() {
    const handoff = composerHandoff
    composerHandoff = null
    return handoff
  },

  consumeReplyDraft() {
    clearTimeout(replyDraftTimer)
    // Send and discard settle the queued copy first; a handoff to the
    // composer keeps it.
    this.flushReplyRecovery()
    const session = this.replySessionId
    this.replySessionId += 1
    const draftId = this.replyDraftId
    this.replyDraftId = null
    this.replyRecoveryId = null
    this.replySendIdentity = null
    replyHandoff =
      !draftId && replySavesPending > 0 ? lateDraftIdFor(replySaveChain, session, 'reply') : null
    return draftId
  },

  // Throws the reply away. A save already on its way could create the row, or
  // create it again after the delete, so the delete waits for it.
  async discardReplyDraft() {
    const draftId = this.consumeReplyDraft()
    if (replySavesPending === 0) return this.discardDraft(draftId)
    const handoff = this.settleReplyHandoff()
    const generation = this.composeGeneration
    const lateDraftId = await (handoff ?? replySaveChain.then(() => null))
    if (generation !== this.composeGeneration) return
    await this.discardDraft(draftId ?? lateDraftId)
  },

  settleReplyHandoff() {
    const handoff = replyHandoff
    replyHandoff = null
    return handoff
  },

  // Gives a row that arrived late to the composer, if it still holds the
  // message that row was saved from. Nothing is ever deleted here unless
  // the composer has already made its own row for the same words.
  adoptLateComposerDraft(session, draftId) {
    if (!draftId || !this.isComposerActive || this.composerSessionId !== session) return
    if (this.composerDraftId) this.discardDraft(draftId)
    else this.composerDraftId = draftId
  },

  async discardDraft(draftId) {
    if (!draftId) return
    const owner = this.composeOwnerSub
    const generation = this.composeGeneration
    const isCurrent = () => owner === this.composeOwnerSub && generation === this.composeGeneration
    const index = this.drafts.findIndex((draft) => draft.id === draftId)
    const removed = index === -1 ? null : this.drafts[index]
    this.forgetDraft(draftId)
    try {
      const headers = await this.authHeaders()
      if (!isCurrent()) return
      await jsonRequest(`${DRAFTS_API_URL}/drafts/${encodeURIComponent(draftId)}`, {
        ...UNTRACKED,
        method: 'DELETE',
        headers,
        responseType: 'none',
      }).catch((error) => {
        if (error.status !== 404) throw error
      })
    } catch (error) {
      if (!isCurrent()) return
      console.error('Failed to delete draft:', error)
      // The row is still on the server, so the list — and the sidebar
      // folder counting it — must say so. Back where it was.
      if (removed) this.applyDraftEdit({ kind: 'keep', entry: removed, index })
      this.notify('Could not delete the draft.', 'error')
    }
  },

  // Shared by the full composer and automatic inline replies. List entries
  // contain previews; only opening a draft needs its complete content.
  async loadDraftContent(draft) {
    if (!draft.isSummary) return draft
    const generation = this.composeGeneration
    try {
      const headers = await this.authHeaders()
      if (generation !== this.composeGeneration) return null
      const { draft: loaded } = await jsonRequest(
        `${DRAFTS_API_URL}/drafts/${encodeURIComponent(draft.id)}`,
        { ...UNTRACKED, headers },
      )
      if (generation !== this.composeGeneration) return null
      this.noteDraftVersion(loaded)
      return loaded
    } catch (error) {
      if (generation !== this.composeGeneration) return null
      console.error('Failed to open draft:', error)
      this.notify('Could not open your draft. Please try again.', 'error')
      return null
    }
  },

  // Reopens a saved draft in the composer, preserving the active session
  // if another action takes over while its full content is loading.
  async openDraft(draft) {
    const generation = this.composeGeneration
    // Minimised in the dock: that copy has every edit the saved one has.
    const tab = this.dockTabs.find((entry) => entry.snapshot?.draftId === draft.id)
    if (tab) return this.openComposerTab(tab.key)
    // Reopening the draft that is already live in the composer: flush any
    // pending typing and keep the live editor state rather than reverting it
    // to the pre-flush list snapshot.
    if (this.isComposerActive && this.composerDraftId === draft.id) {
      await this.flushComposerDraft()
      if (generation !== this.composeGeneration) return false
      return true
    }
    if (draft.isSummary) {
      const session = this.composerSessionId
      draft = await this.loadDraftContent(draft)
      if (!draft || generation !== this.composeGeneration || session !== this.composerSessionId)
        return false
    }
    // Any other open message stays as a tab.
    if (this.isComposerActive) this.setComposerAside()
    // The composer's content is now this version of the draft.
    this.noteDraftVersion(draft)
    this.composerSessionId += 1
    this.composerTo = draft.to ?? ''
    this.composerCc = draft.cc ?? ''
    this.composerBcc = draft.bcc ?? ''
    this.composerSubject = draft.subject ?? ''
    this.composerTextArea = draft.text ?? ''
    this.composerHtml = draft.html ?? ''
    this.composerReplyToMessageId = draft.replyToMessageId ?? null
    this.composerFollowUpAt = draft.followUpAt ?? null
    this.composerAttachments = draft.attachments ?? []
    this.composerDraftId = draft.id
    this.composerRecoveryId = null
    this.composerSendIdentity = null
    this.composerSaveState = 'saved'
    this.isComposerActive = true
    composerLoaded = {
      session: this.composerSessionId,
      key: draftContentKey(this.composerDraftSnapshot()),
    }
    // A tab restored after a refresh stands for this draft: the composer
    // takes that tab rather than a new one.
    this.claimComposerTab(
      this.dockTabs.find((tab) => !tab.snapshot && tab.stored?.draftId === draft.id)?.key,
    )
  },
}
export function cancelComposerAutosave() {
  clearTimeout(composerDraftTimer)
}
