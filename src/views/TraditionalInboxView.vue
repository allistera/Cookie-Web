<script setup>
import { computed, ref, nextTick, onMounted, onUnmounted, onWatcherCleanup, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  useInboxStore,
  draftContentKey,
  isInboxRow,
  mapEmailRow,
  inboxTabForCategory,
  isImportantCategory,
  PRIORITY_TAB,
  OTHER_TAB,
} from '../stores/inbox'
import { isDueNow } from '../stores/mailboxModel'
import { pauseInbox, resumeInbox } from '../lib/inboxPause'
import { useAuth } from '../composables/useAuth'
import { isOnline } from '../lib/connectivity'
import AttachMenu from '../components/AttachMenu.vue'
import ComposerEditor from '../components/ComposerEditor.vue'
import EmojiPicker from '../components/EmojiPicker.vue'
import EmailBody from '../components/EmailBody.vue'
import ContactAddress from '../components/ContactAddress.vue'
import EmailRow from '../components/EmailRow.vue'
import NextCalendarEvent from '../components/NextCalendarEvent.vue'
import { useCalendarRail } from '../composables/useCalendarRail'
import VirtualList from '../components/VirtualList.vue'
import ScheduleMenu from '../components/ScheduleMenu.vue'
import ThreadMessage from '../components/ThreadMessage.vue'
import { normalizeSender, useSendersStore } from '../stores/senders'
import { useContactInsightsStore } from '../stores/contactInsights'
import { attachmentIcon, formatFileSize } from '../lib/attachments'
import { buildChatGptPrompt, chatGptUrl } from '../lib/askChatGpt'
import { buildForwardDraft, forwardSubject } from '../lib/forwardEmail'
import { sanitizeEmailHtml } from '../lib/sanitizeEmailHtml'
import { plainTextToHtml } from '../lib/composeHtml'
import { appendSignature, replySignatureEnabled, saveReplySignatureEnabled } from '../lib/signature'
import { messageRecipientsValid } from '../lib/recipients'
import {
  snippetRecipientValues,
  unresolvedSnippetFields,
  unresolvedSnippetWarning,
} from '../lib/snippetVariables'
import { scheduleChoices } from '../utils/schedule'
import { emailBucketItem } from '../lib/bucketItems'
import { emailDockTab } from '../lib/dockTabs'
import { PAPER_TRAIL_LABEL } from '../lib/paperTrail'
import { isFeedQuery, isFromToday } from '../lib/theFeed'
import { useBucketCandidate } from '../composables/useBucketCandidate'
import { loadSendChecks, threadPeople, useSendChecks } from '../composables/useSendChecks'
import { useThreadChanges } from '../composables/useThreadChanges'
import { useSwipeTabs } from '../composables/useSwipeTabs'
import { detectCalendarSuggestion, formatCalendarSuggestion } from '../utils/calendarSuggestion'
import {
  calendarEventsUrl,
  calendarSession,
  isCalendarSessionCurrent,
} from '../composables/useCalendars'
import {
  emailCalendarEventRange,
  findEmailCalendarEvent,
  rememberedEmailCalendarEvent,
} from '../lib/emailCalendarEvents'
import { lazyComponent } from '../router/chunkReload'

const ComposerCopies = lazyComponent(() => import('../components/ComposerCopies.vue'))
const ExpiryNotice = lazyComponent(() => import('../components/ExpiryNotice.vue'))
const PrivateNotes = lazyComponent(() => import('../components/PrivateNotes.vue'))
const SendCheckWarnings = lazyComponent(() => import('../components/SendCheckWarnings.vue'))
const ShareAvailability = lazyComponent(() => import('../components/ShareAvailability.vue'))
const TheFeed = lazyComponent(() => import('../components/TheFeed.vue'))
const InvitationCard = lazyComponent(() => import('../components/InvitationCard.vue'))

// A page that lists mail itself (the search results) mounts this view for its
// reading panel alone, so an email opens over that page's own list. With
// readerOnly the inbox is neither loaded nor shown, and the reader has no
// list of its own to step through or to follow.
const props = defineProps({
  readerOnly: { type: Boolean, default: false },
})

const store = useInboxStore()
const { isOpen: calendarRailOpen } = useCalendarRail()
const contactInsights = useContactInsightsStore()
const route = useRoute()
const router = useRouter()
const threadMuteBody = computed(() => store.messageBodies.get(store.openEmailId))
const threadMutePending = computed(() => store.mutingThreadIds.has(threadMuteBody.value?.threadId))

// --- Filtered views (?filter=starred|snoozed|sent|done|label&label=<name>) ---
// Starred, label, Sent, Spam, Snoozed, and the hidden Done mailbox have
// server-backed lists loaded lazily when opened. The inbox still hides
// starred rows client-side so starring moves mail out of Inbox immediately.
const FILTER_META = {
  screening: { title: 'New senders', icon: 'person', emptyText: 'No senders awaiting review.' },
  blocked: { title: 'Blocked', icon: 'visibility_off', emptyText: 'No blocked mail.' },
  starred: { title: 'Starred', icon: 'star', emptyText: 'No starred emails.' },
  snoozed: { title: 'Snoozed', icon: 'schedule', emptyText: 'No snoozed emails yet.' },
  sent: { title: 'Sent', icon: 'send', emptyText: 'No sent emails yet.' },
  spam: { title: 'Spam', icon: 'report', emptyText: 'No spam. Nice and tidy.' },
  done: { title: 'Done', icon: 'task_alt', emptyText: 'No emails marked done.' },
  label: { title: null, icon: 'sell', emptyText: 'No emails with this label.' },
}

const activeFilter = computed(() => (FILTER_META[route.query.filter] ? route.query.filter : null))

// The Feed is the Newsletters label folder narrowed to today's mail, shown as
// a blog of open posts instead of rows (components/TheFeed.vue). The folder
// spans Done, and Done leaves its posts in place while The Feed is open.
const isFeed = computed(() => isFeedQuery(route.query))

// The sent list refreshes on every visit — cheap, and it picks up mail sent
// from other devices since the last look.
watch(
  [activeFilter, () => route.query.label, isFeed],
  ([filter, label, feed]) => {
    if (props.readerOnly) return
    if (filter === 'sent') store.loadSentEmails()
    if (filter === 'spam') store.loadSpamEmails()
    if (filter === 'snoozed') store.loadSnoozedEmails()
    if (filter === 'done') store.loadDonePage(0)
    if (filter === 'starred') store.loadStarredEmails()
    if (filter === 'label') store.loadLabelEmails(label, { keepsDone: feed })
    if (['screening', 'blocked'].includes(filter)) store.loadFolder(filter)
    if (!filter && !store.isInboxLoaded && !store.traditionalEmails.length) {
      store.loadEmails()
    }
  },
  { immediate: true },
)

// --- Inbox tabs (Important | <each assigned category> | Other) ---
// The plain inbox partitions its loaded rows client-side, so the counts
// describe what is on screen (and grow with Load More) rather than the
// whole mailbox. Important comes first when populated: it holds mail the ingest
// classifier rated high plus anything due now (a scheduled email whose time
// has come, or a follow-up reminder). Other collects the rest that carries
// no configured category. Categories named Important share the fixed tab.
// Pause keeps Important visible even when it is empty.
// Tab ids: PRIORITY_TAB, OTHER_TAB, or inboxTabForCategory(id).
const categoryTabId = inboxTabForCategory

const inboxPaused = computed(() => store.inboxPause !== null)
const inboxEmails = computed(() => {
  if (store.activeSearchQuery) return store.traditionalEmails
  return inboxPaused.value ? store.importantInboxEmails : store.inboxTabEmails
})

function toggleInboxPause() {
  if (inboxPaused.value) resumeInbox(store.userId)
  else pauseInbox(store.userId)
}

// Category ids looked up once per category change, so sorting every loaded
// row into a tab costs a set lookup instead of a scan of all categories.
const categoryIds = computed(() => new Set(store.allCategories.map((category) => category.id)))

// Mail from a sender you accepted (that address, or its domain) is trusted
// like Important mail and opens with its remote images. The decision can
// arrive just after the body renders; EmailBody widens to images when it does.
function senderAccepted(email) {
  return senders.known[normalizeSender(email.address)] === 'accepted'
}

// Whether the email is read with its remote images in place rather than
// behind "Show images": the reader and The Feed's posts share this test.
function showsRemoteImages(email) {
  return (
    !['held', 'blocked'].includes(email.screeningStatus) &&
    (store.isImportantEmail(email) || senderAccepted(email))
  )
}

// An earlier message in the open conversation is trusted on its own merits:
// its listed row when loaded, otherwise whether its sender was accepted.
function threadMessageShowsImages(message) {
  const row = store.emailById(message.id)
  if (row) return showsRemoteImages(row)
  return senders.known[normalizeSender(message.from_address)] === 'accepted'
}

// Important is exclusive: whatever Important holds appears in no other tab,
// so an email is never listed twice. A category tab therefore only shows the
// rest of its category, and never a Due Today group.
function inboxTabOf(email) {
  if (store.isImportantEmail(email)) return PRIORITY_TAB
  const categoryId = email.category?.id
  return categoryIds.value.has(categoryId) ? categoryTabId(categoryId) : OTHER_TAB
}

function emailInTab(email, tabId) {
  return inboxTabOf(email) === tabId
}

const inboxTabs = computed(() => {
  const important = { id: PRIORITY_TAB, name: 'Important' }
  if (inboxPaused.value) {
    return [
      {
        ...important,
        count: store.importantInboxEmails.length,
        hasUnread: store.importantUnreadCount > 0,
      },
    ]
  }
  // One pass over the list: each email lands in exactly one tab.
  const counts = new Map()
  const unreadTabs = new Set()
  for (const email of inboxEmails.value) {
    const tabId = inboxTabOf(email)
    counts.set(tabId, (counts.get(tabId) ?? 0) + 1)
    if (email.unread) unreadTabs.add(tabId)
  }
  return [
    important,
    ...store.allCategories
      .filter((category) => !isImportantCategory(category))
      .map((category) => ({
        id: categoryTabId(category.id),
        name: category.name,
      })),
    { id: OTHER_TAB, name: 'Other' },
  ]
    .filter((tab) => counts.has(tab.id))
    .map((tab) => ({
      ...tab,
      count: counts.get(tab.id),
      hasUnread: unreadTabs.has(tab.id),
    }))
})

const showInboxTabs = computed(() => !activeFilter.value && !store.activeSearchQuery)

// Keep the chosen tab while it has mail; otherwise use the first populated
// tab. Null when no tabs are available or the bar is hidden.
const activeTab = computed(() => {
  if (!showInboxTabs.value) return null
  const tabs = inboxTabs.value
  if (tabs.some((tab) => tab.id === store.inboxTab)) return store.inboxTab
  return tabs[0]?.id ?? null
})

// Empty for a reader mounted without its list (readerOnly): everything that
// steps through the list or closes the reader with its row derives from this.
const filteredEmails = computed(() => {
  if (props.readerOnly) return []
  switch (activeFilter.value) {
    case 'screening':
      return store.screeningEmails
    case 'blocked':
      return store.blockedEmails
    case 'starred':
      return store.starredEmails
    case 'label':
      return isFeed.value
        ? store.labelEmails.filter((email) => !email.isSent && isFromToday(email))
        : store.labelEmails
    case 'sent':
      return store.sentEmails
    case 'spam':
      return store.spamEmails
    case 'snoozed':
      return store.snoozedEmails
    case 'done':
      return store.doneEmails
    default:
      return activeTab.value
        ? inboxEmails.value.filter((e) => emailInTab(e, activeTab.value))
        : inboxEmails.value
  }
})

const headerTitle = computed(() => {
  if (isFeed.value) return 'The Feed'
  if (activeFilter.value === 'label') return route.query.label
  return FILTER_META[activeFilter.value]?.title
})

// Paper Trail is a label folder with its own icon and empty state.
const isPaperTrail = computed(
  () => activeFilter.value === 'label' && route.query.label === PAPER_TRAIL_LABEL,
)

const headerIcon = computed(() => {
  if (isFeed.value) return 'auto_stories'
  return isPaperTrail.value ? 'receipt_long' : FILTER_META[activeFilter.value]?.icon
})

const headerIconStyle = computed(() => {
  if (activeFilter.value !== 'label' || isFeed.value) return undefined
  const label = store.allLabels.find((l) => l.name === route.query.label)
  return label ? { color: label.color } : undefined
})

const emptyText = computed(() => {
  if (isFeed.value) return 'No newsletters today.'
  return isPaperTrail.value
    ? 'No receipts or confirmations yet.'
    : (FILTER_META[activeFilter.value]?.emptyText ?? '')
})

const emailHasAiSummary = (email) => {
  const threadId = store.messageBodies.get(email.id)?.threadId
  return Boolean(email.hasAiSummary || (threadId && store.threadSummaries.get(threadId)))
}

const showInboxZero = computed(
  () =>
    !activeFilter.value &&
    !store.activeSearchQuery &&
    !inboxEmails.value.length &&
    !store.hasMoreEmails &&
    !store.isRefreshing,
)

const showLoadMore = computed(() => {
  if (store.activeSearchQuery) return false
  if (activeFilter.value === 'screening') return store.hasMoreScreening
  if (activeFilter.value === 'blocked') return store.hasMoreBlocked
  if (activeFilter.value === 'sent') return store.hasMoreSent
  if (activeFilter.value === 'spam') return store.hasMoreSpam
  if (activeFilter.value === 'snoozed') return store.hasMoreSnoozed
  if (activeFilter.value === 'starred') return store.hasMoreStarred
  // The label list is newest first, so The Feed has more of today's mail to
  // fetch only while the oldest loaded row is itself from today.
  if (isFeed.value) return store.hasMoreLabel && isFromToday(store.labelEmails.at(-1))
  if (activeFilter.value === 'label') return store.hasMoreLabel
  if (activeFilter.value === 'done') return false // Done uses the pager below
  return store.hasMoreEmails
})

// Done is a page-replacement archive (Newer/Older), not an append list.
const showDonePager = computed(
  () => activeFilter.value === 'done' && (store.donePageIndex > 0 || store.doneHasNext),
)

const isLoadingMore = computed(() => {
  if (activeFilter.value === 'screening') return store.isScreeningRefreshing
  if (activeFilter.value === 'blocked') return store.isBlockedRefreshing
  if (activeFilter.value === 'sent') return store.isSentRefreshing
  if (activeFilter.value === 'spam') return store.isSpamRefreshing
  if (activeFilter.value === 'snoozed') return store.isSnoozedRefreshing
  if (activeFilter.value === 'starred') return store.isStarredRefreshing
  if (activeFilter.value === 'label') return store.isLabelRefreshing
  if (activeFilter.value === 'done') return store.isDoneRefreshing
  return store.isRefreshing
})

function loadMore() {
  if (['screening', 'blocked'].includes(activeFilter.value))
    store.loadMoreFolder(activeFilter.value)
  else if (activeFilter.value === 'sent') store.loadMoreSentEmails()
  else if (activeFilter.value === 'spam') store.loadMoreSpamEmails()
  else if (activeFilter.value === 'snoozed') store.loadMoreSnoozedEmails()
  else if (activeFilter.value === 'starred') store.loadMoreStarredEmails()
  else if (activeFilter.value === 'label') store.loadMoreLabelEmails()
  else store.loadMoreEmails()
}

const emailGroups = computed(() => {
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const DAY = 24 * 60 * 60 * 1000
  const group = (label, emails) => ({ label, emails })

  // Search results are ranked by relevance server-side; keep them as one flat
  // group so the date bucketing below doesn't reorder them into Today/Earlier.
  if (store.activeSearchQuery) {
    return filteredEmails.value.length ? [group('Results', filteredEmails.value)] : []
  }

  if (activeFilter.value === 'snoozed') {
    const choices = scheduleChoices(now)
    const sameLocalDay = (left, right) =>
      left.getFullYear() === right.getFullYear() &&
      left.getMonth() === right.getMonth() &&
      left.getDate() === right.getDate()
    const groups = new Map()
    const byScheduledFor = [...filteredEmails.value].sort(
      (left, right) => new Date(left.scheduledFor) - new Date(right.scheduledFor),
    )

    for (const email of byScheduledFor) {
      const scheduledFor = new Date(email.scheduledFor)
      const choice = choices.find(({ date }) => sameLocalDay(date, scheduledFor))
      const label =
        choice?.label ??
        scheduledFor.toLocaleDateString('en-GB', {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
        })
      if (!groups.has(label)) groups.set(label, [])
      groups.get(label).push(email)
    }

    return [...groups].map(([label, emails]) => group(label, emails))
  }

  // The Done archive groups by calendar day; the store's pager guarantees a
  // day never spans two pages, so each group is always complete.
  if (activeFilter.value === 'done') {
    const groups = new Map()
    for (const email of filteredEmails.value) {
      const sentAt = new Date(email.sentAt)
      const label =
        sentAt.getTime() >= startOfToday
          ? 'Today'
          : sentAt.getTime() >= startOfToday - DAY
            ? 'Yesterday'
            : sentAt.toLocaleDateString('en-GB', {
                weekday: 'long',
                day: 'numeric',
                month: 'long',
                ...(sentAt.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
              })
      if (!groups.has(label)) groups.set(label, [])
      groups.get(label).push(email)
    }
    return [...groups].map(([label, emails]) => group(label, emails))
  }

  const today = []
  const dueToday = []
  const yesterday = []
  const lastSevenDays = []
  const earlier = []
  for (const email of filteredEmails.value) {
    if (!activeFilter.value && !store.activeSearchQuery && isDueNow(email, now)) {
      dueToday.push(email)
      continue
    }
    const sentAt = new Date(email.sentAt).getTime()
    if (sentAt >= startOfToday) today.push(email)
    else if (sentAt >= startOfToday - DAY) yesterday.push(email)
    else if (sentAt >= startOfToday - 7 * DAY) lastSevenDays.push(email)
    else earlier.push(email)
  }
  const groups = []
  if (dueToday.length) groups.push(group('Due Today', dueToday))
  if (today.length) groups.push(group('Today', today))
  if (yesterday.length) groups.push(group('Yesterday', yesterday))
  if (lastSevenDays.length) groups.push(group('Last seven days', lastSevenDays))
  if (earlier.length) groups.push(group('Earlier', earlier))
  return groups
})

const mailList = ref(null)

// Two-finger trackpad swipes over the list move between the category tabs,
// the list following the fingers like side-by-side pages. Only the list opts
// out of the browser's back/forward swipe; it works as usual elsewhere.
function neighbourTab(direction) {
  const tabs = inboxTabs.value
  const index = tabs.findIndex((tab) => tab.id === activeTab.value)
  return index === -1 ? null : (tabs[index + direction] ?? null)
}
const { style: swipeStyle } = useSwipeTabs(() => mailList.value?.$el, {
  enabled: () => showInboxTabs.value && inboxTabs.value.length > 1,
  canGo: (direction) => Boolean(neighbourTab(direction)),
  go: (direction) => {
    const tab = neighbourTab(direction)
    if (tab) store.setInboxTab(tab.id)
  },
})
const virtualMailRows = computed(() =>
  emailGroups.value.flatMap((group) => [
    { key: `group:${group.label}`, kind: 'group', group },
    ...(isGroupOpen(group.label)
      ? group.emails.map((email) => ({ key: `email:${email.id}`, kind: 'email', email }))
      : []),
  ]),
)
// A first guess until VirtualList measures the row: a row with a preview
// line under its subject is taller than one without.
const estimateMailRow = (row) => {
  if (row.kind === 'group') return 56
  return row.email.preview ? 58 : 40
}

const flatEmails = computed(() => emailGroups.value.flatMap((g) => g.emails))

// The current row of the list: the one the Up/Down keys have moved to, the
// one last opened, or the one keyboard focus landed on. Enter opens it and
// Space ticks it. Kept by id, so a row that leaves the list simply stops
// being highlighted and the next press starts from the top (or bottom) again.
const highlightedId = ref(null)

// Gives the highlighted row keyboard focus (scrolled into the window first),
// so Enter and Space reach the row itself rather than a tab, day header or
// row clicked earlier, which would otherwise keep the keys.
function focusHighlightedRow() {
  if (highlightedId.value === null) return
  mailList.value?.focusKey(`email:${highlightedId.value}`)
}

// A row gaining focus (Tab, or a click on it or a control inside it) becomes
// the highlighted one, so Up and Down continue from it.
function onListFocusIn(event) {
  const key = event.target?.closest?.('[data-virtual-key]')?.dataset.virtualKey
  const row = key ? virtualMailRows.value.find((candidate) => candidate.key === key) : null
  if (row?.kind === 'email') highlightedId.value = row.email.id
}

// Moves the highlight, and focus with it, one email up or down among the rows
// on show (a collapsed day's emails are skipped), stopping at either end.
function moveHighlight(step) {
  const emails = virtualMailRows.value.filter((row) => row.kind === 'email')
  if (!emails.length) return
  const index = emails.findIndex((row) => row.email.id === highlightedId.value)
  const next =
    index === -1
      ? step > 0
        ? 0
        : emails.length - 1
      : Math.min(Math.max(index + step, 0), emails.length - 1)
  highlightedId.value = emails[next].email.id
  focusHighlightedRow()
}

// Opens the email before or after the open one among the rows on show (a
// collapsed day's emails are skipped), stopping at either end. The highlight
// follows the open email (see the openEmailId watcher), so closing the reader
// leaves it on the email last read.
function openAdjacentEmail(step) {
  const emails = virtualMailRows.value.filter((row) => row.kind === 'email')
  const index = emails.findIndex((row) => row.email.id === openEmail.value?.id)
  const next = index === -1 ? null : emails[index + step]
  if (next) openReader(next.email)
}

// Separated from emailGroups so a single email's unread toggle only
// recomputes these counts, not the entire grouping cascade (flatEmails,
// selectedEmails, openIndex).
const groupUnreadCounts = computed(() => {
  const counts = {}
  for (const g of emailGroups.value) {
    counts[g.label] = g.emails.filter((e) => e.unread).length
  }
  return counts
})

// Explicit toggles override the defaults, including for the first available group.
const groupOpenOverrides = ref(new Map())

function isGroupOpen(label) {
  // Search results and filtered views always show expanded; the accordion
  // applies to browsing the full inbox.
  if (store.activeSearchQuery || activeFilter.value) return true
  return (
    groupOpenOverrides.value.get(label) ??
    (label === emailGroups.value[0]?.label || label === 'Due Today' || label === 'Today')
  )
}

function toggleGroup(label) {
  groupOpenOverrides.value = new Map(groupOpenOverrides.value).set(label, !isGroupOpen(label))
}

function toggleStar(email) {
  store.toggleStar(email)
}

function toggleUnread(email) {
  store.setUnread(email, !email.unread)
}

// Marks every unread email of one day group as read (each persists via the
// store's optimistic per-email setUnread, which reverts on failure).
function markGroupRead(group) {
  for (const email of group.emails.filter((e) => e.unread)) {
    store.setUnread(email, false)
  }
}

function removeEmail(email) {
  store.archiveEmail(email)
}

// --- Multi-select (row checkboxes) ---
// Local view state: ids picked via the row checkboxes. selectedEmails maps
// them back through the visible list, so ids that leave the list (archived,
// filtered away) drop out on their own.
const selectedIds = ref(new Set())

const selectedEmails = computed(() => flatEmails.value.filter((e) => selectedIds.value.has(e.id)))

function isSelected(email) {
  return selectedIds.value.has(email.id)
}

function toggleSelect(email) {
  const next = new Set(selectedIds.value)
  if (next.has(email.id)) next.delete(email.id)
  else next.add(email.id)
  selectedIds.value = next
}

function clearSelection() {
  selectedIds.value = new Set()
}

// A selection belongs to the list it was made in: switching tab or filter
// drops it, so bulk shortcuts never act on rows the user can no longer see.
watch([activeFilter, activeTab], clearSelection)

function markSelectedDone() {
  const emails = [...selectedEmails.value]
  const undoActions = []
  const batchWrite = emails.length
    ? store.sendMessagesPatch(
        emails.map((email) => email.id),
        {
          is_archived: true,
          is_unread: false,
        },
      )
    : Promise.resolve()
  const persist = (email, changes) =>
    changes.is_archived === true ? batchWrite : store.updateMessage(email.id, changes)
  for (const email of emails) {
    store.archiveEmail(email, false, undoActions, persist)
  }
  clearSelection()
  store.notify(
    `${emails.length} ${emails.length === 1 ? 'email' : 'emails'} marked done.`,
    'info',
    {
      label: 'Undo',
      run: () => Promise.all(undoActions.toReversed().map((undo) => undo())),
    },
  )
}

// Stars the whole selection; if every selected email is already starred the
// action unstars them instead (same flip semantics as the row star).
async function starSelected() {
  const emails = [...selectedEmails.value]
  const target = !emails.every((e) => e.starred)
  const changed = emails.filter((email) => email.starred !== target)
  if (!changed.length) return clearSelection()
  const applyStar = (email, starred) => {
    email.starred = starred
    if (['held', 'blocked'].includes(email.screeningStatus)) return
    store.adjustStarredCount(starred ? 1 : -1)
    if (store.isStarredLoaded) {
      const index = store.starredEmails.findIndex((item) => item.id === email.id)
      if (starred && index === -1) store.starredEmails.unshift(email)
      else if (!starred && index > -1) store.starredEmails.splice(index, 1)
    }
  }
  for (const email of changed) {
    applyStar(email, target)
  }
  try {
    await store.sendMessagesPatchSerialized(
      changed.map((email) => email.id),
      { is_starred: target },
    )
  } catch {
    for (const email of changed) {
      applyStar(email, !target)
    }
    store.notify('Failed to update starred state.', 'error')
  }
  clearSelection()
}

// Marks every selected email as read.
async function markSelectedRead() {
  const emails = [...selectedEmails.value].filter((email) => email.unread)
  const traditionalIds = new Set(store.traditionalEmails.map((item) => item.id))
  for (const email of emails) {
    email.unread = false
    if (traditionalIds.has(email.id) && isInboxRow(store, email))
      store.unreadInboxCount = Math.max(0, store.unreadInboxCount - 1)
  }
  let succeeded = true
  try {
    if (emails.length)
      await store.sendMessagesPatchSerialized(
        emails.map((email) => email.id),
        { is_unread: false },
      )
  } catch {
    succeeded = false
    for (const email of emails) {
      email.unread = true
      if (traditionalIds.has(email.id) && isInboxRow(store, email)) store.unreadInboxCount++
    }
    store.notify('Failed to mark messages as read.', 'error')
  }
  clearSelection()
  if (succeeded) store.notify('Marked as read.')
}

// Soft-deletes every selected email.
function deleteSelected() {
  const emails = [...selectedEmails.value]
  const undoActions = []
  const batchWrite = emails.length
    ? store.sendMessagesPatch(
        emails.map((email) => email.id),
        { is_deleted: true },
      )
    : Promise.resolve()
  const persist = (email, changes) =>
    changes.is_deleted === true ? batchWrite : store.updateMessage(email.id, changes)
  for (const email of emails) {
    store.deleteEmail(email, false, undoActions, persist)
  }
  clearSelection()
  store.notify(`${emails.length} ${emails.length === 1 ? 'email' : 'emails'} deleted.`, 'info', {
    label: 'Undo',
    run: () => Promise.all(undoActions.toReversed().map((undo) => undo())),
  })
}

// Accept or Block every sender selected in New senders. One decision per
// domain is enough: it covers the other addresses on that domain (reported
// back as related), so those are skipped.
const senders = useSendersStore()
// The sender/release action in flight, or null.
const decidingSenders = ref(null)

async function restoreSelectedMessage() {
  if (decidingSenders.value || selectedEmails.value.length !== 1) return
  const email = selectedEmails.value[0]
  decidingSenders.value = 'restore'
  try {
    if (
      await senders.update({
        action: 'restore',
        address: normalizeSender(email.address),
        messageId: email.id,
      })
    ) {
      clearSelection()
      await store.refreshSenderMail()
      store.notify('Message restored without accepting its sender.')
    } else store.notify(senders.error || 'Could not restore this message.', 'error')
  } finally {
    decidingSenders.value = null
  }
}

async function decideSelectedSenders(action) {
  if (decidingSenders.value) return
  const snapshot = [...selectedEmails.value]
  const firstEmailByAddress = new Map()
  for (const email of snapshot) {
    const address = normalizeSender(email.address)
    if (address && !firstEmailByAddress.has(address)) firstEmailByAddress.set(address, email.id)
  }
  decidingSenders.value = action
  const covered = new Set()
  let decided = 0
  let failed = 0
  try {
    for (const [address, messageId] of firstEmailByAddress) {
      if (covered.has(address)) continue
      if (await senders.update({ action, address, messageId })) {
        decided++
        covered.add(address)
        for (const related of senders.lastRelated) covered.add(related)
      } else failed++
    }
    // Approving mail counts as reading it: the accepted emails reach the
    // inbox already read instead of arriving there as new unread mail. The
    // PATCHes settle before the reload so it can't fetch them unread again.
    if (action === 'accept') {
      await Promise.all(
        snapshot
          .filter((email) => covered.has(normalizeSender(email.address)))
          .map((email) => store.setUnread(email, false)),
      )
    }
    clearSelection()
    await store.refreshSenderMail()
  } finally {
    decidingSenders.value = null
  }
  const verb = action === 'block' ? 'Blocked' : 'Accepted'
  const noun = (count) => `${count} ${count === 1 ? 'sender' : 'senders'}`
  if (!failed) store.notify(`${verb} ${noun(decided)}.`)
  else
    store.notify(
      `${verb} ${noun(decided)}; ${noun(failed)} could not be changed. ${senders.error}`.trim(),
      'error',
    )
}

// Accept or Block the sender of the held email open in the reader (mail
// waiting in New senders). The decision clears that sender's held mail from
// the list; like Done, the reader then moves on to the next email still
// waiting for review (the one that took its place, else the new last one).
const decidingOpenSender = ref(null)

async function decideOpenSender(action) {
  const email = openEmail.value
  if (!email || decidingOpenSender.value || decidingSenders.value) return
  const address = normalizeSender(email.address)
  decidingOpenSender.value = action
  try {
    if (!(await senders.update({ action, address, messageId: email.id }))) {
      store.notify(senders.error || 'Could not change this sender.', 'error')
      return
    }
    const verb = action === 'block' ? 'Blocked' : 'Accepted'
    // A domain decision also moves other senders' held mail on that domain;
    // say so, as those emails leave the list too.
    const related = senders.lastRelated
    const also = related.length
      ? ` Also ${verb.toLowerCase()} ${related.join(', ')} on the same domain.`
      : ''
    store.notify(`${verb} ${address}.${also}`)
    // Opening marked it read already; approving it keeps it so even if the
    // user flagged it unread again before deciding.
    if (action === 'accept') await store.setUnread(email, false)
    const reviewing = activeFilter.value === 'screening'
    const index = openIndex.value
    await store.refreshSenderMail()
    if (!reviewing || activeFilter.value !== 'screening') return
    const remaining = flatEmails.value
    const next = remaining[Math.max(index, 0)] ?? remaining[remaining.length - 1]
    if (next) openReader(next)
  } finally {
    decidingOpenSender.value = null
  }
}

// Applies a label to every selected email. Unlike toggleTag (which toggles),
// bulk-label always adds because the selection may be a mix.
const bulkLabelOpen = ref(false)
const bulkCategoryOpen = ref(false)

function toggleBulkLabelMenu() {
  bulkCategoryOpen.value = false
  bulkLabelOpen.value = !bulkLabelOpen.value
}

function toggleBulkCategoryMenu() {
  bulkLabelOpen.value = false
  bulkCategoryOpen.value = !bulkCategoryOpen.value
}

async function labelSelected(label) {
  const emails = [...selectedEmails.value]
  const changed = emails.filter(
    (email) => !(email.labels || []).some((item) => item.name === label.name),
  )
  bulkLabelOpen.value = false
  try {
    if (changed.length)
      await store.sendMessagesPost(
        changed.map((email) => email.id),
        'add_label',
        { label_id: label.id },
      )
    for (const email of changed) {
      email.labels = [
        ...(email.labels || []),
        { name: label.name, color: label.color, kind: label.kind },
      ]
    }
    store.notify(`Label "${label.name}" applied.`)
  } catch {
    store.notify('Failed to update tags.', 'error')
  }
  clearSelection()
}

async function categorySelected(category) {
  const emails = [...selectedEmails.value]
  bulkCategoryOpen.value = false
  let changed = 0
  try {
    if (emails.length) {
      const result = await store.sendMessagesPatch(
        emails.map((email) => email.id),
        {
          category_id: category?.id ?? null,
        },
      )
      const changedIdSet = new Set(result.queued ? emails.map((email) => email.id) : result.ids)
      changed = result.queued ? emails.length : result.updated
      for (const list of [
        store.traditionalEmails,
        store.starredEmails,
        store.labelEmails,
        store.sentEmails,
        store.spamEmails,
        store.snoozedEmails,
        store.doneEmails,
        store.screeningEmails,
        store.blockedEmails,
      ]) {
        for (const email of list) {
          if (changedIdSet.has(email.id)) email.category = category ?? null
        }
      }
    }
  } catch {
    store.notify('Failed to update category.', 'error')
  }
  clearSelection()
  if (changed) {
    store.notify(
      category
        ? `Category "${category.name}" applied to ${changed} ${changed === 1 ? 'email' : 'emails'}.`
        : `Category cleared from ${changed} ${changed === 1 ? 'email' : 'emails'}.`,
    )
  }
}

const bulkScheduleOpen = ref(false)
const readerScheduleOpen = ref(false)
const readerFollowUpOpen = ref(false)
const replyFollowUpOpen = ref(false)
const readerTagOpen = ref(false)
const readerCategoryOpen = ref(false)
// The reader's overflow ("More") menu. Its "Remind me", "Add label" and "Set
// category" items hand off to the follow-up, label and category menus, which
// open in its place.
const readerMoreOpen = ref(false)

function openReaderCategoryMenu() {
  readerMoreOpen.value = false
  readerTagOpen.value = false
  readerCategoryOpen.value = true
}

function toggleReaderMoreMenu() {
  readerTagOpen.value = false
  readerCategoryOpen.value = false
  readerFollowUpOpen.value = false
  readerMoreOpen.value = !readerMoreOpen.value
}

function openReaderTagMenu() {
  readerMoreOpen.value = false
  readerCategoryOpen.value = false
  readerTagOpen.value = true
}

function openReaderFollowUpMenu() {
  readerMoreOpen.value = false
  readerFollowUpOpen.value = true
}
// Depends on the menus' open flags so the presets recompute from the current
// clock each time a menu opens — with no reactive deps this cached its
// "Later today"/"Tomorrow" dates once at mount for the whole session.
const scheduleOptions = computed(() =>
  bulkScheduleOpen.value ||
  readerScheduleOpen.value ||
  readerFollowUpOpen.value ||
  replyFollowUpOpen.value
    ? scheduleChoices()
    : [],
)

// Reader tag menu: whether a palette label is already on the open email (matched
// by name, since the email's labels carry name/color/kind but not id).
function isLabelApplied(label) {
  return openEmail.value?.labels?.some((l) => l.name === label.name) ?? false
}

function toggleTag(label) {
  store.toggleMessageLabel(openEmail.value, label)
}

function chooseOpenCategory(category) {
  readerCategoryOpen.value = false
  store.setMessageCategory(openEmail.value, category)
}

async function scheduleSelected(choice) {
  const emails = [...selectedEmails.value]
  const undoActions = []
  bulkScheduleOpen.value = false
  clearSelection()
  const scheduledFor = choice.date.toISOString()
  const batchWrite = emails.length
    ? store.sendMessagesPatch(
        emails.map((email) => email.id),
        { scheduled_for: scheduledFor },
      )
    : Promise.resolve()
  const persist = (email, changes) =>
    changes.scheduled_for === scheduledFor ? batchWrite : store.updateMessage(email.id, changes)
  const results = await Promise.all(
    emails.map((email) =>
      store.scheduleEmail(email, scheduledFor, choice.label, false, undoActions, persist),
    ),
  )
  const scheduledCount = results.filter(Boolean).length
  if (scheduledCount) {
    store.notify(
      `${scheduledCount} ${scheduledCount === 1 ? 'email' : 'emails'} scheduled for ${choice.label}.`,
      'info',
      {
        label: 'Undo',
        run: () => Promise.all(undoActions.toReversed().map((undo) => undo())),
      },
    )
  }
}

// --- Reading panel (open-email state lives in the store so the command
// palette can act on it globally) ---
const openEmail = computed(() => store.openEmail)
// The open email is what 'b' pins to the bucket, with the folder it is open
// in so the bucket's row can load that folder and find it again.
const openEmailItem = computed(() =>
  emailBucketItem(openEmail.value, {
    folder: activeFilter.value ?? '',
    label: activeFilter.value === 'label' ? String(route.query.label ?? '') : '',
  }),
)
useBucketCandidate(() => openEmailItem.value)

// The reader no longer renders sender controls, but still needs the sender
// decision so accepted mail can reveal remote images.
watch(
  [() => openEmail.value?.address, () => senders.ownerSub],
  ([address]) => {
    if (address) void senders.lookup(address)
  },
  { immediate: true },
)

// The AI Inbox's triage rows link here as /inbox?open=<message id>. The list
// is usually still in flight when the route lands, so this waits for the email
// to arrive rather than giving up on the first miss. Each id opens once, so
// closing the reader does not immediately reopen it; a tab in the window dock
// asks again (emailOpenRequests) to bring its email back.
const requestedEmailId = computed(() => (route.query.open ? String(route.query.open) : ''))
const dockedLink = computed(() =>
  store.dockTabs.find((tab) => tab.item?.meta?.linked && tab.item.id === requestedEmailId.value),
)
let openedFromRoute = ''

// Dock storage carries only metadata. Rehydrate a linked message by id when
// the tab is restored after a reload and no mailbox holds the row.
async function restoreLinkedEmail(tab) {
  const controller = new AbortController()
  onWatcherCleanup(() => controller.abort())
  const { signal } = controller
  const generation = store.composeGeneration
  const previous = store.openEmailId
  const current = () =>
    !signal.aborted && generation === store.composeGeneration && previous === store.openEmailId
  try {
    const [{ loadListedEmails }, headers] = await Promise.all([
      import('../lib/assistantChat'),
      store.authHeaders(),
    ])
    if (!current()) return
    const [row] = await loadListedEmails([tab.item.id], headers, signal)
    if (!current()) return
    if (row?.id !== tab.item.id) throw new Error('Missing linked message')
    tab.linkedEmail = mapEmailRow(row)
  } catch {
    if (current()) store.notify('Could not reopen this message. Try again.', 'error')
  }
}

watch(
  [
    requestedEmailId,
    () => store.emailById(requestedEmailId.value) ?? dockedLink.value?.linkedEmail,
    () => store.emailOpenRequests,
    dockedLink,
  ],
  ([id, email, requests, tab], [, , previousRequests] = []) => {
    if (!id || requests !== previousRequests) openedFromRoute = ''
    if (!id || openedFromRoute === id) return
    if (!email) {
      if (tab) void restoreLinkedEmail(tab)
      return
    }
    openedFromRoute = id
    // A docked commitment has no inbox tab of its own.
    if (tab) {
      store.openReader(email, { linked: true })
      return
    }
    // A linked email outside the saved tab would be closed again as soon as
    // the list settles, so move to a tab that holds it first.
    if (activeTab.value && !emailInTab(email, activeTab.value)) {
      const home = inboxTabs.value.find((tab) => emailInTab(email, tab.id))
      if (home) store.setInboxTab(home.id)
    }
    store.openReader(email)
  },
  { immediate: true },
)
const openEmailCalendarSuggestion = computed(() =>
  detectCalendarSuggestion(
    openEmail.value
      ? {
          ...openEmail.value,
          body: store.openEmailText,
          calendarInvite: store.openEmailCalendarInvite,
        }
      : null,
  ),
)
const openEmailCalendarSuggestionLabel = computed(() =>
  formatCalendarSuggestion(openEmailCalendarSuggestion.value),
)
// A calendar invitation addressed to this mailbox gets its own card with
// Accept / Maybe / Decline (InvitationCard.vue, loaded when one is open).
// Answering one also files it on the calendar, so the plain "Add to calendar"
// offer above is kept only for invitations Cookie cannot answer (sent to
// another address, say). The payload is the Worker's own; the card parses it.
const openEmailInvitation = computed(() => store.openEmailCalendarInvitation)
const showCalendarSuggestion = computed(
  () =>
    Boolean(openEmailCalendarSuggestion.value) &&
    !(
      openEmailInvitation.value?.can_reply === true ||
      openEmailInvitation.value?.status === 'cancelled'
    ),
)
const invitationSending = ref('')
const invitationError = ref('')
async function respondToOpenInvitation(response) {
  const invitation = openEmailInvitation.value
  if (!invitation || invitationSending.value) return
  const messageId = openEmail.value?.id
  invitationSending.value = response
  invitationError.value = ''
  const result = await store.respondToInvitation(invitation.id, response)
  // The reader may have moved to another email while the reply was sent.
  if (openEmail.value?.id !== messageId) return
  invitationSending.value = ''
  // Null when the account changed under a lazy load: nothing was sent.
  invitationError.value = result?.ok === false ? result.error : ''
}
function goToInvitationEvent(event) {
  router.push({ name: 'calendar', query: { date: event.date, event: event.id } })
}
watch(
  () => openEmail.value?.id ?? null,
  () => {
    invitationSending.value = ''
    invitationError.value = ''
  },
)
// The calendar's events on the suggested day, so the reader can tell an event
// that was already added (offer to go to it) from one that was not (offer to
// add it). Fetched each time an email with a suggestion opens, since the
// calendar can change elsewhere between reads. Adding waits for the check so
// a quick click cannot duplicate an event the response is about to reveal; a
// failed or Google-partial load ends the check and leaves the add offer.
// When Calendar remembers which event it made from this email
// (lib/emailCalendarEvents.js), the window widens to that event's day so a
// moved or renamed entry still counts.
const suggestionDayEvents = ref([])
const suggestionRemembered = ref(null)
const suggestionDayChecking = ref(false)
let suggestionDayRequest = 0
async function loadSuggestionDayEvents(messageId, date) {
  const seq = ++suggestionDayRequest
  suggestionDayEvents.value = []
  suggestionRemembered.value = null
  suggestionDayChecking.value = Boolean(date)
  if (!date) return
  const remembered = rememberedEmailCalendarEvent(messageId)
  const range = emailCalendarEventRange({ date }, remembered)
  const session = calendarSession()
  try {
    const headers = await store.authHeaders()
    if (seq !== suggestionDayRequest || !isCalendarSessionCurrent(session)) return
    const response = await fetch(calendarEventsUrl(range.from, range.to), { headers })
    if (!response.ok) throw new Error('Calendar unavailable')
    const body = await response.json()
    if (seq !== suggestionDayRequest || !isCalendarSessionCurrent(session)) return
    suggestionDayEvents.value = Array.isArray(body.events) ? body.events : []
    suggestionRemembered.value = remembered
  } catch {
    // Mail reading must not depend on the calendar being reachable.
  } finally {
    if (seq === suggestionDayRequest) suggestionDayChecking.value = false
  }
}
watch(
  () => [openEmail.value?.id ?? null, openEmailCalendarSuggestion.value?.date ?? null],
  ([id, date]) => void loadSuggestionDayEvents(id, date),
  { immediate: true },
)
const openEmailCalendarEvent = computed(() =>
  findEmailCalendarEvent(suggestionDayEvents.value, {
    suggestion: openEmailCalendarSuggestion.value,
    remembered: suggestionRemembered.value,
  }),
)
// Sanitized-and-sandboxed HTML rendering is driven by the on-demand body
// fetch; null until it lands (reader shows body_text meanwhile) or when the
// message has no HTML body (permanent text fallback).
const openEmailHtml = computed(() => store.openEmailHtml)
// The open email's conversation, latest first: the open message is the
// always-expanded anchor and every other message is a collapsed card that
// expands in place to its full body (ThreadMessage.vue). Until the body fetch
// lands, or when the message is alone in its thread, only the open card
// renders. Expanded state resets per open so a previous conversation's
// never leaks.
const conversation = computed(() => store.openEmailConversation)
const expandedThreadIds = ref(new Set())
watch(
  () => store.openEmailId,
  () => {
    expandedThreadIds.value = new Set()
  },
)
// New messages open expanded, up to a handful: each loads its full body.
const MAX_CHANGES_EXPANDED = 5
const { changedMessages, changesOnly } = useThreadChanges({
  onOpen(changed) {
    const ids = changed.map((message) => message.id).filter((id) => id !== store.openEmailId)
    expandedThreadIds.value = new Set(ids.slice(0, MAX_CHANGES_EXPANDED))
  },
})
// The changes plus the open message, which always shows.
const changedItems = computed(() =>
  conversation.value.filter(
    (message) => message.id === store.openEmailId || changedMessages.value.includes(message),
  ),
)
const hasUnchangedMessages = computed(
  () => changedMessages.value.length > 0 && changedItems.value.length < conversation.value.length,
)
const conversationItems = computed(() => {
  if (!conversation.value.length) return [{ id: store.openEmailId }]
  return hasUnchangedMessages.value && changesOnly.value ? changedItems.value : conversation.value
})
const threadCountLabel = computed(() => {
  const changed = changedMessages.value.length
  if (!changed) return `${conversation.value.length} messages`
  return `${changed} new ${changed === 1 ? 'message' : 'messages'} since you last read this`
})
const collapsibleThreadIds = computed(() =>
  conversationItems.value.map((message) => message.id).filter((id) => id !== store.openEmailId),
)
const allThreadExpanded = computed(
  () =>
    collapsibleThreadIds.value.length > 0 &&
    collapsibleThreadIds.value.every((id) => expandedThreadIds.value.has(id)),
)
function toggleThreadMessage(id) {
  const next = new Set(expandedThreadIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expandedThreadIds.value = next
}
function toggleAllThreadMessages() {
  expandedThreadIds.value = allThreadExpanded.value
    ? new Set()
    : new Set(collapsibleThreadIds.value)
}

// The open email's attachments. Private Blob URLs stay server-side; legacy
// metadata-only rows remain inert while stored attachments become buttons.
const openEmailAttachments = computed(() => store.openEmailAttachments)

// RFC header metadata wins. When it is confirmed absent, EmailBody may supply
// a validated manual link discovered in the rendered message content.
const contentUnsubscribe = ref(null)
const openEmailUnsubscribe = computed(
  () => store.openEmailUnsubscribe ?? (store.isOpenBodyResolved ? contentUnsubscribe.value : null),
)
const isUnsubscribed = computed(() => store.openEmailUnsubscribed)
const isUnsubscribing = computed(() => store.unsubscribingId === store.openEmailId)
const hasUnsubscribeFailed = computed(() => store.openEmailUnsubscribeFailed)
const unsubscribeMenuLabel = computed(() => {
  if (hasUnsubscribeFailed.value) return 'AI Unsubscribe Failed'
  if (isUnsubscribing.value) return 'Unsubscribing\u2026'
  return isUnsubscribed.value ? 'Unsubscribed' : 'Unsubscribe from sender'
})
const openEmailSummary = computed(() => store.openEmailSummary)
const isSummarizing = computed(() => store.isOpenSummaryLoading)
const isReplyOpen = ref(false)
// Reply all addresses the sender plus everyone else on the To and Cc lines;
// the flag decides which recipient set the open reply box sends to.
const isReplyAll = ref(false)
const isAiReply = ref(false)
const savedReplyTo = ref(null)
// The reply's Cc line as typed or restored from a draft; null while it still
// follows the mode (the original's Cc list for Reply all, nobody for Reply).
const savedReplyCc = ref(null)
const replyBcc = ref('')
const savedReplySubject = ref(null)
// A refresh must not reopen a draft handed to the composer, sent, or discarded.
const handledReplyDrafts = new Set()
// The reply uses the same rich editor as compose: html is what gets sent
// (sanitized at the send boundary), the plain text mirrors it for validation
// and the text/plain part.
const replyHtml = ref('')
const replyTextPlain = ref('')
// The signature is added when the reply is sent rather than typed into the
// box, so AI drafts and autosaved drafts stay the message alone. The choice
// is remembered per account.
const includeReplySignature = ref(replySignatureEnabled(store.composeOwnerSub))
watch(
  () => store.composeOwnerSub,
  (owner) => {
    includeReplySignature.value = replySignatureEnabled(owner)
  },
)
function setIncludeReplySignature(event) {
  includeReplySignature.value = event.target.checked
  saveReplySignatureEnabled(store.composeOwnerSub, includeReplySignature.value)
}
const replySnippetPreviewOpen = ref(false)
const replyAvailabilityPreviewOpen = ref(false)
const replyAttachments = ref([])
const replyFollowUpAt = ref(null)
const isSendingReply = ref(false)
const isGeneratingReply = ref(false)
let replyGenerationSeq = 0
const replyEditorRef = ref(null)
const FOLLOW_UP_FMT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})
const replyFollowUpLabel = computed(() =>
  replyFollowUpAt.value ? FOLLOW_UP_FMT.format(new Date(replyFollowUpAt.value)) : 'Remind me',
)

const openEmailRecipientAddresses = computed(() =>
  (openEmail.value?.recipients?.to ?? [])
    .map((recipient) => recipient.address)
    .filter(Boolean)
    .join(', '),
)

const { user } = useAuth()

// Everyone a reply-all goes to, minus the signed-in account and any
// duplicates (case-insensitive): the sender and the To list are written to,
// and the Cc list stays on Cc.
const replyAllRecipients = computed(() => {
  const email = openEmail.value
  const lines = { to: [], cc: [] }
  if (!email) return lines
  const self = String(user.value?.email ?? '')
    .trim()
    .toLowerCase()
  const seen = new Set()
  const take = (line, candidates) => {
    for (const candidate of candidates ?? []) {
      const address = String(candidate?.address ?? '').trim()
      const key = address.toLowerCase()
      if (!address || key === self || seen.has(key)) continue
      seen.add(key)
      lines[line].push({ name: candidate.name || null, address })
    }
  }
  take('to', [{ name: email.sender, address: email.address }, ...(email.recipients?.to ?? [])])
  take('cc', email.recipients?.cc)
  // Mail needs someone on "to": with nobody left there, the Cc list moves up.
  return lines.to.length ? lines : { to: lines.cc, cc: [] }
})

// Reply all is only offered when it would reach more than one person; a
// one-to-one message has nobody to add beyond the sender.
const canReplyAll = computed(
  () => replyAllRecipients.value.to.length + replyAllRecipients.value.cc.length > 1,
)

const replyRecipients = computed(() => {
  const email = openEmail.value
  if (!email) return []
  return isReplyAll.value
    ? replyAllRecipients.value.to
    : [{ name: email.sender, address: email.address }]
})

const replyTo = computed(
  () =>
    savedReplyTo.value ?? replyRecipients.value.map((recipient) => recipient.address).join(', '),
)
const replyCc = computed({
  get: () =>
    savedReplyCc.value ??
    (isReplyAll.value
      ? replyAllRecipients.value.cc.map((recipient) => recipient.address).join(', ')
      : ''),
  set: (value) => {
    savedReplyCc.value = value
  },
})
const replyRecipientsValid = computed(() =>
  messageRecipientsValid(replyTo.value, replyCc.value, replyBcc.value),
)
const replyRecipientValues = computed(() =>
  snippetRecipientValues(replyTo.value, replyRecipients.value),
)
const unresolvedReplyFields = computed(() =>
  unresolvedSnippetFields(replyHtml.value, replyTextPlain.value),
)
const isReplySendDisabled = computed(
  () =>
    !isOnline.value ||
    isSendingReply.value ||
    isGeneratingReply.value ||
    replySnippetPreviewOpen.value ||
    replyAvailabilityPreviewOpen.value ||
    store.pendingAttachmentUploads > 0 ||
    !replyRecipientsValid.value ||
    !replyTextPlain.value.trim(),
)
const replySubject = computed(() => {
  if (savedReplySubject.value !== null) return savedReplySubject.value
  const subject = openEmail.value?.subject || ''
  return /^re:/i.test(subject) ? subject : `Re: ${subject}`
})

const replyHeading = computed(() => {
  if (savedReplyTo.value && savedReplyTo.value !== openEmail.value?.address)
    return `Reply to ${savedReplyTo.value}`
  const names = replyRecipients.value.map((recipient) => recipient.name || recipient.address)
  return `${isReplyAll.value ? 'Reply all to' : 'Reply to'} ${names.join(', ')}`
})

function openReader(email) {
  // Opening a message takes over from any text field it was launched from
  // (e.g. the search bar — result rows aren't focusable, so a click leaves
  // focus in the input). Release that focus so single-key shortcuts like 'd'
  // aren't swallowed as typing while the reader is open.
  const active = document.activeElement
  if (active?.closest?.('input, textarea, select, [contenteditable="true"]')) {
    active.blur()
  }

  // Auto-advance can cross from an expanded day into a collapsed one. Open
  // the destination group as well so the row behind the reader stays visible.
  if (!store.activeSearchQuery && !activeFilter.value) {
    const group = emailGroups.value.find(({ emails }) =>
      emails.some((candidate) => candidate.id === email.id),
    )
    if (group && !isGroupOpen(group.label)) {
      groupOpenOverrides.value = new Map(groupOpenOverrides.value).set(group.label, true)
    }
  }
  store.openReader(email)
}

function closeReader() {
  readerTagOpen.value = false
  readerMoreOpen.value = false
  store.closeReader()
}

// Puts the open email away as a tab in the window dock, to come back to
// while reading or writing something else.
function minimizeReader() {
  if (!openEmailItem.value) return
  const tab = emailDockTab(openEmailItem.value)
  const existing = store.dockTabs.find((entry) => entry.key === tab.key)
  if (store.linkedEmail) {
    tab.item.meta.linked = true
    tab.linkedEmail = openEmail.value
  }
  if (existing) Object.assign(existing, tab)
  else store.dockTabs.push(tab)
  closeReader()
}

// Reset reply state whenever the open email changes or closes, including
// changes made from outside this view (e.g. the command palette).
watch(
  () => store.openEmailId,
  (id) => {
    // Navigating away is not discarding: save what was typed, then start the
    // next email with a clean slate and a fresh draft row.
    if (pendingReplyDraft.value) {
      store.leaveReplyDraft(pendingReplyDraft.value)
      pendingReplyDraft.value = null
    }
    store.replyDraftId = null
    store.replyRecoveryId = null
    store.replySendIdentity = null
    store.replySessionId += 1
    replyGenerationSeq += 1
    isGeneratingReply.value = false
    isReplyOpen.value = false
    replySnippetPreviewOpen.value = false
    replyAvailabilityPreviewOpen.value = false
    isReplyAll.value = false
    isAiReply.value = false
    savedReplyTo.value = null
    savedReplyCc.value = null
    replyBcc.value = ''
    savedReplySubject.value = null
    replyHtml.value = ''
    replyTextPlain.value = ''
    // Attachments picked for the abandoned reply live on in its saved draft.
    replyAttachments.value = []
    replyFollowUpAt.value = null
    replyFollowUpOpen.value = false
    readerFollowUpOpen.value = false
    readerTagOpen.value = false
    readerMoreOpen.value = false
    contentUnsubscribe.value = null
    // The highlight follows the open email, so Up and Down continue from the
    // one last read once the reader closes. Fetch the full body on demand
    // (cached) for any open path, including the command palette.
    if (id) {
      highlightedId.value = id
      nextTick(() => mailList.value?.scrollToKey(`email:${id}`))
      store.fetchMessageBody(id).then(() => {
        if (store.openEmailId === id) store.ensureThreadSummary(store.openEmail)
      })
      store.loadDrafts({ silent: true })
    }
  },
)

watch(filteredEmails, (emails) => {
  // The initial inbox page can arrive after opening a commitment. Its
  // source need not be in the inbox or in the selected tab.
  if (store.linkedEmail && showInboxTabs.value) return
  if (openEmail.value && !emails.some((email) => email.id === openEmail.value.id)) {
    closeReader()
  }
})

const openIndex = computed(() => flatEmails.value.indexOf(openEmail.value))

// A linked message outside the list has no neighbour to advance to.
function advanceReader(index) {
  if (index < 0 || store.openEmailId) return
  const remaining = flatEmails.value
  const next = remaining[index] ?? remaining.at(-1)
  if (next) openReader(next)
}

// Runs an action that takes the open email out of the list and auto-advances
// the reader to the email that followed it (or the new last one when the
// removed email was last); the reader only closes when the list is now empty.
function removeOpenEmail(remove) {
  if (!openEmail.value) return
  const email = openEmail.value
  const index = openIndex.value
  remove(email)
  // Some lists keep the row (Starred, labels and search all show spam):
  // then the reader simply stays on it, without the read-marking a fresh
  // open would do.
  if (flatEmails.value.some((candidate) => candidate.id === email.id)) {
    store.openEmailId = email.id
    return
  }
  advanceReader(index)
}

function archiveOpenEmail() {
  removeOpenEmail(removeEmail)
}

// Report spam / Not spam for the open email. Spam leaves the inbox for the
// Spam folder (and vice versa), so the reader advances like Done does. In
// lists that show spam regardless (Starred, labels, search) the email stays
// put and the reader stays on it.
// Offered while classification put the open email in Important: a high
// priority or a category named Important (mail due now is Important because
// of its date, which "Not important" cannot change).
const canMarkNotImportant = computed(() => {
  const email = openEmail.value
  if (!email || email.isSent) return false
  return Boolean(email.isPriority) || store.importantCategoryIds.has(email.category?.id)
})

function markOpenEmailNotImportant() {
  readerMoreOpen.value = false
  if (openEmail.value) store.markNotImportant(openEmail.value)
}

function toggleOpenEmailSpam() {
  removeOpenEmail((email) => store.setSpam(email, !email.isSpam))
}

// The store marks the email done itself once the server confirms the
// unsubscribe (the AI tier can take minutes and can fail, so done is no
// longer assumed at click time).
function unsubscribeOpenEmail() {
  const email = openEmail.value
  if (!email) return
  store.unsubscribeEmail(email)
}

function unsubscribeFromContent() {
  if (openEmail.value) store.archiveEmail(openEmail.value)
}

function setContentUnsubscribe(target) {
  contentUnsubscribe.value = target
}

function addOpenEmailToCalendar() {
  if (!openEmailCalendarSuggestion.value) return
  // The message id rides along so Calendar can remember which email the
  // saved event came from (lib/emailCalendarEvents.js).
  store.requestCalendarNewEvent({
    ...openEmailCalendarSuggestion.value,
    sourceMessageId: openEmail.value.id,
  })
  router.push({ name: 'calendar' })
}

// Same link shape as the next-event chip: CalendarView opens the event's
// details on that day once its events have loaded.
function goToOpenEmailCalendarEvent() {
  const event = openEmailCalendarEvent.value
  if (!event) return
  router.push({ name: 'calendar', query: { date: event.date, event: event.id } })
}

function starOpenEmail() {
  if (!openEmail.value) return
  toggleStar(openEmail.value)
}

async function scheduleOpenEmail(choice) {
  if (!openEmail.value) return
  const email = openEmail.value
  const index = openIndex.value
  readerScheduleOpen.value = false
  const scheduled = await store.scheduleEmail(email, choice.date.toISOString(), choice.label)
  if (scheduled) advanceReader(index)
}

async function setOpenEmailFollowUp(choice) {
  if (!openEmail.value) return
  readerFollowUpOpen.value = false
  try {
    await store.setMessageFollowUp(openEmail.value, choice.date.toISOString())
    store.notify(`Reminder set for ${choice.label}.`)
  } catch (error) {
    console.error('Failed to set follow-up reminder:', error)
    store.notify('Failed to set reminder. The thread may already have a reply.', 'error')
  }
}

async function clearOpenEmailFollowUp() {
  if (!openEmail.value) return
  readerFollowUpOpen.value = false
  try {
    await store.setMessageFollowUp(openEmail.value, null)
    store.notify('Reminder cleared.')
  } catch (error) {
    console.error('Failed to clear follow-up reminder:', error)
    store.notify('Failed to clear reminder.', 'error')
  }
}

// Switching modes keeps any text already typed; only the recipient set
// changes. That includes the Cc line, which follows the mode again; asking
// for the mode the box is already in leaves a Cc typed by hand alone.
function openReply(all) {
  savedReplyTo.value = null
  if (isReplyAll.value !== all) savedReplyCc.value = null
  if (!isReplyOpen.value) store.replySessionId += 1
  isReplyAll.value = all
  isReplyOpen.value = true
  nextTick(() => replyEditorRef.value?.focus())
}

function replyToOpenEmail() {
  openReply(false)
}

function replyAllToOpenEmail() {
  openReply(true)
}

// The command palette raises reader actions through the store because the
// reply box and forward draft live here. Immediate so a request made before
// this view mounted (palette on another route) is honoured on arrival.
const readerActions = {
  reply: replyToOpenEmail,
  'reply-all': replyAllToOpenEmail,
  forward: forwardOpenEmail,
  snooze: scheduleOpenEmail,
}
watch(
  () => store.readerActionRequest,
  (request) => {
    if (!request) return
    store.readerActionRequest = null
    if (!openEmail.value) return
    readerActions[request.action]?.(request.payload)
  },
  { immediate: true },
)

// Opens ChatGPT in a new tab with the open email prefilled. Built from the
// body the reader already holds (no await) so the browser treats the new tab
// as a direct result of the click and does not block it as a popup. The
// buttons stay disabled until that body has resolved, so the list preview is
// never sent in place of the full message.
const askChatGptTitle = computed(() =>
  store.isOpenBodyResolved ? 'Ask ChatGPT' : 'Ask ChatGPT (loading the email)',
)

function askChatGptAboutOpenEmail() {
  const email = openEmail.value
  if (!email || !store.isOpenBodyResolved) return
  const prompt = buildChatGptPrompt({
    ...email,
    text: store.openEmailText,
    html: openEmailHtml.value,
  })
  window.open(chatGptUrl(prompt), '_blank', 'noopener')
}

async function forwardOpenEmail() {
  const email = openEmail.value
  if (!email) return
  const body = await store.fetchMessageBody(email.id)
  if (openEmail.value?.id !== email.id) return
  if (!body) {
    store.notify('Could not load the original email to forward.', 'error')
    return
  }
  const draft = buildForwardDraft({
    ...email,
    text: body.text ?? '',
    html: body.html ?? null,
  })

  // A message already being written stays as a tab in the window dock.
  store.setComposerAside()
  store.composerTo = ''
  store.composerSubject = forwardSubject(email.subject)
  store.composerHtml = draft.html
  store.composerTextArea = draft.text
  store.composerAttachments = (body.attachments ?? []).filter(
    (attachment) => attachment.downloadable,
  )
  store.openComposer()
}

function discardReply() {
  replyGenerationSeq += 1
  isGeneratingReply.value = false
  if (store.replyDraftId) handledReplyDrafts.add(store.replyDraftId)
  isReplyOpen.value = false
  replySnippetPreviewOpen.value = false
  replyAvailabilityPreviewOpen.value = false
  isReplyAll.value = false
  isAiReply.value = false
  savedReplyTo.value = null
  savedReplyCc.value = null
  replyBcc.value = ''
  savedReplySubject.value = null
  replyHtml.value = ''
  replyTextPlain.value = ''
  replyFollowUpAt.value = null
  replyFollowUpOpen.value = false
  // Discard is explicit: unlike navigating away, it should leave no saved
  // draft behind. consumeReplyDraft() also cancels any queued autosave, so
  // nothing re-creates the row a moment later.
  pendingReplyDraft.value = null
  store.discardComposerRecovery(store.replyRecoveryId)
  store.discardDraft(store.consumeReplyDraft())
  // Files picked for a reply that is being thrown away have no other owner,
  // so reclaim their bytes now instead of leaving them to the orphan sweep.
  const abandoned = replyAttachments.value
  replyAttachments.value = []
  for (const attachment of abandoned) {
    if (isLinkedAttachment(attachment)) continue
    store.discardUploadedAttachment(attachment.id).catch(() => {})
  }
}

// An attachment of an earlier email, attached from Cookie where it is. It
// belongs to that email: dropping it from a reply must reclaim nothing.
function isLinkedAttachment(attachment) {
  return attachment?.source === 'inbound'
}

// The reply box keeps its own local state, so its draft payload is assembled
// here rather than read off the store like the composer's.
function replyDraftPayload() {
  const email = openEmail.value
  return {
    to: replyTo.value,
    cc: replyCc.value,
    bcc: replyBcc.value,
    subject: replySubject.value,
    text: replyTextPlain.value,
    html: replyHtml.value,
    replyToMessageId: email?.id ?? null,
    followUpAt: replyFollowUpAt.value,
    attachments: replyAttachments.value,
    recoveryId: store.replyRecoveryId,
    sendIdentity: store.replySendIdentity,
    owner: store.composeOwnerSub,
  }
}

// Adds the rows a pending attach resolves to, unless the reply it was for is
// no longer the one on screen: switching emails mid-upload must not attach
// the file to the reply that happens to be open when it finishes.
function addReplyAttachments(pending) {
  const session = store.replySessionId
  pending
    .then((rows) => {
      if (!rows.length) return
      if (!isReplyOpen.value || session !== store.replySessionId) {
        store.discardUploads(rows.filter((row) => !isLinkedAttachment(row)))
        return
      }
      const attachedIds = new Set(replyAttachments.value.map((attachment) => attachment.id))
      replyAttachments.value = [
        ...replyAttachments.value,
        ...rows.filter((row) => !attachedIds.has(row.id)),
      ]
    })
    .catch(() => {})
}

function onReplyAttachFiles(files) {
  addReplyAttachments(store.uploadAttachmentFiles(files, replyAttachments.value.length))
}

// What was ticked in the Attach from Cookie picker. Its rules are loaded with
// the picker, so they are already here by the time something is chosen.
function onReplyAttachFromCookie(picked) {
  const existing = replyAttachments.value
  addReplyAttachments(
    import('../lib/cookieAttachments').then(({ attachPicked }) =>
      attachPicked(store, picked, existing),
    ),
  )
}

function removeReplyAttachment(id) {
  const removed = replyAttachments.value.find((attachment) => attachment.id === id)
  replyAttachments.value = replyAttachments.value.filter((attachment) => attachment.id !== id)
  if (isLinkedAttachment(removed)) return
  store.discardUploadedAttachment(id).catch(() => {})
}

function selectReplyFollowUp(choice) {
  replyFollowUpAt.value = choice.date.toISOString()
  replyFollowUpOpen.value = false
}

function clearReplyFollowUp() {
  replyFollowUpAt.value = null
  replyFollowUpOpen.value = false
}

async function generateInlineReply() {
  const email = openEmail.value
  if (!email || !isReplyOpen.value || isSendingReply.value || isGeneratingReply.value) return
  const request = ++replyGenerationSeq
  const session = store.replySessionId
  const originalHtml = replyHtml.value
  const to = replyTo.value
  const subject = replySubject.value
  const isCurrent = () =>
    request === replyGenerationSeq && session === store.replySessionId && isReplyOpen.value
  isGeneratingReply.value = true
  try {
    const text = await store.requestAiReply({
      replyToMessageId: email.id,
      to,
      subject,
      existingText: replyTextPlain.value,
    })
    if (!isCurrent()) return
    if (
      replyHtml.value !== originalHtml ||
      replyTo.value !== to ||
      replySubject.value !== subject
    ) {
      store.notify('Your reply changed while AI was writing. Click AI to try again.')
      return
    }
    replyEditorRef.value.replaceContent(plainTextToHtml(text))
    isAiReply.value = true
  } catch {
    if (isCurrent()) store.notify('AI could not generate a reply. Please try again.', 'error')
  } finally {
    if (request === replyGenerationSeq) isGeneratingReply.value = false
  }
}

// The "/generate" command escalates to the composer window prefilled as a
// reply — the AI draft review sidebar lives there, so the reply gains the
// full compose flow (draft preview, schedule send, undo) instead of a
// duplicated one.
function generateReplyDraft() {
  const email = openEmail.value
  if (!email) return
  // A message already being written stays as a tab in the window dock.
  store.setComposerAside()
  store.composerTo = replyTo.value
  store.composerCc = replyCc.value
  store.composerBcc = replyBcc.value
  store.composerSubject = replySubject.value
  store.composerReplyToMessageId = email.id
  store.composerHtml = replyHtml.value
  store.composerTextArea = replyTextPlain.value
  store.composerFollowUpAt = replyFollowUpAt.value
  store.composerAttachments = replyAttachments.value
  store.composerRecoveryId = store.replyRecoveryId
  store.replyRecoveryId = null
  store.composerSendIdentity = store.replySendIdentity
  // The composer now owns this draft row and keeps autosaving into it.
  const replyDraftId = store.consumeReplyDraft()
  // The reply's first save may still be in flight; its row is this
  // message's, so it goes to the composer once it lands. Taken now, because
  // discardReply() consumes the reply again and would replace the handoff.
  const handoff = replyDraftId ? null : store.settleReplyHandoff()
  if (replyDraftId) handledReplyDrafts.add(replyDraftId)
  store.composerDraftId = replyDraftId
  pendingReplyDraft.value = null
  // Handed to the composer, so discardReply() must not reclaim them.
  replyAttachments.value = []
  discardReply()
  store.openComposer()
  store.openAiDraft()
  if (handoff) {
    const session = store.composerSessionId
    handoff.then((lateId) => store.adoptLateComposerDraft(session, lateId))
  }
}

// Held so the draft can still be flushed after navigation has already moved
// openEmailId on: rebuilding the payload at that point would file the reply
// against whichever email was opened next.
const pendingReplyDraft = ref(null)
// What a saved reply draft held when it filled the reply box, and that reply
// session: saving it back unchanged would only reorder Drafts.
let loadedReply = null

watch(
  () => [store.openEmailId, store.drafts, store.isComposerActive, store.composerDraftId],
  async () => {
    const id = store.openEmailId
    if (!id || isReplyOpen.value || isSendingReply.value) return
    let draft = store.drafts.find(
      (entry) =>
        entry.replyToMessageId === id &&
        entry.isAiGenerated &&
        !handledReplyDrafts.has(entry.id) &&
        !(store.isComposerActive && store.composerDraftId === entry.id),
    )
    if (!draft) return
    if (draft.isSummary) {
      let cancelled = false
      onWatcherCleanup(() => {
        cancelled = true
      })
      const session = store.replySessionId
      draft = await store.loadDraftContent(draft)
      if (
        !draft ||
        cancelled ||
        session !== store.replySessionId ||
        isReplyOpen.value ||
        isSendingReply.value
      )
        return
    }
    store.replySessionId += 1
    store.replyDraftId = draft.id
    savedReplyTo.value = draft.to || null
    savedReplyCc.value = draft.cc ?? ''
    replyBcc.value = draft.bcc ?? ''
    savedReplySubject.value = draft.subject ?? null
    replyHtml.value = draft.html ? sanitizeEmailHtml(draft.html) : plainTextToHtml(draft.text)
    replyTextPlain.value = draft.text || ''
    replyAttachments.value = draft.attachments || []
    replyFollowUpAt.value = draft.followUpAt || null
    isAiReply.value = true
    isReplyOpen.value = true
    loadedReply = { session: store.replySessionId, key: draftContentKey(replyDraftPayload()) }
  },
  { immediate: true },
)

// An autosave found this reply's draft changed in another tab: the store
// hands back the server's version, which replaces what the box holds — the
// same fields an existing draft fills. A conflict for an earlier session (the
// person has since moved to another message) is dropped.
watch(
  () => store.replyDraftConflict,
  (conflict) => {
    if (!conflict) return
    store.replyDraftConflict = null
    const { session, draft } = conflict
    if (session !== store.replySessionId || !isReplyOpen.value || !draft) return
    savedReplyTo.value = draft.to || null
    savedReplyCc.value = draft.cc ?? ''
    replyBcc.value = draft.bcc ?? ''
    savedReplySubject.value = draft.subject ?? null
    replyHtml.value = draft.html ? sanitizeEmailHtml(draft.html) : plainTextToHtml(draft.text)
    replyTextPlain.value = draft.text || ''
    replyAttachments.value = draft.attachments || []
    replyFollowUpAt.value = draft.followUpAt || null
    // The editor ignores a new model value while focused (so typing is not
    // clobbered), and a conflict usually lands mid-typing; replace it outright.
    replyEditorRef.value?.replaceContent(replyHtml.value)
  },
)

watch(
  () => [
    replyTextPlain.value,
    replyHtml.value,
    replyCc.value,
    replyBcc.value,
    replyFollowUpAt.value,
    replyAttachments.value.map((attachment) => attachment.id).join(','),
  ],
  () => {
    if (!isReplyOpen.value) return
    const payload = replyDraftPayload()
    if (loadedReply?.session === store.replySessionId) {
      if (loadedReply.key === draftContentKey(payload)) return
      loadedReply = null
    }
    pendingReplyDraft.value = payload
    store.scheduleReplyDraftSave(pendingReplyDraft.value)
  },
)

// One array for "nothing", so the body is not told again at every render.
const NO_HIGHLIGHTS = []
// The open email's body sits inside the conversation's v-for, so the ref
// arrives as a list of one.
const openBodyRef = ref(null)
function showUnansweredQuestion(index) {
  ;[openBodyRef.value].flat()[0]?.showHighlight(index)
}
const {
  warnings: replyWarnings,
  unanswered: replyUnanswered,
  isChecking: isCheckingReply,
  checkThenSend: checkThenSendReply,
  sendAnyway: sendReplyAnyway,
  keepEditing: keepEditingReply,
} = useSendChecks(
  () => {
    const thread = threadPeople(openEmail.value)
    return {
      ...replyDraftPayload(),
      contacts: [...thread, ...store.contacts],
      signatureHtml: store.signatureHtml,
      self: user.value?.email,
      isReply: true,
      participants: thread.map((person) => person.address),
    }
  },
  () => `${store.replySessionId}:${isReplyOpen.value}`,
  {
    onAbandoned: () => store.notify('Reply not sent: you moved on before it was checked.', 'error'),
  },
)
watch(isReplyOpen, (open) => open && loadSendChecks(), { immediate: true })

async function sendReply() {
  if (
    isSendingReply.value ||
    isGeneratingReply.value ||
    replySnippetPreviewOpen.value ||
    replyAvailabilityPreviewOpen.value ||
    !replyRecipientsValid.value
  )
    return
  if (unresolvedReplyFields.value.length) {
    store.notify(unresolvedSnippetWarning(unresolvedReplyFields.value), 'error')
    return
  }
  // Snapshot what is being sent before the first await: moving to another
  // email while a first save is still in flight resets the reply box, and
  // the mail must still go to this email's sender with what was typed.
  const payload = replyDraftPayload()
  if (includeReplySignature.value && store.signatureHtml) {
    Object.assign(payload, appendSignature(payload, store.signatureHtml))
  }
  payload.html = sanitizeEmailHtml(payload.html)
  const recovery = store.persistComposerRecovery(payload, -1)
  // Taken before the request so a queued autosave cannot re-create the row
  // while the mail is in flight; deleted only once the send succeeds.
  let replyDraftId = store.consumeReplyDraft()
  // consumeReplyDraft() began a fresh session; navigating away or opening
  // another reply moves it on again, and the reply box then belongs to that
  // other reply, which the cleanup below must leave alone.
  const session = store.replySessionId
  if (replyDraftId) handledReplyDrafts.add(replyDraftId)
  pendingReplyDraft.value = null
  isSendingReply.value = true
  // A reminder picked from a menu left open would miss the snapshot above.
  replyFollowUpOpen.value = false
  let delivered = false
  let result
  try {
    await recovery
    // A first save still in flight owns the only row for this reply.
    const handoff = replyDraftId ? null : store.settleReplyHandoff()
    if (handoff) replyDraftId = await handoff
    result = await store.sendMail(payload)
    delivered = true
  } catch (error) {
    console.error('Failed to send reply:', error)
    store.notify(
      ['DELIVERY_UNCERTAIN', 'DELIVERY_CONFLICT'].includes(error.code)
        ? 'Delivery needs confirmation before retrying. Your reply is kept in Drafts.'
        : error.code === 'DELIVERY_PENDING'
          ? 'Delivery is still being checked. Retry this unchanged reply to check its status.'
          : error.code === 'DELIVERY_REJECTED'
            ? 'The reply was rejected. Check the recipients, then send it again.'
            : 'Failed to send reply. Please try again.',
      'error',
    )
    if (payload.owner !== store.composeOwnerSub) return
    // The recovery keeps the request identity when delivery is uncertain.
    handledReplyDrafts.delete(replyDraftId)
    if (session === store.replySessionId) {
      store.replyDraftId = replyDraftId
      store.replyRecoveryId = payload.recoveryId
      store.replySendIdentity = payload.sendIdentity
      pendingReplyDraft.value = replyDraftPayload()
      store.scheduleReplyDraftSave(pendingReplyDraft.value)
    } else {
      // The reader moved on mid-send: file the failed reply in its own draft
      // row without touching the reply that is open now.
      store.persistDraft(replyDraftId, payload).catch((saveError) => {
        console.error('Reply draft autosave failed:', saveError)
      })
    }
  } finally {
    isSendingReply.value = false
  }
  if (!delivered) return
  // Post-send cleanup runs outside the delivery try/catch so a local cleanup
  // error never reports a failed send or invites a duplicate reply.
  await Promise.allSettled([
    store.discardDraft(replyDraftId),
    store.discardComposerRecovery(payload.recoveryId, payload.owner, payload.recoveryRevision),
  ])
  if (session === store.replySessionId) {
    // The send consumed them; clear before discardReply() so its cleanup
    // doesn't delete attachments that just went out.
    replyAttachments.value = []
    discardReply()
  }
  store.notify(
    result?.followUpScheduled === false
      ? 'Reply sent, but the reminder could not be saved.'
      : result?.sentCopyPending
        ? 'Reply sent. Its Sent copy is still syncing.'
        : 'Reply sent.',
    result?.followUpScheduled === false ? 'error' : 'info',
  )
}

// Outbound rows (Sent view, and sent copies surfaced by search) show who the
// mail went to; inbound rows show who it came from.
function rowSender(email) {
  return email.isSent ? `To: ${email.to ?? email.address}` : email.sender
}

// Hoisted once — toLocaleString with options constructs a DateTimeFormat
// internally on every call, which is expensive when rendering N Sent rows.
const READ_RECEIPT_FMT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})

function readReceiptTitle(email) {
  if (!email.readAt) return 'Sent — not opened yet'
  return `Opened ${READ_RECEIPT_FMT.format(new Date(email.readAt))}`
}

// Keyboard shortcuts must not fire while the user is typing (reply textarea,
// search bar, composer, command palette input, ...).
function isTypingTarget(target) {
  return Boolean(target?.closest?.('input, textarea, select, [contenteditable="true"]'))
}

// Whether anything other than the reader sits over the email list: the
// composer, command palette, chat or contact drawer, one of the multi-select
// bar's menus, or a dialog opened from elsewhere in the app.
function isOverlayCoveringInbox() {
  return Boolean(
    store.isComposerActive ||
    store.isCommandPaletteOpen ||
    store.isChatDrawerActive ||
    contactInsights.isOpen ||
    document.querySelector('dialog[open], [aria-modal="true"]'),
  )
}

function isListObscured() {
  return Boolean(
    isOverlayCoveringInbox() ||
    bulkLabelOpen.value ||
    bulkCategoryOpen.value ||
    bulkScheduleOpen.value,
  )
}

// Whether anything sits over the email list, the reader included.
function isListCovered() {
  return Boolean(openEmail.value) || isListObscured()
}

// Whether the email list has the screen to itself: nothing over it and no
// multi-select bar.
function isListAlone() {
  return !isListCovered() && !selectedEmails.value.length
}

// A plain press of a list-navigation key, from somewhere that does not take
// the key itself (a text field, the sidebar resizer, a menu).
function isListKey(e) {
  return (
    !e.metaKey &&
    !e.ctrlKey &&
    !e.altKey &&
    !e.shiftKey &&
    !isTypingTarget(e.target) &&
    !e.target?.closest?.('[role="separator"], [role="slider"], [role="menu"]')
  )
}

// The reply's dialogs (Share availability, Attach from Cookie) are teleported
// to <body>, outside the reader they belong to.
const REPLY_DIALOG_CLASSES = ['availability-dialog', 'attach-cookie-dialog']

function isAvailabilityDialogEvent(event) {
  // Keep the dialog's event ancestry even when an insert or cancel click
  // removes the dialog before this listener runs.
  return event
    .composedPath()
    .some((node) => REPLY_DIALOG_CLASSES.some((name) => node?.classList?.contains(name)))
}

function onKeydown(e) {
  // The teleported reply dialog owns its keys, including Escape and shortcuts.
  if (isAvailabilityDialogEvent(e)) return
  // Without its list this view is only the reading panel: while that is
  // closed, every key belongs to the page it sits on.
  if (props.readerOnly && !openEmail.value) return
  // The command palette, composer, and modal dialogs own Escape while open,
  // and a field being typed in (a reply) keeps the reader it belongs to.
  // Otherwise Escape unchecks the multi-select first; a second press closes the reader.
  if (
    e.key === 'Escape' &&
    !isTypingTarget(e.target) &&
    !store.isCommandPaletteOpen &&
    !store.isComposerActive &&
    !document.querySelector('dialog[open], [aria-modal="true"]')
  ) {
    if (selectedEmails.value.length) {
      clearSelection()
    } else if (openEmail.value) {
      // Back on the list, focus goes to the email last read, so Enter reopens
      // it and Up and Down continue from it.
      closeReader()
      focusHighlightedRow()
    }
  }

  // Bulk-action shortcuts fire when items are multi-selected.
  // e → archive/done, Shift+I → mark read, # → delete, l → label menu.
  if (
    selectedEmails.value.length &&
    !e.repeat &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.altKey &&
    !isOverlayCoveringInbox() &&
    !isTypingTarget(e.target)
  ) {
    if (e.key === 'e' && activeFilter.value !== 'done') {
      e.preventDefault()
      markSelectedDone()
      return
    }
    if (e.key === 'I' && e.shiftKey) {
      e.preventDefault()
      markSelectedRead()
      return
    }
    if (e.key === '#') {
      e.preventDefault()
      deleteSelected()
      return
    }
    if (e.key === 'l') {
      e.preventDefault()
      bulkLabelOpen.value = !bulkLabelOpen.value
      return
    }
  }

  // Up/Down move a highlight, and keyboard focus with it, through the emails
  // without opening any; Enter opens the highlighted one and Space ticks or
  // unticks its checkbox. While an email is open, Up/Down open the one before
  // or after it instead. Only while nothing else covers the list. Enter and
  // Space are left to a focused control (a row, a tab, a button) that acts on
  // them itself, as the highlighted row does once the keys have focused it.
  // The Feed has no rows to move through: there the arrows and Space scroll
  // the posts, and only step between emails while one is open in the reader.
  if (
    (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
    isListKey(e) &&
    !isListObscured() &&
    (!isFeed.value || openEmail.value)
  ) {
    e.preventDefault()
    const step = e.key === 'ArrowUp' ? -1 : 1
    if (openEmail.value) openAdjacentEmail(step)
    else moveHighlight(step)
    return
  }
  if (
    (e.key === 'Enter' || e.key === ' ') &&
    !e.repeat &&
    isListKey(e) &&
    !isListCovered() &&
    !isFeed.value &&
    !e.target?.closest?.('button, a, [role="button"], [role="checkbox"], [role="tab"]')
  ) {
    // Looked up among the rows on show, so a highlight left behind in a day
    // that was then collapsed does nothing.
    const row = virtualMailRows.value.find(
      (candidate) => candidate.key === `email:${highlightedId.value}`,
    )
    if (row) {
      e.preventDefault()
      if (e.key === 'Enter') openReader(row.email)
      else toggleSelect(row.email)
    }
    return
  }

  // Left/Right move between the category tabs, wrapping round at either end.
  // Only while the list is all there is on screen (see isListAlone), and not
  // from a control that takes the arrows itself (the sidebar resizer).
  // Modified arrows stay with the browser.
  if (
    (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
    isListKey(e) &&
    showInboxTabs.value &&
    inboxTabs.value.length > 1 &&
    isListAlone()
  ) {
    const tabs = inboxTabs.value
    const index = tabs.findIndex((tab) => tab.id === activeTab.value)
    if (index === -1) return
    const step = e.key === 'ArrowLeft' ? -1 : 1
    e.preventDefault()
    store.setInboxTab(tabs[(index + step + tabs.length) % tabs.length].id)
    return
  }

  // 'd' archives the email open in the reader. Plain keypress only — modified
  // combos (Cmd+D bookmark, etc.) stay with the browser. e.repeat is ignored:
  // with auto-advance, a held key would chain-archive emails the user never
  // saw (one press, one archive).
  if (
    e.key === 'd' &&
    !e.repeat &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.altKey &&
    openEmail.value &&
    activeFilter.value !== 'done' &&
    !isOverlayCoveringInbox() &&
    !isTypingTarget(e.target)
  ) {
    e.preventDefault()
    archiveOpenEmail()
  }
}

// Re-enter the normal document-level shortcut pipeline for key presses that
// originated inside the isolated HTML-email frame. This lets the reader and
// other global shortcut owners apply their existing guards in one place.
// Dispatched from the focused element (the frame itself) rather than the
// document: the guards read target.closest(), which the document does not
// have (Sentry COOKIE-WEB-1M).
function forwardEmailKeydown(event) {
  const origin = document.activeElement instanceof Element ? document.activeElement : document.body
  origin.dispatchEvent(event)
}

function onDocumentClick(e) {
  // Resolve ancestry from the event's composed path, captured at dispatch: a
  // menu item that closes its own menu is detached by the time this document
  // listener runs, so target.closest() would no longer find its wrapper.
  const path = e.composedPath()
  const within = (className) => path.some((node) => node?.classList?.contains(className))
  const clickedReader = within('ni-reader')
  const clickedAvailabilityDialog = REPLY_DIALOG_CLASSES.some(within)
  const inScheduleWrap = within('ni-schedule-wrap')
  // The reader's follow-up, label and category menus open from the More
  // menu, so they sit inside its wrapper.
  const inMoreWrap = within('ni-more-wrap')
  if (!inScheduleWrap) {
    bulkScheduleOpen.value = false
    bulkLabelOpen.value = false
    bulkCategoryOpen.value = false
    readerScheduleOpen.value = false
    replyFollowUpOpen.value = false
  }
  if (!inScheduleWrap && !inMoreWrap) readerFollowUpOpen.value = false
  if (!inMoreWrap) {
    readerCategoryOpen.value = false
    readerTagOpen.value = false
    readerMoreOpen.value = false
  }
  // Clicks inside the command palette must not close the reader — its
  // email commands read the open email as they run. Nor must closing the
  // keyboard shortcuts help, whose close button and backdrop sit over the
  // page, nor the bucket and its header button: a bucket row that opens an
  // email has done so by the time this listener runs on the same click. The
  // window dock's tabs open and close the reader themselves in the same way.
  if (
    !openEmail.value ||
    store.isCommandPaletteOpen ||
    within('ks-overlay') ||
    within('bucket-panel') ||
    within('bucket-trigger') ||
    within('window-dock') ||
    within('snippet-preview-backdrop') ||
    within('composer-toast')
  )
    return
  // Clicks inside the panel keep it open; clicks on rows and on The Feed's
  // post titles are handled by openReader; the bulk bar acts on the list
  // without dismissing the reader.
  if (
    clickedReader ||
    clickedAvailabilityDialog ||
    e.target.closest('.ni-reader') ||
    e.target.closest('.ni-row') ||
    e.target.closest('.feed-post-open') ||
    e.target.closest('.ni-bulk-bar')
  ) {
    return
  }
  closeReader()
}

// Typing writes the reply's local recovery copy on a short debounce; leaving
// the reply box or the page writes it at once.
function onReplyBoxFocusOut(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) store.flushReplyRecovery()
}

function onPageHide(event) {
  if (event.type === 'pagehide' || document.visibilityState === 'hidden') {
    store.flushReplyRecovery()
  }
}

onMounted(() => {
  document.addEventListener('keydown', onKeydown)
  document.addEventListener('click', onDocumentClick)
  document.addEventListener('visibilitychange', onPageHide)
  window.addEventListener('pagehide', onPageHide)
})
onUnmounted(() => {
  replyGenerationSeq += 1
  suggestionDayRequest += 1
  if (pendingReplyDraft.value) store.leaveReplyDraft(pendingReplyDraft.value)
  document.removeEventListener('keydown', onKeydown)
  document.removeEventListener('click', onDocumentClick)
  document.removeEventListener('visibilitychange', onPageHide)
  window.removeEventListener('pagehide', onPageHide)
})
</script>

<template>
  <!-- With readerOnly only the reading panel below is rendered, laid over
       the page that mounted it. -->
  <div
    :class="readerOnly ? 'ni-reader-host' : 'view-panel active'"
    :id="readerOnly ? undefined : 'traditionalInboxView'"
  >
    <!-- Category tabs: partition the inbox by its single-value category -->
    <div v-if="showInboxTabs && !readerOnly" class="ni-tabs-row">
      <div class="ni-tabs" role="tablist" aria-label="Inbox tabs">
        <button
          v-for="tab in inboxTabs"
          :key="tab.id"
          class="ni-tab"
          :class="{ active: tab.id === activeTab, unread: tab.hasUnread }"
          role="tab"
          :aria-selected="tab.id === activeTab ? 'true' : 'false'"
          @click="store.setInboxTab(tab.id)"
        >
          <span class="ni-tab-name">{{ tab.name }}</span>
          <span class="ni-tab-count">{{ tab.count }}</span>
        </button>
      </div>

      <div class="ni-inbox-actions">
        <span class="visually-hidden" role="status">{{ inboxPaused ? 'Paused' : '' }}</span>
        <button
          type="button"
          class="ni-pause-button"
          :class="{ paused: inboxPaused }"
          :disabled="!store.userId || (!inboxPaused && !store.isInboxLoaded)"
          :title="
            inboxPaused
              ? 'Resume inbox: show all categories and notifications'
              : 'Pause inbox: show only Important mail and notifications'
          "
          :aria-label="inboxPaused ? 'Resume inbox' : 'Pause inbox'"
          @click="toggleInboxPause"
        >
          <span class="ni-pause-icon" aria-hidden="true"></span>
          <Transition name="ni-pause-sweep">
            <span v-if="inboxPaused" class="ni-pause-action resume">Resume</span>
            <span v-else class="ni-pause-action">Pause</span>
          </Transition>
        </button>

        <!-- The calendar rail has its own Up next card while it is open. -->
        <NextCalendarEvent v-if="!calendarRailOpen" :key="user?.sub" />
      </div>
    </div>

    <!-- Header -->
    <div v-if="activeFilter && !readerOnly" class="ni-header">
      <div class="ni-title">
        <span class="material-symbols-outlined ni-title-icon" :style="headerIconStyle">{{
          headerIcon
        }}</span>
        <h1 class="page-title">{{ headerTitle }}</h1>
      </div>
    </div>

    <!-- The Feed reads like a blog: the day's newsletters, each one open. -->
    <TheFeed
      v-if="isFeed && !readerOnly"
      :emails="filteredEmails"
      :shows-images="showsRemoteImages"
      @open="openReader"
      @done="removeEmail"
      @keydown="forwardEmailKeydown"
    >
      <div
        v-if="store.isLabelRefreshing && !filteredEmails.length"
        class="ni-empty ni-label-loading"
        role="status"
        aria-label="Loading emails"
      >
        <div class="spinner" aria-hidden="true"></div>
      </div>
      <div class="ni-empty" v-else-if="!filteredEmails.length">{{ emptyText }}</div>
      <button v-if="showLoadMore" class="ni-load-more" :disabled="isLoadingMore" @click="loadMore">
        {{ isLoadingMore ? 'Loading…' : 'Load more' }}
      </button>
    </TheFeed>

    <!-- Email list -->
    <VirtualList
      v-else-if="!readerOnly"
      ref="mailList"
      class="ni-list"
      :class="{ 'ni-list-swipeable': showInboxTabs }"
      :style="swipeStyle"
      :items="virtualMailRows"
      :estimate="estimateMailRow"
      @focusin="onListFocusIn"
    >
      <template #default="{ item: row }">
        <button
          v-if="row.kind === 'group'"
          class="ni-group-header"
          :class="{ collapsed: !isGroupOpen(row.group.label) }"
          :aria-expanded="isGroupOpen(row.group.label)"
          @click="toggleGroup(row.group.label)"
        >
          <span class="material-symbols-outlined ni-group-chevron">expand_more</span>
          <span>{{ row.group.label }}</span>
          <!-- Hovering (or focusing) the badge reveals a tooltip button that
               marks the whole day read. role=button spans: a real <button>
               may not nest inside the group-header button. -->
          <span class="ni-group-count-wrap" v-if="groupUnreadCounts[row.group.label]">
            <span class="ni-group-count">{{ groupUnreadCounts[row.group.label] }}</span>
            <span
              class="ni-group-mark-read"
              role="button"
              tabindex="0"
              :aria-label="`Mark ${row.group.label} emails as read`"
              @click.stop="markGroupRead(row.group)"
              @keydown.enter.stop.prevent="markGroupRead(row.group)"
              @keydown.space.stop.prevent="markGroupRead(row.group)"
            >
              <span class="material-symbols-outlined">mark_email_read</span>
              Mark Read
            </span>
          </span>
        </button>
        <!-- Handlers are stable function references on purpose: inline
             arrows would get a new identity on every parent render and
             defeat EmailRow's props-equality re-render skip. -->
        <EmailRow
          v-else
          :email="row.email"
          :sender="rowSender(row.email)"
          :read-receipt-title="row.email.isSent ? readReceiptTitle(row.email) : ''"
          :checked="isSelected(row.email)"
          :open="openEmail === row.email"
          :highlighted="highlightedId === row.email.id"
          :has-ai-summary="emailHasAiSummary(row.email)"
          :show-done="activeFilter !== 'done'"
          @open="openReader"
          @toggle-select="toggleSelect"
          @toggle-star="toggleStar"
          @done="removeEmail"
          @toggle-unread="toggleUnread"
        />
      </template>
      <template #footer>
        <div
          v-if="activeFilter === 'label' && store.isLabelRefreshing && !filteredEmails.length"
          class="ni-empty ni-label-loading"
          role="status"
          aria-label="Loading emails"
        >
          <div class="spinner" aria-hidden="true"></div>
        </div>
        <div class="ni-empty" v-else-if="activeFilter && !filteredEmails.length">
          {{ emptyText }}
        </div>
        <div class="ni-empty ni-inbox-zero" v-if="showInboxZero" role="status" aria-live="polite">
          {{ inboxPaused ? 'No important emails in your inbox.' : 'No emails in your inbox.' }}
        </div>
        <button
          v-if="showLoadMore"
          class="ni-load-more"
          :disabled="isLoadingMore"
          @click="loadMore"
        >
          {{ isLoadingMore ? 'Loading…' : 'Load more' }}
        </button>
        <div v-if="showDonePager" class="ni-pager">
          <button
            class="ni-load-more ni-pager-btn"
            :disabled="store.donePageIndex === 0 || store.isDoneRefreshing"
            @click="store.prevDonePage()"
          >
            ‹ Newer
          </button>
          <span class="ni-pager-page">Page {{ store.donePageIndex + 1 }}</span>
          <button
            class="ni-load-more ni-pager-btn"
            :disabled="!store.doneHasNext || store.isDoneRefreshing"
            @click="store.nextDonePage()"
          >
            Older ›
          </button>
        </div>
      </template>
    </VirtualList>

    <!-- Bulk action bar: floats over the list while any row is checked -->
    <Transition name="ni-bulk">
      <div
        class="ni-bulk-bar"
        v-if="selectedEmails.length"
        role="toolbar"
        aria-label="Selected emails"
      >
        <button
          class="ni-bulk-icon"
          title="Clear selection (Esc)"
          aria-label="Clear selection"
          @click="clearSelection"
        >
          <span class="material-symbols-outlined" aria-hidden="true">close</span>
        </button>
        <span class="ni-bulk-count">{{ selectedEmails.length }} selected</span>
        <span class="ni-bulk-divider" aria-hidden="true"></span>
        <template v-if="activeFilter === 'screening'">
          <button
            v-if="selectedEmails.length === 1"
            class="ni-bulk-pill"
            :disabled="Boolean(decidingSenders)"
            :aria-busy="decidingSenders === 'restore'"
            @click="restoreSelectedMessage"
          >
            <span>{{
              decidingSenders === 'restore' ? 'Restoring…' : 'Restore this message only'
            }}</span>
          </button>
          <button
            class="ni-bulk-pill ni-bulk-pill--primary"
            :disabled="Boolean(decidingSenders)"
            :aria-busy="decidingSenders === 'accept'"
            @click="decideSelectedSenders('accept')"
          >
            <span
              v-if="decidingSenders === 'accept'"
              class="ni-bulk-spinner"
              aria-hidden="true"
            ></span>
            <span v-else class="material-symbols-outlined" aria-hidden="true">how_to_reg</span>
            <span>{{ decidingSenders === 'accept' ? 'Accepting…' : 'Accept' }}</span>
          </button>
          <button
            class="ni-bulk-pill ni-bulk-pill--danger"
            :disabled="Boolean(decidingSenders)"
            :aria-busy="decidingSenders === 'block'"
            @click="decideSelectedSenders('block')"
          >
            <span
              v-if="decidingSenders === 'block'"
              class="ni-bulk-spinner"
              aria-hidden="true"
            ></span>
            <span v-else class="material-symbols-outlined" aria-hidden="true">block</span>
            <span>{{ decidingSenders === 'block' ? 'Blocking…' : 'Block' }}</span>
          </button>
        </template>
        <button
          v-if="activeFilter !== 'done'"
          class="ni-bulk-pill"
          :class="{ 'ni-bulk-pill--primary': activeFilter !== 'screening' }"
          title="Done (E)"
          aria-keyshortcuts="E"
          @click="markSelectedDone"
        >
          <span class="material-symbols-outlined" aria-hidden="true">check</span>
          <span>Done</span>
          <kbd v-if="activeFilter !== 'screening'" class="ni-bulk-kbd" aria-hidden="true">E</kbd>
        </button>
        <div v-if="activeFilter !== 'done'" class="ni-schedule-wrap ni-schedule-wrap-bulk">
          <button
            class="ni-bulk-pill"
            aria-haspopup="menu"
            :aria-expanded="bulkScheduleOpen"
            @click="bulkScheduleOpen = !bulkScheduleOpen"
          >
            <span class="material-symbols-outlined" aria-hidden="true">schedule</span>
            <span>Reschedule</span>
          </button>
          <ScheduleMenu
            v-if="bulkScheduleOpen"
            :choices="scheduleOptions"
            @select="scheduleSelected"
          />
        </div>
        <button
          class="ni-bulk-pill"
          title="Mark read (Shift+I)"
          aria-keyshortcuts="Shift+I"
          @click="markSelectedRead"
        >
          <span class="material-symbols-outlined" aria-hidden="true">mark_email_read</span>
          <span>Mark Read</span>
        </button>
        <div class="ni-schedule-wrap ni-schedule-wrap-bulk">
          <button
            class="ni-bulk-pill"
            title="Label (L)"
            aria-haspopup="menu"
            aria-keyshortcuts="L"
            :aria-expanded="bulkLabelOpen"
            @click="toggleBulkLabelMenu"
          >
            <span class="material-symbols-outlined" aria-hidden="true">sell</span>
            <span>Label</span>
          </button>
          <div v-if="bulkLabelOpen" class="ni-schedule-menu" role="menu">
            <button
              v-for="label in store.allLabels"
              :key="label.id"
              role="menuitem"
              @click="labelSelected(label)"
            >
              <span class="ni-label-dot" :style="{ background: label.color }"></span>
              <span>{{ label.name }}</span>
            </button>
            <span v-if="!store.allLabels.length" class="ni-schedule-menu-empty">No labels yet</span>
          </div>
        </div>
        <div class="ni-schedule-wrap ni-schedule-wrap-bulk">
          <button
            class="ni-bulk-pill"
            aria-haspopup="menu"
            :aria-expanded="bulkCategoryOpen"
            @click="toggleBulkCategoryMenu"
          >
            <span class="material-symbols-outlined" aria-hidden="true">folder</span>
            <span>Category</span>
          </button>
          <div v-if="bulkCategoryOpen" class="ni-schedule-menu" role="menu">
            <button role="menuitem" @click="categorySelected(null)">
              <span class="material-symbols-outlined ni-menu-leading-icon">close</span>
              <span>No category</span>
            </button>
            <button
              v-for="category in store.allCategories"
              :key="category.id"
              role="menuitem"
              @click="categorySelected(category)"
            >
              <span class="ni-label-dot" :style="{ background: category.color }"></span>
              <span>{{ category.name }}</span>
            </button>
            <span v-if="!store.allCategories.length" class="ni-schedule-menu-empty">
              Create categories in Settings
            </span>
          </div>
        </div>
        <span class="ni-bulk-divider" aria-hidden="true"></span>
        <button class="ni-bulk-pill ni-bulk-pill--icon" title="Star" @click="starSelected">
          <span class="material-symbols-outlined" aria-hidden="true">star</span>
          <span class="visually-hidden">Star</span>
        </button>
        <button
          class="ni-bulk-pill ni-bulk-pill--icon"
          title="Delete (#)"
          aria-keyshortcuts="#"
          @click="deleteSelected"
        >
          <span class="material-symbols-outlined" aria-hidden="true">delete</span>
          <span class="visually-hidden">Delete</span>
        </button>
      </div>
    </Transition>

    <!-- Reading panel. Reader-only, the view is first mounted by the email
         being opened, so the panel slides in on that mount as well. -->
    <Transition name="ni-slide" :appear="readerOnly">
      <div class="ni-reader" v-if="openEmail">
        <div class="ni-reader-topbar">
          <div class="ni-reader-nav">
            <button
              class="ni-reader-btn"
              title="Minimise to a tab"
              aria-label="Minimise to a tab"
              @click="minimizeReader"
            >
              <span class="material-symbols-outlined">horizontal_rule</span>
            </button>
          </div>
          <div class="ni-reader-nav">
            <!-- Mail waiting in New senders: decide its sender without
                 going back to the list. -->
            <template v-if="openEmail.screeningStatus === 'held'">
              <button
                type="button"
                class="ni-reader-pill ni-reader-pill--primary"
                title="Accept sender"
                :disabled="Boolean(decidingOpenSender || decidingSenders)"
                :aria-busy="decidingOpenSender === 'accept'"
                @click="decideOpenSender('accept')"
              >
                <span
                  v-if="decidingOpenSender === 'accept'"
                  class="ni-bulk-spinner"
                  aria-hidden="true"
                ></span>
                <span v-else class="material-symbols-outlined" aria-hidden="true">how_to_reg</span>
                <span>{{ decidingOpenSender === 'accept' ? 'Accepting…' : 'Accept' }}</span>
              </button>
              <button
                type="button"
                class="ni-reader-pill ni-reader-pill--danger"
                title="Block sender"
                :disabled="Boolean(decidingOpenSender || decidingSenders)"
                :aria-busy="decidingOpenSender === 'block'"
                @click="decideOpenSender('block')"
              >
                <span
                  v-if="decidingOpenSender === 'block'"
                  class="ni-bulk-spinner"
                  aria-hidden="true"
                ></span>
                <span v-else class="material-symbols-outlined" aria-hidden="true">block</span>
                <span>{{ decidingOpenSender === 'block' ? 'Blocking…' : 'Block' }}</span>
              </button>
              <span class="ni-reader-divider" role="separator" aria-orientation="vertical"></span>
            </template>
            <button
              v-if="activeFilter !== 'done'"
              class="ni-reader-btn"
              title="Done"
              aria-label="Done"
              @click="archiveOpenEmail"
            >
              <span class="material-symbols-outlined">check_box</span>
            </button>
            <div v-if="!openEmail.isSent && activeFilter !== 'done'" class="ni-schedule-wrap">
              <button
                class="ni-reader-btn"
                title="Snooze"
                aria-label="Snooze"
                aria-haspopup="menu"
                :aria-expanded="readerScheduleOpen"
                @click="readerScheduleOpen = !readerScheduleOpen"
              >
                <span class="material-symbols-outlined">schedule</span>
              </button>
              <ScheduleMenu
                v-if="readerScheduleOpen"
                :choices="scheduleOptions"
                @select="scheduleOpenEmail"
              />
            </div>
            <button
              class="ni-reader-btn"
              :class="{ starred: openEmail.starred }"
              :title="openEmail.starred ? 'Unstar' : 'Star'"
              :aria-label="openEmail.starred ? 'Unstar' : 'Star'"
              :aria-pressed="openEmail.starred"
              @click="starOpenEmail"
            >
              <span class="material-symbols-outlined">{{
                openEmail.starred ? 'star' : 'star_border'
              }}</span>
            </button>
            <span class="ni-reader-divider" role="separator" aria-orientation="vertical"></span>
            <!-- Overflow: everything that is not a daily triage action lives
                 here, with a label so nothing depends on guessing an icon. -->
            <div class="ni-more-wrap">
              <button
                class="ni-reader-btn"
                title="More"
                aria-label="More actions"
                aria-haspopup="menu"
                :aria-expanded="readerMoreOpen"
                @click="toggleReaderMoreMenu"
              >
                <span class="material-symbols-outlined">more_horiz</span>
              </button>
              <div v-if="readerMoreOpen" class="ni-more-menu" role="menu">
                <button
                  v-if="openEmail.isSent"
                  type="button"
                  role="menuitem"
                  class="ni-more-item"
                  :class="{ active: openEmail.followUpAt }"
                  :title="
                    openEmail.followUpAt
                      ? `Follow-up reminder: ${FOLLOW_UP_FMT.format(new Date(openEmail.followUpAt))}`
                      : 'Remind me if no reply'
                  "
                  aria-haspopup="menu"
                  @click="openReaderFollowUpMenu"
                >
                  <span class="material-symbols-outlined" aria-hidden="true">{{
                    openEmail.followUpAt ? 'notifications_active' : 'notifications'
                  }}</span>
                  <span class="ni-more-label">Remind me</span>
                  <span v-if="openEmail.followUpAt" class="ni-more-detail">{{
                    FOLLOW_UP_FMT.format(new Date(openEmail.followUpAt))
                  }}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  class="ni-more-item"
                  title="Tag"
                  aria-haspopup="menu"
                  @click="openReaderTagMenu"
                >
                  <span class="material-symbols-outlined" aria-hidden="true">sell</span>
                  <span class="ni-more-label">Add label</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  class="ni-more-item"
                  title="Category"
                  aria-label="Set category"
                  aria-haspopup="menu"
                  @click="openReaderCategoryMenu"
                >
                  <span class="material-symbols-outlined" aria-hidden="true">folder</span>
                  <span class="ni-more-label">Set category</span>
                </button>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  class="ni-more-item"
                  :title="threadMuteBody?.threadMuted ? 'Unmute thread' : 'Mute thread'"
                  :aria-label="threadMuteBody?.threadMuted ? 'Unmute thread' : 'Mute thread'"
                  :aria-checked="Boolean(threadMuteBody?.threadMuted)"
                  :disabled="!threadMuteBody?.threadId || threadMutePending"
                  :aria-busy="threadMutePending"
                  @click="store.setThreadMuted(openEmail.id, !threadMuteBody.threadMuted)"
                >
                  <span class="material-symbols-outlined" aria-hidden="true">{{
                    threadMuteBody?.threadMuted ? 'notifications' : 'notifications_off'
                  }}</span>
                  <span class="ni-more-label">{{
                    threadMuteBody?.threadMuted ? 'Unmute thread' : 'Mute thread'
                  }}</span>
                </button>
                <button
                  v-if="canMarkNotImportant"
                  type="button"
                  role="menuitem"
                  class="ni-more-item"
                  title="Not important: future mail from this sender won't be marked important"
                  @click="markOpenEmailNotImportant"
                >
                  <span class="material-symbols-outlined" aria-hidden="true">low_priority</span>
                  <span class="ni-more-label">Not important</span>
                </button>
                <button
                  v-if="!openEmail.isSent"
                  type="button"
                  role="menuitemcheckbox"
                  class="ni-more-item"
                  :title="openEmail.isSpam ? 'Not spam' : 'Report spam'"
                  :aria-label="openEmail.isSpam ? 'Not spam' : 'Report spam'"
                  :aria-checked="Boolean(openEmail.isSpam)"
                  @click="toggleOpenEmailSpam"
                >
                  <span class="material-symbols-outlined" aria-hidden="true">{{
                    openEmail.isSpam ? 'report_off' : 'report'
                  }}</span>
                  <span class="ni-more-label">{{
                    openEmail.isSpam ? 'Not spam' : 'Report spam'
                  }}</span>
                </button>
                <template v-if="openEmailUnsubscribe">
                  <div class="ni-more-sep" role="separator"></div>
                  <a
                    v-if="openEmailUnsubscribe.source === 'content'"
                    role="menuitem"
                    class="ni-more-item"
                    title="Unsubscribe"
                    :href="openEmailUnsubscribe.href"
                    target="_blank"
                    rel="noopener noreferrer"
                    @click="unsubscribeFromContent"
                  >
                    <span class="material-symbols-outlined" aria-hidden="true">mail</span>
                    <span class="ni-more-label">Unsubscribe from sender</span>
                  </a>
                  <button
                    v-else
                    type="button"
                    role="menuitem"
                    class="ni-more-item"
                    :class="{ failed: hasUnsubscribeFailed }"
                    title="Unsubscribe"
                    :disabled="isUnsubscribing || isUnsubscribed || hasUnsubscribeFailed"
                    @click="unsubscribeOpenEmail"
                  >
                    <span v-if="isUnsubscribing" class="ni-unsub-spinner" aria-hidden="true"></span>
                    <span v-else class="material-symbols-outlined" aria-hidden="true">mail</span>
                    <span class="ni-more-label">{{ unsubscribeMenuLabel }}</span>
                  </button>
                </template>
              </div>
              <ScheduleMenu
                v-if="readerFollowUpOpen"
                :choices="scheduleOptions"
                submit-label="Remind me"
                custom-label="Custom follow-up time"
                :clear-label="openEmail.followUpAt ? 'Clear reminder' : ''"
                @select="setOpenEmailFollowUp"
                @clear="clearOpenEmailFollowUp"
              />
              <div v-if="readerCategoryOpen" class="ni-tag-menu" role="menu">
                <button
                  role="menuitemradio"
                  :aria-checked="!openEmail.category"
                  class="ni-tag-item"
                  :class="{ applied: !openEmail.category }"
                  @click="chooseOpenCategory(null)"
                >
                  <span class="material-symbols-outlined ni-menu-leading-icon">close</span>
                  <span class="ni-tag-name">No category</span>
                  <span
                    v-if="!openEmail.category"
                    class="material-symbols-outlined ni-tag-check"
                    aria-hidden="true"
                    >check</span
                  >
                </button>
                <button
                  v-for="category in store.allCategories"
                  :key="category.id"
                  role="menuitemradio"
                  :aria-checked="openEmail.category?.id === category.id"
                  class="ni-tag-item"
                  :class="{ applied: openEmail.category?.id === category.id }"
                  @click="chooseOpenCategory(category)"
                >
                  <span class="ni-tag-dot" :style="{ backgroundColor: category.color }"></span>
                  <span class="ni-tag-name">{{ category.name }}</span>
                  <span
                    v-if="openEmail.category?.id === category.id"
                    class="material-symbols-outlined ni-tag-check"
                    aria-hidden="true"
                    >check</span
                  >
                </button>
                <p v-if="!store.allCategories.length" class="ni-tag-empty">
                  No categories yet. Create them in Settings → Categories.
                </p>
              </div>
              <div v-if="readerTagOpen" class="ni-tag-menu" role="menu">
                <button
                  v-for="label in store.allLabels"
                  :key="label.id"
                  role="menuitemcheckbox"
                  :aria-checked="isLabelApplied(label)"
                  class="ni-tag-item"
                  :class="{ applied: isLabelApplied(label) }"
                  @click="toggleTag(label)"
                >
                  <span class="ni-tag-dot" :style="{ backgroundColor: label.color }"></span>
                  <span class="ni-tag-name">{{ label.name }}</span>
                  <span
                    v-if="isLabelApplied(label)"
                    class="material-symbols-outlined ni-tag-check"
                    aria-hidden="true"
                    >check</span
                  >
                </button>
                <p v-if="!store.allLabels.length" class="ni-tag-empty">
                  No labels yet. Create them in Settings → Labels.
                </p>
              </div>
            </div>
          </div>
        </div>

        <h2 class="ni-reader-subject">
          <span
            v-if="emailHasAiSummary(openEmail)"
            class="material-symbols-outlined ni-ai-generated-icon"
            aria-hidden="true"
            >auto_awesome</span
          >
          <span class="ni-reader-subject-text">{{ openEmail.subject }}</span>
        </h2>

        <div
          v-if="isSummarizing || openEmailSummary"
          class="ni-thread-summary"
          role="status"
          aria-live="polite"
          :title="openEmailSummary || 'Summarizing thread'"
        >
          <span v-if="isSummarizing" class="ni-summary-spinner" aria-hidden="true"></span>
          <span v-else class="material-symbols-outlined" aria-hidden="true">auto_awesome</span>
          <span class="ni-thread-summary-text">{{
            openEmailSummary || 'Summarizing thread…'
          }}</span>
        </div>

        <div class="ni-reader-labels" v-if="openEmail.labels?.length">
          <span
            v-for="label in openEmail.labels"
            :key="label.name"
            class="ni-label-pill"
            :style="{ color: label.color, backgroundColor: label.color + '1f' }"
          >
            {{ label.name }}
          </span>
        </div>

        <ExpiryNotice :message-id="openEmail.id" :starred="Boolean(openEmail.starred)" />

        <InvitationCard
          v-if="openEmailInvitation"
          :payload="openEmailInvitation"
          :sending="invitationSending"
          :error="invitationError"
          @respond="respondToOpenInvitation"
          @open-event="goToInvitationEvent"
        />

        <section
          v-if="showCalendarSuggestion"
          class="ni-calendar-suggestion"
          :class="{ 'ni-calendar-suggestion-added': openEmailCalendarEvent }"
          aria-label="Calendar suggestion"
        >
          <span class="material-symbols-outlined ni-calendar-suggestion-icon" aria-hidden="true">
            event_available
          </span>
          <div class="ni-calendar-suggestion-copy">
            <strong>{{
              openEmailCalendarEvent ? 'Already on your calendar' : 'Event detected'
            }}</strong>
            <span>{{ openEmailCalendarSuggestionLabel }}</span>
          </div>
          <button
            v-if="openEmailCalendarEvent"
            type="button"
            class="ni-calendar-suggestion-action"
            @click="goToOpenEmailCalendarEvent"
          >
            Go to event
          </button>
          <button
            v-else
            type="button"
            class="ni-calendar-suggestion-action"
            :disabled="suggestionDayChecking"
            @click="addOpenEmailToCalendar"
          >
            Add to calendar
          </button>
        </section>

        <!-- The open email's files sit above the conversation, under the
             invitation box, so they are found without scrolling its body. -->
        <div
          v-if="openEmailAttachments.length"
          class="ni-attachments ni-attachments-top"
          aria-label="Attachments"
        >
          <component
            :is="attachment.downloadable ? 'button' : 'div'"
            v-for="attachment in openEmailAttachments"
            :key="attachment.id"
            class="ni-attachment"
            :type="attachment.downloadable ? 'button' : undefined"
            :title="
              attachment.downloadable
                ? `Download ${attachment.filename}`
                : `${attachment.filename} (download not yet available)`
            "
            @click="attachment.downloadable && store.downloadAttachment(attachment)"
          >
            <span class="material-symbols-outlined ni-attachment-icon" aria-hidden="true">
              {{ attachmentIcon(attachment.content_type) }}
            </span>
            <span class="ni-attachment-name">{{ attachment.filename || 'Attachment' }}</span>
            <span v-if="attachment.size_bytes != null" class="ni-attachment-size">{{
              formatFileSize(attachment.size_bytes)
            }}</span>
          </component>
        </div>

        <PrivateNotes :key="openEmail.id" :message-id="openEmail.id" :messages="conversation" />

        <!-- Inline reply box: above the conversation, which runs latest first,
             so the reply sits next to the newest message rather than under the
             oldest. -->
        <Transition name="ni-reply">
          <div class="ni-reply-box" v-if="isReplyOpen" @focusout="onReplyBoxFocusOut">
            <div class="ni-reply-header">
              <span class="material-symbols-outlined">{{
                isReplyAll ? 'reply_all' : 'reply'
              }}</span>
              <span>{{ replyHeading }}</span>
              <small v-if="isAiReply" class="ni-ai-reply-label"
                >AI draft · Review before sending</small
              >
            </div>
            <div
              class="ni-reply-copies"
              :inert="isSendingReply || isCheckingReply || undefined"
              @focusin="store.loadContacts()"
            >
              <ComposerCopies
                v-model:cc="replyCc"
                v-model:bcc="replyBcc"
                :contacts="store.contacts"
                @exit="replyEditorRef?.focus()"
              />
            </div>
            <!-- Locked while sending: the mail carries what was there when Send
                 was pressed, so later edits would silently go nowhere. -->
            <div class="ni-reply-compose" :inert="isSendingReply || isCheckingReply || undefined">
              <ComposerEditor
                ref="replyEditorRef"
                v-model="replyHtml"
                placeholder="Write your reply, or type “/” for commands…"
                :snippets="store.snippets"
                :recipient-values="replyRecipientValues"
                :smart-compose="{
                  subject: replySubject,
                  to: replyTo,
                  replyToMessageId: openEmail?.id,
                }"
                @update:text="replyTextPlain = $event"
                @preview-state="replySnippetPreviewOpen = $event"
                @generate="generateReplyDraft"
              />
              <ShareAvailability
                @insert="replyEditorRef?.insertAvailability($event)"
                @preview-state="replyAvailabilityPreviewOpen = $event"
              />
            </div>
            <p v-if="unresolvedReplyFields.length" class="snippet-unresolved-warning" role="alert">
              {{ unresolvedSnippetWarning(unresolvedReplyFields) }}
            </p>
            <div
              v-if="replyAttachments.length"
              class="composer-attachments"
              aria-label="Attachments"
            >
              <div
                v-for="attachment in replyAttachments"
                :key="attachment.id"
                class="composer-attachment-chip"
              >
                <span class="material-symbols-outlined" aria-hidden="true">attach_file</span>
                <span class="composer-attachment-name">
                  {{ attachment.filename || 'Attachment' }}
                </span>
                <span v-if="attachment.size_bytes != null" class="composer-attachment-size">
                  {{ formatFileSize(attachment.size_bytes) }}
                </span>
                <button
                  type="button"
                  class="composer-attachment-remove"
                  :aria-label="`Remove ${attachment.filename || 'attachment'}`"
                  :disabled="isSendingReply"
                  @click="removeReplyAttachment(attachment.id)"
                >
                  <span class="material-symbols-outlined" aria-hidden="true">close</span>
                </button>
              </div>
            </div>
            <SendCheckWarnings
              v-if="replyWarnings.length && !isSendingReply"
              :warnings="replyWarnings"
              :disabled="isReplySendDisabled"
              shows-questions
              @send="sendReplyAnyway"
              @dismiss="keepEditingReply"
              @show="showUnansweredQuestion"
            />
            <div class="ni-reply-footer">
              <button
                class="btn btn-primary"
                :disabled="isReplySendDisabled || isCheckingReply"
                :aria-busy="isSendingReply || isCheckingReply"
                @click="checkThenSendReply(sendReply)"
              >
                {{ isSendingReply ? 'Sending…' : isCheckingReply ? 'Checking…' : 'Send' }}
              </button>
              <button
                type="button"
                class="btn btn-text ni-reply-ai-btn"
                :disabled="isGeneratingReply || isSendingReply || isCheckingReply"
                :aria-busy="isGeneratingReply"
                title="Generate a reply with AI"
                @click="generateInlineReply"
              >
                <span class="material-symbols-outlined" aria-hidden="true">auto_awesome</span>
                <span>{{ isGeneratingReply ? 'Generating…' : 'AI' }}</span>
              </button>
              <AttachMenu
                button-class="ni-reply-attach-btn"
                :disabled="isSendingReply || isCheckingReply || store.pendingAttachmentUploads > 0"
                :busy="store.pendingAttachmentUploads > 0"
                :attached="replyAttachments"
                @files="onReplyAttachFiles"
                @cookie="onReplyAttachFromCookie"
              />
              <div class="ni-schedule-wrap ni-schedule-wrap-upward">
                <button
                  type="button"
                  class="btn btn-text ni-follow-up-btn"
                  :class="{ active: replyFollowUpAt }"
                  :disabled="isSendingReply"
                  aria-haspopup="menu"
                  :aria-expanded="replyFollowUpOpen"
                  @click="replyFollowUpOpen = !replyFollowUpOpen"
                >
                  <span class="material-symbols-outlined">notification_add</span>
                  <span>{{ replyFollowUpLabel }}</span>
                </button>
                <ScheduleMenu
                  v-if="replyFollowUpOpen && !isSendingReply"
                  :choices="scheduleOptions"
                  submit-label="Remind me"
                  custom-label="Custom follow-up time"
                  :clear-label="replyFollowUpAt ? 'Clear reminder' : ''"
                  @select="selectReplyFollowUp"
                  @clear="clearReplyFollowUp"
                />
              </div>
              <EmojiPicker
                :disabled="isSendingReply"
                @select="replyEditorRef?.insertText($event)"
              />
              <button class="btn btn-text" :disabled="isSendingReply" @click="discardReply">
                Discard
              </button>
              <label v-if="store.signatureHtml" class="ni-reply-signature">
                <input
                  type="checkbox"
                  :checked="includeReplySignature"
                  :disabled="isSendingReply"
                  @change="setIncludeReplySignature"
                />
                <span>Include signature</span>
              </label>
            </div>
          </div>
        </Transition>

        <div v-if="conversation.length" class="ni-thread-toolbar">
          <span>{{ threadCountLabel }}</span>
          <div class="ni-thread-toolbar-actions">
            <button
              v-if="hasUnchangedMessages"
              type="button"
              class="ni-thread-changes-toggle"
              @click="changesOnly = !changesOnly"
            >
              {{ changesOnly ? `Show all ${conversation.length} messages` : 'Show only changes' }}
            </button>
            <button
              v-if="collapsibleThreadIds.length"
              type="button"
              class="ni-thread-toggle-all"
              @click="toggleAllThreadMessages"
            >
              {{ allThreadExpanded ? 'Collapse all' : 'Expand all' }}
            </button>
          </div>
        </div>

        <div class="ni-conversation" aria-label="Conversation">
          <template v-for="message in conversationItems" :key="message.id">
            <div v-if="message.id === openEmail.id" class="ni-email-card">
              <div class="ni-email-card-header">
                <div class="ni-email-meta">
                  <div>
                    <span class="ni-email-sender">{{ openEmail.sender }}</span>
                    <ContactAddress
                      class="ni-email-address"
                      :address="openEmail.address"
                      :name="openEmail.sender"
                    />
                  </div>
                  <div class="ni-email-to" :title="openEmailRecipientAddresses">
                    <template v-if="openEmail.isSent && openEmail.recipients?.to?.[0]">
                      <span>To&nbsp;</span>
                      <ContactAddress
                        :address="openEmail.recipients.to[0].address"
                        :name="openEmail.recipients.to[0].name || ''"
                      />
                      <span v-if="openEmail.recipients.to.length > 1">
                        &nbsp;+{{ openEmail.recipients.to.length - 1 }}
                      </span>
                    </template>
                    <template v-else>To me</template>
                    <span class="material-symbols-outlined">unfold_more</span>
                  </div>
                </div>
                <div class="ni-email-header-right">
                  <button
                    class="ni-reader-btn"
                    title="Reply"
                    aria-label="Reply"
                    @click="replyToOpenEmail"
                  >
                    <span class="material-symbols-outlined">reply</span>
                  </button>
                  <button
                    v-if="canReplyAll"
                    class="ni-reader-btn"
                    title="Reply all"
                    aria-label="Reply all"
                    @click="replyAllToOpenEmail"
                  >
                    <span class="material-symbols-outlined">reply_all</span>
                  </button>
                  <button
                    class="ni-reader-btn"
                    title="Forward"
                    aria-label="Forward"
                    @click="forwardOpenEmail"
                  >
                    <span class="material-symbols-outlined">forward</span>
                  </button>
                  <button
                    class="ni-reader-btn"
                    :title="askChatGptTitle"
                    aria-label="Ask ChatGPT"
                    :disabled="!store.isOpenBodyResolved"
                    @click="askChatGptAboutOpenEmail"
                  >
                    <span class="material-symbols-outlined">smart_toy</span>
                  </button>
                  <span class="ni-email-time">{{ openEmail.date }}</span>
                  <span
                    v-if="openEmail.isSent"
                    class="ni-read-status ni-read-status-reader"
                    :class="{ opened: openEmail.readAt }"
                    :title="readReceiptTitle(openEmail)"
                  >
                    <span class="material-symbols-outlined" aria-hidden="true">{{
                      openEmail.readAt ? 'done_all' : 'check'
                    }}</span>
                    {{ openEmail.readAt ? readReceiptTitle(openEmail) : 'Not opened' }}
                  </span>
                </div>
              </div>
              <EmailBody
                ref="openBodyRef"
                :key="openEmail.id"
                :highlights="isReplyOpen ? replyUnanswered : NO_HIGHLIGHTS"
                :html="openEmailHtml"
                :text="store.openEmailText"
                :sender="openEmail.sender"
                :has-html-body="openEmail.hasHtml"
                :loading="store.isOpenBodyLoading"
                :body-resolved="store.isOpenBodyResolved"
                :show-images="showsRemoteImages(openEmail)"
                @keydown="forwardEmailKeydown"
                @unsubscribe-link="setContentUnsubscribe"
              />
            </div>
            <ThreadMessage
              v-else
              :message="message"
              :expanded="expandedThreadIds.has(message.id)"
              :show-images="threadMessageShowsImages(message)"
              @toggle="toggleThreadMessage(message.id)"
              @keydown="forwardEmailKeydown"
            />
          </template>
        </div>

        <div class="ni-reader-footer">
          <button class="ni-pill-btn" @click="replyToOpenEmail">
            <span class="material-symbols-outlined">reply</span>
            <span>Reply</span>
          </button>
          <button class="ni-pill-btn" @click="forwardOpenEmail">
            <span class="material-symbols-outlined">forward</span>
            <span>Forward</span>
          </button>
          <button
            class="ni-pill-btn"
            :title="askChatGptTitle"
            :disabled="!store.isOpenBodyResolved"
            @click="askChatGptAboutOpenEmail"
          >
            <span class="material-symbols-outlined">smart_toy</span>
            <span>Ask ChatGPT</span>
          </button>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
/* Groups the reply editor so it can be made inert as one, without adding
   a box to the reply's flex layout. */
.ni-reply-compose {
  display: contents;
}

.ni-label-loading {
  display: flex;
  justify-content: center;
}
</style>
