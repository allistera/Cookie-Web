import { mailboxFolders, invalidateDonePage, FOLDER_STATE, folderLoadSeq } from './mailboxFolders'
import { mailboxLabels, sharedLabelsLoad, sharedCategoriesLoad } from './mailboxLabels'
import { mailboxSearch, resetMailboxSearch } from './mailboxSearch'
import { messageActions } from './messageActions'
import { mailReader, pendingInviteFetches, pendingBodyFetches } from './mailReader'
import { compose, resetComposeRequests } from './compose'
import { drafts, resetDraftRequests } from './drafts'
import { resetPrivateNoteSession } from './privateNoteSession'
import { scheduledEmails, invalidateScheduledSends } from './scheduledEmails'
import { aiTodayActions, aiTodayState, resetAiToday } from './aiToday'
import {
  assistantDrawerActions,
  assistantDrawerState,
  resetAssistantDrawer,
} from './assistantDrawer'
import { mailPreferencesActions, mailPreferencesState } from './mailPreferences'
import { resetMessageUpdates, isWithheld } from './messageUpdates'
import { defineStore } from 'pinia'
import { useToastStore } from './toasts'
import { useAppBusStore } from './appBus'
import { allEmailLists, isDueNow, isImportantCategory, MESSAGE_PATCH } from './mailboxModel'
import { htmlToText } from '../features/mail/composeHtml'
import { authHeaders as buildAuthHeaders } from '../lib/authHeaders'
import { inboxPauseOf } from '../features/mail/inboxPause'
import { registerOutboxHandler } from '../lib/outbox'

export const useInboxStore = defineStore('inbox', {
  state: () => ({
    traditionalEmails: [],
    unreadInboxCount: 0,
    userId: null, // the authenticated user's uuid, for the Realtime inbox-ping channel
    realtimeVersion: 0, // bumped on realtime pings/catch-ups so live views like Today refresh immediately
    ntfySubscription: null,
    isInboxStateLoaded: false,
    isInboxLoaded: false,
    isRefreshing: false,
    activeSearchQuery: '',
    importantUnreadBeforeSearch: 0, // see visibleUnreadCount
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
    nextMeetingWake: null,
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

    ...assistantDrawerState(),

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
    // 'sent' or 'scheduled' when the message just given back to the composer
    // could not go because this tab's Cookie is out of date (ComposerWindow).
    composerAppUpdated: null,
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
    // that draft (features/mail/dockTabStorage.js).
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

    // Compose suggestions and Impersonation Guard share the account's
    // [{ address, name, familiar }] directory, loaded on first use.
    contacts: [],
    contactsLoaded: false,

    ...aiTodayState(),
    ...mailPreferencesState(),

    // Reading panel: id of the email open in the traditional inbox reader
    openEmailId: null,
    linkedEmail: null,

    // Id of the message whose body is currently being fetched (null when idle).
    // Drives the reader's loading spinner so HTML emails show a spinner during
    // the fetch instead of flashing the plain-text fallback. Set only when a
    // real fetch is about to run (not on a cache hit) and cleared when it
    // settles.
    bodyLoadingId: null,
    mutingThreadIds: new Set(),
    // Emails kept from Email Expiry this session: the reader's notice and the
    // list's marker hide for these whatever a cached body or a list refresh
    // already under way says (see features/mail/emailExpiry.js keepMessage).
    keptMessageIds: new Set(),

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
    importantCategoryIds(state) {
      return new Set(state.categories.filter(isImportantCategory).map(({ id }) => id))
    },
    // What the Important tab holds: high-rated mail, due mail, and mail in a
    // category named Important. A paused inbox still lets these through, and
    // the reader trusts them enough to load their remote images unasked.
    isImportantEmail() {
      return (email) =>
        Boolean(email.isPriority) ||
        isDueNow(email) ||
        this.importantCategoryIds.has(email.category?.id)
    },
    // Inbox Pause: { at } while the inbox is paused, or null.
    inboxPause: (state) => inboxPauseOf(state.userId),
    // Starring moves a row out of the inbox immediately, except when due.
    inboxTabEmails(state) {
      return state.traditionalEmails.filter(
        (email) =>
          !email.starred || (email.scheduledFor && Date.parse(email.scheduledFor) <= Date.now()),
      )
    },
    importantInboxEmails() {
      return this.inboxTabEmails.filter(
        (email) => !isWithheld(email) && this.isImportantEmail(email),
      )
    },
    importantUnreadCount() {
      return this.importantInboxEmails.filter((email) => email.unread && !email.isSent).length
    },
    // Match the loaded Important tab, not the mailbox-wide unread total.
    // Search temporarily replaces the inbox rows with its own results.
    visibleUnreadCount(state) {
      if (!this.inboxPause) return state.unreadInboxCount
      return state.activeSearchQuery ? state.importantUnreadBeforeSearch : this.importantUnreadCount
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
    // Prefer a loaded mailbox row over the copy supplied by a direct link.
    // Returns null for a blank id so an absent one never resolves to the first
    // email of a list.
    emailById: (state) => (id) => {
      if (!id) return null
      for (const list of allEmailLists(state)) {
        const match = list.find((e) => e.id === id)
        if (match) return match
      }
      return state.linkedEmail?.id === id ? state.linkedEmail : null
    },
    // The reading panel can also show a linked message outside the loaded lists.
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
    // (features/calendar/calendarInvitation.js). Null for mail that is not an invitation.
    openEmailCalendarInvitation(state) {
      const cached = state.openEmailId ? state.messageBodies.get(state.openEmailId) : null
      return cached?.calendarInvitation ?? null
    },
  },

  actions: {
    ...scheduledEmails,
    ...drafts,
    ...compose,
    ...mailReader,
    ...messageActions,
    ...mailboxSearch,
    ...assistantDrawerActions,
    ...aiTodayActions,
    ...mailPreferencesActions,
    ...mailboxLabels,
    ...mailboxFolders,
    // Bearer-token headers for API calls; Auth0 is absent in e2e/fixture mode.
    // Delegates so a dead session is recognised in one place: it sends the
    // person to sign in rather than letting each store report a generic
    // failure against a session that will never work again.
    authHeaders(extra = {}) {
      return buildAuthHeaders(extra)
    },

    // Toasts live in the toast store (stores/toasts.js), which everything
    // outside mail uses directly. The mail actions spread above, the mail
    // helpers handed this store and TraditionalInboxView (one store binding
    // fewer against its bundle budget) still report through this. Being an
    // action, it reaches the toast store of this store's own Pinia.
    notify(...args) {
      return useToastStore().notify(...args)
    },

    // Undo: a send still waiting out its delay comes first, then the newest
    // toast that offers an undo.
    async undoLatestAction() {
      if (this.pendingSend) {
        this.undoPendingSend()
        return true
      }
      // `undo: false` marks an action that undoes nothing (Open, say).
      const toasts = useToastStore()
      const toast = toasts.toasts.findLast(({ action }) => action && action.undo !== false)
      if (!toast) return false
      await toasts.runToastAction(toast.id)
      return true
    },

    setComposeOwner(sub) {
      const owner = sub || null
      if (this.composeOwnerSub === owner) return
      // Capture monotonic sequence counters before $reset() so any in-flight
      // requests from the previous account can never land on the next one.
      const nextComposeGeneration = this.composeGeneration + 1
      const nextSenderQueueGeneration = this.senderQueueGeneration + 1
      const nextListSeq = this.listSeq + 1
      const nextInboxRefreshSeq = this.inboxRefreshSeq + 1
      const nextComposerSessionId = this.composerSessionId + 1
      const nextReplySessionId = this.replySessionId + 1

      resetMailboxSearch()
      resetAssistantDrawer()
      resetComposeRequests(this)
      resetDraftRequests(this)
      resetPrivateNoteSession(this)
      invalidateDonePage()
      invalidateScheduledSends()
      resetMessageUpdates()
      for (const folder of Object.keys(FOLDER_STATE)) {
        folderLoadSeq[folder] = (folderLoadSeq[folder] ?? 0) + 1
      }
      resetAiToday()
      pendingInviteFetches.clear()
      pendingBodyFetches.clear()
      // The next account must not join a palette request sent for this one.
      sharedLabelsLoad.reset(this)
      sharedCategoriesLoad.reset(this)
      useToastStore().toasts = []
      useAppBusStore().resetForAccount()

      // Cleared in place: each EmailRow holds this Set reference from setup.
      const keptMessageIds = this.keptMessageIds
      keptMessageIds.clear()

      // Reset all reactive store fields via $reset() so newly added fields
      // cannot silently leak across logout or account switches.
      this.$reset()
      this.keptMessageIds = keptMessageIds
      this.composeGeneration = nextComposeGeneration
      this.composeOwnerSub = owner
      this.senderQueueGeneration = nextSenderQueueGeneration
      this.listSeq = nextListSeq
      this.inboxRefreshSeq = nextInboxRefreshSeq
      this.composerSessionId = nextComposerSessionId
      this.replySessionId = nextReplySessionId
      if (owner) this.loadDraftRecoveries()
    },
  },
})

// Replays flag changes queued while offline; see updateMessage.
registerOutboxHandler(MESSAGE_PATCH, (payload, context) =>
  useInboxStore().replayMessagePatch(payload, context),
)

export { PRIORITY_TAB } from './mailboxModel'
export { OTHER_TAB } from './mailboxModel'
export { inboxTabForCategory } from './mailboxModel'
export { isImportantCategory } from './mailboxModel'
/** @internal */
export { MESSAGE_PATCH } from './mailboxModel'
/** @internal */
export { applyQueuedMessageChanges } from './mailboxModel'
export { formatEmailDate } from './mailboxModel'
export { draftContentKey } from './drafts'
export { mapEmailRow } from './mailboxModel'
