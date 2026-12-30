<script setup>
// The inbox: its list of mail (tabs, folders and day groups, useInboxTabs),
// the multi-select and its bulk bar (useInboxSelection, InboxBulkBar.vue),
// New senders decisions (useSenderScreening) and the reading panel
// (ReaderPane.vue, with the inline reply). What lives here is what joins
// them: the list's keyboard, opening an email and moving on from it.
import { scheduleEmail, smartSnoozeEmail, unsnoozeEmail } from '../stores/snoozeActions'
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  onWatcherCleanup,
  ref,
  shallowRef,
  watch,
} from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { FEED_ROUTE } from '../features/mail/theFeed'
import { scheduleChoices } from '../utils/schedule'
import { markRead } from '../stores/bulkRead'
import { useInboxStore, mapEmailRow } from '../stores/inbox'
import { useAppBusStore } from '../stores/appBus'
import { useContactInsightsStore } from '../stores/contactInsights'
import { useAuth } from '../composables/useAuth'
import { useCalendarRail } from '../composables/useCalendarRail'
import { useSwipeTabs } from '../composables/useSwipeTabs'
import { useInboxTabs } from '../composables/useInboxTabs'
import { useInboxSelection } from '../composables/useInboxSelection'
import { useSenderScreening } from '../composables/useSenderScreening'
import {
  forwardEmailKeydown,
  readReceiptTitle,
  useEmailDisplay,
} from '../composables/useEmailDisplay'
import EmailRow from '../components/EmailRow.vue'
import EmptyInboxState from '../components/EmptyInboxState.vue'
import ReaderPane from '../components/ReaderPane.vue'
import VirtualList from '../components/VirtualList.vue'
import { lazyComponent } from '../router/chunkReload'
import { scheduleIdleTask } from '../lib/scheduleIdleTask'

// The inbox can open without waiting for the next event and its calendar dependencies.
const NextCalendarEvent = lazyComponent(() => import('../components/NextCalendarEvent.vue'))
const TheFeed = lazyComponent(() => import('../components/TheFeed.vue'))
// The bulk bar is its own chunk, kept off the inbox's startup graph. It is
// fetched once the inbox is idle and then rendered directly, so the first
// tick shows it at once, offline too (the service worker caches it), and a
// deploy since the page loaded cannot reload the page and drop the selection.
// Until then (or if that fetch failed) the lazy wrapper loads it on first use.
const loadInboxBulkBar = () => import('../components/InboxBulkBar.vue')
const InboxBulkBar = shallowRef(lazyComponent(loadInboxBulkBar))
function prefetchInboxBulkBar() {
  // A stale-chunk reload resolves the import with nothing; leave the lazy
  // wrapper in place then rather than throw.
  loadInboxBulkBar().then(
    (module) => module && (InboxBulkBar.value = module.default),
    () => {},
  )
}

// A page that lists mail itself (the search results) mounts this view for its
// reading panel alone, so an email opens over that page's own list. With
// readerOnly the inbox is neither loaded nor shown, and the reader has no
// list of its own to step through or to follow.
const props = defineProps({
  readerOnly: { type: Boolean, default: false },
})

const store = useInboxStore()
const appBus = useAppBusStore()
const { isOpen: calendarRailOpen } = useCalendarRail()
const contactInsights = useContactInsightsStore()
const route = useRoute()
const router = useRouter()
const { user } = useAuth()
const { showsRemoteImages, emailHasAiSummary } = useEmailDisplay()

const list = useInboxTabs({ readerOnly: () => props.readerOnly })
const {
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
  virtualMailRows,
  flatEmails,
} = list

const readingList = computed(() => isFeed.value && route.query.readLater === '1')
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
// A first guess until VirtualList measures the row: a row with a preview
// line under its subject is taller than one without.
const estimateMailRow = (row) => {
  if (row.kind === 'group') return 56
  return row.email.preview ? 58 : 40
}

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

function toggleStar(email) {
  store.toggleStar(email)
}

function toggleUnread(email) {
  store.setUnread(email, !email.unread)
}

// Marks every unread email of one day group as read.
function markGroupRead(group) {
  void markRead(store, group.emails)
}

function removeEmail(email) {
  store.archiveEmail(email)
}

const selection = useInboxSelection(list)
const { selectedEmails, isSelected, toggleSelect, clearSelection, bulkLabelOpen } = selection

// --- Reading panel (open-email state lives in the store so the command
// palette can act on it globally) ---
const openEmail = computed(() => store.openEmail)
const openIndex = computed(() => flatEmails.value.indexOf(openEmail.value))

const screening = useSenderScreening({ activeFilter, flatEmails, openIndex, openReader })
const { decidingSenders, decidingOpenSender, decideOpenSender } = screening

// The AI Inbox's triage rows link here as /inbox?open=<message id>. The list
// is usually still in flight when the route lands, so this waits for the email
// to arrive rather than giving up on the first miss. Each id opens once, so
// closing the reader does not immediately reopen it; a tab in the window dock
// asks again (emailOpenRequests) to bring its email back.
const requestedEmailId = computed(() => (route.query.open ? String(route.query.open) : ''))
const requestedAction = computed(() =>
  ['done', 'snooze', 'reply'].includes(String(route.query.action ?? ''))
    ? String(route.query.action)
    : '',
)
const linkedRequest = computed(() => route.query.linked === '1' && !!requestedEmailId.value)
const dockedLink = computed(() =>
  store.dockTabs.find((tab) => tab.item?.meta?.linked && tab.item.id === requestedEmailId.value),
)
let openedFromRoute = ''

function clearRouteAction(dropOpen = false) {
  const query = { ...route.query }
  delete query.action
  if (dropOpen) delete query.open
  router.replace({ query })
}

function applyRequestedAction(email, action, { linked = false } = {}) {
  if (action === 'done') {
    clearRouteAction(true)
    if (!email.isArchived) store.archiveEmail(email)
    return
  }
  if (action === 'snooze') {
    clearRouteAction(true)
    const choice = scheduleChoices()[0]
    if (choice) void scheduleEmail(store, email, choice.date.toISOString(), choice.label)
    return
  }
  openedFromRoute = email.id
  if (linked) {
    store.openReader(email, { linked: true })
  } else {
    if (activeTab.value && !emailInTab(email, activeTab.value)) {
      const home = inboxTabs.value.find((tab) => emailInTab(email, tab.id))
      if (home) store.setInboxTab(home.id)
    }
    store.openReader(email)
  }
  if (action === 'reply') {
    clearRouteAction(false)
    appBus.requestReaderAction('reply')
  }
}

// Clear a dismissed or unavailable citation so clicking it again navigates
// even when we are still on the same inbox page.
function clearLinkedRequest(id) {
  if (!linkedRequest.value || requestedEmailId.value !== id) return
  const query = { ...route.query }
  delete query.open
  delete query.linked
  delete query.action
  router.replace({ query })
}

// File search, restored dock tabs, and cold-started notification actions may
// link to sent, archived or older messages outside every loaded list. Hydrate
// by id without adding a list row.
async function restoreLinkedEmail(id, tab, action = '') {
  const controller = new AbortController()
  onWatcherCleanup(() => controller.abort())
  const { signal } = controller
  const generation = store.composeGeneration
  const previous = store.openEmailId
  const current = () =>
    !signal.aborted && generation === store.composeGeneration && previous === store.openEmailId
  try {
    const [{ loadListedEmails }, headers] = await Promise.all([
      import('../features/mail/assistantChat'),
      store.authHeaders(),
    ])
    if (!current()) return
    const [row] = await loadListedEmails([id], headers, signal)
    if (!current()) return
    if (row?.id !== id) throw new Error('Missing linked message')
    if (tab) tab.linkedEmail = mapEmailRow(row)
    else applyRequestedAction(mapEmailRow(row), action, { linked: true })
  } catch {
    if (current()) {
      if (action) clearRouteAction(true)
      else clearLinkedRequest(id)
      store.notify('Could not reopen this message. Try again.', 'error')
    }
  }
}

watch(
  [
    requestedEmailId,
    requestedAction,
    () => store.emailById(requestedEmailId.value) ?? dockedLink.value?.linkedEmail,
    () => appBus.emailOpenRequests,
    () => store.isInboxLoaded,
    dockedLink,
    linkedRequest,
  ],
  ([id, action, email, requests, inboxLoaded, tab, linked], [, , , previousRequests] = []) => {
    if (!id || requests !== previousRequests) openedFromRoute = ''
    if (!id || (openedFromRoute === id && !action)) return
    if (!email) {
      // Close the displaced reader before the async lookup captures its
      // state. A subsequent choice of a different message still wins.
      if (linked && store.openEmailId && store.openEmailId !== id) store.closeReader()
      if (tab || linked || (action && inboxLoaded)) void restoreLinkedEmail(id, tab, action)
      return
    }
    applyRequestedAction(email, action, { linked: Boolean(tab || linked) })
  },
  { immediate: true },
)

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
  list.revealEmail(email)
  store.openReader(email)
}

// The reader closes its own menus when the open email changes.
function closeReader() {
  store.closeReader()
}

// The highlight follows the open email, so Up and Down continue from the one
// last read once the reader closes. The reader resets itself, and fetches the
// body, on the same change (ReaderPane.vue).
watch(
  () => store.openEmailId,
  (id, previous) => {
    if (previous && previous !== id) clearLinkedRequest(previous)
    if (id) {
      highlightedId.value = id
      nextTick(() => mailList.value?.scrollToKey(`email:${id}`))
    }
  },
)

watch(filteredEmails, (emails) => {
  // A commitment or saved newsletter can open before the first page
  // arrives, and its source need not be in the selected tab or Today.
  if (
    store.linkedEmail &&
    (showInboxTabs.value ||
      readingList.value ||
      (linkedRequest.value && store.linkedEmail.id === requestedEmailId.value))
  )
    return
  if (openEmail.value && !emails.some((email) => email.id === openEmail.value.id)) {
    closeReader()
  }
})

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
function toggleOpenEmailSpam() {
  removeOpenEmail((email) => store.setSpam(email, !email.isSpam))
}

async function scheduleOpenEmail(choice) {
  if (!openEmail.value) return
  const email = openEmail.value
  const index = openIndex.value
  if (choice.clear) {
    await unsnoozeEmail(store, email)
    return
  }
  const scheduled = choice.smartSnooze
    ? await smartSnoozeEmail(store, email, choice.smartSnooze)
    : await scheduleEmail(store, email, choice.date.toISOString(), choice.label)
  if (scheduled) advanceReader(index)
}

// Outbound rows (Sent view, and sent copies surfaced by search) show who the
// mail went to; inbound rows show who it came from.
function rowSender(email) {
  return email.isSent ? `To: ${email.to ?? email.address}` : email.sender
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
    selection.bulkCategoryOpen.value ||
    selection.bulkScheduleOpen.value,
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

// The reader's dialogs (the reply's Share availability and Attach from Cookie,
// and an attachment's Save to Documents) are teleported to <body>, outside the
// reader they belong to.
const REPLY_DIALOG_CLASSES = [
  'availability-dialog',
  'attach-cookie-dialog',
  'save-documents-dialog',
]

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
      selection.markSelectedDone()
      return
    }
    if (e.key === 'I' && e.shiftKey) {
      e.preventDefault()
      selection.markSelectedRead()
      return
    }
    if (e.key === '#') {
      e.preventDefault()
      selection.deleteSelected()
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

function onDocumentClick(e) {
  // Resolve ancestry from the event's composed path, captured at dispatch: a
  // menu item that closes its own menu is detached by the time this document
  // listener runs, so target.closest() would no longer find its wrapper. The
  // reader closes its own menus (ReaderPane.vue).
  const path = e.composedPath()
  const within = (className) => path.some((node) => node?.classList?.contains(className))
  const clickedReader = within('ni-reader')
  const clickedAvailabilityDialog = REPLY_DIALOG_CLASSES.some(within)
  if (!within('ni-schedule-wrap')) selection.closeBulkMenus()
  // Clicks inside the command palette must not close the reader — its
  // email commands read the open email as they run. Nor must closing the
  // keyboard shortcuts help, whose close button and backdrop sit over the
  // page, nor the bucket and its header button: a bucket row that opens an
  // email has done so by the time this listener runs on the same click. The
  // window dock's tabs open and close the reader themselves in the same way.
  if (
    !openEmail.value ||
    store.isCommandPaletteOpen ||
    // Opening or dismissing top-bar controls keeps the current email and reply.
    within('profile-container') ||
    within('spaces') ||
    within('search-bar-container') ||
    within('search-overlay') ||
    within('tools-toggle') ||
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
  // without dismissing the reader, and so does a toast (its Reload saves the
  // reply being written in it).
  if (
    clickedReader ||
    within('toast') ||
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

onMounted(() => {
  document.addEventListener('keydown', onKeydown)
  document.addEventListener('click', onDocumentClick)
  if (!props.readerOnly) scheduleIdleTask(prefetchInboxBulkBar)
})
onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown)
  document.removeEventListener('click', onDocumentClick)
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
      <nav v-if="isFeed" class="feed-nav" aria-label="The Feed">
        <RouterLink :to="FEED_ROUTE" :aria-current="!readingList ? 'page' : null">Today</RouterLink>
        <RouterLink
          :to="{ ...FEED_ROUTE, query: { ...FEED_ROUTE.query, readLater: '1' } }"
          :aria-current="readingList ? 'page' : null"
        >
          <span class="material-symbols-outlined" aria-hidden="true">bookmark</span>
          Read Later
        </RouterLink>
      </nav>
    </div>

    <!-- The Feed reads like a blog: the day's newsletters, each one open. -->
    <TheFeed
      v-if="isFeed && !readerOnly"
      :key="store.composeGeneration"
      :saved-only="readingList"
      :emails="filteredEmails"
      :shows-images="showsRemoteImages"
      @open="openReader"
      @done="removeEmail"
      @keydown="forwardEmailKeydown"
    >
      <template #default="{ hasRssItems }">
        <div
          v-if="store.isLabelRefreshing && !filteredEmails.length"
          class="ni-empty ni-label-loading"
          role="status"
          aria-label="Loading emails"
        >
          <div class="spinner" aria-hidden="true"></div>
        </div>
        <div class="ni-empty" v-else-if="!filteredEmails.length && !hasRssItems">
          {{ emptyText }}
        </div>
        <button
          v-if="showLoadMore"
          class="ni-load-more"
          :disabled="isLoadingMore"
          @click="loadMore"
        >
          {{ isLoadingMore ? 'Loading…' : 'Load more' }}
        </button>
      </template>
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
        <EmptyInboxState
          v-if="showInboxZero"
          class="ni-inbox-zero"
          :title="inboxPaused ? 'No important emails in your inbox.' : 'No emails in your inbox.'"
          :subtitle="
            inboxPaused
              ? 'Nothing to do here but nap. New important mail will show up on its own.'
              : 'Nothing to do here but nap. New mail that needs you will show up on its own.'
          "
        />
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

    <!-- Bulk action bar: floats over the list while any row is checked. It
         loads the first time one is. -->
    <Transition name="ni-bulk">
      <component
        :is="InboxBulkBar"
        v-if="selectedEmails.length"
        :selection="selection"
        :screening="screening"
        :active-filter="activeFilter"
        :count="selectedEmails.length"
        :deciding="decidingSenders"
      />
    </Transition>

    <ReaderPane
      :reader-only="readerOnly"
      :active-filter="activeFilter"
      :deciding-open-sender="decidingOpenSender"
      :deciding-senders="decidingSenders"
      @archive="archiveOpenEmail"
      @toggle-spam="toggleOpenEmailSpam"
      @snooze="scheduleOpenEmail"
      @decide-sender="decideOpenSender"
    />
  </div>
</template>

<style scoped>
.ni-header:has(.feed-nav) {
  flex-wrap: wrap;
  gap: 12px;
}
.feed-nav {
  display: flex;
  align-items: center;
  padding: 3px;
  border-radius: 9px;
  background: var(--bg-input);
}
.feed-nav a {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 12px;
  height: 32px;
  border-radius: 7px;
  text-decoration: none;
  color: var(--text-secondary);
  font-size: 14px;
  font-weight: 500;
}
.feed-nav a:hover {
  color: var(--text-primary);
}
.feed-nav a[aria-current='page'] {
  color: var(--text-primary);
  background: var(--bg-dialog);
  box-shadow: var(--shadow-sm);
}
.feed-nav .material-symbols-outlined {
  font-size: 18px;
}
@media (max-width: 500px) {
  .feed-nav a {
    padding: 0 8px;
    font-size: 13px;
  }
}

.ni-label-loading {
  display: flex;
  justify-content: center;
}
</style>
