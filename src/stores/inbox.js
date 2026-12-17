import { mailboxFolders, invalidateDonePage, FOLDER_STATE, folderLoadSeq } from './mailboxFolders'
import { mailboxLabels, sharedLabelsLoad, sharedCategoriesLoad } from './mailboxLabels'
import { mailboxSearch, resetMailboxSearch } from './mailboxSearch'
import { messageActions } from './messageActions'
import { mailReader, pendingInviteFetches, pendingBodyFetches } from './mailReader'
import { compose, resetComposeRequests } from './compose'
import { drafts, resetDraftRequests } from './drafts'
import { resetPrivateNoteSession } from './privateNoteSession'
import { scheduledEmails, invalidateScheduledSends } from './scheduledEmails'
import {
  resetMessageUpdates,
  isWithheld,
  captureListPositions,
  isInboxRow,
  trackInboxRemoval,
  removeFromCapturedLists,
} from './messageUpdates'
import { defineStore } from 'pinia'
import { parseEnrichmentSettings, defaultEnrichmentSettings } from '../lib/enrichmentSettings'
import { htmlToText } from '../lib/composeHtml'
import { authHeaders as buildAuthHeaders } from '../lib/authHeaders'
import { TASKS_API_URL } from '../lib/apiWorkers'
import { localToday } from '../lib/localDate'
import { invokeMailSettings } from '../lib/lazyMailSettings'
import { inboxPauseOf } from '../lib/inboxPause'
import { isDueNow, isImportantCategory, matchingEmailCopies, MESSAGE_PATCH } from './mailboxModel'
import { registerOutboxHandler } from '../lib/outbox'
let tasksLoadSeq = 0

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
    linkedEmail: null,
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
    // Inbox Pause: { at, shown } while the inbox is paused, or null.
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
    // The held counter tracks new arrivals only, even though Pause also
    // hides older non-Important rows.
    isHeldEmail(state) {
      const pause = this.inboxPause
      return (email) =>
        pause !== null &&
        Date.parse(email.sentAt) > pause.at &&
        !pause.shown.has(email.id) &&
        email.id !== state.openEmailId &&
        !email.starred &&
        !this.isImportantEmail(email)
    },
    // Held mail stays in traditionalEmails and only the inbox leaves it out,
    // so search and labels still find it.
    heldEmails(state) {
      if (!this.inboxPause || state.activeSearchQuery) return []
      return state.traditionalEmails.filter(this.isHeldEmail)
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
        (state.linkedEmail?.id === id ? state.linkedEmail : null)
      )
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
    // (lib/calendarInvitation.js). Null for mail that is not an invitation.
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
    ...mailboxLabels,
    ...mailboxFolders,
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

    setComposeOwner(sub) {
      const owner = sub || null
      if (this.composeOwnerSub === owner) return
      this.composeGeneration += 1
      this.composeOwnerSub = owner
      this.senderQueueGeneration++
      resetMailboxSearch()
      resetComposeRequests(this)
      resetDraftRequests(this)
      resetPrivateNoteSession(this)
      invalidateDonePage()
      invalidateScheduledSends()
      resetMessageUpdates()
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
        'importantUnreadBeforeSearch',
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
      tasksLoadSeq++
      pendingInviteFetches.clear()
      this.closeReader()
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
      // The next account must not join a palette request sent for this one.
      sharedLabelsLoad.reset(this)
      sharedCategoriesLoad.reset(this)
      this.composerAttachments = []
      this.composerReplyToMessageId = null
      this.composerFollowUpAt = null
      this.pendingSend = null
      this.replySessionId += 1
      if (owner) this.loadDraftRecoveries()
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

    // Digest rows can precede their mailbox page. Use the same write queue
    // as the reader so an earlier toggle cannot overtake the digest read.
    async markTopicItemRead(item) {
      if (!item?.unread) return
      const generation = this.composeGeneration
      const email = this.emailById(item.message_id) ?? { id: item.message_id, unread: true }
      await this.setUnread(email, false, { digest: true })
      if (generation === this.composeGeneration) item.unread = email.unread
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
    // digest and reappears in a later one. Digest items carry only a message_id.
    // Throws on failure so the caller can roll back its optimistic UI.
    async rescheduleDigestItem(item, scheduledFor) {
      await this.updateMessage(item.message_id, { scheduled_for: scheduledFor })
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
export { isInboxRow } from './messageUpdates'
export { formatEmailDate } from './mailboxModel'
export { draftContentKey } from './drafts'
export { mapEmailRow } from './mailboxModel'
