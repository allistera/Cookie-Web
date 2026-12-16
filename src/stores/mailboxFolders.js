import { fetchMailboxPage, fetchMailboxState } from '../services/mailboxApi'
import { noteNetworkSuccess, isNetworkError, noteNetworkFailure } from '../lib/connectivity'
import { offlineOwner, writeOfflineCache, readOfflineCache } from '../lib/offlineCache'
import { pendingOutboxEntries } from '../lib/outbox'
import {
  MESSAGE_PATCH,
  applyQueuedMessageChanges,
  mapEmailRow,
  mergeInboxPage,
} from './mailboxModel'
import {
  adjustUnreadCount,
  dropPendingRemovals,
  inboxFetchSeq,
  latestUnreadAction,
  pendingStarUpdates,
  pendingUnreadUpdates,
} from './messageUpdates'
import { pendingBodyFetches } from './mailReader'
import { invokeMailSettings } from '../lib/lazyMailSettings'

const folderCacheKey = (folder, label) => `folder:${folder}:${folder === 'label' ? label : ''}`
let doneLoadSeq = 0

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

export function invalidateDonePage() {
  doneLoadSeq++
}

export const mailboxFolders = {
  // Fetches one keyset page of a list. Throws on a non-2xx response so the
  // callers' catch blocks handle notification.
  async fetchEmailPage({ folder, before, limit = PAGE_SIZE, label } = {}) {
    const generation = this.composeGeneration
    const headers = await this.authHeaders()
    if (generation !== this.composeGeneration) throw new Error('The signed-in account changed')
    return fetchMailboxPage(headers, { folder, label, limit, before })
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
    const refresh = ++this.inboxRefreshSeq
    const owner = offlineOwner()
    try {
      const headers = await this.authHeaders()
      if (generation !== this.composeGeneration || refresh !== this.inboxRefreshSeq) return
      const state = await fetchMailboxState(headers)
      if (generation !== this.composeGeneration || refresh !== this.inboxRefreshSeq) return
      noteNetworkSuccess()
      this.applyInboxState(state)
      writeOfflineCache('inbox:state', state, owner)
    } catch (error) {
      if (generation !== this.composeGeneration || refresh !== this.inboxRefreshSeq) return
      if (isNetworkError(error)) {
        noteNetworkFailure()
        const cached = await readOfflineCache('inbox:state', owner)
        if (generation !== this.composeGeneration || refresh !== this.inboxRefreshSeq) return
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
    // A full page also replaces the badge state requested during bootstrap.
    this.inboxRefreshSeq++
    const seq = ++this.listSeq
    const fetchSeq = inboxFetchSeq()
    const owner = offlineOwner()
    this.isRefreshing = true
    try {
      // Take a snapshot of the outbox alongside the page request, even on a
      // fresh start when the pending count has not been populated yet.
      const [page, queued] = await Promise.all([
        this.fetchEmailPage(),
        pendingOutboxEntries(MESSAGE_PATCH),
      ])
      const { emails, nextCursor, unreadCount, userId } = page
      if (seq !== this.listSeq) return
      this.traditionalEmails = dropPendingRemovals(emails.map(mapEmailRow), fetchSeq)
      this.emailsCursor = nextCursor ?? null
      this.hasMoreEmails = Boolean(nextCursor)
      this.unreadInboxCount = Number.isFinite(unreadCount)
        ? unreadCount
        : this.traditionalEmails.filter((e) => e.unread).length
      // A read that overlapped the request is newer than either snapshot.
      const reads = new Map(
        queued.map(({ payload }) => [payload.id, { unread: payload.is_unread }]),
      )
      for (const row of this.traditionalEmails) {
        const latest = latestUnreadAction.get(row.id)
        const action = latest?.settledSeq > fetchSeq ? latest : reads.get(row.id)
        if (action?.unread !== undefined && row.unread !== action.unread) {
          row.unread = action.unread
          adjustUnreadCount(this, action)
        }
      }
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
    this.closeReader()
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
}
export { FOLDER_STATE, folderLoadSeq }
