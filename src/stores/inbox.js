import { startTiming } from '../lib/performance'
import { defineStore } from 'pinia'
import { markRaw, toRaw } from 'vue'
import { invokeMailSettings } from '../lib/lazyMailSettings'
import { defaultEnrichmentSettings, parseEnrichmentSettings } from '../lib/enrichmentSettings'

import { authHeaders as buildAuthHeaders } from '../lib/authHeaders'
import { MAX_ATTACHMENTS } from '../lib/attachmentLimits'
import { isNetworkError, noteNetworkFailure, noteNetworkSuccess } from '../lib/connectivity'
import { offlineOwner, readOfflineCache, writeOfflineCache } from '../lib/offlineCache'
import { createSharedLoad } from '../lib/sharedLoad'
import {
  loadDraftRecoveries,
  newRecoveryId,
  removeDraftRecovery,
  writeDraftRecovery,
} from '../lib/draftRecovery'
import {
  enqueueOutbox,
  enqueueOutboxBatch,
  pendingOutboxEntries,
  registerOutboxHandler,
} from '../lib/outbox'
import {
  AI_API_URL,
  DRAFTS_API_URL,
  EMAILS_API_URL,
  SEARCH_API_URL,
  LABELS_API_URL,
  MESSAGES_API_URL,
  SEND_API_URL,
  TASKS_API_URL,
} from '../lib/apiWorkers'
import { localToday } from '../lib/localDate'
import { messageRecipientsValid } from '../lib/recipients'
import { sanitizeEmailHtml } from '../lib/sanitizeEmailHtml'
import { plainTextToHtml, htmlToText } from '../lib/composeHtml'

// Inbox tab ids. Important and Other are fixed; other categories get their own.
// Category ids are stable across renames and cannot collide with fixed tabs.
export const PRIORITY_TAB = 'priority'
export const OTHER_TAB = 'other'
export const inboxTabForCategory = (id) => `category:${id}`
export const isImportantCategory = (category) =>
  category?.name?.trim().toLowerCase() === 'important'
import { convertEmojiInHtml, convertEmojiToEmoticons } from '../lib/emoticons'
import { parseComposePreferences } from '../lib/composePreferences'
import { unresolvedSnippetFields, unresolvedSnippetWarning } from '../lib/snippetVariables'

// Outbox kind for message flag changes (star, read, done, snooze) made while
// the messages Worker was unreachable. The payload is the PATCH body itself:
// { id, ...changes }, so later changes to the same message coalesce over
// earlier ones.
/** @internal */
export const MESSAGE_PATCH = 'message-patch'

// Lays queued message changes over the raw rows of a cached list page, so a
// star or Done made offline survives a reload that hydrates from the cache.
// On an inbox page (inboxPage), rows a queued change archived or snoozed
// into the future leave the list the way the live inbox drops them; the
// folders that list Done and Snoozed mail keep them.
/** @internal */
export function applyQueuedMessageChanges(
  rows,
  entries,
  { inboxPage = false, folder = null, now = Date.now() } = {},
) {
  if (!entries.length) return rows
  const changes = new Map(entries.map(({ payload }) => [payload.id, payload]))
  const FIELDS = ['is_starred', 'is_unread', 'is_archived', 'scheduled_for', 'is_deleted']
  return rows
    .map((row) => {
      const change = changes.get(row.id)
      if (!change) return row
      const next = { ...row }
      for (const field of FIELDS) if (change[field] !== undefined) next[field] = change[field]
      if (change.is_spam !== undefined) {
        next.spam_verdict = change.is_spam ? 'spam' : 'not_spam'
      }
      return next
    })
    .filter((row) => {
      if (!changes.has(row.id)) return true
      if (row.is_deleted) return false
      if (inboxPage) {
        if (row.is_archived || row.spam_verdict === 'spam') return false
        return !row.scheduled_for || new Date(row.scheduled_for).getTime() <= now
      }
      if (folder === 'starred') return Boolean(row.is_starred)
      if (folder === 'spam') return row.spam_verdict === 'spam' && !row.is_archived
      if (folder === 'snoozed') {
        return (
          row.spam_verdict !== 'spam' &&
          !row.is_archived &&
          Boolean(row.scheduled_for) &&
          new Date(row.scheduled_for).getTime() > now
        )
      }
      if (folder === 'done') return Boolean(row.is_archived)
      return true
    })
}

const folderCacheKey = (folder, label) => `folder:${folder}:${folder === 'label' ? label : ''}`

// Undo-send: the message waits this many (cancellable) seconds before it is
// actually sent. sendCountdownTimer is the interval driving that countdown; it
// lives at module scope so it stays out of reactive state.
const UNDO_SEND_SECONDS = 5
let sendCountdownTimer = null
let searchAbortController = null
let askAbortController = null
let askSeq = 0

// AI compose should draft the message body only. The personal signature is
// boilerplate the user pre-configured (and we prefill it into fresh drafts), so
// feeding it back as "existing text" makes the model reply to its own footer.
// Strip the trailing signature (and the blank lines above it) before sending.
function bodyWithoutSignature(bodyText, signatureHtml) {
  if (!signatureHtml) return bodyText
  const signatureText = htmlToText(signatureHtml).trim()
  if (!signatureText) return bodyText
  const at = bodyText.lastIndexOf(signatureText)
  if (at === -1) return bodyText
  return bodyText.slice(0, at).trimEnd()
}

function followUpSubject(subject) {
  const value = String(subject ?? '').trim()
  if (!value) return ''
  return /^re:/i.test(value) ? value : `Re: ${value}`
}

function normalizeOutgoingDraft(draft) {
  return {
    ...draft,
    subject: convertEmojiToEmoticons(draft.subject),
    text: convertEmojiToEmoticons(draft.text),
    html: convertEmojiInHtml(sanitizeEmailHtml(draft.html)),
  }
}

// Bounds on the in-memory caches below, so a long-lived tab reading many
// emails or asking many questions doesn't grow these without limit.
const MAX_CACHED_MESSAGE_BODIES = 100
const MAX_CACHED_SUMMARIES = 100
const MAX_CHAT_HISTORY = 200

function cacheSet(map, key, value, maxSize) {
  map.delete(key)
  map.set(key, value)
  if (map.size > maxSize) {
    map.delete(map.keys().next().value)
  }
}

function pushCapped(array, item, maxSize) {
  array.push(item)
  if (array.length > maxSize) array.splice(0, array.length - maxSize)
}

// In-flight body fetches by message id. Lives outside the store because
// promises don't belong in reactive state; entries remove themselves on
// settle, so the map only ever holds requests that are actually in flight.
const pendingBodyFetches = new Map()
const pendingInviteFetches = new Map()

// Serializes toggleStar/setUnread's PATCH requests per message id so two
// rapid toggles reach the server in click order instead of racing - without
// this, a network reordering could leave the server holding the *first*
// click's value even though the UI (and the user's actual intent) reflects
// the second. Each map holds the tail of that message's update chain.
const pendingStarUpdates = new Map()
const pendingUnreadUpdates = new Map()
const pendingLabelUpdates = new Map()
const latestStarAction = new Map()
const latestUnreadAction = new Map()
let starActionSeq = 0
let unreadActionSeq = 0
let doneLoadSeq = 0
let tasksLoadSeq = 0
let scheduledSendsLoadSeq = 0

// Inbox rows removed optimistically (Done, Report spam, Snooze) whose PATCH
// may not have landed when an inbox page was requested. Such a page still
// lists the row, and mergeInboxPage would put it straight back (it adds any
// incoming id it does not hold), so the row would linger until a reload.
// Each removal is logged here and dropped from every page whose fetch began
// before the server confirmed it; see dropPendingRemovals.
let inboxRemovalSeq = 0
const inboxRemovals = new Map() // id -> { settledSeq: number | null }

// @param {string} id
// @param {Promise<unknown>} persistence resolves false (or rejects) when the
//   change did not land, in which case the row belongs in the list again.
function trackInboxRemoval(id, persistence) {
  const entry = { settledSeq: null }
  inboxRemovals.set(id, entry)
  persistence.then(
    (ok) => {
      if (inboxRemovals.get(id) !== entry) return
      if (ok === false) inboxRemovals.delete(id)
      else entry.settledSeq = ++inboxRemovalSeq
    },
    () => {
      if (inboxRemovals.get(id) === entry) inboxRemovals.delete(id)
    },
  )
}

// Restored rows (undo, failure) belong in the list again.
function untrackInboxRemoval(id) {
  inboxRemovals.delete(id)
}

// The value to capture with `inboxRemovalSeq` when an inbox fetch starts.
function inboxFetchSeq() {
  return inboxRemovalSeq
}

/**
 * Filters a fetched inbox page against removals the fetch could not have
 * seen: any still pending, and any confirmed after the fetch began. A row
 * whose removal settled before the fetch started is the server's word again
 * (it may have been un-archived elsewhere), so it is kept and the log entry
 * cleared. Entries settled before the fetch that the page no longer lists are
 * confirmed gone and cleared too, keeping the log bounded.
 */
function dropPendingRemovals(rows, fetchSeq) {
  const kept = rows.filter((row) => {
    const entry = inboxRemovals.get(row.id)
    if (!entry) return true
    return entry.settledSeq !== null && entry.settledSeq <= fetchSeq
  })
  for (const [id, entry] of inboxRemovals) {
    if (entry.settledSeq !== null && entry.settledSeq <= fetchSeq) inboxRemovals.delete(id)
  }
  return kept
}
// Spam verdict PATCHes, serialized per message like stars and read state,
// and the latest setSpam action per message so a failed earlier request
// knows not to roll back a newer choice (the verdict value alone can't tell:
// spam → not spam → spam ends on the same value it started from).
const pendingSpamUpdates = new Map()
const latestSpamAction = new Map()
let spamActionSeq = 0

// @param {Map<string, Promise<unknown>>} pending
// @param {string} id
// @param {() => Promise<unknown>} run
function serializePerMessage(pending, id, run) {
  const chained = (pending.get(id) ?? Promise.resolve()).catch(() => {}).then(run)
  pending.set(id, chained)
  // The caller handles chained's own rejection; this bookkeeping branch must
  // not surface it a second time as an unhandled rejection.
  chained
    .finally(() => {
      if (pending.get(id) === chained) pending.delete(id)
    })
    .catch(() => {})
  return chained
}

// Every folder loader maps rows into its own objects, so the same message in
// Starred, a label, search results and the inbox is a different object in
// each list. Membership is therefore by id, and each list's own copy is
// what gets put back on Undo.
function captureListPositions(email, lists) {
  return lists.map((list) => {
    const index = list.findIndex((item) => item.id === email.id)
    return { list, index, item: index > -1 ? list[index] : null }
  })
}

function removeFromCapturedLists(email, positions) {
  for (const { list } of positions) {
    const index = list.findIndex((item) => item.id === email.id)
    if (index > -1) list.splice(index, 1)
  }
}

function restoreCapturedLists(email, positions) {
  for (const { list, index, item } of positions) {
    if (index > -1 && !list.some((candidate) => candidate.id === email.id)) {
      list.splice(Math.min(index, list.length), 0, item ?? email)
    }
  }
}

// Whether a due time still keeps a message in the Snoozed folder.
function isSnoozedAt(scheduledFor) {
  return Boolean(scheduledFor) && new Date(scheduledFor) > new Date()
}

// Whether a row held in traditionalEmails is an inbox row, for the unread
// badge. That list is the inbox except during a search, when it holds results
// from every folder; a result is one only if the inbox itself would list it
// (the server's received-inbox rule: not Done, sent, spam or snoozed).
export function isInboxRow(store, email) {
  if (!store.activeSearchQuery) return true
  return !email.isArchived && !email.isSent && !email.isSpam && !isSnoozedAt(email.scheduledFor)
}

function isWithheld(email) {
  return ['held', 'blocked'].includes(email?.screeningStatus)
}

function syncFolderMembership(list, email, belongs) {
  const index = list.findIndex((item) => item.id === email.id)
  if (belongs) {
    if (index === -1) list.unshift(email)
  } else if (index > -1) {
    list.splice(index, 1)
  }
}

// `persist` lets an action route its PATCHes through a per-message queue
// (see serializePerMessage) so rapid opposite actions reach the server in
// click order; it defaults to a plain updateMessage.
// `isCurrent` says whether the email still reflects this action when its
// request fails; a later action on the same message (rapid toggles) has
// already moved the state on, and rolling back would overwrite that choice.
function reversibleMessageUpdate(
  store,
  {
    email,
    apply,
    restore,
    changes,
    undoChanges,
    message,
    errorMessage,
    shouldNotify,
    persist,
    isCurrent = () => true,
  },
) {
  const generation = store.composeGeneration
  const currentAccount = () => generation === store.composeGeneration
  const send = persist ?? ((next) => store.updateMessage(email.id, next))
  let undoRequested = false
  let toastId = null
  apply()

  const persistence = send(changes)
    .then(() => currentAccount())
    .catch((error) => {
      if (!currentAccount()) return false
      console.error(errorMessage, error)
      if (!undoRequested && isCurrent()) {
        restore()
        if (toastId !== null) store.dismissToast(toastId)
        store.notify(errorMessage, 'error')
      }
      return false
    })

  const undo = async () => {
    if (undoRequested || !currentAccount()) return
    undoRequested = true
    restore()
    if (!(await persistence) || !currentAccount()) return

    try {
      await send(undoChanges)
    } catch (error) {
      if (!currentAccount()) return
      console.error('Failed to undo email action:', error)
      if (isCurrent()) apply()
      store.notify('Failed to undo email action.', 'error')
    }
  }

  if (shouldNotify) {
    toastId = store.notify(message, 'info', { label: 'Undo', run: undo })
  }

  return { persistence, undo }
}

// Hoisted formatter instances: toLocale* constructs a formatter internally on
// every call, and formatEmailDate runs once per row on every inbox load and
// realtime refresh.
const EMAIL_TIME_FMT = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })
const EMAIL_DAY_FMT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })

// "3:54 pm" for today, "5 Jul" for anything older — Notion Mail style.
export function formatEmailDate(isoString) {
  const sentAt = new Date(isoString)
  if (Number.isNaN(sentAt.getTime())) return ''
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  if (sentAt >= startOfToday) {
    return EMAIL_TIME_FMT.format(sentAt).toLowerCase().replace(/\s/g, ' ')
  }
  return EMAIL_DAY_FMT.format(sentAt)
}

const PAGE_SIZE = 50
// The Done archive pages at up to 100 emails (the API's MAX_LIMIT); a page
// ends on a whole calendar day, so it usually shows slightly fewer.
const DONE_PAGE_SIZE = 100

// Local calendar day of a timestamp. Done-page trimming and the view's day
// groups must agree on this definition of "day".
function localDayKey(sentAt) {
  const date = new Date(sentAt)
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
}

// How many composer attachments upload at once.
const ATTACHMENT_UPLOAD_CONCURRENCY = 3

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
// The newest AI compose request; only it may clear isAiDraftLoading.
let aiDraftRequestSeq = 0

// A GET /drafts in flight while autosave or a discard changes the list would
// otherwise replace those changes with an older snapshot. Edits made during a
// load are logged and replayed over its response; a load that a newer load
// superseded is dropped.
let draftsLoadSeq = 0
const DRAFTS_FRESH_MS = 30_000
const pendingDraftsLoads = new WeakMap()
// The shell asks for both palettes at boot and Settings asks again when it
// mounts, usually before the first answers arrive; callers share the request.
const sharedLabelsLoad = createSharedLoad()
const sharedCategoriesLoad = createSharedLoad()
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

// Per-folder load generation. loadFolder bumps it; a load or an append that
// sees it moved was superseded and must not touch the list or the
// refreshing flag the newer load now owns.
const folderLoadSeq = {}

// State keys for each server-backed folder list (?folder=). The inbox list
// has its own loader: it additionally tracks the unread count, userId, and
// search interplay. Folders without consumers of a "loaded" flag omit it.
const FOLDER_STATE = {
  screening: {
    list: 'screeningEmails',
    cursor: 'screeningCursor',
    hasMore: 'hasMoreScreening',
    loaded: 'isScreeningLoaded',
    refreshing: 'isScreeningRefreshing',
    label: 'new senders',
  },
  blocked: {
    list: 'blockedEmails',
    cursor: 'blockedCursor',
    hasMore: 'hasMoreBlocked',
    loaded: 'isBlockedLoaded',
    refreshing: 'isBlockedRefreshing',
    label: 'blocked mail',
  },
  sent: {
    list: 'sentEmails',
    cursor: 'sentCursor',
    hasMore: 'hasMoreSent',
    loaded: 'isSentLoaded',
    refreshing: 'isSentRefreshing',
    label: 'sent emails',
  },
  spam: {
    list: 'spamEmails',
    cursor: 'spamCursor',
    hasMore: 'hasMoreSpam',
    loaded: 'isSpamLoaded',
    refreshing: 'isSpamRefreshing',
    label: 'spam',
  },
  snoozed: {
    list: 'snoozedEmails',
    cursor: 'snoozedCursor',
    hasMore: 'hasMoreSnoozed',
    loaded: 'isSnoozedLoaded',
    refreshing: 'isSnoozedRefreshing',
    label: 'snoozed emails',
  },
  starred: {
    list: 'starredEmails',
    cursor: 'starredCursor',
    hasMore: 'hasMoreStarred',
    loaded: 'isStarredLoaded',
    refreshing: 'isStarredRefreshing',
    label: 'starred emails',
  },
  label: {
    list: 'labelEmails',
    cursor: 'labelCursor',
    hasMore: 'hasMoreLabel',
    loaded: 'isLabelLoaded',
    refreshing: 'isLabelRefreshing',
    label: 'labeled emails',
  },
}

// The recipients column is a {to, cc, bcc} object of {name, address} entries.
// Keep the To and Cc lists (Bcc is never shared back out) so the reader can
// address a reply-all without another round trip.
function mapRecipientList(entries) {
  return (Array.isArray(entries) ? entries : [])
    .map((entry) => ({ name: entry?.name || null, address: String(entry?.address ?? '').trim() }))
    .filter((entry) => entry.address)
}

// Maps a GET /emails (or /search) row to the shape the views render. Exported
// for the combined /search results page (stores/search.js's mail rows come
// from the same backend row shape) so it doesn't duplicate this mapping.
export function mapEmailRow(message) {
  const firstRecipient = message.recipients?.to?.[0] ?? null
  return {
    id: message.id,
    sender: message.from_name || message.from_address,
    address: message.from_address,
    screeningStatus: message.screening_status ?? 'allowed',
    // Outbound rows render "To: <recipient>" instead of the sender.
    isSent: Boolean(message.is_sent),
    to: firstRecipient ? firstRecipient.name || firstRecipient.address : null,
    recipients: {
      to: mapRecipientList(message.recipients?.to),
      cc: mapRecipientList(message.recipients?.cc),
    },
    subject: message.subject,
    snippet: message.snippet,
    // The line under the subject in the list: the classifier's preview of
    // what the subject leaves out, or the start of the body for mail that
    // has none (sent mail, and mail received before previews were written).
    preview: String(message.ai_preview ?? '').trim() || String(message.snippet ?? '').trim(),
    body: message.body_text,
    sentAt: message.sent_at,
    date: formatEmailDate(message.sent_at),
    unread: message.is_unread,
    starred: message.is_starred,
    scheduledFor: message.scheduled_for ?? null,
    followUpAt: message.follow_up_at ?? null,
    readAt: null,
    readCount: 0,
    // Whether the message has an HTML body (cheap boolean from the list
    // endpoint). Lets the reader show a spinner during the on-demand body fetch
    // instead of flashing the plain-text fallback before the iframe swaps in.
    hasHtml: Boolean(message.has_html),
    // List endpoints expose only fresh thread-summary presence, never its text.
    hasAiSummary: Boolean(message.has_ai_summary),
    hasAttachments: Boolean(message.has_attachments),
    // The AI classifier's verdict, or the user's own report (see setSpam).
    // Drives the reader's Report spam / Not spam toggle wherever the row is
    // listed (Starred, labels and search include spam; the inbox does not).
    isSpam: message.spam_verdict === 'spam',
    // The ingest classifier's low/normal/high rating, reduced to the one
    // question the inbox asks: does this belong in the Important tab?
    isPriority: message.priority === 'high',
    // Starred, label and search lists span Done, and the Spam and Snoozed
    // folders exclude it, so count adjustments need to know.
    isArchived: Boolean(message.is_archived),
    labels: message.labels || [],
    category: message.category ?? null,
  }
}

function allEmailLists(store) {
  return [
    store.traditionalEmails,
    store.starredEmails,
    store.labelEmails,
    store.sentEmails,
    store.spamEmails,
    store.screeningEmails,
    store.blockedEmails,
    store.snoozedEmails,
    store.doneEmails,
  ]
}

function matchingEmailCopies(store, email) {
  const seen = new Set()
  const matches = []
  if (email) {
    seen.add(email)
    matches.push(email)
  }
  for (const list of allEmailLists(store)) {
    for (const item of list) {
      if (item.id === email.id && !seen.has(item)) {
        seen.add(item)
        matches.push(item)
      }
    }
  }
  return matches
}

// Every cached copy of an email (the open reader can hold a different object
// than the list rows), so an importance change moves it between inbox tabs
// everywhere at once.
function setImportanceFields(store, email, isPriority, category) {
  for (const row of matchingEmailCopies(store, email)) {
    row.isPriority = isPriority
    row.category = category
  }
}

// mapEmailRow builds labels, recipients and category afresh for every row, so
// a refresh that returns identical data would still hand each existing row
// three new object references. Vue treats that as a change and re-renders
// every visible EmailRow on every Realtime ping. Compare those fields by
// value and leave the existing reference in place when nothing moved.
function deepEqual(a, b) {
  if (Object.is(a, b)) return true
  if (a == null || b == null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false
    }
    return true
  }
  if (
    Object.prototype.toString.call(a) !== '[object Object]' ||
    Object.prototype.toString.call(b) !== '[object Object]'
  ) {
    return false
  }
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  for (const key of keysA) {
    if (!Object.hasOwn(b, key) || !deepEqual(a[key], b[key])) return false
  }
  return true
}

const COMPOSITE_FIELDS = new Set(['labels', 'recipients', 'category'])

function assignChangedFields(target, row) {
  for (const key of Object.keys(row)) {
    const next = row[key]
    if (COMPOSITE_FIELDS.has(key)) {
      if (deepEqual(target[key], next)) continue
    } else if (Object.is(target[key], next)) continue
    target[key] = next
  }
}

// incoming is a fresh copy of the newest rows. A held row it no longer lists
// is gone (Done, spam or snoozed elsewhere) when it sat among rows the page
// did return, or when the page is the whole inbox (`complete`); rows past the
// last one the page returned belong to later pages and are kept. `keepId`
// (the open email) survives a partial page too: openEmailFromSearch puts an
// older row at the top, out of page order, and dropping it would close the
// reader.
/** @internal */
export function mergeInboxPage(
  existing,
  incoming,
  pendingStarIds,
  pendingUnreadIds,
  { complete = false, keepId = null } = {},
) {
  const previousById = new Map(existing.map((email) => [email.id, email]))
  const incomingIds = new Set(incoming.map((email) => email.id))
  const page = incoming.map((row) => {
    const previous = previousById.get(row.id)
    if (!previous) return row
    const keepStarred = pendingStarIds?.has(previous.id)
    const keepUnread = pendingUnreadIds?.has(previous.id)
    const starred = previous.starred
    const unread = previous.unread
    assignChangedFields(previous, row)
    if (keepStarred) previous.starred = starred
    if (keepUnread) previous.unread = unread
    return previous
  })
  let windowEnd = complete ? existing.length - 1 : -1
  existing.forEach((email, index) => {
    if (incomingIds.has(email.id)) windowEnd = Math.max(windowEnd, index)
  })
  return page.concat(
    existing.filter(
      (email, index) =>
        !incomingIds.has(email.id) && (index > windowEnd || (!complete && email.id === keepId)),
    ),
  )
}

export const useInboxStore = defineStore('inbox', {
  state: () => ({
    traditionalEmails: [],
    unreadInboxCount: 0,
    userId: null, // the authenticated user's uuid, for the Realtime inbox-ping channel
    ntfySubscription: null,
    isInboxStateLoaded: false,
    isInboxLoaded: false,
    isRefreshing: false,
    activeSearchQuery: '',
    // Guards every async operation that populates traditionalEmails
    // (loadEmails, loadMoreEmails, searchEmails) against out-of-order
    // responses: only the response whose seq still matches listSeq at
    // resolution time may apply. Whichever of those started last wins,
    // regardless of which resolves first.
    listSeq: 0,
    inboxRefreshSeq: 0,
    emailsCursor: null,
    hasMoreEmails: false,

    // Sent/outbox list (?filter=sent), loaded lazily when the view opens.
    // isSentLoaded gates the post-send refresh: no point refreshing a list
    // that has never been fetched.
    sentEmails: [],
    sentCursor: null,
    hasMoreSent: false,
    isSentLoaded: false,
    isSentRefreshing: false,
    spamEmails: [],
    screeningEmails: [],
    screeningCursor: null,
    hasMoreScreening: false,
    isScreeningLoaded: false,
    isScreeningRefreshing: false,
    blockedEmails: [],
    blockedCursor: null,
    hasMoreBlocked: false,
    isBlockedLoaded: false,
    isBlockedRefreshing: false,
    senderQueueGeneration: 0,
    spamCursor: null,
    hasMoreSpam: false,
    // Gates setSpam's move into the Spam list: nothing to insert into until
    // the folder has been fetched once.
    isSpamLoaded: false,
    isSpamRefreshing: false,
    // How many messages the Spam folder holds; the sidebar lists Spam only
    // while this is non-zero. Server-provided with every inbox bootstrap and
    // refresh (so newly classified spam surfaces the folder), and kept in
    // step locally by the actions that move mail in or out of Spam.
    spamCount: 0,
    // Same for the Snoozed folder, adjusted by snoozing and by the actions
    // that take a snoozed message out of it.
    snoozedCount: 0,
    // Starred, New senders (held) and Blocked are likewise listed only while
    // they hold mail; the counts arrive with the inbox state and first page.
    starredCount: 0,
    screeningCount: 0,
    blockedCount: 0,
    snoozedEmails: [],
    snoozedCursor: null,
    hasMoreSnoozed: false,
    isSnoozedLoaded: false,
    isSnoozedRefreshing: false,
    starredEmails: [],
    starredCursor: null,
    hasMoreStarred: false,
    isStarredLoaded: false,
    isStarredRefreshing: false,
    labelEmails: [],
    labelCursor: null,
    hasMoreLabel: false,
    labelFolderName: null,
    // Set while The Feed shows the label list: its rows stay when marked done.
    labelFolderKeepsDone: false,
    isLabelLoaded: false,
    isLabelRefreshing: false,
    // Done archive pager (page replacement, not append): the cursor used to
    // fetch page N lives at donePageCursors[N] (null for page 0), so Newer
    // simply refetches with the earlier cursor.
    doneEmails: [],
    donePageCursors: [null],
    donePageIndex: 0,
    doneHasNext: false,
    isDoneLoaded: false,
    isDoneRefreshing: false,
    labels: [], // full palette from /api/labels (settings Labels manager)
    isLabelsLoaded: false,
    categories: [], // user-defined single-value email categories
    isCategoriesLoaded: false,
    categoryNotificationSavingIds: new Set(),
    // The inbox tab the user picked: 'priority' (high-rated and due mail),
    // 'other' (the rest with no configured category), or 'category:<id>'.
    // Null until they pick one, when the view opens on the
    // first tab holding mail. Lives here rather than in the view so the
    // choice survives a trip to another section and back.
    inboxTab: null,
    rules: [], // tag rules from /api/labels?resource=rules (settings Rules manager)

    // Assistant drawer. chatHistory is what the drawer shows; chatMessages is
    // the conversation the model sees, kept separately because it also holds
    // the search tool calls and results the chat Worker hands back to be
    // replayed next turn (lib/assistantChat.js). chatStatus is what the
    // assistant is doing while an answer is on its way ("Searching mail…").
    chatHistory: [],
    chatMessages: [],
    chatStatus: '',
    isChatDrawerActive: false,
    isChatLoading: false,

    // Composer state
    isComposerActive: false,
    isSendingEmail: false,
    composerSnippetPreviewOpen: false,
    composerAvailabilityPreviewOpen: false,
    composerTo: '',
    composerCc: '',
    composerBcc: '',
    composerSubject: '',
    composerTextArea: '', // plain-text body (innerText of the rich editor)
    composerHtml: '', // rich HTML body from the WYSIWYG editor
    composerReplyToMessageId: null,
    composerFollowUpAt: null,
    composerRecoveryId: null,
    composerSendIdentity: null,
    composerSaveState: 'saved',
    draftRecoveries: [],
    settledRecoveryRevisions: new Map(),
    replyRecoveryId: null,
    replySendIdentity: null,
    // Saved drafts, newest first, for the Drafts view.
    drafts: [],
    isDraftsLoading: false,
    // Last successful GET /drafts, for loadDrafts' freshness window.
    draftsLoadedAt: 0,
    // The row each open composing surface autosaves into. Null until the
    // first save of a session creates one.
    composerDraftId: null,
    replyDraftId: null,
    // Set when a reply-box save found its draft changed in another tab:
    // { session, draft } with the server's draft, for the reply box (which
    // owns its own content) to load in place of what it holds.
    replyDraftConflict: null,
    // Counts composer conflict adoptions, so the composer window can put the
    // adopted body into its editor even while the caret is in it.
    composerConflictAdoptions: 0,
    // Identifies one composing session — one message being written. Bumped
    // whenever a surface starts a new message or hands the current one off to
    // a send. Uploads and saves capture it and refuse to apply their result to
    // a session that has since moved on, which is what stops a slow upload
    // from landing on the next message the user opens.
    composerSessionId: 0,
    // Tabs along the bottom of the screen (components/WindowDock.vue), in the
    // order they were opened: { key, kind: 'compose', snapshot } for every
    // message being written, where snapshot holds a minimised message and is
    // null for the one in the composer (composerTabKey); and
    // { key, kind: 'email', item } for emails kept from the reader. A
    // minimised message is also saved to Drafts, so a refresh brings it back
    // as { snapshot: null, stored: { draftId, subject } }, a tab that opens
    // that draft (lib/dockTabStorage.js).
    dockTabs: [],
    composerTabKey: null,
    replySessionId: 0,
    // How many composer uploads are still in flight, so the composer can
    // disable sending until every picked file actually exists server-side.
    pendingAttachmentUploads: 0,
    // Existing owned attachments carried into a forwarded message. The
    // browser keeps metadata for removable chips; only ids cross the API.
    composerAttachments: [],

    // One authenticated, revisioned document in users.prefs. Legacy browser
    // values are only read for an explicit import from Settings.
    signatureHtml: '',
    snippets: [],
    composeOwnerSub: null,
    composeGeneration: 0,
    composePreferencesRevision: 0,
    composePreferencesLoaded: false,
    composePreferencesLoading: false,
    composePreferencesSaving: false,
    composePreferencesError: '',
    composePreferencesConflict: false,
    isAiDraftActive: false,
    isAiDraftLoading: false,
    aiDraftPreview: '',
    composerAiInstruction: '',
    followUpDraftTaskId: null,

    // Undo-send countdown: null when idle, else { to, subject, text,
    // secondsLeft, paused } while a queued send is counting down.
    pendingSend: null,

    // "Send Later" queue (?resource=scheduled), loaded lazily when the
    // Scheduled view opens. A Cloudflare Worker cron flushes due rows
    // server-side; the client only ever lists/cancels them.
    scheduledSends: [],
    isScheduledSendsLoaded: false,
    // How many sends are queued, as reported with the folder counts on the
    // inbox bootstrap; the sidebar shows the Scheduled folder from this
    // until the queue itself is loaded.
    scheduledCountHint: 0,
    isScheduledSendsLoading: false,
    // Message shown by the Scheduled view when the queue could not be read.
    scheduledSendsError: null,

    // Compose auto-suggest: [{ address, name }] of mailbox correspondents,
    // loaded lazily on first composer open.
    contacts: [],
    contactsLoaded: false,

    // AI dashboard "Needs attention" tasks (built-in Tasks-app items due
    // today/overdue + email action items), loaded lazily when the AI view
    // opens.
    tasks: [],
    tasksLoaded: false,
    isTasksLoading: false,
    // Message shown by AI Today when the day could not be prepared.
    tasksError: null,

    // AI Today's three-tier email triage: Reply Needed and Review groups plus
    // summarized Noise, or null. The legacy API field name remains `digest`.
    digest: null,

    // AI Today's news round-up, { created_at, sections } or null. Also
    // arrives with tasks.
    news: null,

    // Personalisation topics for AI Today's news section, edited in settings.
    // Server-side (users.prefs) rather than localStorage, because the enricher
    // Worker reads them overnight with no browser running.
    interests: [],
    interestsLoaded: false,
    personaliseGithub: false,

    // Model and UK-local schedule for the server-side data enricher.
    enrichmentSettings: parseEnrichmentSettings(defaultEnrichmentSettings),
    enrichmentSettingsLoaded: false,

    // How many days spam is kept before the ingest cron deletes it. Stored
    // server-side (users.prefs) for the same reason as interests: the sweep
    // runs with no browser open. The bounds come from the server too.
    spamRetentionDays: 30,
    spamRetentionBounds: { defaultDays: 30, minDays: 1, maxDays: 365 },
    spamRetentionLoaded: false,

    // Toast notifications
    toasts: [],
    nextToastId: 1,

    // Reading panel: id of the email open in the traditional inbox reader
    openEmailId: null,
    // Bumped by the window dock before it routes to /inbox?open=<id>, so a
    // tab opens its email again even when the route is already that one.
    emailOpenRequests: 0,

    // Id of the message whose body is currently being fetched (null when idle).
    // Drives the reader's loading spinner so HTML emails show a spinner during
    // the fetch instead of flashing the plain-text fallback. Set only when a
    // real fetch is about to run (not on a cache hit) and cleared when it
    // settles.
    bodyLoadingId: null,
    mutingThreadIds: new Set(),

    // Full message bodies fetched on demand (GET /api/messages), keyed by
    // message id. body_html is untrusted, sender-controlled HTML and is kept
    // out of the list payload; it is fetched only when a reader opens and
    // cached so reopening the same message doesn't refetch.
    messageBodies: new Map(),

    // Live one-line summaries are cached by thread id. message_ai summaries
    // remain per-message enrichment and are intentionally separate.
    threadSummaries: new Map(),
    // A 413 is permanent for this thread version. Reopening the reader or a
    // realtime refresh must not repeat the request and its error notification.
    summaryRejectedVersions: new Map(),
    // Ids of messages with a summary request in flight. Per message, so a
    // thread opened while another one is still summarizing gets its own.
    summaryLoadingIds: new Set(),

    // Id of the message with an unsubscribe request in flight (null when idle).
    unsubscribingId: null,

    // Command palette (Cmd+K)
    isCommandPaletteOpen: false,
    // Keyboard shortcuts help, opened with '?' or from the command palette.
    isShortcutsHelpOpen: false,
    // Bumped by the command palette's "Create Event" command; CalendarView
    // watches it to open its New Event dialog without the two views needing
    // a direct reference to each other. The pending flag survives a route
    // change so a request made from another view opens once Calendar mounts.
    calendarNewEventRequestId: 0,
    calendarNewEventPending: false,
    calendarNewEventDraft: null,
    // Calendar view action asked for by the command palette ('today',
    // 'previous', 'next' or 'view:<mode>'); CalendarView consumes it.
    calendarActionRequest: null,
    // Reading-panel action asked for by the command palette ('reply',
    // 'reply-all', 'forward' or 'snooze' with a schedule choice).
    // TraditionalInboxView owns the reply box, the forward draft and the
    // auto-advance after a snooze, so it consumes the request and clears it.
    readerActionRequest: null,
  }),

  getters: {
    // Every user-defined label from the /api/labels palette (the same source
    // as the settings Labels manager), so the sidebar lists all of them — not
    // only those that happen to appear on a currently-loaded email. Requires
    // loadLabels() to have run (called at app boot and when settings opens).
    allLabels(state) {
      return state.labels
        .filter((label) => label.kind !== 'system')
        .sort((a, b) => a.name.localeCompare(b.name))
    },
    allCategories(state) {
      return [...state.categories].sort((a, b) => a.name.localeCompare(b.name))
    },
    // Drives the sidebar's Drafts folder, which only renders once there is
    // something in it. Kept current by autosave (rememberDraft) and discard
    // rather than by re-fetching, so the folder appears as soon as the first
    // save lands and goes when the last draft is sent or thrown away.
    draftCount: (state) => state.drafts.length + state.draftRecoveries.length,
    // Nothing written yet: at most the signature a fresh message starts with.
    isComposerBlank: (state) =>
      !(state.composerTo + state.composerCc + state.composerBcc).trim() &&
      !state.composerSubject.trim() &&
      !state.composerAttachments.length &&
      state.composerTextArea.replace(/\s+/g, '') ===
        htmlToText(state.signatureHtml).replace(/\s+/g, ''),
    // The sidebar lists Scheduled only while a Send Later is still queued.
    scheduledSendCount: (state) =>
      state.isScheduledSendsLoaded ? state.scheduledSends.length : state.scheduledCountHint,
    // Finds a loaded email by id across every list the reader can open from.
    // Returns null for a blank id so an absent one never resolves to the first
    // email of a list.
    emailById: (state) => (id) => {
      if (!id) return null
      return (
        state.traditionalEmails.find((e) => e.id === id) ??
        state.starredEmails.find((e) => e.id === id) ??
        state.labelEmails.find((e) => e.id === id) ??
        state.sentEmails.find((e) => e.id === id) ??
        state.spamEmails.find((e) => e.id === id) ??
        state.screeningEmails.find((e) => e.id === id) ??
        state.blockedEmails.find((e) => e.id === id) ??
        state.snoozedEmails.find((e) => e.id === id) ??
        state.doneEmails.find((e) => e.id === id) ??
        null
      )
    },
    // The email open in the reading panel; null once it leaves the list
    // (archived, or the list was replaced by a search). Sent mail opens from
    // its own list.
    openEmail() {
      return this.emailById(this.openEmailId)
    },
    isNtfyEnabled(state) {
      return state.ntfySubscription?.enabled === true
    },
    // Raw (still-untrusted) body_html for the open email, once fetched; null
    // until the fetch lands or when the message has no HTML body. The reader
    // sanitizes this before rendering it in a sandboxed iframe.
    openEmailHtml(state) {
      const cached = state.openEmailId ? state.messageBodies.get(state.openEmailId) : null
      return cached?.html ?? null
    },
    openEmailText(state) {
      const cached = state.openEmailId ? state.messageBodies.get(state.openEmailId) : null
      return cached?.text ?? this.openEmail?.body ?? this.openEmail?.snippet ?? ''
    },
    // Unsubscribe capability parsed server-side from the open email's
    // List-Unsubscribe header (null for non-newsletters, or until the body
    // fetch lands). Truthy means the reader shows an Unsubscribe button.
    openEmailUnsubscribe(state) {
      const cached = state.openEmailId ? state.messageBodies.get(state.openEmailId) : null
      return cached?.unsubscribe ?? null
    },
    // True once this session successfully unsubscribed from the open email.
    openEmailUnsubscribed(state) {
      const cached = state.openEmailId ? state.messageBodies.get(state.openEmailId) : null
      return cached?.unsubscribed === true
    },
    // True once an AI unsubscribe attempt for the open email failed this
    // session; the reader swaps the button for a disabled failed state.
    openEmailUnsubscribeFailed(state) {
      const cached = state.openEmailId ? state.messageBodies.get(state.openEmailId) : null
      return cached?.unsubscribeFailed === true
    },
    // True while the open email's body is being fetched. The reader uses this
    // (together with the email's hasHtml flag) to show a spinner instead of the
    // text fallback until the HTML iframe is ready.
    isOpenBodyLoading(state) {
      return state.bodyLoadingId !== null && state.bodyLoadingId === state.openEmailId
    },
    // Header-derived unsubscribe metadata is unresolved until the owned body
    // request has completed and populated this cache.
    isOpenBodyResolved(state) {
      return Boolean(state.openEmailId && state.messageBodies.has(state.openEmailId))
    },
    openEmailSummary(state) {
      if (isWithheld(this.openEmail)) return null
      const body = state.openEmailId ? state.messageBodies.get(state.openEmailId) : null
      return body?.threadId ? (state.threadSummaries.get(body.threadId) ?? null) : null
    },
    isOpenSummaryLoading(state) {
      return state.summaryLoadingIds.has(state.openEmailId)
    },
    // The open email's whole conversation (latest first, the open message
    // included) — empty until the body fetch lands, or when the message is
    // its thread's only one. Drives the reader's threaded view.
    openEmailConversation(state) {
      if (isWithheld(this.openEmail)) return []
      const cached = state.openEmailId ? state.messageBodies.get(state.openEmailId) : null
      const thread = cached?.thread ?? []
      return thread.length > 1
        ? [...thread].sort((a, b) => (Date.parse(b.sent_at) || 0) - (Date.parse(a.sent_at) || 0))
        : []
    },
    // A fetched body for any message by id: conversation messages expand from
    // the same cache the open email fills. Null until fetchMessageBody lands.
    messageBodyById(state) {
      return (id) => state.messageBodies.get(id) ?? null
    },
    // The open email's attachment metadata. Private Blob URLs remain server-side;
    // downloadable tells the reader whether it can request a short-lived URL.
    openEmailAttachments(state) {
      const cached = state.openEmailId ? state.messageBodies.get(state.openEmailId) : null
      return cached?.attachments ?? []
    },
    // Structured calendar invite metadata parsed by the Worker for the open
    // message. Null until the full message request has populated the cache.
    openEmailCalendarInvite(state) {
      const cached = state.openEmailId ? state.messageBodies.get(state.openEmailId) : null
      return cached?.calendarInvite ?? null
    },
    // The Worker's account of the invitation the open message carries (who
    // invited, the answer on record), as received: the reader parses it
    // (lib/calendarInvitation.js). Null for mail that is not an invitation.
    openEmailCalendarInvitation(state) {
      const cached = state.openEmailId ? state.messageBodies.get(state.openEmailId) : null
      return cached?.calendarInvitation ?? null
    },
  },

  actions: {
    requestCalendarNewEvent(draft = null) {
      this.calendarNewEventDraft = draft
      this.calendarNewEventPending = true
      this.calendarNewEventRequestId++
    },

    requestCalendarAction(action) {
      this.calendarActionRequest = { id: (this.calendarActionRequest?.id ?? 0) + 1, action }
    },

    requestReaderAction(action, payload = null) {
      this.readerActionRequest = { id: (this.readerActionRequest?.id ?? 0) + 1, action, payload }
    },

    // Bearer-token headers for API calls; Auth0 is absent in e2e/fixture mode.
    // Delegates so a dead session is recognised in one place: it sends the
    // person to sign in rather than letting each store report a generic
    // failure against a session that will never work again.
    authHeaders(extra = {}) {
      return buildAuthHeaders(extra)
    },

    // Fetches one keyset page of a list. Throws on a non-2xx response so the
    // callers' catch blocks handle notification.
    async fetchEmailPage({ folder, before, limit = PAGE_SIZE, label } = {}) {
      const generation = this.composeGeneration
      const headers = await this.authHeaders()
      if (generation !== this.composeGeneration) throw new Error('The signed-in account changed')
      const params = new URLSearchParams()
      if (folder) params.set('folder', folder)
      if (folder === 'label' && label) params.set('label', label)
      params.set('limit', limit)
      if (before) params.set('before', before)
      const response = await fetch(`${EMAILS_API_URL}/emails?${params}`, { headers })
      noteNetworkSuccess()
      if (!response.ok) {
        throw new Error(`GET /emails responded ${response.status}`)
      }
      return response.json()
    },

    // Folder counts ride along with every inbox bootstrap and first page;
    // a payload without one (older Worker, cursor page) leaves it as is.
    applyFolderCounts({
      spamCount,
      snoozedCount,
      scheduledCount,
      starredCount,
      screeningCount,
      blockedCount,
    }) {
      if (Number.isFinite(spamCount)) this.spamCount = spamCount
      if (Number.isFinite(snoozedCount)) this.snoozedCount = snoozedCount
      if (Number.isFinite(scheduledCount)) this.scheduledCountHint = scheduledCount
      if (Number.isFinite(starredCount)) this.starredCount = starredCount
      if (Number.isFinite(screeningCount)) this.screeningCount = screeningCount
      if (Number.isFinite(blockedCount)) this.blockedCount = blockedCount
    },

    async loadInboxState({ force = false } = {}) {
      if (this.isInboxStateLoaded && !force) return
      const generation = this.composeGeneration
      const owner = offlineOwner()
      try {
        const headers = await this.authHeaders()
        if (generation !== this.composeGeneration) return
        const response = await fetch(`${EMAILS_API_URL}/emails/state`, { headers })
        if (!response.ok) throw new Error(`GET inbox state responded ${response.status}`)
        const state = await response.json()
        if (generation !== this.composeGeneration) return
        noteNetworkSuccess()
        this.applyInboxState(state)
        writeOfflineCache('inbox:state', state, owner)
      } catch (error) {
        if (generation !== this.composeGeneration) return
        if (isNetworkError(error)) {
          noteNetworkFailure()
          const cached = await readOfflineCache('inbox:state', owner)
          if (generation !== this.composeGeneration) return
          if (cached) {
            this.applyInboxState(cached.value)
            return
          }
        }
        console.error('Failed to load inbox state:', error)
        this.notify('Failed to load inbox state.', 'error')
      }
    },

    applyInboxState(state) {
      const { unreadCount, userId } = state
      this.unreadInboxCount = Number.isFinite(unreadCount) ? unreadCount : 0
      this.applyFolderCounts(state)
      if (userId) this.userId = userId
      this.isInboxStateLoaded = true
    },

    // The cached first inbox page, with any changes queued offline laid over
    // it, in place of a page the emails Worker could not serve. Resolves true
    // when the list was filled (or the load was superseded meanwhile), false
    // when there is nothing cached and the caller should report the failure.
    async applyCachedInboxPage(seq, fetchSeq) {
      const cached = await readOfflineCache('inbox:page')
      if (seq !== this.listSeq) return true
      if (!cached) return false
      const queued = await pendingOutboxEntries(MESSAGE_PATCH)
      if (seq !== this.listSeq) return true
      const page = cached.value
      const rows = applyQueuedMessageChanges(page.emails, queued, { inboxPage: true })
      this.traditionalEmails = dropPendingRemovals(rows.map(mapEmailRow), fetchSeq)
      // One page is all there is offline.
      this.emailsCursor = null
      this.hasMoreEmails = false
      this.unreadInboxCount = this.traditionalEmails.filter((e) => e.unread).length
      this.applyFolderCounts(page)
      if (page.userId) this.userId = page.userId
      this.isInboxStateLoaded = true
      this.isInboxLoaded = true
      return true
    },

    // listSeq-guarded: a search started (and resolved) while this fetch was
    // in flight must not have its stale inbox page overwrite the search
    // results still being displayed. See the listSeq state comment.
    async loadEmails() {
      const seq = ++this.listSeq
      const fetchSeq = inboxFetchSeq()
      const owner = offlineOwner()
      this.isRefreshing = true
      try {
        const page = await this.fetchEmailPage()
        const { emails, nextCursor, unreadCount, userId } = page
        if (seq !== this.listSeq) return
        this.traditionalEmails = dropPendingRemovals(emails.map(mapEmailRow), fetchSeq)
        this.emailsCursor = nextCursor ?? null
        this.hasMoreEmails = Boolean(nextCursor)
        this.unreadInboxCount = Number.isFinite(unreadCount)
          ? unreadCount
          : this.traditionalEmails.filter((e) => e.unread).length
        this.applyFolderCounts(page)
        if (userId) this.userId = userId
        this.isInboxStateLoaded = true
        this.isInboxLoaded = true
        writeOfflineCache('inbox:page', page, owner)
      } catch (error) {
        if (seq !== this.listSeq) return
        if (isNetworkError(error)) {
          noteNetworkFailure()
          if (await this.applyCachedInboxPage(seq, fetchSeq)) return
        }
        console.error('Failed to load inbox:', error)
        this.notify('Failed to load inbox.', 'error')
      } finally {
        if (seq === this.listSeq) this.isRefreshing = false
      }
    },

    // Appends the next keyset page. No-op while a load is already running,
    // when there is no further page, or while search results are displayed.
    // listSeq-guarded like loadEmails: a search that starts and resolves
    // while this page fetch is in flight must not have a stale page appended
    // after it.
    async loadMoreEmails() {
      if (!this.emailsCursor || this.isRefreshing || this.activeSearchQuery) return
      const seq = ++this.listSeq
      const fetchSeq = inboxFetchSeq()
      this.isRefreshing = true
      try {
        const { emails, nextCursor } = await this.fetchEmailPage({ before: this.emailsCursor })
        if (seq !== this.listSeq) return
        // A refresh merged since the cursor was taken may already hold rows
        // from this page (mail arriving shifts the page boundary).
        const loadedIds = new Set(this.traditionalEmails.map((email) => email.id))
        const incoming = dropPendingRemovals(emails.map(mapEmailRow), fetchSeq)
        this.traditionalEmails.push(...incoming.filter((email) => !loadedIds.has(email.id)))
        this.emailsCursor = nextCursor ?? null
        this.hasMoreEmails = Boolean(nextCursor)
      } catch (error) {
        if (seq !== this.listSeq) return
        console.error('Failed to load more emails:', error)
        this.notify('Failed to load more emails.', 'error')
      } finally {
        if (seq === this.listSeq) this.isRefreshing = false
      }
    },

    refreshInbox() {
      if (this.activeSearchQuery) return
      return Promise.all([
        this.isInboxLoaded ? this.refreshInboxEmails() : this.loadInboxState({ force: true }),
        this.loadDrafts({ silent: true }),
        this.isScreeningLoaded ? this.loadFolder('screening') : Promise.resolve(),
        this.isBlockedLoaded ? this.loadFolder('blocked') : Promise.resolve(),
      ])
    },

    async refreshInboxEmails() {
      if (this.activeSearchQuery) return
      const generation = this.composeGeneration
      const queueGeneration = this.senderQueueGeneration
      const refresh = ++this.inboxRefreshSeq
      const seq = this.listSeq
      const fetchSeq = inboxFetchSeq()
      const owner = offlineOwner()
      try {
        const page = await this.fetchEmailPage()
        const { emails, nextCursor, unreadCount, userId } = page
        if (
          this.activeSearchQuery ||
          refresh !== this.inboxRefreshSeq ||
          seq !== this.listSeq ||
          generation !== this.composeGeneration ||
          queueGeneration !== this.senderQueueGeneration
        )
          return
        const incoming = dropPendingRemovals(emails.map(mapEmailRow), fetchSeq)
        const existing = this.traditionalEmails
        this.traditionalEmails = mergeInboxPage(
          existing,
          incoming,
          pendingStarUpdates,
          pendingUnreadUpdates,
          { complete: !nextCursor, keepId: this.openEmailId },
        )
        if (!nextCursor || existing.length <= incoming.length) {
          this.emailsCursor = nextCursor ?? null
          this.hasMoreEmails = Boolean(nextCursor)
        }
        // Like the rows above, the count keeps its optimistic value while a
        // read/unread change is still on its way: the server's count may
        // predate it, and taking it would undo the change on screen.
        if (Number.isFinite(unreadCount) && !pendingUnreadUpdates.size) {
          this.unreadInboxCount = unreadCount
        }
        this.applyFolderCounts(page)
        if (userId) this.userId = userId
        this.isInboxStateLoaded = true
        writeOfflineCache('inbox:page', page, owner)
      } catch (error) {
        if (
          this.activeSearchQuery ||
          refresh !== this.inboxRefreshSeq ||
          seq !== this.listSeq ||
          generation !== this.composeGeneration ||
          queueGeneration !== this.senderQueueGeneration
        )
          return
        // A refresh runs on every focus and Realtime ping; offline, the list
        // on screen stays and the banner says why.
        if (isNetworkError(error)) {
          noteNetworkFailure()
          return
        }
        console.error('Failed to refresh inbox:', error)
        this.notify('Failed to load inbox.', 'error')
      }
    },

    // Loads (or reloads) a server-backed folder list; see FOLDER_STATE.
    // Loads are folderLoadSeq-guarded like loadEmails' listSeq: switching
    // labels quickly starts concurrent fetches that share one list, and
    // without the guard whichever response resolves last would win —
    // potentially rendering label A's emails under label B's header. The
    // bump also strands any in-flight loadMoreFolder page for this folder.
    async loadFolder(folder, extra = {}) {
      const keys = FOLDER_STATE[folder]
      const generation = this.composeGeneration
      const queueGeneration = this.senderQueueGeneration
      const seq = (folderLoadSeq[folder] = (folderLoadSeq[folder] ?? 0) + 1)
      const owner = offlineOwner()
      this[keys.refreshing] = true
      try {
        const { emails, nextCursor, readReceiptsAvailable } = await this.fetchEmailPage({
          folder,
          ...extra,
        })
        if (seq !== folderLoadSeq[folder]) return
        if (generation !== this.composeGeneration || queueGeneration !== this.senderQueueGeneration)
          return
        writeOfflineCache(folderCacheKey(folder, extra.label), { emails }, owner)
        this[keys.list] = emails.map(mapEmailRow)
        if (folder === 'sent' && readReceiptsAvailable) {
          await this.loadReadReceipts(this[keys.list])
          if (seq !== folderLoadSeq[folder]) return
        }
        this[keys.cursor] = nextCursor ?? null
        this[keys.hasMore] = Boolean(nextCursor)
        if (keys.loaded) this[keys.loaded] = true
        if (folder === 'spam' || folder === 'snoozed') {
          // The list is the truth once it has been fetched: a single page
          // is the whole folder, a partial one is a floor for the count.
          const countKey = folder === 'spam' ? 'spamCount' : 'snoozedCount'
          this[countKey] = nextCursor
            ? Math.max(this[countKey], this[keys.list].length)
            : this[keys.list].length
        }
      } catch (error) {
        if (seq !== folderLoadSeq[folder]) return
        if (generation !== this.composeGeneration || queueGeneration !== this.senderQueueGeneration)
          return
        if (isNetworkError(error)) {
          noteNetworkFailure()
          if (await this.applyCachedFolder(folder, extra.label, seq)) return
          if (seq !== folderLoadSeq[folder]) return
        }
        console.error(`Failed to load ${keys.label}:`, error)
        this.notify(`Failed to load ${keys.label}.`, 'error')
      } finally {
        if (
          seq === folderLoadSeq[folder] &&
          generation === this.composeGeneration &&
          queueGeneration === this.senderQueueGeneration
        )
          this[keys.refreshing] = false
      }
    },

    // The folder's cached first page in place of one the Worker could not
    // serve; see applyCachedInboxPage.
    async applyCachedFolder(folder, label, seq) {
      const keys = FOLDER_STATE[folder]
      const cached = await readOfflineCache(folderCacheKey(folder, label))
      if (seq !== folderLoadSeq[folder]) return true
      if (!cached) return false
      const queued = await pendingOutboxEntries(MESSAGE_PATCH)
      if (seq !== folderLoadSeq[folder]) return true
      this[keys.list] = applyQueuedMessageChanges(cached.value.emails, queued, { folder }).map(
        mapEmailRow,
      )
      this[keys.cursor] = null
      this[keys.hasMore] = false
      if (keys.loaded) this[keys.loaded] = true
      return true
    },

    // Appends the folder's next keyset page. No-op while a load is already
    // running or when there is no further page. A reload (or label switch)
    // started mid-flight supersedes the append, so a stale page 2 can't land
    // on top of the fresh page 1 or clear the reload's refreshing flag.
    async loadMoreFolder(folder, extra = {}) {
      const keys = FOLDER_STATE[folder]
      const generation = this.composeGeneration
      const queueGeneration = this.senderQueueGeneration
      if (!this[keys.cursor] || this[keys.refreshing]) return
      const seq = folderLoadSeq[folder]
      this[keys.refreshing] = true
      try {
        const { emails, nextCursor, readReceiptsAvailable } = await this.fetchEmailPage({
          folder,
          before: this[keys.cursor],
          ...extra,
        })
        if (seq !== folderLoadSeq[folder]) return
        if (generation !== this.composeGeneration || queueGeneration !== this.senderQueueGeneration)
          return
        const nextEmails = emails.map(mapEmailRow)
        if (folder === 'sent' && readReceiptsAvailable) {
          await this.loadReadReceipts(nextEmails)
          if (seq !== folderLoadSeq[folder]) return
        }
        const existingIds = new Set(this[keys.list].map((email) => email.id))
        this[keys.list].push(...nextEmails.filter((email) => !existingIds.has(email.id)))
        this[keys.cursor] = nextCursor ?? null
        this[keys.hasMore] = Boolean(nextCursor)
      } catch (error) {
        if (seq !== folderLoadSeq[folder]) return
        if (generation !== this.composeGeneration || queueGeneration !== this.senderQueueGeneration)
          return
        console.error(`Failed to load more ${keys.label}:`, error)
        this.notify(`Failed to load more ${keys.label}.`, 'error')
      } finally {
        if (
          seq === folderLoadSeq[folder] &&
          generation === this.composeGeneration &&
          queueGeneration === this.senderQueueGeneration
        )
          this[keys.refreshing] = false
      }
    },

    async refreshSenderMail() {
      this.senderQueueGeneration++
      // Strands any loadEmails/loadMoreEmails/loadFolder in flight, which then never
      // clear their refreshing flags themselves; a first load stranded here is rerun.
      const strandedFirstLoad = this.isRefreshing && !this.isInboxLoaded && !this.activeSearchQuery
      this.listSeq++
      this.isRefreshing = false
      this.isDoneRefreshing = false
      for (const keys of Object.values(FOLDER_STATE)) {
        this[keys.refreshing] = false
      }
      this.openEmailId = null
      this.messageBodies.clear()
      this.threadSummaries.clear()
      this.summaryRejectedVersions.clear()
      pendingBodyFetches.clear()
      await Promise.all([
        strandedFirstLoad ? this.loadEmails() : this.refreshInbox(),
        strandedFirstLoad ? this.loadDrafts({ silent: true }) : Promise.resolve(),
        strandedFirstLoad && this.isScreeningLoaded
          ? this.loadFolder('screening')
          : Promise.resolve(),
        strandedFirstLoad && this.isBlockedLoaded ? this.loadFolder('blocked') : Promise.resolve(),
        ...['spam', 'snoozed', 'starred', 'label']
          .filter((folder) => this[FOLDER_STATE[folder].loaded])
          .map((folder) =>
            this.loadFolder(folder, folder === 'label' ? { label: this.labelFolderName } : {}),
          ),
        this.doneEmails.length ? this.loadDonePage(0) : Promise.resolve(),
        this.activeSearchQuery ? this.searchEmails(this.activeSearchQuery) : Promise.resolve(),
      ])
    },

    loadSentEmails() {
      return this.loadFolder('sent')
    },
    loadMoreSentEmails() {
      return this.loadMoreFolder('sent')
    },

    loadReadReceipts(...args) {
      return invokeMailSettings(this, 'loadReadReceipts', args)
    },

    loadSpamEmails() {
      return this.loadFolder('spam')
    },
    loadMoreSpamEmails() {
      return this.loadMoreFolder('spam')
    },
    loadSnoozedEmails() {
      return this.loadFolder('snoozed')
    },
    loadMoreSnoozedEmails() {
      return this.loadMoreFolder('snoozed')
    },
    loadStarredEmails() {
      return this.loadFolder('starred')
    },
    loadMoreStarredEmails() {
      return this.loadMoreFolder('starred')
    },
    setInboxTab(tab) {
      this.inboxTab = tab
    },
    // keepsDone is for The Feed, which lists mail whether or not it is done,
    // so marking a row done there must not take it out of the list.
    loadLabelEmails(name, { keepsDone = false } = {}) {
      const label = String(name ?? '').trim()
      if (!label) return
      this.labelFolderKeepsDone = keepsDone
      if (this.labelFolderName !== label) {
        this.labelEmails = []
        this.labelCursor = null
        this.hasMoreLabel = false
        this.isLabelLoaded = false
      }
      this.labelFolderName = label
      return this.loadFolder('label', { label })
    },
    loadMoreLabelEmails() {
      if (!this.labelFolderName) return
      return this.loadMoreFolder('label', { label: this.labelFolderName })
    },

    // Loads one page of the Done archive (page replacement — the view offers
    // Newer/Older instead of the other folders' append-style Load more).
    // A page holds up to DONE_PAGE_SIZE emails but always ends on a whole
    // calendar day: when the server has more rows, the trailing day may
    // continue there, so it is held back for the next page — unless the whole
    // page is one oversized day, where the size cap wins over the invariant.
    async loadDonePage(pageIndex = 0) {
      const generation = this.composeGeneration
      const queueGeneration = this.senderQueueGeneration
      const seq = ++doneLoadSeq
      const cursor = this.donePageCursors[pageIndex] ?? null
      const owner = offlineOwner()
      this.isDoneRefreshing = true
      const isCurrent = () =>
        seq === doneLoadSeq &&
        generation === this.composeGeneration &&
        queueGeneration === this.senderQueueGeneration
      try {
        const { emails, nextCursor } = await this.fetchEmailPage({
          folder: 'done',
          before: cursor ?? undefined,
          limit: DONE_PAGE_SIZE,
        })
        if (!isCurrent()) return
        // Done pages by day rather than by cursor like the other folders,
        // but its first page is cached the same way.
        if (pageIndex === 0) writeOfflineCache(folderCacheKey('done'), { emails }, owner)
        let page = emails.map(mapEmailRow)
        if (nextCursor && page.length > 0) {
          const lastDay = localDayKey(page[page.length - 1].sentAt)
          const firstOfLastDay = page.findIndex((email) => localDayKey(email.sentAt) === lastDay)
          if (firstOfLastDay > 0) page = page.slice(0, firstOfLastDay)
        }
        this.doneEmails = page
        this.donePageIndex = pageIndex
        this.isDoneLoaded = true
        const last = page[page.length - 1]
        this.doneHasNext = Boolean(nextCursor && last)
        this.donePageCursors[pageIndex + 1] = this.doneHasNext ? `${last.sentAt}|${last.id}` : null
      } catch (error) {
        if (!isCurrent()) return
        if (isNetworkError(error)) {
          noteNetworkFailure()
          if (pageIndex === 0 && (await this.applyCachedDonePage(seq, generation, queueGeneration)))
            return
          if (!isCurrent()) return
        }
        console.error('Failed to load done emails:', error)
        this.notify('Failed to load done emails.', 'error')
      } finally {
        if (isCurrent()) this.isDoneRefreshing = false
      }
    },

    // Done's cached first page in place of one the Worker could not serve;
    // one page is all there is offline, so there is no next page.
    async applyCachedDonePage(
      seq = doneLoadSeq,
      generation = this.composeGeneration,
      queueGeneration = this.senderQueueGeneration,
    ) {
      const isCurrent = () =>
        seq === doneLoadSeq &&
        generation === this.composeGeneration &&
        queueGeneration === this.senderQueueGeneration
      const cached = await readOfflineCache(folderCacheKey('done'))
      if (!isCurrent()) return true
      if (!cached) return false
      const queued = await pendingOutboxEntries(MESSAGE_PATCH)
      if (!isCurrent()) return true
      this.doneEmails = applyQueuedMessageChanges(cached.value.emails, queued, {
        folder: 'done',
      }).map(mapEmailRow)
      this.donePageIndex = 0
      this.isDoneLoaded = true
      this.doneHasNext = false
      this.donePageCursors = [null]
      return true
    },

    nextDonePage() {
      if (!this.doneHasNext || this.isDoneRefreshing) return
      return this.loadDonePage(this.donePageIndex + 1)
    },

    prevDonePage() {
      if (this.donePageIndex === 0 || this.isDoneRefreshing) return
      return this.loadDonePage(this.donePageIndex - 1)
    },

    // Both palettes load at app boot; Settings and the pickers call these
    // again on open and get the loaded copy unless they ask for a refetch.
    // Concurrent callers share one request; a forced reload made while one is
    // in flight runs after it, so it never settles for an older answer.
    async loadLabels({ force = false } = {}) {
      if (this.isLabelsLoaded && !force) return
      return sharedLabelsLoad(this, () => this.loadLabelsUncached(), { force })
    },

    async loadLabelsUncached() {
      const generation = this.composeGeneration
      const owner = offlineOwner()
      try {
        const headers = await this.authHeaders()
        if (generation !== this.composeGeneration) return
        const response = await fetch(`${LABELS_API_URL}/labels?include_counts=false`, { headers })
        if (!response.ok) {
          throw new Error(`GET /api/labels responded ${response.status}`)
        }
        const { labels } = await response.json()
        if (generation !== this.composeGeneration) return
        noteNetworkSuccess()
        this.labels = labels
        this.isLabelsLoaded = true
        writeOfflineCache('labels', labels, owner)
      } catch (error) {
        if (generation !== this.composeGeneration) return
        if (isNetworkError(error)) {
          noteNetworkFailure()
          const cached = await readOfflineCache('labels', owner)
          if (generation !== this.composeGeneration) return
          if (cached) {
            this.labels = cached.value
            this.isLabelsLoaded = true
            return
          }
        }
        console.error('Failed to load labels:', error)
        this.notify('Failed to load labels.', 'error')
      }
    },

    // Shared and forced the same way as loadLabels.
    async loadCategories({ force = false } = {}) {
      if (this.isCategoriesLoaded && !force) return
      return sharedCategoriesLoad(this, () => this.loadCategoriesUncached(), { force })
    },

    async loadCategoriesUncached() {
      const generation = this.composeGeneration
      const owner = offlineOwner()
      try {
        const headers = await this.authHeaders()
        if (generation !== this.composeGeneration) return
        const response = await fetch(`${LABELS_API_URL}/categories?include_counts=false`, {
          headers,
        })
        if (!response.ok) {
          throw new Error(`GET /categories responded ${response.status}`)
        }
        const { categories } = await response.json()
        if (generation !== this.composeGeneration) return
        noteNetworkSuccess()
        this.categories = categories
        this.isCategoriesLoaded = true
        writeOfflineCache('categories', categories, owner)
      } catch (error) {
        if (generation !== this.composeGeneration) return
        if (isNetworkError(error)) {
          noteNetworkFailure()
          const cached = await readOfflineCache('categories', owner)
          if (generation !== this.composeGeneration) return
          if (cached) {
            this.categories = cached.value
            this.isCategoriesLoaded = true
            return
          }
        }
        console.error('Failed to load categories:', error)
        this.notify('Failed to load categories.', 'error')
      }
    },

    loadNtfySubscription(...args) {
      return invokeMailSettings(this, 'loadNtfySubscription', args)
    },

    saveNtfySubscription(...args) {
      return invokeMailSettings(this, 'saveNtfySubscription', args)
    },

    disableNtfySubscription(...args) {
      return invokeMailSettings(this, 'disableNtfySubscription', args)
    },

    sendNtfyTest(...args) {
      return invokeMailSettings(this, 'sendNtfyTest', args)
    },

    // "Not important" from the reader's More menu. The Worker remembers the
    // sender, so ingest classification never rates their mail high priority
    // or files it under a category named Important, and takes this email
    // out of Important now. Applied optimistically; the toast offers Undo.
    async markNotImportant(email) {
      if (!email) return false
      const generation = this.composeGeneration
      const before = { isPriority: email.isPriority, category: email.category ?? null }
      setImportanceFields(
        this,
        email,
        false,
        isImportantCategory(before.category) ? null : before.category,
      )
      try {
        const result = await this.postImportance(email, { action: 'mark_not_important' })
        if (generation !== this.composeGeneration) return false
        const sender = result.sender || 'this sender'
        this.notify(`Mail from ${sender} won't be marked important.`, 'info', {
          label: 'Undo',
          run: () => this.undoNotImportant(email, before, result.previous),
        })
        return true
      } catch (error) {
        if (generation !== this.composeGeneration) return false
        console.error('Failed to mark email not important:', error)
        setImportanceFields(this, email, before.isPriority, before.category)
        this.notify('Failed to mark the email not important.', 'error')
        return false
      }
    },

    async undoNotImportant(email, before, previous) {
      const generation = this.composeGeneration
      const after = { isPriority: email.isPriority, category: email.category ?? null }
      setImportanceFields(this, email, before.isPriority, before.category)
      try {
        await this.postImportance(email, { action: 'undo_not_important', previous })
        return true
      } catch (error) {
        if (generation !== this.composeGeneration) return false
        console.error('Failed to undo not important:', error)
        setImportanceFields(this, email, after.isPriority, after.category)
        this.notify('Failed to undo. The sender is still marked not important.', 'error')
        return false
      }
    },

    postImportance(...args) {
      return invokeMailSettings(this, 'postImportance', args)
    },

    setMessageCategory(...args) {
      return invokeMailSettings(this, 'setMessageCategory', args)
    },

    createCategory(...args) {
      return invokeMailSettings(this, 'createCategory', args)
    },

    deleteCategory(...args) {
      return invokeMailSettings(this, 'deleteCategory', args)
    },

    updateCategory(...args) {
      return invokeMailSettings(this, 'updateCategory', args)
    },

    setCategoryNotifications(...args) {
      return invokeMailSettings(this, 'setCategoryNotifications', args)
    },

    // Apply or remove a palette label on a message from the reader's tag menu.
    // The applied state is derived from the message's own labels (which carry
    // name/color/kind, not id), so the toggle direction is decided by name. The
    // server returns the message's full label set; we write it back onto the
    // email object so the reader pills and any label-filtered view stay in sync.
    async toggleMessageLabel(email, label) {
      if (!email || !label) return
      const generation = this.composeGeneration
      return serializePerMessage(pendingLabelUpdates, email.id, async () => {
        if (generation !== this.composeGeneration) return
        const applied = (email.labels || []).some((l) => l.name === label.name)
        const action = applied ? 'remove_label' : 'add_label'
        try {
          const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
          if (generation !== this.composeGeneration) return
          const response = await fetch(`${MESSAGES_API_URL}/messages`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ id: email.id, action, label_id: label.id }),
          })
          if (!response.ok) throw new Error(`POST /api/messages responded ${response.status}`)
          const { labels } = await response.json()
          if (generation !== this.composeGeneration) return
          for (const copy of matchingEmailCopies(this, email)) {
            copy.labels = labels
          }
          if (!isWithheld(email) && this.isLabelLoaded && this.labelFolderName === label.name) {
            syncFolderMembership(
              this.labelEmails,
              email,
              (labels || []).some((item) => item.name === label.name),
            )
          }
        } catch (error) {
          if (generation !== this.composeGeneration) return
          console.error('Failed to update message labels:', error)
          this.notify('Failed to update tags.', 'error')
        }
      })
    },

    // Returns true on success so the settings form knows to reset.
    createLabel(...args) {
      return invokeMailSettings(this, 'createLabel', args)
    },

    deleteLabel(...args) {
      return invokeMailSettings(this, 'deleteLabel', args)
    },

    renameLabel(...args) {
      return invokeMailSettings(this, 'renameLabel', args)
    },

    setLabelAutoApply(...args) {
      return invokeMailSettings(this, 'setLabelAutoApply', args)
    },

    loadRules(...args) {
      return invokeMailSettings(this, 'loadRules', args)
    },

    // Returns the created rule on success (so the settings form knows to reset), or null.
    // `newRule` uses API shape directly: { name, action, label_id, match_type, conditions }.
    createRule(...args) {
      return invokeMailSettings(this, 'createRule', args)
    },

    // `changes` uses API shape directly, e.g. { enabled: false } or { conditions: [...] }.
    updateRule(...args) {
      return invokeMailSettings(this, 'updateRule', args)
    },

    deleteRule(...args) {
      return invokeMailSettings(this, 'deleteRule', args)
    },

    // Search results replace the inbox list until clearSearch() restores it.
    // Abort superseded requests to stop their database/embedding work where
    // the runtime supports request cancellation; listSeq remains the response
    // ordering backstop.
    async searchEmails(query, { semantic = true } = {}) {
      const q = query.trim()
      if (!q) return
      searchAbortController?.abort()
      const controller = new AbortController()
      searchAbortController = controller
      const seq = ++this.listSeq
      this.isRefreshing = true
      try {
        const headers = await this.authHeaders()
        if (seq !== this.listSeq) return
        const mode = semantic ? '' : '&mode=keyword'
        const response = await fetch(`${SEARCH_API_URL}/search?q=${encodeURIComponent(q)}${mode}`, {
          headers,
          signal: controller.signal,
        })
        if (!response.ok) {
          throw new Error(`GET /search responded ${response.status}`)
        }
        const { emails } = await response.json()
        if (seq !== this.listSeq) return
        this.activeSearchQuery = q
        this.traditionalEmails = emails.map(mapEmailRow)
      } catch (error) {
        if (seq !== this.listSeq) return
        if (error?.name === 'AbortError') return
        console.error('Search failed:', error)
        this.notify('Search failed. Please try again.', 'error')
      } finally {
        if (searchAbortController === controller) searchAbortController = null
        if (seq === this.listSeq) {
          this.isRefreshing = false
        }
      }
    },

    // Leaves search mode and reloads the full inbox. Bumping listSeq also
    // invalidates any search or load still in flight.
    clearSearch() {
      const hadActiveSearch = Boolean(this.activeSearchQuery)
      const hadPendingSearch = Boolean(searchAbortController)
      searchAbortController?.abort()
      searchAbortController = null
      this.activeSearchQuery = ''
      if (hadActiveSearch || hadPendingSearch) {
        this.listSeq++
        this.isRefreshing = false
      }
      if (hadActiveSearch) return this.loadEmails()
    },

    // Persists a flag change. When the messages Worker cannot be reached the
    // change is queued in the outbox instead and resolves { queued: true }:
    // the optimistic state stays on screen and the PATCH goes out on
    // reconnect (replayMessagePatch). HTTP failures still reject, so the
    // callers' rollbacks run for a change the server actually refused.
    async updateMessage(id, changes) {
      const owner = offlineOwner()
      try {
        return await this.sendMessagePatch(id, changes)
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

    async sendMessagePatch(id, changes, owner = offlineOwner()) {
      const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
      if (owner !== offlineOwner()) throw new Error('The signed-in account changed')
      const response = await fetch(`${MESSAGES_API_URL}/messages`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ id, ...changes }),
      })
      noteNetworkSuccess()
      if (!response.ok) {
        const error = new Error(`PATCH /api/messages responded ${response.status}`)
        error.status = response.status
        throw error
      }
      return response.json()
    },

    async sendMessagesPatch(ids, changes, owner = offlineOwner()) {
      try {
        const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
        if (owner !== offlineOwner()) throw new Error('The signed-in account changed')
        const response = await fetch(`${MESSAGES_API_URL}/messages`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ ids, ...changes }),
        })
        noteNetworkSuccess()
        if (!response.ok) throw new Error(`PATCH /api/messages responded ${response.status}`)
        return response.json()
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
      try {
        await allReady
        return await this.sendMessagesPatch(uniqueIds, changes, owner)
      } finally {
        release()
        await Promise.all(reservations)
      }
    },

    async sendMessagesPost(ids, action, extra = {}) {
      const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
      const response = await fetch(`${MESSAGES_API_URL}/messages`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ids, action, ...extra }),
      })
      noteNetworkSuccess()
      if (!response.ok) throw new Error(`POST /api/messages responded ${response.status}`)
      return response.json()
    },

    replayMessagePatch({ id, ...changes }, owner = offlineOwner()) {
      return this.sendMessagePatch(id, changes, owner)
    },

    async setThreadMuted(id, muted) {
      const body = this.messageBodies.get(id)
      if (!body?.threadId || this.mutingThreadIds.has(body.threadId)) return
      const generation = this.composeGeneration
      const threadId = body.threadId
      this.mutingThreadIds.add(threadId)
      try {
        const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
        if (generation !== this.composeGeneration) return
        const response = await fetch(`${MESSAGES_API_URL}/messages`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ id, action: muted ? 'mute_thread' : 'unmute_thread' }),
        })
        if (generation !== this.composeGeneration) return
        if (!response.ok) throw new Error(`Thread mute responded ${response.status}`)
        const { thread } = await response.json()
        if (generation !== this.composeGeneration) return
        if (thread?.id !== threadId || ![true, false].includes(thread.is_muted)) {
          throw new Error('Invalid thread mute response')
        }
        for (const [cachedId, cached] of this.messageBodies.entries()) {
          if (cached.threadId === threadId)
            this.replaceMessageBody(cachedId, { threadMuted: thread.is_muted })
        }
        this.notify(thread.is_muted ? 'Thread muted. Replies will be silent.' : 'Thread unmuted.')
      } catch (error) {
        if (generation !== this.composeGeneration) return
        console.error('Failed to update thread mute:', error)
        this.notify('Could not change thread notifications. Please try again.', 'error')
      } finally {
        if (generation === this.composeGeneration) this.mutingThreadIds.delete(threadId)
      }
    },

    openReader(email) {
      this.setUnread(email, false)
      this.openEmailId = email.id
      this.fetchMessageBody(email.id).then(() => this.ensureThreadSummary(email))
    },

    // Opens an email row surfaced by the combined /search results page (see
    // views/SearchResultsView.vue). There is no per-email route — the reader
    // is keyed off traditionalEmails + openEmailId — so this mirrors clicking
    // a row in the loaded inbox: splice the row into traditionalEmails if it
    // isn't already there (TraditionalInboxView's filteredEmails-presence
    // watch would otherwise close the reader the moment the list next
    // recomputes), then open it exactly like any other row. A search result
    // that is starred, sent, or otherwise excluded from the default inbox
    // view will still open once but can be closed by an unrelated list
    // refresh — a known gap in the absence of a real per-email route.
    openEmailFromSearch(row) {
      const existing = this.traditionalEmails.find((e) => e.id === row.id)
      if (existing) {
        this.openReader(existing)
        return
      }
      const email = mapEmailRow(row)
      this.traditionalEmails.unshift(email)
      this.openReader(email)
    },

    // Fetches a message's full body on demand and caches it by id. Returns the
    // cached { html, text } (html is the raw, still-untrusted body_html — the
    // reader sanitizes it before rendering). Successful fetches are cached so
    // reopening doesn't refetch; failures are not cached so a later open can
    // retry. Never throws — the reader falls back to the list's body_text.
    // Swaps a cached body for a copy with `patch` applied. Cached bodies are
    // raw (see fetchMessageBodyUncached), so mutating one in place would not
    // notify the getters; replacing the Map entry does.
    replaceMessageBody(id, patch) {
      const cached = this.messageBodies.get(id)
      if (!cached) return null
      const next = markRaw({ ...cached, ...patch })
      this.messageBodies.set(id, next)
      return next
    },

    async fetchMessageBody(id) {
      if (!id) return null
      if (this.messageBodies.has(id)) {
        const cached = this.messageBodies.get(id)
        // An invitation can be revised, cancelled or answered elsewhere
        // between reads, so its state is asked for again on each open.
        if (cached.calendarInvitePending || cached.calendarInvitation) {
          void this.fetchCalendarInvite(id)
        }
        return cached
      }
      return this.refetchMessageBody(id)
    },

    // Fetches a message body over whatever is cached for it. The cached entry
    // stays in place until the new body replaces it, so a background refresh
    // (a realtime ping, a stale thread summary) never drops the reader back
    // to its spinner and repaints the same body. Both openReader and the
    // view's openEmailId watcher request the body in the same tick, and the
    // cache only fills on resolve — share the in-flight request instead of
    // fetching the heaviest payload twice.
    async refetchMessageBody(id) {
      if (!id) return null
      const pending = pendingBodyFetches.get(id)
      if (pending) return pending
      const request = this.fetchMessageBodyUncached(id).finally(() => {
        if (pendingBodyFetches.get(id) === request) pendingBodyFetches.delete(id)
      })
      pendingBodyFetches.set(id, request)
      return request
    },

    async fetchMessageBodyUncached(id) {
      const generation = this.composeGeneration
      const queueGeneration = this.senderQueueGeneration
      // Only flag loading when there is nothing to show yet — cache hits
      // return early in fetchMessageBody so reopening a message never spins,
      // and a refetch over a cached body keeps painting that body meanwhile.
      if (!this.messageBodies.has(id)) this.bodyLoadingId = id
      const completeTiming = startTiming('message-body')
      try {
        const headers = await this.authHeaders()
        if (generation !== this.composeGeneration || queueGeneration !== this.senderQueueGeneration)
          return null
        const response = await fetch(
          `${MESSAGES_API_URL}/messages?id=${encodeURIComponent(id)}&calendar=deferred`,
          {
            headers,
          },
        )
        if (!response.ok) {
          throw new Error(`GET /api/messages responded ${response.status}`)
        }
        const payload = await response.json()
        if (generation !== this.composeGeneration || queueGeneration !== this.senderQueueGeneration)
          return null
        const email = this.emailById(id)
        if (email && payload.screening_status) email.screeningStatus = payload.screening_status
        const {
          body_html,
          body_text,
          unsubscribe,
          thread_summary,
          thread_latest_message_id,
          thread,
          attachments,
          calendar_invite,
        } = payload
        const body = {
          html: body_html ?? null,
          text: body_text ?? null,
          unsubscribe: unsubscribe ?? null,
          thread: Array.isArray(thread) ? thread : [],
          attachments: Array.isArray(attachments) ? attachments : [],
        }
        if (payload.thread_id) {
          body.threadId = payload.thread_id
          body.threadLatestMessageId = thread_latest_message_id ?? null
          if ([true, false].includes(payload.thread_muted)) {
            body.threadMuted = payload.thread_muted
          }
        }
        // Keep backwards compatibility with older API responses that omit the
        // field while preserving an explicit null from the new API.
        if (Object.prototype.hasOwnProperty.call(payload, 'calendar_invite')) {
          body.calendarInvite = calendar_invite ?? null
        }
        if (payload.calendar_invite_pending === true) body.calendarInvitePending = true
        // Bodies carry full HTML, whole threads and attachment lists; they only
        // ever need reference-level reactivity (getters read the entry, never
        // a field on it), so keep them raw instead of deep-proxying every
        // message of a long thread right as the reader paints. Later updates
        // replace the entry (replaceMessageBody) rather than mutate it.
        cacheSet(this.messageBodies, id, markRaw(body), MAX_CACHED_MESSAGE_BODIES)
        if (body.calendarInvitePending) void this.fetchCalendarInvite(id)
        const summaryText = String(thread_summary ?? '')
          .replace(/\s+/g, ' ')
          .trim()
        if (body.threadId) {
          if (summaryText) {
            cacheSet(this.threadSummaries, body.threadId, summaryText, MAX_CACHED_SUMMARIES)
          } else {
            this.threadSummaries.delete(body.threadId)
          }
        }
        return body
      } catch (error) {
        if (generation !== this.composeGeneration || queueGeneration !== this.senderQueueGeneration)
          return null
        console.error('Failed to load message body:', error)
        return null
      } finally {
        completeTiming()
        // Always clear, whether the fetch succeeded or failed, but only if this
        // call is still the one in flight (a newer open may have superseded it).
        if (
          generation === this.composeGeneration &&
          queueGeneration === this.senderQueueGeneration &&
          this.bodyLoadingId === id
        )
          this.bodyLoadingId = null
      }
    },

    async fetchCalendarInvite(id) {
      if (pendingInviteFetches.has(id)) return pendingInviteFetches.get(id)
      const generation = this.composeGeneration
      const request = (async () => {
        try {
          const headers = await this.authHeaders()
          if (generation !== this.composeGeneration) return
          const response = await fetch(
            `${MESSAGES_API_URL}/messages/calendar-invite?id=${encodeURIComponent(id)}`,
            { headers },
          )
          if (!response.ok) return
          const { calendar_invite, calendar_invitation } = await response.json()
          if (generation !== this.composeGeneration) return
          // Bodies are replaced, not mutated, so identity with `cached` can
          // change underneath a slow invite fetch (a thread mute, say). The
          // invite still belongs to this entry as long as it is still waiting
          // for one, or is having its invitation refreshed.
          const entry = this.messageBodies.get(id)
          if (!entry?.calendarInvitePending && !entry?.calendarInvitation) return
          this.replaceMessageBody(id, {
            calendarInvite: calendar_invite ?? null,
            calendarInvitation: calendar_invitation ?? null,
            calendarInvitePending: false,
          })
        } catch {
          // Keep the body readable and retry enrichment on the next open.
        } finally {
          if (pendingInviteFetches.get(id) === request) pendingInviteFetches.delete(id)
        }
      })()
      pendingInviteFetches.set(id, request)
      return request
    },

    downloadAttachment(...args) {
      return invokeMailSettings(this, 'downloadAttachment', args)
    },

    respondToInvitation(...args) {
      return invokeMailSettings(this, 'respondToInvitation', args)
    },

    async ensureThreadSummary(email) {
      if (!email?.id || isWithheld(email)) return null
      const body = this.messageBodies.get(email.id)
      if (!body?.threadId || !body.threadLatestMessageId) return null
      if (!Array.isArray(body.thread) || body.thread.length < 2) return null
      if (this.threadSummaries.has(body.threadId)) return this.threadSummaries.get(body.threadId)
      return this.summarizeEmail(email)
    },

    async summarizeEmail(email) {
      if (!email || this.summaryLoadingIds.has(email.id) || isWithheld(email)) return null
      const generation = this.composeGeneration
      const queueGeneration = this.senderQueueGeneration
      const id = email.id
      const body = this.messageBodies.get(id)
      if (!body?.threadId || !body.threadLatestMessageId) return null
      if (this.summaryRejectedVersions.get(body.threadId) === body.threadLatestMessageId)
        return null
      this.summaryLoadingIds.add(id)
      try {
        const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
        for (let attempt = 0; attempt < 2; attempt += 1) {
          if (
            generation !== this.composeGeneration ||
            queueGeneration !== this.senderQueueGeneration
          )
            return null
          const requestedBody = this.messageBodies.get(id)
          const response = await fetch(`${AI_API_URL}/summarize`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ id }),
          })
          if (
            generation !== this.composeGeneration ||
            queueGeneration !== this.senderQueueGeneration
          )
            return null
          if (response.status === 413) {
            const currentBody = this.messageBodies.get(id)
            if (
              requestedBody?.threadId &&
              requestedBody.threadLatestMessageId &&
              currentBody?.threadId === requestedBody.threadId &&
              currentBody.threadLatestMessageId === requestedBody.threadLatestMessageId
            ) {
              cacheSet(
                this.summaryRejectedVersions,
                requestedBody.threadId,
                requestedBody.threadLatestMessageId,
                MAX_CACHED_SUMMARIES,
              )
              this.notify('This email thread is too large to summarize.', 'error')
            }
            return null
          }
          if (response.status === 409 && attempt === 0) {
            await this.refetchMessageBody(id)
            if (this.openEmailId !== id) return null
            continue
          }
          if (!response.ok) {
            throw new Error(`POST /summarize responded ${response.status}`)
          }
          const { summary, threadId, latestMessageId } = await response.json()
          if (
            generation !== this.composeGeneration ||
            queueGeneration !== this.senderQueueGeneration
          )
            return null
          const normalized = String(summary ?? '')
            .replace(/\s+/g, ' ')
            .trim()
          if (!normalized) {
            throw new Error('POST /summarize returned an invalid summary')
          }
          const currentBody = this.messageBodies.get(id)
          if (
            currentBody?.threadId !== threadId ||
            currentBody.threadLatestMessageId !== latestMessageId
          ) {
            if (attempt === 0) {
              await this.refetchMessageBody(id)
              if (this.openEmailId !== id) return null
              continue
            }
            return null
          }
          cacheSet(this.threadSummaries, threadId, normalized, MAX_CACHED_SUMMARIES)
          email.hasAiSummary = true
          return normalized
        }
        return null
      } catch (error) {
        if (generation !== this.composeGeneration || queueGeneration !== this.senderQueueGeneration)
          return null
        console.error('AI summarization failed:', error)
        this.notify('AI summarization failed. Please try again.', 'error')
        return null
      } finally {
        if (
          generation === this.composeGeneration &&
          queueGeneration === this.senderQueueGeneration
        ) {
          this.summaryLoadingIds.delete(id)
        }
      }
    },

    async refreshOpenThread() {
      const id = this.openEmailId
      if (!id) return null
      await this.refetchMessageBody(id)
      if (this.openEmailId !== id) return null
      return this.ensureThreadSummary(this.openEmail)
    },

    closeReader() {
      this.openEmailId = null
    },

    // Automated unsubscribe for newsletters (List-Unsubscribe header). The
    // server performs a one-click POST when the sender supports RFC 8058,
    // sends a mailto unsubscribe via Resend, or — for link-only senders —
    // drives the sender's unsubscribe page with AI (allow_ai). That last
    // tier can take up to three minutes, so the reader shows a spinner off
    // unsubscribingId for the duration. A confirmed unsubscribe marks the
    // email done; a failed AI attempt flags the cached body so the reader
    // shows a disabled "AI Unsubscribe Failed" state instead.
    async unsubscribeEmail(email) {
      if (!email || this.unsubscribingId) return
      const generation = this.composeGeneration
      this.unsubscribingId = email.id
      try {
        const [{ isSafeUnsubscribeUrl }, { parseMailto }] = await Promise.all([
          import('../lib/isSafeUnsubscribeUrl'),
          import('../lib/unsubscribeContent'),
        ])
        const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
        if (generation !== this.composeGeneration) return
        const response = await fetch(`${MESSAGES_API_URL}/messages`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ id: email.id, action: 'unsubscribe', allow_ai: true }),
          // Slightly longer than the server's own three-minute AI budget so
          // the server verdict, not this abort, decides the outcome.
          signal: AbortSignal.timeout(190_000),
        })
        if (!response.ok) {
          throw new Error(`POST /api/messages responded ${response.status}`)
        }
        const result = await response.json()
        if (generation !== this.composeGeneration) return
        if (result.status === 'unsubscribed') {
          const cached = this.messageBodies.get(email.id)
          if (cached) {
            cacheSet(
              this.messageBodies,
              email.id,
              markRaw({ ...cached, unsubscribed: true }),
              MAX_CACHED_MESSAGE_BODIES,
            )
          }
          this.notify(`Unsubscribed from ${email.sender}.`)
          this.archiveEmail(email)
        } else if (result.status === 'ai_failed') {
          const cached = this.messageBodies.get(email.id)
          if (cached) {
            cacheSet(
              this.messageBodies,
              email.id,
              markRaw({ ...cached, unsubscribeFailed: true }),
              MAX_CACHED_MESSAGE_BODIES,
            )
          }
          this.notify(`AI could not unsubscribe from ${email.sender}.`, 'error')
        } else if (result.status === 'manual' && isSafeUnsubscribeUrl(result.url)) {
          window.open(result.url, '_blank', 'noopener')
          this.notify('Finish unsubscribing on the page that just opened.')
        } else {
          // Same strict mailto policy as the reader bridge: single address,
          // subject-only param, no control characters — the value comes from
          // sender-controlled List-Unsubscribe headers.
          const mailto = result.status === 'manual' ? parseMailto(result.mailto) : null
          if (mailto) {
            window.location.href = mailto.href
          } else {
            this.notify('This sender offers no automated unsubscribe.', 'error')
          }
        }
      } catch (error) {
        if (generation !== this.composeGeneration) return
        console.error('Unsubscribe failed:', error)
        this.notify('Failed to unsubscribe. Please try again.', 'error')
      } finally {
        if (this.unsubscribingId === email.id) this.unsubscribingId = null
      }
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
      serializePerMessage(pendingStarUpdates, email.id, () =>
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
    ) {
      if (!email) return false
      const inboxIndex = this.traditionalEmails.findIndex((item) => item.id === email.id)
      const inboxItem = inboxIndex > -1 ? this.traditionalEmails[inboxIndex] : null
      const snoozedIndex = this.snoozedEmails.findIndex((item) => item.id === email.id)
      const previousScheduledFor = email.scheduledFor
      const wasUnreadInbox = inboxIndex > -1 && email.unread && isInboxRow(this, email)
      const willBeSnoozed =
        !email.isSpam && !email.isArchived && !isWithheld(email) && isSnoozedAt(scheduledFor)
      // Spam never shows in Snoozed, so only non-spam moves the count.
      const snoozedDelta =
        email.isSpam || email.isArchived || isWithheld(email)
          ? 0
          : Number(isSnoozedAt(scheduledFor)) - Number(isSnoozedAt(previousScheduledFor))
      let applied = false

      const apply = () => {
        if (applied) return
        applied = true
        for (const copy of matchingEmailCopies(this, email)) {
          copy.scheduledFor = scheduledFor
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

      const { persistence, undo } = reversibleMessageUpdate(this, {
        email,
        apply,
        restore,
        changes: { scheduled_for: scheduledFor },
        undoChanges: { scheduled_for: previousScheduledFor },
        message: `Scheduled for ${label}.`,
        errorMessage: 'Failed to schedule email.',
        shouldNotify,
        persist: persist ? (next) => persist(email, next) : undefined,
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
          serializePerMessage(pendingSpamUpdates, email.id, () =>
            this.updateMessage(email.id, next),
          ),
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
    // PATCH has settled (never rejects), for callers that reload afterwards;
    // a no-op still waits for a write in flight, so a reload can't outrun it.
    setUnread(email, unread) {
      const generation = this.composeGeneration
      if (email.unread === unread) return pendingUnreadUpdates.get(email.id) ?? Promise.resolve()
      const seq = ++unreadActionSeq
      latestUnreadAction.set(email.id, seq)
      const countsTowardInbox =
        this.traditionalEmails.some((item) => item.id === email.id) && isInboxRow(this, email)
      for (const copy of matchingEmailCopies(this, email)) {
        copy.unread = unread
      }
      if (countsTowardInbox) {
        this.unreadInboxCount = Math.max(0, this.unreadInboxCount + (unread ? 1 : -1))
      }
      return serializePerMessage(pendingUnreadUpdates, email.id, () =>
        this.updateMessage(email.id, { is_unread: unread }).catch((error) => {
          if (generation !== this.composeGeneration) return
          console.error('Failed to update read state:', error)
          // Only revert if a later toggle hasn't already moved past this one.
          if (latestUnreadAction.get(email.id) === seq) {
            for (const copy of matchingEmailCopies(this, email)) {
              copy.unread = !unread
            }
            if (countsTowardInbox) {
              this.unreadInboxCount = Math.max(0, this.unreadInboxCount + (unread ? -1 : 1))
            }
          }
          this.notify('Failed to update read state.', 'error')
        }),
      )
    },

    notify(message, kind = 'info', action = null) {
      const id = this.nextToastId++
      const toast = { id, message, kind }
      if (action) toast.action = action
      this.toasts.push(toast)
      setTimeout(() => this.dismissToast(id), 4000)
      return id
    },

    dismissToast(id) {
      const index = this.toasts.findIndex((t) => t.id === id)
      if (index > -1) {
        this.toasts.splice(index, 1)
      }
    },

    async runToastAction(id) {
      const toast = this.toasts.find((item) => item.id === id)
      if (!toast?.action) return
      this.dismissToast(id)
      await toast.action.run()
    },

    async undoLatestAction() {
      if (this.pendingSend) {
        this.undoPendingSend()
        return true
      }
      for (let index = this.toasts.length - 1; index >= 0; index--) {
        const toast = this.toasts[index]
        if (!toast.action) continue
        await this.runToastAction(toast.id)
        return true
      }
      return false
    },

    // replyToMessageId (optional) threads the stored sent copy with the
    // message being replied to.
    async sendMail(message) {
      const { sendMail } = await import('../lib/mailSending')
      return sendMail.call(this, message)
    },

    async setMessageFollowUp(email, followUpAt) {
      const generation = this.composeGeneration
      const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
      if (generation !== this.composeGeneration) return null
      const response = await fetch(`${SEND_API_URL}/send/follow-up`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ messageId: email.id, followUpAt }),
      })
      if (generation !== this.composeGeneration) return null
      if (!response.ok) {
        throw new Error(`PATCH follow-up responded ${response.status}`)
      }
      const { message } = await response.json()
      if (generation !== this.composeGeneration) return null
      for (const item of matchingEmailCopies(this, email)) {
        item.followUpAt = message.followUpAt
      }
      if (message.followUpAt === null && email.isSent) {
        const inboxIndex = this.traditionalEmails.findIndex((item) => item.id === email.id)
        if (inboxIndex > -1) this.traditionalEmails.splice(inboxIndex, 1)
      }
      return message
    },

    openComposer() {
      if (!this.isComposerActive) this.composerSessionId += 1
      this.isComposerActive = true
      this.claimComposerTab()
      if (!this.composePreferencesLoaded) this.loadComposePreferences()
      // Populate the "to" auto-suggest; cached after the first load.
      this.loadContacts()
      // Pre-fill a fresh compose with the saved signature (blank lines above so
      // the message goes on top). Never clobbers an in-progress draft.
      if (!this.composerHtml && this.signatureHtml) {
        this.composerHtml = `<p><br></p><p><br></p>${this.signatureHtml}`
        this.composerTextArea = htmlToText(this.composerHtml)
      }
    },

    setComposeOwner(sub) {
      const owner = sub || null
      if (this.composeOwnerSub === owner) return
      this.composeGeneration += 1
      this.composeOwnerSub = owner
      this.senderQueueGeneration++
      // Invalidate requests before dropping their views. Reusing this store
      // during silent authentication must be as private as a fresh page.
      this.listSeq++
      for (const [folder, keys] of Object.entries(FOLDER_STATE)) {
        folderLoadSeq[folder] = (folderLoadSeq[folder] ?? 0) + 1
        this[keys.list] = []
        this[keys.cursor] = null
        this[keys.hasMore] = this[keys.loaded] = this[keys.refreshing] = false
      }
      for (const key of [
        'traditionalEmails',
        'doneEmails',
        'labels',
        'categories',
        'rules',
        'scheduledSends',
        'contacts',
        'tasks',
        'interests',
        'chatHistory',
        'chatMessages',
        'toasts',
      ])
        this[key] = []
      for (const key of [
        'isInboxStateLoaded',
        'isInboxLoaded',
        'isRefreshing',
        'hasMoreEmails',
        'isDoneLoaded',
        'isDoneRefreshing',
        'doneHasNext',
        'isLabelsLoaded',
        'isCategoriesLoaded',
        'isScheduledSendsLoaded',
        'isScheduledSendsLoading',
        'contactsLoaded',
        'tasksLoaded',
        'isTasksLoading',
        'interestsLoaded',
        'personaliseGithub',
        'enrichmentSettingsLoaded',
        'spamRetentionLoaded',
        'isChatDrawerActive',
        'isChatLoading',
        'isAiDraftActive',
        'isAiDraftLoading',
        'isSendingEmail',
        'composerSnippetPreviewOpen',
        'composerAvailabilityPreviewOpen',
        'labelFolderKeepsDone',
        'calendarNewEventPending',
      ])
        this[key] = false
      for (const key of [
        'unreadInboxCount',
        'spamCount',
        'snoozedCount',
        'starredCount',
        'screeningCount',
        'blockedCount',
        'scheduledCountHint',
        'donePageIndex',
        'pendingAttachmentUploads',
      ])
        this[key] = 0
      for (const key of [
        'userId',
        'ntfySubscription',
        'emailsCursor',
        'labelFolderName',
        'inboxTab',
        'scheduledSendsError',
        'tasksError',
        'digest',
        'news',
        'readerActionRequest',
        'calendarNewEventDraft',
        'replyDraftConflict',
        'unsubscribingId',
        'followUpDraftTaskId',
      ])
        this[key] = null
      this.donePageCursors = [null]
      this.activeSearchQuery = this.aiDraftPreview = this.composerAiInstruction = ''
      this.chatStatus = ''
      this.categoryNotificationSavingIds.clear()
      this.summaryLoadingIds.clear()
      this.mutingThreadIds.clear()
      this.enrichmentSettings = parseEnrichmentSettings(defaultEnrichmentSettings)
      this.spamRetentionDays = 30
      this.spamRetentionBounds = { defaultDays: 30, minDays: 1, maxDays: 365 }
      searchAbortController?.abort()
      askAbortController?.abort()
      searchAbortController = askAbortController = null
      askSeq++
      aiDraftRequestSeq++
      doneLoadSeq++
      tasksLoadSeq++
      scheduledSendsLoadSeq++
      pendingInviteFetches.clear()
      pendingStarUpdates.clear()
      pendingUnreadUpdates.clear()
      pendingLabelUpdates.clear()
      pendingSpamUpdates.clear()
      latestStarAction.clear()
      latestUnreadAction.clear()
      latestSpamAction.clear()
      inboxRemovals.clear()
      draftEditsDuringLoad = null
      draftSyncs.delete(toRaw(this))
      this.openEmailId = null
      this.bodyLoadingId = null
      this.messageBodies.clear()
      this.threadSummaries.clear()
      this.summaryRejectedVersions.clear()
      pendingBodyFetches.clear()
      this.signatureHtml = ''
      this.snippets = []
      this.composePreferencesRevision = 0
      this.composePreferencesLoaded = false
      this.composePreferencesLoading = false
      this.composePreferencesSaving = false
      this.composePreferencesError = ''
      this.composePreferencesConflict = false
      // An open draft and its signature must never cross an account boundary.
      this.isComposerActive = false
      this.composerSessionId += 1
      this.composerTo = ''
      this.composerCc = ''
      this.composerBcc = ''
      this.composerSubject = ''
      this.composerHtml = ''
      this.composerTextArea = ''
      this.composerRecoveryId = null
      this.composerSendIdentity = null
      this.dockTabs = []
      this.composerTabKey = null
      this.replyRecoveryId = null
      this.replySendIdentity = null
      this.draftRecoveries = []
      this.settledRecoveryRevisions.clear()
      this.composerSaveState = 'saved'
      this.composerDraftId = null
      this.replyDraftId = null
      this.drafts = []
      this.draftsLoadedAt = 0
      this.isDraftsLoading = false
      draftsLoadSeq += 1
      pendingDraftsLoads.delete(this)
      // The next account must not join a palette request sent for this one.
      sharedLabelsLoad.reset(this)
      sharedCategoriesLoad.reset(this)
      this.composerAttachments = []
      this.composerReplyToMessageId = null
      this.composerFollowUpAt = null
      clearTimeout(composerDraftTimer)
      clearTimeout(replyDraftTimer)
      clearInterval(sendCountdownTimer)
      this.pendingSend = null
      this.replySessionId += 1
      if (owner) this.loadDraftRecoveries()
    },

    async loadComposePreferences({ force = false } = {}) {
      if (!this.composeOwnerSub || this.composePreferencesLoading) return
      if (this.composePreferencesLoaded && !force) return
      const owner = this.composeOwnerSub
      const generation = this.composeGeneration
      this.composePreferencesLoading = true
      this.composePreferencesError = ''
      try {
        const headers = await this.authHeaders()
        if (owner !== this.composeOwnerSub || generation !== this.composeGeneration) return
        const response = await fetch(`${EMAILS_API_URL}/emails/compose-preferences`, {
          headers,
          cache: 'no-store',
        })
        if (!response.ok) throw new Error(`GET compose preferences responded ${response.status}`)
        const saved = parseComposePreferences(await response.json())
        if (owner !== this.composeOwnerSub || generation !== this.composeGeneration) return
        // A save that finished during this load is newer than its response.
        if (this.composePreferencesLoaded && !force) return
        if (saved.revision < this.composePreferencesRevision) return
        this.applyComposePreferences(saved)
        if (
          this.isComposerActive &&
          !this.composerHtml &&
          !this.composerTextArea &&
          saved.signatureHtml
        ) {
          this.composerHtml = `<p><br></p><p><br></p>${saved.signatureHtml}`
          this.composerTextArea = htmlToText(this.composerHtml)
        }
      } catch (error) {
        if (owner !== this.composeOwnerSub || generation !== this.composeGeneration) return
        this.composePreferencesError = 'Could not load synced composer preferences. Try again.'
        console.error('Failed to load compose preferences:', error)
      } finally {
        if (owner === this.composeOwnerSub && generation === this.composeGeneration)
          this.composePreferencesLoading = false
      }
    },

    applyComposePreferences(preferences) {
      const saved = parseComposePreferences(preferences)
      this.composePreferencesRevision = saved.revision
      this.signatureHtml = saved.signatureHtml
      this.snippets = saved.snippets
      this.composePreferencesLoaded = true
      this.composePreferencesError = ''
    },

    saveComposePreferences(...args) {
      return invokeMailSettings(this, 'saveComposePreferences', args)
    },

    // Returns an unsaved suggestion. Only createRule/updateRule persist rules.
    requestAiRuleDraft(...args) {
      return invokeMailSettings(this, 'requestAiRuleDraft', args)
    },

    requestAiSnippet(...args) {
      return invokeMailSettings(this, 'requestAiSnippet', args)
    },

    // Loads the contact list (two-way correspondents) for compose auto-suggest.
    // Best-effort and cached: a failure just leaves auto-suggest empty.
    loadContacts(...args) {
      return invokeMailSettings(this, 'loadContacts', args)
    },

    // Loads gathered tasks for the AI dashboard. Best-effort and cached: a
    // failure just leaves the "Needs attention" list empty. AI Today's refresh
    // control passes force to re-read past the cache.
    async loadTasks({ force = false } = {}) {
      if (this.tasksLoaded && !force) return
      const generation = this.composeGeneration
      const seq = ++tasksLoadSeq
      this.isTasksLoading = true
      this.tasksError = null
      try {
        const headers = await this.authHeaders()
        if (generation !== this.composeGeneration || seq !== tasksLoadSeq) return
        const response = await fetch(`${TASKS_API_URL}/tasks?date=${localToday()}`, { headers })
        if (!response.ok) throw new Error(`GET /api/tasks responded ${response.status}`)
        const { tasks, digest, news } = await response.json()
        if (generation !== this.composeGeneration || seq !== tasksLoadSeq) return
        this.tasks = tasks
        this.digest = digest ?? null
        this.news = news ?? null
        this.tasksLoaded = true
      } catch (error) {
        if (generation !== this.composeGeneration || seq !== tasksLoadSeq) return
        console.error('Failed to load tasks:', error)
        this.tasksError = 'Could not load your day.'
      } finally {
        if (generation === this.composeGeneration && seq === tasksLoadSeq)
          this.isTasksLoading = false
      }
    },

    // Loads the personalisation topics. Best-effort and cached, like
    // loadTasks: a failure leaves the settings list empty rather than blocking
    // the modal.
    loadInterests(...args) {
      return invokeMailSettings(this, 'loadInterests', args)
    },

    // Replaces the stored personalisation topics. Throws on failure so the
    // settings pane can report it; the server's normalized list wins, so the
    // in-memory copy matches what the enricher will actually read.
    saveInterests(...args) {
      return invokeMailSettings(this, 'saveInterests', args)
    },

    loadEnrichmentSettings(...args) {
      return invokeMailSettings(this, 'loadEnrichmentSettings', args)
    },

    saveEnrichmentSettings(...args) {
      return invokeMailSettings(this, 'saveEnrichmentSettings', args)
    },

    loadSpamRetention(...args) {
      return invokeMailSettings(this, 'loadSpamRetention', args)
    },

    // Throws on failure so the settings pane can report it; the server's
    // normalized value wins, so the pane shows what the sweep will use.
    saveSpamRetention(...args) {
      return invokeMailSettings(this, 'saveSpamRetention', args)
    },

    applySpamRetention({ spamRetentionDays, defaultDays, minDays, maxDays }) {
      if (Number.isFinite(spamRetentionDays)) this.spamRetentionDays = spamRetentionDays
      if ([defaultDays, minDays, maxDays].every(Number.isFinite)) {
        this.spamRetentionBounds = { defaultDays, minDays, maxDays }
      }
      this.spamRetentionLoaded = true
    },

    // Marks one digest item's message read (no-op if already read), updating
    // both the digest item and the inbox list in place. Goes through
    // updateMessage rather than setUnread because the digest cites messages
    // by id whether or not the inbox list has loaded them. Throws on failure
    // so a caller acting on a single item (e.g. a per-item done checkbox) can
    // roll back its optimistic UI.
    async markTopicItemRead(item) {
      if (!item?.unread) return
      const generation = this.composeGeneration
      await this.updateMessage(item.message_id, { is_unread: false })
      if (generation !== this.composeGeneration) return
      item.unread = false
      const email = this.emailById(item.message_id)
      if (email) {
        for (const copy of matchingEmailCopies(this, email)) copy.unread = false
      }
      // If the triage item is unread, this is one fewer in the inbox badge.
      this.unreadInboxCount = Math.max(0, this.unreadInboxCount - 1)
    },

    // Mark the referenced email Done. Apply local state after persistence so
    // failed updates can restore the view without repairing cached mail.
    async completeTopicItem(item) {
      const generation = this.composeGeneration
      const email = this.emailById(item.message_id)
      const positions = email
        ? captureListPositions(email, [
            this.traditionalEmails,
            this.starredEmails,
            this.labelEmails,
            this.snoozedEmails,
            this.spamEmails,
          ])
        : []
      const wasUnreadInbox = email
        ? positions[0].index > -1 && email.unread && isInboxRow(this, email)
        : Boolean(item?.unread)
      const addToDone =
        email &&
        this.isDoneLoaded &&
        this.donePageIndex === 0 &&
        !this.doneEmails.some((candidate) => candidate.id === email.id)
      const persistence = this.updateMessage(item.message_id, {
        is_archived: true,
        is_unread: false,
      })
      trackInboxRemoval(item.message_id, persistence)
      await persistence
      if (generation !== this.composeGeneration) return
      item.unread = false
      item.done = true
      if (email) {
        removeFromCapturedLists(email, positions)
        for (const copy of matchingEmailCopies(this, email)) {
          copy.unread = false
          copy.isArchived = true
        }
        if (addToDone && !this.doneEmails.some((candidate) => candidate.id === email.id)) {
          this.doneEmails.unshift(email)
        }
      }
      if (wasUnreadInbox) this.unreadInboxCount = Math.max(0, this.unreadInboxCount - 1)
    },

    // Complete read and unread emails independently so failures remain actionable.
    async markTopicDone(topic) {
      const items = (topic?.items || []).filter((item) => !item.done)
      const results = await Promise.allSettled(items.map((item) => this.completeTopicItem(item)))
      return results.filter((result) => result.status === 'fulfilled').length
    },

    // Marks a gathered task done (POST /api/tasks). A built-in task is marked
    // completed in the Tasks app server-side. Throws on a non-2xx so the
    // caller can roll back its optimistic UI; on success the task is dropped
    // from the local list.
    async completeTask(id) {
      const generation = this.composeGeneration
      const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
      if (generation !== this.composeGeneration) return null
      const response = await fetch(`${TASKS_API_URL}/tasks`, {
        method: 'POST',
        headers,
        // The person's own date: completing a recurring task schedules its
        // next occurrence from today, and the Worker's clock is UTC.
        body: JSON.stringify({ id, action: 'complete', today: localToday() }),
      })
      if (generation !== this.composeGeneration) return null
      if (!response.ok) {
        throw new Error(`POST /api/tasks responded ${response.status}`)
      }
      const data = await response.json()
      if (generation !== this.composeGeneration) return null
      this.tasks = this.tasks.filter((t) => t.id !== id)
      return data
    },

    // Reschedules a gathered task to another day (POST /api/tasks). A
    // built-in task has its due date set in the Tasks app server-side first.
    // Throws on a non-2xx so the caller can roll back its optimistic UI; on
    // success the task's due_date is updated in place - whether it should
    // still be visible today is the caller's call, since a reschedule to
    // later today keeps it there.
    async rescheduleTask(id, dueDate) {
      const generation = this.composeGeneration
      const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
      if (generation !== this.composeGeneration) return null
      const response = await fetch(`${TASKS_API_URL}/tasks`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ id, action: 'reschedule', due_date: dueDate }),
      })
      if (generation !== this.composeGeneration) return null
      if (!response.ok) {
        throw new Error(`POST /api/tasks responded ${response.status}`)
      }
      const data = await response.json()
      if (generation !== this.composeGeneration) return null
      const task = this.tasks.find((t) => t.id === id)
      if (task) task.due_date = dueDate
      return data
    },

    // Reschedules a triage item's underlying message so it drops off today's
    // digest and reappears in a later one. Goes through the same lightweight,
    // id-based updateMessage markTopicItemRead uses - digest items carry only
    // a message_id, not a full email object like scheduleEmail expects.
    // Throws on failure so the caller can roll back its optimistic UI.
    async rescheduleDigestItem(item, scheduledFor) {
      await this.updateMessage(item.message_id, { scheduled_for: scheduledFor })
    },

    // save:false is for the send paths, which have already taken the draft id
    // via consumeComposerDraft() — flushing there would write a fresh row for
    // a message that is on its way out. Returns the snapshot it saved.
    closeComposer({ save = true } = {}) {
      clearTimeout(composerDraftTimer)
      this.flushComposerRecovery()
      // The save can queue behind one still in flight, and by then the fields
      // below are cleared: it carries a snapshot of this message.
      const snapshot = save ? this.composerDraftSnapshot() : null
      const draft = snapshot && { ...snapshot, closing: true }
      const session = this.composerSessionId
      // A new session keeps anything still in flight for the closed message
      // (an autosave's row id, an AI draft) off whatever opens next.
      this.composerSessionId += 1
      if (draft) this.saveComposerDraft(session, draft)
      // The closed message's tab goes with it (minimizeComposer keeps its own).
      if (this.composerTabKey) this.closeDockTab(this.composerTabKey)
      this.composerTabKey = null
      this.isComposerActive = false
      this.composerSnippetPreviewOpen = false
      this.composerAvailabilityPreviewOpen = false
      this.composerTo = ''
      this.composerCc = ''
      this.composerBcc = ''
      this.composerSubject = ''
      this.composerTextArea = ''
      this.composerHtml = ''
      this.composerReplyToMessageId = null
      this.composerFollowUpAt = null
      this.composerAttachments = []
      this.composerDraftId = null
      this.composerRecoveryId = null
      this.composerSendIdentity = null
      this.isAiDraftActive = false
      this.isAiDraftLoading = false
      this.aiDraftPreview = ''
      this.composerAiInstruction = ''
      return draft
    },

    // --- Window dock ------------------------------------------------------
    // Gives the open composer its tab: `key` when a minimised message is
    // coming back, a new one otherwise (a session belongs to one message, so
    // it names the tab).
    claimComposerTab(key = null) {
      if (key) this.composerTabKey = key
      if (this.composerTabKey) return
      this.composerTabKey = `compose:${this.composerSessionId}`
      this.dockTabs.push({ key: this.composerTabKey, kind: 'compose', snapshot: null })
    },

    closeDockTab(key) {
      if (this.composerTabKey === key) this.composerTabKey = null
      this.dockTabs = this.dockTabs.filter((tab) => tab.key !== key)
    },

    // The email left the list it was open in, so the reader and a tab kept
    // on it would point at nothing.
    releaseEmail(id) {
      if (this.openEmailId === id) this.openEmailId = null
      this.closeDockTab(`email:${id}`)
    },

    // Puts the open message away as a tab. It is saved exactly as closing it
    // would, so it is in Drafts too if the page goes before it is reopened;
    // tabKey has that save bring the row it writes back to this tab
    // (writeComposerDraft).
    minimizeComposer() {
      if (!this.isComposerActive) return
      this.claimComposerTab()
      const tab = this.dockTabs.find((entry) => entry.key === this.composerTabKey)
      if (!tab) return
      this.composerTabKey = null
      tab.snapshot = this.closeComposer()
      if (tab.snapshot) tab.snapshot.tabKey = tab.key
    },

    // Clears the composer for another message: the open one stays as a tab,
    // unless nothing was written in it.
    setComposerAside() {
      if (this.isComposerActive && !this.isComposerBlank) this.minimizeComposer()
      else this.closeComposer()
    },

    // The Compose button: a new message beside whatever is being written.
    composeNew() {
      if (!this.isComposerBlank) this.setComposerAside()
      this.openComposer()
    },

    openComposerTab(key) {
      const tab = this.dockTabs.find((entry) => entry.key === key)
      const snapshot = tab?.snapshot
      if (!snapshot) return
      // Null when the message is another account's and stays where it is.
      if (this.restoreComposerMessage(snapshot, snapshot.draftId, key) !== null) tab.snapshot = null
    },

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
      const isCurrent = () =>
        owner === this.composeOwnerSub && generation === this.composeGeneration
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
        const response = await fetch(`${DRAFTS_API_URL}/drafts?view=summary`, { headers })
        if (!response.ok) throw new Error(`GET /drafts responded ${response.status}`)
        const { drafts } = await response.json()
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
      const isCurrent = () =>
        owner === this.composeOwnerSub && generation === this.composeGeneration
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
      const response = await fetch(
        draftId
          ? `${DRAFTS_API_URL}/drafts/${encodeURIComponent(draftId)}`
          : `${DRAFTS_API_URL}/drafts`,
        { method: draftId ? 'PATCH' : 'POST', headers, body: JSON.stringify(payload) },
      )
      if (!isCurrent()) throw new Error('The signed-in account changed')
      // Only the explicit empty-draft response acknowledges an untouched
      // composer. Other 400s (invalid attachment, recipient, or payload)
      // must leave the recoverable local copy in place.
      if (response.status === 204) {
        this.forgetDraft(draftId)
        return null
      }
      if (response.status === 400 && !draftId) {
        const body = await response.json().catch(() => ({}))
        if (body.error === 'Draft is empty') return null
        throw new Error('Draft save responded 400')
      }
      // A draft deleted elsewhere (another tab, the Drafts view) should start
      // a fresh row rather than resurrect a dead id.
      if (response.status === 404 && draftId) {
        this.forgetDraft(draftId)
        return this.persistDraft(null, draft)
      }
      // Changed in another tab: nothing was written. The server's version
      // becomes the one this client holds.
      if (response.status === 409 && draftId) {
        const { draft: current } = await response.json().catch(() => ({}))
        if (!isCurrent()) throw new Error('The signed-in account changed')
        if (current?.id) {
          this.noteDraftVersion(current)
          this.rememberDraft(current)
          throw new DraftConflictError(current)
        }
      }
      if (!response.ok) throw new Error(`Draft save responded ${response.status}`)
      const { draft: saved } = await response.json()
      if (!isCurrent()) throw new Error('The signed-in account changed')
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
        if (session !== this.composerSessionId || !this.isComposerActive) return
        this.composerDraftId = draftId
      } catch (error) {
        if (error instanceof DraftConflictError) {
          lastComposerSave = { session, draftId: rowId }
          this.adoptConflictingComposerDraft(session, error.draft, draft.closing)
          return
        }
        console.error('Draft autosave failed:', error)
        if (draft.closing && draft.owner === this.composeOwnerSub) {
          this.notify('Your draft could not sync. A recovery copy is available in Drafts.', 'error')
        }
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
      composerDraftTimer = setTimeout(
        () => this.saveComposerDraft(session),
        DRAFT_AUTOSAVE_DELAY_MS,
      )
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
        if (session !== this.replySessionId) return
        this.replyDraftId = draftId
      } catch (error) {
        if (error instanceof DraftConflictError) {
          lastReplySave = { session, draftId: rowId }
          if (draft.sendIdentity?.requestId) {
            this.notify(
              'This draft changed elsewhere. Confirm its previous delivery before editing.',
            )
            return
          }
          if (session === this.replySessionId && this.replyDraftId === error.draft.id) {
            replyAdoptions += 1
            this.replyRecoveryId = null
            this.replyDraftConflict = { session, draft: error.draft }
            this.notify('This draft was changed in another tab. Showing the latest version.')
          } else {
            this.notify(
              'This draft was changed in another tab, so your latest edits were not saved.',
            )
          }
          return
        }
        console.error('Reply draft autosave failed:', error)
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
      replyDraftTimer = setTimeout(
        () => this.saveReplyDraft(draft, session),
        DRAFT_AUTOSAVE_DELAY_MS,
      )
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
      const isCurrent = () =>
        owner === this.composeOwnerSub && generation === this.composeGeneration
      const index = this.drafts.findIndex((draft) => draft.id === draftId)
      const removed = index === -1 ? null : this.drafts[index]
      this.forgetDraft(draftId)
      try {
        const headers = await this.authHeaders()
        if (!isCurrent()) return
        const response = await fetch(`${DRAFTS_API_URL}/drafts/${encodeURIComponent(draftId)}`, {
          method: 'DELETE',
          headers,
        })
        if (!response.ok && response.status !== 404) {
          throw new Error(`DELETE /drafts responded ${response.status}`)
        }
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
        const response = await fetch(`${DRAFTS_API_URL}/drafts/${encodeURIComponent(draft.id)}`, {
          headers,
        })
        if (generation !== this.composeGeneration) return null
        if (!response.ok) throw new Error(`GET draft responded ${response.status}`)
        const { draft: loaded } = await response.json()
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

    // Puts a message that left the composer back into it (an undone or
    // failed send, a canceled scheduled send, a minimised tab: `tabKey`).
    // Anything opened meanwhile is a different message: it stays as a tab,
    // its last edits saved to its own row, and the new session keeps its
    // in-flight autosave from claiming composerDraftId for the restored
    // message. Returns that session.
    restoreComposerMessage(message, draftId, tabKey = null) {
      if (message.owner !== undefined && message.owner !== this.composeOwnerSub) return null
      this.setComposerAside()
      this.composerTo = message.to
      this.composerCc = message.cc ?? ''
      this.composerBcc = message.bcc ?? ''
      this.composerSubject = message.subject
      this.composerTextArea = message.text
      this.composerHtml = message.html
      this.composerReplyToMessageId = message.replyToMessageId
      this.composerFollowUpAt = message.followUpAt
      this.composerAttachments = message.attachments ?? []
      this.composerDraftId = draftId ?? null
      this.composerRecoveryId = message.recoveryId ?? null
      this.composerSendIdentity = message.sendIdentity ?? null
      this.isComposerActive = true
      this.claimComposerTab(tabKey)
      return this.composerSessionId
    },

    // Uploads picked files and returns the stored attachment rows. Shared by
    // the composer and the inline reply box, which keep their own draft
    // state. Each file is independent: one failure notifies and drops that
    // file alone rather than discarding a batch already waited for.
    async uploadAttachmentFiles(files, existingCount = 0) {
      const picked = Array.from(files ?? [])
      if (!picked.length) return []
      const room = MAX_ATTACHMENTS - existingCount
      if (room <= 0) {
        this.notify(`You can attach up to ${MAX_ATTACHMENTS} files.`, 'error')
        return []
      }
      if (picked.length > room) {
        this.notify(`Only the first ${room} of those files were attached.`, 'info')
      }

      // A few uploads at once rather than one after another; results keep
      // the order the files were picked in.
      const generation = this.composeGeneration
      const queue = picked.slice(0, room)
      const results = Array.from({ length: queue.length }, () => null)
      let next = 0
      const worker = async () => {
        while (next < queue.length) {
          if (generation !== this.composeGeneration) return
          const index = next++
          const file = queue[index]
          this.pendingAttachmentUploads += 1
          try {
            const attachment = await this.uploadAttachmentFile(file)
            results[index] = { ...attachment, source: 'upload' }
          } catch (error) {
            if (generation !== this.composeGeneration) return
            console.error('Attachment upload failed:', error)
            this.notify(`Could not attach ${file.name}.`, 'error')
          } finally {
            if (generation === this.composeGeneration) {
              this.pendingAttachmentUploads = Math.max(0, this.pendingAttachmentUploads - 1)
            }
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(ATTACHMENT_UPLOAD_CONCURRENCY, queue.length) }, worker),
      )
      return results.filter(Boolean)
    },

    // One file to storage; the stored attachment row.
    async uploadAttachmentFile(file) {
      const { uploadAttachment } = await import('../lib/attachmentUpload')
      return uploadAttachment(file, { authHeaders: (extra) => this.authHeaders(extra) })
    },

    // Uploads that outlived the message they were picked for have no owner:
    // reclaim them now rather than leaving bytes for the 24-hour sweep.
    discardUploads(attachments) {
      for (const attachment of attachments) {
        this.discardUploadedAttachment(attachment.id).catch(() => {})
      }
    },

    async attachComposerFiles(files) {
      const session = this.composerSessionId
      const uploaded = await this.uploadAttachmentFiles(files, this.composerAttachments.length)
      if (!uploaded.length) return
      // Closing the composer and starting another message while a large file
      // uploads would otherwise attach it to whatever is on screen when it
      // lands, which is not the message the user picked it for.
      if (!this.isComposerActive || session !== this.composerSessionId) {
        this.discardUploads(uploaded)
        return
      }
      this.composerAttachments.push(...uploaded)
    },

    // Forwarded attachments belong to the original message and are only
    // dropped from this draft; an upload exists solely for this draft, so
    // removing it should reclaim its bytes now rather than wait for the sweep.
    removeComposerAttachment(id) {
      const removed = this.composerAttachments.find((attachment) => attachment.id === id)
      this.composerAttachments = this.composerAttachments.filter(
        (attachment) => attachment.id !== id,
      )
      if (removed?.source !== 'upload') return
      this.discardUploadedAttachment(id).catch(() => {})
    },

    async discardUploadedAttachment(id) {
      const headers = await this.authHeaders()
      const response = await fetch(`${SEND_API_URL}/send/attachments/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers,
      })
      if (!response.ok && response.status !== 404) {
        throw new Error(`DELETE /send/attachments responded ${response.status}`)
      }
    },

    openAiDraft() {
      this.isAiDraftActive = true
      if (!this.composerAiInstruction) {
        this.composerAiInstruction = this.composerTextArea.trim()
          ? 'Improve this draft while keeping its meaning.'
          : 'Write a concise, friendly email.'
      }
    },

    requestAiReply(...args) {
      return invokeMailSettings(this, 'requestAiReply', args)
    },

    async requestAiDraft({ replyToMessageId = this.composerReplyToMessageId } = {}) {
      const instruction = this.composerAiInstruction.trim()
      if (!instruction || this.isAiDraftLoading) return
      // A reply that lands after the composer closed or moved on to another
      // message belongs to neither.
      const session = this.composerSessionId
      const request = ++aiDraftRequestSeq
      this.isAiDraftActive = true
      this.isAiDraftLoading = true
      try {
        const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
        if (session !== this.composerSessionId) return false
        const body = {
          instruction,
          to: this.composerTo,
          subject: this.composerSubject,
          existingText: bodyWithoutSignature(this.composerTextArea, this.signatureHtml),
        }
        if (replyToMessageId) body.replyToMessageId = replyToMessageId
        const response = await fetch(`${AI_API_URL}/compose`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        })
        if (!response.ok) throw new Error(`POST /compose responded ${response.status}`)
        const { draft } = await response.json()
        if (session !== this.composerSessionId) return false
        this.aiDraftPreview = convertEmojiToEmoticons(draft.text)
        if (!this.composerSubject.trim() && draft.subject) {
          this.composerSubject = convertEmojiToEmoticons(draft.subject)
        }
        return true
      } catch (error) {
        if (session !== this.composerSessionId) return false
        console.error('AI compose failed:', error)
        this.notify('AI compose failed. Please try again.', 'error')
        return false
      } finally {
        if (request === aiDraftRequestSeq) this.isAiDraftLoading = false
      }
    },

    insertAiDraft() {
      if (!this.aiDraftPreview) return
      const generatedHtml = plainTextToHtml(this.aiDraftPreview)
      this.composerHtml = this.signatureHtml
        ? `${generatedHtml}<p><br></p>${this.signatureHtml}`
        : generatedHtml
      this.composerTextArea = htmlToText(this.composerHtml)
      this.isAiDraftActive = false
    },

    // Generates an editable, review-before-send reply for an email-sourced
    // follow-up task. The owned message id supplies server-side context and is
    // retained so a later send stays in the original thread.
    async draftFollowUp(task) {
      if (!task?.message_id || this.followUpDraftTaskId) return false
      this.followUpDraftTaskId = task.id
      // A fresh message: whatever the composer held (body, attachments, its
      // Drafts row) is saved and kept as a tab rather than carried into this
      // reply.
      this.setComposerAside()
      this.openComposer()
      const session = this.composerSessionId
      this.composerTo = task.reply_to || ''
      this.composerSubject = followUpSubject(task.message_subject)
      this.composerReplyToMessageId = task.message_id
      this.composerAiInstruction = [
        'Write a concise follow-up email for this action item.',
        task.content,
        task.description,
      ]
        .filter(Boolean)
        .join(' ')
      this.isAiDraftActive = true

      const generation = this.composeGeneration
      try {
        const generated = await this.requestAiDraft({ replyToMessageId: task.message_id })
        if (!generated || session !== this.composerSessionId) return false
        this.insertAiDraft()
        return true
      } finally {
        if (generation === this.composeGeneration && this.followUpDraftTaskId === task.id) {
          this.followUpDraftTaskId = null
        }
      }
    },

    // Sending is deferred behind a short, cancellable countdown so the user can
    // undo. This snapshots the draft, closes the composer, and hands off to the
    // countdown; the real request happens in commitPendingSend. The guards also
    // stop two rapid clicks from queueing a second send.
    async sendEmail() {
      if (this.isSendingEmail || this.pendingSend) return
      if (this.composerSendIdentity?.outgoing?.sendAt) return this.sendEmailLater()
      if (this.composerSnippetPreviewOpen || this.composerAvailabilityPreviewOpen) return
      if (
        !messageRecipientsValid(this.composerTo, this.composerCc, this.composerBcc) ||
        !this.composerTextArea.trim()
      )
        return
      const unresolved = unresolvedSnippetFields(this.composerHtml, this.composerTextArea)
      if (unresolved.length) {
        this.notify(unresolvedSnippetWarning(unresolved), 'error')
        return
      }
      const draft = normalizeOutgoingDraft({
        to: this.composerTo,
        cc: this.composerCc,
        bcc: this.composerBcc,
        subject: this.composerSubject,
        text: this.composerTextArea,
        html: this.composerHtml,
        replyToMessageId: this.composerReplyToMessageId,
        followUpAt: this.composerFollowUpAt,
        attachments: this.composerAttachments.map((attachment) => ({ ...attachment })),
        recoveryId: this.composerRecoveryId,
        sendIdentity: this.composerSendIdentity,
        owner: this.composeOwnerSub,
      })
      this.persistComposerRecovery(draft)
      const draftId = this.consumeComposerDraft()
      this.closeComposer({ save: false })
      this.startPendingSend({ ...draft, draftId })
      // The first save may still be in flight; its row goes with this send.
      const handoff = draftId ? null : this.settleComposerHandoff()
      if (!handoff) return
      const generation = this.composeGeneration
      const pending = this.pendingSend
      const lateDraftId = await handoff
      if (!lateDraftId || generation !== this.composeGeneration) return
      // Counting down or sending: commit and undo read draftId from this
      // object later, so attaching it is enough.
      if (this.pendingSend === pending || pending.outcome === 'sending') {
        pending.draftId = lateDraftId
      } else if (pending.outcome === 'sent') {
        await this.discardDraft(lateDraftId)
      } else {
        // Undone or failed: the message is back in the composer, in the
        // session the restore recorded.
        this.adoptLateComposerDraft(pending.restoredSession, lateDraftId)
      }
    },

    // Counts down UNDO_SEND_SECONDS, then sends. Hovering the toast pauses it
    // (pause/resumePendingSend); the Undo button cancels it (undoPendingSend).
    startPendingSend(draft) {
      this.pendingSend = { ...draft, secondsLeft: UNDO_SEND_SECONDS, paused: false }
      clearInterval(sendCountdownTimer)
      sendCountdownTimer = setInterval(() => {
        if (!this.pendingSend || this.pendingSend.paused) return
        this.pendingSend.secondsLeft -= 1
        if (this.pendingSend.secondsLeft <= 0) this.commitPendingSend()
      }, 1000)
    },

    pausePendingSend() {
      if (this.pendingSend) this.pendingSend.paused = true
    },

    resumePendingSend() {
      if (this.pendingSend) this.pendingSend.paused = false
    },

    // Cancels the queued send and restores the message in the composer so the
    // user can keep editing it — nothing is sent.
    undoPendingSend() {
      if (!this.pendingSend) return
      clearInterval(sendCountdownTimer)
      const pending = this.pendingSend
      this.pendingSend = null
      pending.outcome = 'undone'
      // Keep writing into the same row the composer was autosaving before.
      pending.restoredSession = this.restoreComposerMessage(pending, pending.draftId)
    },

    // Fires when the countdown reaches zero: performs the real send. On failure
    // the message is restored in the composer rather than silently lost.
    async commitPendingSend() {
      if (!this.pendingSend) return
      clearInterval(sendCountdownTimer)
      const generation = this.composeGeneration
      const draft = this.pendingSend
      this.pendingSend = null
      draft.outcome = 'sending'
      this.isSendingEmail = true
      try {
        if (draft.owner && draft.owner !== this.composeOwnerSub) return
        const result = await this.sendMail(draft)
        if (generation !== this.composeGeneration) return
        this.notify(
          result?.sentCopyPending
            ? 'Email sent. Your Sent copy is being recovered.'
            : result?.followUpScheduled === false
              ? 'Email sent, but the reminder could not be saved.'
              : 'Email sent.',
          result?.followUpScheduled === false ? 'error' : 'info',
        )
        // Only now is the message really gone; deleting the draft any earlier
        // would lose it if the send failed.
        draft.outcome = 'sent'
        await this.discardDraft(draft.draftId)
        await this.discardComposerRecovery(draft.recoveryId, draft.owner, draft.recoveryRevision)
      } catch (error) {
        draft.outcome = 'failed'
        if (
          error.code === 'ACCOUNT_CHANGED' ||
          generation !== this.composeGeneration ||
          (draft.owner && draft.owner !== this.composeOwnerSub)
        )
          return
        console.error('Failed to send email:', error)
        this.notify(
          error.code === 'DELIVERY_UNCERTAIN' || error.code === 'DELIVERY_CONFLICT'
            ? 'Delivery needs confirmation. Check with the recipient before sending another copy.'
            : error.code === 'DELIVERY_PENDING'
              ? 'Delivery is being confirmed. Retry this unchanged draft shortly.'
              : error.code === 'DELIVERY_REJECTED'
                ? 'The email was rejected. Check the recipients, then send it again.'
                : error.released
                  ? 'The email was not sent. Check it, then send it again.'
                  : 'Sending was not confirmed. Retry this unchanged draft.',
          'error',
        )
        draft.restoredSession = this.restoreComposerMessage(draft, draft.draftId)
      } finally {
        if (generation === this.composeGeneration) this.isSendingEmail = false
      }
    },

    // Composer analog of scheduleEmail (inbound snooze): queues the current
    // draft to go out later instead of now. Validation mirrors sendEmail; the
    // actual delivery happens server-side once scheduled_for is due: the
    // scheduled-send-flusher Worker in Cookie-Worker calls the send Worker
    // on an interval.
    async sendEmailLater(sendAt, label) {
      if (this.isSendingEmail || this.pendingSend) return false
      if (this.composerSnippetPreviewOpen || this.composerAvailabilityPreviewOpen) return false
      if (
        !messageRecipientsValid(this.composerTo, this.composerCc, this.composerBcc) ||
        !this.composerTextArea.trim()
      )
        return false
      const originalSendAt = this.composerSendIdentity?.outgoing?.sendAt
      if (originalSendAt) {
        sendAt = originalSendAt
        label = new Date(originalSendAt).toLocaleString()
      }
      const unresolved = unresolvedSnippetFields(this.composerHtml, this.composerTextArea)
      if (unresolved.length) {
        this.notify(unresolvedSnippetWarning(unresolved), 'error')
        return false
      }
      const draft = normalizeOutgoingDraft({
        to: this.composerTo,
        cc: this.composerCc,
        bcc: this.composerBcc,
        subject: this.composerSubject,
        text: this.composerTextArea,
        html: this.composerHtml,
        replyToMessageId: this.composerReplyToMessageId,
        followUpAt: this.composerFollowUpAt,
        attachments: this.composerAttachments.map((attachment) => ({ ...attachment })),
        recoveryId: this.composerRecoveryId,
        sendIdentity: this.composerSendIdentity,
        owner: this.composeOwnerSub,
      })
      const generation = this.composeGeneration
      const recovery = this.persistComposerRecovery(draft)
      let draftId = this.consumeComposerDraft()
      this.closeComposer({ save: false })
      this.isSendingEmail = true
      try {
        await recovery
        if (generation !== this.composeGeneration || draft.owner !== this.composeOwnerSub)
          return false
        // A first save still in flight owns the only row for this message.
        const handoff = draftId ? null : this.settleComposerHandoff()
        if (handoff) draftId = await handoff
        if (generation !== this.composeGeneration || draft.owner !== this.composeOwnerSub)
          return false
        draft.sendAt = sendAt
        const { scheduledSend } = await this.sendMail(draft)
        if (generation !== this.composeGeneration) return false
        const status = scheduledSend.status
        if (this.isScheduledSendsLoaded) {
          this.scheduledSends = this.scheduledSends.filter((item) => item.id !== scheduledSend.id)
          if (status !== 'sent') this.scheduledSends.unshift(scheduledSend)
        } else if (status !== 'sent') this.scheduledCountHint += 1
        const outcome = {
          sent: 'Email was already sent.',
          sending: 'The original scheduled email is being sent.',
          failed: 'The original scheduled send failed. Review it in Scheduled.',
          uncertain:
            'Delivery needs confirmation. Check with the recipient before sending another copy.',
        }
        this.notify(
          outcome[status] ?? `Email scheduled for ${label}.`,
          status === 'failed' || status === 'uncertain' ? 'error' : 'info',
        )
        // The scheduled_sends row is now the durable copy of this message.
        await this.discardDraft(draftId)
        await this.discardComposerRecovery(draft.recoveryId, draft.owner, draft.recoveryRevision)
        return true
      } catch (error) {
        if (
          error.code === 'ACCOUNT_CHANGED' ||
          generation !== this.composeGeneration ||
          (draft.owner && draft.owner !== this.composeOwnerSub)
        )
          return false
        console.error('Failed to schedule email:', error)
        this.notify(
          error.code === 'DELIVERY_CONFLICT'
            ? 'Confirm the original schedule before sending an edited copy.'
            : 'Scheduling was not confirmed. Retry the original schedule from this draft.',
          'error',
        )
        this.restoreComposerMessage(draft, draftId)
        return false
      } finally {
        if (generation === this.composeGeneration) this.isSendingEmail = false
      }
    },

    // Loads the user's pending "Send Later" queue for the Scheduled view.
    // Best-effort and cached, like loadContacts/loadTasks.
    async loadScheduledSends() {
      if (this.isScheduledSendsLoaded) return
      const generation = this.composeGeneration
      const seq = ++scheduledSendsLoadSeq
      this.isScheduledSendsLoading = true
      this.scheduledSendsError = null
      try {
        const headers = await this.authHeaders()
        if (generation !== this.composeGeneration || seq !== scheduledSendsLoadSeq) return
        const response = await fetch(`${SEND_API_URL}/send/scheduled`, { headers })
        if (!response.ok) throw new Error(`GET scheduled sends responded ${response.status}`)
        const { scheduledSends } = await response.json()
        if (generation !== this.composeGeneration || seq !== scheduledSendsLoadSeq) return
        this.scheduledSends = scheduledSends
        this.isScheduledSendsLoaded = true
      } catch (error) {
        if (generation !== this.composeGeneration || seq !== scheduledSendsLoadSeq) return
        console.error('Failed to load scheduled sends:', error)
        this.scheduledSendsError = 'Could not load your scheduled mail.'
      } finally {
        if (generation === this.composeGeneration && seq === scheduledSendsLoadSeq)
          this.isScheduledSendsLoading = false
      }
    },

    // Cancels a still-pending scheduled send and reopens its content in the
    // composer for further editing — the "Send Later" equivalent of
    // undoPendingSend. Throws if it can no longer be canceled (e.g. it
    // already went out) so the caller can tell the user rather than silently
    // losing the row.
    async cancelScheduledSend(scheduledSend) {
      const owner = this.composeOwnerSub
      const generation = this.composeGeneration
      const isCurrent = () =>
        owner === this.composeOwnerSub && generation === this.composeGeneration
      const { stripReplyQuote } = await import('../lib/forwardEmail')
      if (!isCurrent()) return false
      const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
      if (!isCurrent()) return false
      const response = await fetch(`${SEND_API_URL}/send/scheduled`, {
        method: 'DELETE',
        headers,
        body: JSON.stringify({ id: scheduledSend.id }),
      })
      if (!isCurrent()) return false
      if (!response.ok) {
        throw new Error(`DELETE scheduled send responded ${response.status}`)
      }
      const { scheduledSend: canceled } = await response.json()
      if (!isCurrent()) return false
      this.scheduledSends = this.scheduledSends.filter((item) => item.id !== scheduledSend.id)
      // A scheduled reply went in with the original quoted below it; sending
      // it again quotes afresh, so the composer gets the reply alone.
      const html = stripReplyQuote(canceled.html)
      // It has no draft row (scheduling discarded it), so autosave starts a
      // new one rather than writing over whatever draft is open now.
      this.restoreComposerMessage({
        owner,
        to: canceled.toAddresses,
        cc: canceled.ccAddresses,
        bcc: canceled.bccAddresses,
        subject: canceled.subject,
        text: html === (canceled.html ?? '') ? canceled.text : htmlToText(html),
        html: html || plainTextToHtml(canceled.text),
        replyToMessageId: canceled.replyToMessageId,
        followUpAt: canceled.followUpAt,
        attachments: canceled.attachments,
      })
    },

    // Real RAG: /ask retrieves the most relevant stored emails via
    // hybrid search and answers with the sources it used.
    // Asks the assistant (POST /chat on the search Worker: Meilisearch's
    // conversational search over the person's mail, documents and tasks) and
    // streams the answer into the drawer. The turn itself lives in
    // lib/assistantChat.js, loaded with the drawer's chunk; this action owns
    // what has to be synchronous and shared: the transcript entry, the abort
    // of the previous question and the loading flags. Resolves true when the
    // answer listed emails and the inbox list now shows them.
    async askAssistant(query) {
      this.isChatDrawerActive = true
      pushCapped(this.chatHistory, { text: query, sender: 'user' }, MAX_CHAT_HISTORY)
      askAbortController?.abort()
      const controller = new AbortController()
      askAbortController = controller
      const seq = ++askSeq
      this.isChatLoading = true
      this.chatStatus = ''
      try {
        const { runAssistantTurn } = await import('../lib/assistantChat')
        return await runAssistantTurn(this, query, {
          signal: controller.signal,
          isCurrent: () => seq === askSeq,
          push: (message) => pushCapped(this.chatHistory, message, MAX_CHAT_HISTORY),
        })
      } finally {
        if (askAbortController === controller) askAbortController = null
        if (seq === askSeq) {
          this.isChatLoading = false
          this.chatStatus = ''
        }
      }
    },

    // Shows the emails an assistant answer listed as the inbox list's results
    // (search mode, with the question as the label; clearSearch restores the
    // inbox). Resolves true once the list shows.
    async showAssistantEmails(question, ids) {
      if (ids.length === 0) return false
      searchAbortController?.abort()
      const controller = new AbortController()
      searchAbortController = controller
      const seq = ++this.listSeq
      this.isRefreshing = true
      try {
        const [chat, headers] = await Promise.all([
          import('../lib/assistantChat'),
          this.authHeaders(),
        ])
        if (seq !== this.listSeq) return false
        const emails = await chat.loadListedEmails(ids, headers, controller.signal)
        if (seq !== this.listSeq || emails.length === 0) return false
        this.activeSearchQuery = question
        this.traditionalEmails = emails.map(mapEmailRow)
        return true
      } catch (error) {
        if (seq !== this.listSeq || error?.name === 'AbortError') return false
        console.error('Assistant results failed:', error)
        return false
      } finally {
        if (searchAbortController === controller) searchAbortController = null
        if (seq === this.listSeq) this.isRefreshing = false
      }
    },
  },
})

// Replays flag changes queued while offline; see updateMessage.
registerOutboxHandler(MESSAGE_PATCH, (payload, { owner } = {}) =>
  useInboxStore().replayMessagePatch(payload, owner),
)
