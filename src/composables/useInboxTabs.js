import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'

import {
  useInboxStore,
  inboxTabForCategory,
  isImportantCategory,
  PRIORITY_TAB,
  OTHER_TAB,
} from '../stores/inbox'
import { isDueNow } from '../stores/mailboxModel'
import { pauseInbox, resumeInbox } from '../features/mail/inboxPause'
import { PAPER_TRAIL_LABEL } from '../features/mail/paperTrail'
import { isFeedQuery, isFromToday } from '../features/mail/theFeed'
import { snoozeLabel } from '../features/mail/smartSnooze'

const DAY_MONTH_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
})
const DAY_MONTH_YEAR_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
})
import { scheduleChoices } from '../utils/schedule'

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

/**
 * The inbox view's list: which folder or label the route asks for, the
 * category tabs over the plain inbox, and the day groups the list shows.
 * `readerOnly` returns whether the view is only a reading panel, in which
 * case nothing is loaded and the list is empty.
 */
export function useInboxTabs({ readerOnly, folderQuery }) {
  const store = useInboxStore()
  const route = useRoute()
  const query = computed(() => (folderQuery ? folderQuery() : route.query))

  const activeFilter = computed(() => (FILTER_META[query.value.filter] ? query.value.filter : null))

  // The Feed is the Newsletters label folder narrowed to today's mail, shown as
  // a blog of open posts instead of rows (components/TheFeed.vue). The folder
  // spans Done, and Done leaves its posts in place while The Feed is open.
  const isFeed = computed(() => isFeedQuery(query.value))

  // The sent list refreshes on every visit — cheap, and it picks up mail sent
  // from other devices since the last look.
  watch(
    [activeFilter, () => query.value.label, isFeed],
    ([filter, label, feed]) => {
      if (readerOnly()) return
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
    if (readerOnly()) return []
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
    if (activeFilter.value === 'label') return query.value.label
    return FILTER_META[activeFilter.value]?.title
  })

  // Paper Trail is a label folder with its own icon and empty state.
  const isPaperTrail = computed(
    () => activeFilter.value === 'label' && query.value.label === PAPER_TRAIL_LABEL,
  )

  const headerIcon = computed(() => {
    if (isFeed.value) return 'auto_stories'
    return isPaperTrail.value ? 'receipt_long' : FILTER_META[activeFilter.value]?.icon
  })

  const headerIconStyle = computed(() => {
    if (activeFilter.value !== 'label' || isFeed.value) return undefined
    const label = store.allLabels.find((l) => l.name === query.value.label)
    return label ? { color: label.color } : undefined
  })

  const emptyText = computed(() => {
    if (isFeed.value) return 'No newsletters today.'
    return isPaperTrail.value
      ? 'No receipts or confirmations yet.'
      : (FILTER_META[activeFilter.value]?.emptyText ?? '')
  })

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
          (snoozeLabel(email.smartSnooze) || choice?.label) ??
          DAY_MONTH_FORMATTER.format(scheduledFor)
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
              : sentAt.getFullYear() !== now.getFullYear()
                ? DAY_MONTH_YEAR_FORMATTER.format(sentAt)
                : DAY_MONTH_FORMATTER.format(sentAt)
        if (!groups.has(label)) groups.set(label, [])
        groups.get(label).push(email)
      }
      return [...groups].map(([label, emails]) => group(label, emails))
    }

    const today = []
    const reminders = new Map()
    const yesterday = []
    const lastSevenDays = []
    const earlier = []
    for (const email of filteredEmails.value) {
      if (!activeFilter.value && !store.activeSearchQuery && isDueNow(email, now)) {
        // Important also includes future follow-ups. Group by the local
        // reminder day, never the original sent date or the tab it landed in.
        const scheduled = new Date(email.scheduledFor ?? NaN)
        const due = scheduled <= now ? scheduled : new Date(email.followUpAt ?? NaN)
        if (Number.isFinite(due.getTime())) {
          const day = due.setHours(0, 0, 0, 0)
          if (!reminders.has(day)) reminders.set(day, [])
          reminders.get(day).push(email)
          continue
        }
      }
      const sentAt = new Date(email.sentAt).getTime()
      if (sentAt >= startOfToday) today.push(email)
      else if (sentAt >= startOfToday - DAY) yesterday.push(email)
      else if (sentAt >= startOfToday - 7 * DAY) lastSevenDays.push(email)
      else earlier.push(email)
    }
    const groups = []
    for (const [stamp, emails] of [...reminders].sort(([a], [b]) => a - b)) {
      const due = new Date(stamp)
      const format =
        due.getFullYear() === now.getFullYear() ? DAY_MONTH_FORMATTER : DAY_MONTH_YEAR_FORMATTER
      groups.push(group(stamp === startOfToday ? 'Due today' : `Due ${format.format(due)}`, emails))
    }
    if (today.length) groups.push(group('Today', today))
    if (yesterday.length) groups.push(group('Yesterday', yesterday))
    if (lastSevenDays.length) groups.push(group('Last seven days', lastSevenDays))
    if (earlier.length) groups.push(group('Earlier', earlier))
    return groups
  })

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
      (label === emailGroups.value[0]?.label || label.startsWith('Due ') || label === 'Today')
    )
  }

  function toggleGroup(label) {
    groupOpenOverrides.value = new Map(groupOpenOverrides.value).set(label, !isGroupOpen(label))
  }

  // Auto-advance can cross from an expanded day into a collapsed one. Opens
  // the email's group as well so its row behind the reader stays visible.
  function revealEmail(email) {
    if (store.activeSearchQuery || activeFilter.value) return
    const group = emailGroups.value.find(({ emails }) =>
      emails.some((candidate) => candidate.id === email.id),
    )
    if (group && !isGroupOpen(group.label)) {
      groupOpenOverrides.value = new Map(groupOpenOverrides.value).set(group.label, true)
    }
  }

  const virtualMailRows = computed(() =>
    emailGroups.value.flatMap((group) => [
      { key: `group:${group.label}`, kind: 'group', group },
      ...(isGroupOpen(group.label)
        ? group.emails.map((email) => ({ key: `email:${email.id}`, kind: 'email', email }))
        : []),
    ]),
  )

  const flatEmails = computed(() => emailGroups.value.flatMap((g) => g.emails))

  return {
    activeFilter,
    isFeed,
    inboxPaused,
    toggleInboxPause,
    emailInTab,
    inboxTabs,
    showInboxTabs,
    activeTab,
    filteredEmails,
    headerTitle,
    headerIcon,
    headerIconStyle,
    emptyText,
    showInboxZero,
    showLoadMore,
    showDonePager,
    isLoadingMore,
    loadMore,
    groupUnreadCounts,
    isGroupOpen,
    toggleGroup,
    revealEmail,
    virtualMailRows,
    flatEmails,
  }
}
