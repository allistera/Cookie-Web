<script setup>
import { computed, getCurrentScope, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useInboxStore } from './stores/inbox'
import { useToastStore } from './stores/toasts'
import { useSavedViewsStore } from './stores/savedViews'
import { useOutOfOfficeStore } from './stores/outOfOffice'
import { useSendersStore } from './stores/senders'
import { useBucketsStore } from './stores/buckets'
import { useSidebarWidth } from './composables/useSidebarWidth'
import { useContactInsightsStore } from './stores/contactInsights'
import { clearOfflineData, setOfflineOwner } from './lib/offlineCache'
import { createCollapsedSection } from './lib/collapsedSection'
import { drainDraftRecoveryWrites } from './features/mail/draftRecovery'
import { installOutboxSync, outboxPending, refreshOutboxPending, syncOutbox } from './lib/outbox'
import { isOnline } from './lib/connectivity'
import { clearCachedMail } from './lib/serviceWorker'
import { loadMaterialSymbols } from './lib/iconFont'
import { PAPER_TRAIL_LABEL, PAPER_TRAIL_ROUTE } from './features/mail/paperTrail'
import { FEED_ROUTE, isFeedQuery } from './features/mail/theFeed'
import { scheduleIdleTask } from './lib/scheduleIdleTask'
import SidebarLayout from './components/SidebarLayout.vue'
import LoadingBar from './components/LoadingBar.vue'
import { useAuth } from './composables/useAuth'
import { useBucketPin } from './composables/useBucketCandidate'
import { setCalendarsOwner } from './composables/calendarOwner'
import { useCalendarRail } from './composables/useCalendarRail'
import { useTasksRail } from './composables/useTasksRail'
import { useTitleUnreadBadge } from './composables/useTitleUnreadBadge'
import { useAppBadge } from './composables/useAppBadge'
import { useVisibleInterval } from './composables/useVisibleInterval'
import { lazyComponent } from './router/chunkReload'

// Lazy chunks: one retry, then the stale-chunk reload (see router/chunkReload).
const OutOfOfficeBanner = lazyComponent(() => import('./components/OutOfOfficeBanner.vue'))
const SidebarResizer = lazyComponent(() => import('./components/SidebarResizer.vue'))
const ChatDrawer = lazyComponent(() => import('./components/ChatDrawer.vue'))
const ContactInsightsDrawer = lazyComponent(() => import('./components/ContactInsightsDrawer.vue'))
const CommandPalette = lazyComponent(() => import('./components/CommandPalette.vue'))
const KeyboardShortcutsDialog = lazyComponent(
  () => import('./components/KeyboardShortcutsDialog.vue'),
)
const ComposerWindow = lazyComponent(() => import('./components/ComposerWindow.vue'))
const WindowDock = lazyComponent(() => import('./components/WindowDock.vue'))
const DocumentsSidebar = lazyComponent(() => import('./components/DocumentsSidebar.vue'))
const TasksSidebar = lazyComponent(() => import('./components/TasksSidebar.vue'))
const AutomationsSidebar = lazyComponent(() => import('./components/AutomationsSidebar.vue'))
const SavedViewsSidebar = lazyComponent(() => import('./components/SavedViewsSidebar.vue'))
const SavedViewEditor = lazyComponent(() => import('./components/SavedViewEditor.vue'))
const BucketPanel = lazyComponent(() => import('./components/BucketPanel.vue'))
const CalendarRail = lazyComponent(() => import('./components/CalendarRail.vue'))
const TasksRail = lazyComponent(() => import('./components/TasksRail.vue'))
const DesktopMenuBarBridge = lazyComponent(() => import('./components/DesktopMenuBarBridge.vue'))
const isDesktop = Boolean(globalThis.__cookieDesktop)

const store = useInboxStore()
const toastStore = useToastStore()
const savedViewsStore = useSavedViewsStore()
const outOfOfficeStore = useOutOfOfficeStore()
const sendersStore = useSendersStore()
const contactInsightsStore = useContactInsightsStore()
const bucketsStore = useBucketsStore()
const route = useRoute()
const router = useRouter()

const { loginWithRedirect, logout, isAuthenticated, user, isLoading } = useAuth()
const showLogoutMenu = ref(false)
const showMoreNav = ref(false)
// On a narrow screen the sidebar of every app folds behind one button.
const navigationOpen = ref(false)
watch(
  () => route.fullPath,
  () => {
    navigationOpen.value = false
  },
)
// A temporary sidebar width set by dragging SidebarResizer; unset keeps
// each sidebar's own default.
const { width: sidebarWidth } = useSidebarWidth()
// The mail Labels section folds down to its heading.
const labelsSection = createCollapsedSection('cookie-mail-labels-collapsed')
const sidebarWidthStyle = computed(() =>
  sidebarWidth.value ? { '--sidebar-width': `${sidebarWidth.value}px` } : undefined,
)

// Which Cookie app the current route belongs to; drives the header switcher,
// the logo suffix, and which left sidebar (if any) renders.
const APPS = {
  email: { label: 'Email', icon: 'mail', to: '/inbox' },
  tasks: { label: 'Tasks', icon: 'task_alt', to: '/tasks' },
  calendar: { label: 'Calendar', icon: 'calendar_month', to: '/calendar' },
  documents: { label: 'Documents', icon: 'description', to: '/documents' },
  automations: { label: 'Automations', icon: 'bolt', to: '/automations' },
}
const activeApp = computed(() => {
  if (route.name === 'calendar') return 'calendar'
  if (route.name === 'documents' || route.name === 'document-file') return 'documents'
  if (route.name === 'tasks' || route.name === 'task-habits') return 'tasks'
  if (route.name === 'automations') return 'automations'
  return 'email'
})
// The read-only day calendar docked on the right (closed by default, kept
// per browser). Mail, Documents and Tasks only: Calendar is the full view.
const calendarRail = useCalendarRail()
const calendarRailAvailable = computed(() =>
  ['email', 'documents', 'tasks'].includes(activeApp.value),
)
const showCalendarRail = computed(() => calendarRailAvailable.value && calendarRail.isOpen.value)
// Today's and the Inbox's tasks, docked in the same place. Mail and Documents
// only: Tasks is the full view. One rail shows at a time, so opening either
// puts the other away.
const tasksRail = useTasksRail()
const tasksRailAvailable = computed(() => ['email', 'documents'].includes(activeApp.value))
const showTasksRail = computed(() => tasksRailAvailable.value && tasksRail.isOpen.value)
function toggleRail(rail, other) {
  if (!rail.isOpen.value) other.setOpen(false)
  rail.toggle()
}
// An open daily note pins the rail to the note's day. The documents store
// lives in a lazy chunk, so it is only imported once Documents is visited.
const documentsStoreRef = shallowRef(null)
watch(
  () => activeApp.value === 'documents',
  async (onDocuments) => {
    if (!onDocuments || documentsStoreRef.value) return
    try {
      const { useDocumentsStore } = await import('./stores/documents')
      documentsStoreRef.value = useDocumentsStore()
    } catch {
      // Stale chunk or offline load error is handled by vite:preloadError.
    }
  },
  { immediate: true },
)
const calendarRailDate = computed(() =>
  activeApp.value === 'documents' ? (documentsStoreRef.value?.openDocDailyDate ?? null) : null,
)

function isEditableTarget(event) {
  const target = event.target instanceof Element ? event.target : null
  if (!target) return false
  if (target instanceof HTMLElement && target.isContentEditable) return true
  return Boolean(target.closest('input, textarea, select, [contenteditable]'))
}

// ] shows or hides the calendar rail, [ the tasks rail.
function onRailKeydown(event) {
  const calendar = event.key === ']'
  if (
    (!calendar && event.key !== '[') ||
    event.repeat ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    isEditableTarget(event) ||
    !(calendar ? calendarRailAvailable : tasksRailAvailable).value ||
    store.isCommandPaletteOpen ||
    store.isShortcutsHelpOpen
  ) {
    return
  }
  event.preventDefault()
  if (calendar) toggleRail(calendarRail, tasksRail)
  else toggleRail(tasksRail, calendarRail)
}

// The sidebar link tracks pending sender reviews; the header bell tracks both
// unread inbox mail and pending sender reviews (both respect Inbox Pause).
const screeningNotificationCount = computed(() => (store.inboxPause ? 0 : store.screeningCount))
const screeningRoute = '/inbox?filter=screening'
const notificationCount = computed(
  () => store.visibleUnreadCount + screeningNotificationCount.value,
)
const notificationLabel = computed(() => {
  const parts = []
  if (store.visibleUnreadCount) {
    parts.push(
      `${store.visibleUnreadCount} unread email${store.visibleUnreadCount === 1 ? '' : 's'}`,
    )
  }
  if (screeningNotificationCount.value) {
    parts.push(
      `${screeningNotificationCount.value} new sender${screeningNotificationCount.value === 1 ? '' : 's'}`,
    )
  }
  if (!parts.length) return ''
  return store.visibleUnreadCount ? `Open ${parts.join(' and ')}` : `Review ${parts[0]}`
})
const notificationTarget = computed(() => (store.visibleUnreadCount ? '/inbox' : screeningRoute))

// Keep conditional destinations in the editor so an empty folder keeps
// its place. Drafts is a child of Sent and moves with it.
const mailSections = computed(() => [
  {
    id: 'areas',
    label: 'Areas',
    items: [
      {
        id: 'ai',
        label: 'AI Today',
        icon: 'auto_awesome',
        to: '/ai-today',
        active: route.name === 'ai-inbox',
      },
      {
        id: 'commitments',
        label: 'Commitments',
        icon: 'flag',
        to: '/commitments',
        active: route.name === 'commitments',
      },
      {
        id: 'timeline',
        label: 'Timeline',
        icon: 'history',
        to: '/timeline',
        active: route.name === 'timeline',
      },
      {
        id: 'people',
        label: 'People',
        icon: 'person',
        to: '/people',
        active: route.name === 'people' || route.name === 'person-detail',
      },
      {
        id: 'spaces',
        label: 'Spaces',
        icon: 'grid_view',
        to: '/spaces',
        active: route.name === 'spaces',
      },
      {
        id: 'paper',
        label: 'Paper Trail',
        icon: 'receipt_long',
        to: PAPER_TRAIL_ROUTE,
        active: route.query.label === PAPER_TRAIL_LABEL,
      },
      {
        id: 'feed',
        label: 'The Feed',
        icon: 'auto_stories',
        to: FEED_ROUTE,
        active: isFeedQuery(route.query),
      },
      {
        id: 'screening',
        label: 'New senders',
        icon: 'person',
        to: screeningRoute,
        active: route.query.filter === 'screening',
        hidden: !screeningNotificationCount.value && route.query.filter !== 'screening',
      },
    ],
  },
  {
    id: 'boxes',
    label: 'Boxes',
    hint: 'Links below More start folded. Drafts moves with Sent.',
    items: [
      {
        id: 'inbox',
        label: 'Inbox',
        icon: 'inbox',
        to: '/inbox',
        active: route.name === 'traditional-inbox' && !route.query.filter,
      },
      mailbox(
        'starred',
        'Starred',
        'star',
        !store.starredCount && route.query.filter !== 'starred',
      ),
      { id: 'more', label: 'More' },
      mailbox('snoozed', 'Snoozed', 'schedule', !store.snoozedCount),
      {
        id: 'scheduled',
        label: 'Scheduled',
        icon: 'upcoming',
        to: '/scheduled',
        active: route.name === 'scheduled-sends',
        hidden: !store.scheduledSendCount,
      },
      mailbox('done', 'Done', 'task_alt'),
      mailbox('sent', 'Sent', 'send'),
      mailbox('spam', 'Spam', 'report', !store.spamCount),
      mailbox(
        'blocked',
        'Blocked',
        'visibility_off',
        !store.blockedCount && route.query.filter !== 'blocked',
      ),
      {
        id: 'recycle-bin',
        label: 'Recycle Bin',
        icon: 'delete',
        to: '/recycle-bin',
        active: route.name === 'recycle-bin',
      },
    ],
  },
  { id: 'saved', label: 'Saved views' },
  { id: 'labels', label: 'Labels' },
])

function mailbox(id, label, icon, hidden = false) {
  return {
    id,
    label,
    icon,
    to: { path: '/inbox', query: { filter: id } },
    active: route.query.filter === id,
    hidden,
  }
}

function visibleBoxes(items) {
  const boxes = items.filter((box) => !box.hidden)
  const more = boxes.findIndex((box) => box.id === 'more')
  if (more === boxes.length - 1) return boxes.slice(0, more)
  return showMoreNav.value ? boxes : boxes.slice(0, more + 1)
}

// Undo-send toast: hovering pauses the countdown and reveals the Undo button;
// leaving resumes it. Undo cancels the send and reopens the composer.
const undoSendHover = ref(false)

function onUndoSendEnter() {
  undoSendHover.value = true
  store.pausePendingSend()
}

function onUndoSendLeave() {
  undoSendHover.value = false
  store.resumePendingSend()
}

function undoSend() {
  undoSendHover.value = false
  store.undoPendingSend()
}

function onUndoKeydown(event) {
  const canUndo = store.pendingSend || toastStore.toasts.some((toast) => toast.action)
  if (
    event.key !== 'u' ||
    event.repeat ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    isEditableTarget(event) ||
    store.isCommandPaletteOpen ||
    !canUndo
  ) {
    return
  }

  event.preventDefault()
  if (store.pendingSend) undoSendHover.value = false
  store.undoLatestAction()
}

const chatDrawerLoaded = ref(store.isChatDrawerActive)
const contactInsightsLoaded = ref(contactInsightsStore.isOpen)
const bucketPanelLoaded = ref(bucketsStore.isOpen)
const commandPaletteLoaded = ref(store.isCommandPaletteOpen)
const shortcutsHelpLoaded = ref(store.isShortcutsHelpOpen)
const composerLoaded = ref(store.isComposerActive)

watch(
  () => store.isChatDrawerActive,
  (active) => {
    if (active) {
      chatDrawerLoaded.value = true
      contactInsightsStore.close()
    }
  },
)
watch(
  () => contactInsightsStore.isOpen,
  (active) => {
    if (active) contactInsightsLoaded.value = true
  },
)
watch(
  () => bucketsStore.isOpen,
  (open) => {
    if (open) bucketPanelLoaded.value = true
  },
)
watch(activeApp, (app) => {
  if (app !== 'email') contactInsightsStore.close()
})
watch(
  () => store.isComposerActive,
  (active) => {
    if (active) composerLoaded.value = true
  },
)

// The one '/' shortcut for the command palette: opens it and, on first use,
// mounts it (it is lazy-loaded, so it cannot listen for the key itself).
function onCommandPaletteKeydown(event) {
  if (
    event.key !== '/' ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    isEditableTarget(event) ||
    store.isCommandPaletteOpen
  ) {
    return
  }
  event.preventDefault()
  commandPaletteLoaded.value = true
  store.isCommandPaletteOpen = true
}

// '?' opens the keyboard shortcuts help (and mounts it, on first use, like the
// palette above). The open dialog catches its own keys, '?' included, to close.
function onShortcutsHelpKeydown(event) {
  if (
    event.key !== '?' ||
    event.repeat ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    isEditableTarget(event) ||
    store.isCommandPaletteOpen ||
    store.isShortcutsHelpOpen ||
    // Another modal (a native <dialog> sits in the top layer, above the help)
    // keeps its keys.
    document.querySelector('dialog[open], [aria-modal="true"]')
  ) {
    return
  }
  event.preventDefault()
  shortcutsHelpLoaded.value = true
  store.isShortcutsHelpOpen = true
}

watch(
  () => store.isShortcutsHelpOpen,
  (open) => {
    if (open) shortcutsHelpLoaded.value = true
  },
)

// 'b' pins whatever is open (an email, document, task or event; the view
// showing it registers it, see composables/useBucketCandidate.js) to the
// bucket, or unpins it when it is already there. The first pin makes the
// bucket and its header button. Plain key only, never while typing.
const pinToBucket = useBucketPin()
function onBucketKeydown(event) {
  if (
    event.key !== 'b' ||
    event.repeat ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    isEditableTarget(event) ||
    store.isCommandPaletteOpen ||
    store.isShortcutsHelpOpen ||
    !bucketsStore.candidate
  ) {
    return
  }
  event.preventDefault()
  pinToBucket()
}

function onGlobalKeydown(event) {
  onUndoKeydown(event)
  onCommandPaletteKeydown(event)
  onShortcutsHelpKeydown(event)
  onBucketKeydown(event)
  onRailKeydown(event)
}

// The bucket clears itself after its time (three days unless changed).
const expireBucket = () => bucketsStore.expireIfDue()
useVisibleInterval(expireBucket, 60_000)

// The bucket's icon is stored like a document's (features/documents/documentIcons.js): an
// emoji, or `ms:<name>` for a Material Symbols glyph. Read here by hand so
// the header does not pull that module's whole catalogue into the entry.
const bucketIcon = computed(() => {
  const icon = String(bucketsStore.bucket?.icon ?? '')
  const symbol = icon.startsWith('ms:') ? icon.slice('ms:'.length) : ''
  if (/^[a-z0-9_]{1,64}$/.test(symbol)) return { symbol }
  return icon && !symbol ? { emoji: icon } : { symbol: 'work' }
})

function openSettings() {
  showLogoutMenu.value = false
  router.push({ name: 'settings', params: { section: 'account' } })
}

// Logging out deletes the outbox with the rest of the offline data, so
// changes still waiting in it get one more chance to go out first, and any
// that stay are counted in the confirmation.
async function unsentChangeCount() {
  if (isOnline.value) await syncOutbox({ prepare: loadOfflineStores }).catch(() => {})
  return refreshOutboxPending().catch(() => outboxPending.value)
}

async function handleLogout() {
  const unsent = await unsentChangeCount()
  const losses = [
    store.draftRecoveries.length ? 'Some drafts are saved only on this device.' : '',
    unsent === 1 ? '1 change has not been sent yet.' : '',
    unsent > 1 ? `${unsent} changes have not been sent yet.` : '',
  ].filter(Boolean)
  if (
    losses.length &&
    !window.confirm(
      `${losses.join(' ')} Logging out removes them from this device. Log out anyway?`,
    )
  )
    return
  const owner = store.composeOwnerSub
  setOfflineOwner(null)
  setCalendarsOwner(null)
  store.setComposeOwner(null)
  // The dock's stored tabs name this account's subjects and senders; with no
  // owner set any more, nothing writes them back.
  await import('./features/mail/dockTabStorage.js')
    .then(({ writeDockTabs }) => writeDockTabs(owner, []))
    .catch(() => {})
  savedViewsStore.setOwner(null)
  outOfOfficeStore.setOwner(null)
  sendersStore.setOwner(null)
  bucketsStore.setOwner(null)
  contactInsightsStore.setOwner?.(null)
  clearCachedMail()
  // Mail, tasks and documents cached for offline use belong to the account
  // signing out; the logout redirect waits for the delete to land.
  await import('./features/calendar/googleCalendarAuth')
    .then(({ clearGoogleAuthorization }) => clearGoogleAuthorization())
    .catch(() => {})
  await drainDraftRecoveryWrites()
  await clearOfflineData()
  logout({ logoutParams: { returnTo: window.location.origin } })
}

function warnAboutUnstoredDrafts(event) {
  if (!store.draftRecoveries.some((entry) => !entry.durable)) return
  event.preventDefault()
  event.returnValue = ''
}
onMounted(() => window.addEventListener('beforeunload', warnAboutUnstoredDrafts))
onUnmounted(() => window.removeEventListener('beforeunload', warnAboutUnstoredDrafts))

// Header Search: one combined box (mail, documents, tasks and events) leading to the
// dedicated /search results page, which keeps q/scope/page in the URL so
// results stay shareable and back-button friendly (see
// views/SearchResultsView.vue). Behavior mirrors the two per-app boxes this
// replaces: minimum 2 characters, type-ahead is debounced and Enter searches
// immediately. Both use the same semantic/hybrid index so submitting a query
// does not silently change its ranking. The old dropdown's "ask the assistant" affordance
// now lives on the results page itself (its "Ask the assistant about" action
// calls store.askAssistant, same as before).
const searchInputVal = ref('')
const AUTO_SEARCH_DELAY_MS = 600
const SEARCH_MIN_CHARS = 2
let autoSearchTimer

function cancelScheduledSearch() {
  window.clearTimeout(autoSearchTimer)
  autoSearchTimer = undefined
}

// Reuses the current /search scope tab (if any) so typing more into an
// already-scoped search doesn't silently reset it back to "All".
function navigateToSearch(q, mode) {
  const query = { q }
  if (mode) query.mode = mode
  if (route.name === 'search' && route.query.scope) query.scope = route.query.scope
  return route.name === 'search'
    ? router.replace({ name: 'search', query })
    : router.push({ name: 'search', query })
}

// Enter searches immediately; typing uses the same mode after a short pause.
function handleSearchEnter() {
  cancelScheduledSearch()
  const q = searchInputVal.value.trim()
  if (q.length < SEARCH_MIN_CHARS) return
  navigateToSearch(q)
}

// Only clears the box itself — there is no per-app search state to tear
// down anymore, and leaving /search already happens through normal
// navigation (handled by the sync watcher below).
function clearSearch() {
  cancelScheduledSearch()
  searchInputVal.value = ''
}

// Keeps the box in sync with the URL: opening a /search link directly, using
// Back/Forward, or navigating away from /search altogether all update the
// box without it triggering a search of its own (the debounce watcher below
// no-ops whenever the value already matches the route).
watch(
  () => [route.name, route.query.q],
  ([name, q], previous) => {
    if (name !== 'search') {
      // Initial route resolution must not erase text already being typed.
      if (previous?.[0] === 'search') searchInputVal.value = ''
      return
    }
    const value = Array.isArray(q) ? q[0] : q
    searchInputVal.value = String(value ?? '')
  },
  { immediate: true },
)

watch(searchInputVal, (value) => {
  cancelScheduledSearch()
  const query = value.trim()
  if (query.length < SEARCH_MIN_CHARS) return
  // Nothing to do if the URL already reflects this exact text — this fires
  // as a side effect of the sync watcher above restoring the box from the
  // route, not from typing.
  if (route.name === 'search' && route.query.q === query) return

  autoSearchTimer = window.setTimeout(() => {
    navigateToSearch(query)
  }, AUTO_SEARCH_DELAY_MS)
})

// Mirrors TraditionalInboxView's own load: these folders fetch their own list
// instead of the inbox page, so they still need the state call.
const LIST_ONLY_FOLDERS = [
  'sent',
  'spam',
  'snoozed',
  'done',
  'starred',
  'label',
  'screening',
  'blocked',
]
function landsOnInboxList() {
  return (
    route.name === 'traditional-inbox' && !LIST_ONLY_FOLDERS.includes(String(route.query.filter))
  )
}

// Bootstrap the unread badge and Realtime identity after authentication. The
// full mailbox page is deferred until the user enters Inbox.
watch(
  () => (isAuthenticated.value ? user.value?.sub : null),
  (sub) => {
    // Offline cache and outbox entries are keyed by account; set before the
    // loads below so their first responses are cached under the right one.
    setOfflineOwner(sub)
    if (sub) syncOutbox({ prepare: loadOfflineStores }).catch(onOutboxSyncError)
    setCalendarsOwner(sub)
    store.setComposeOwner(sub)
    savedViewsStore.setOwner(sub)
    outOfOfficeStore.setOwner(sub)
    sendersStore.setOwner(sub)
    bucketsStore.setOwner(sub)
    contactInsightsStore.setOwner?.(sub)
    if (sub) {
      if (activeApp.value === 'email') {
        store.loadComposePreferences()
        savedViewsStore.load()
        outOfOfficeStore.load()
      } else {
        scheduleIdleTask(() => {
          if (store.composeOwnerSub !== sub) return
          store.loadComposePreferences()
          savedViewsStore.load()
          outOfOfficeStore.load()
        })
      }
    }
  },
  { immediate: true, flush: 'sync' },
)

// Pick up End now/settings changes made in another browser. The store ignores
// late responses across account switches and older revisions after a save.
// A hidden tab skips the poll; returning to it focuses the window, and the
// focus listener refreshes then, so no separate visibilitychange handler.
let outOfOfficePoll
const OUT_OF_OFFICE_FOCUS_STALE_MS = 30_000
const refreshOutOfOffice = () =>
  outOfOfficeStore.load({ force: true, maxAgeMs: OUT_OF_OFFICE_FOCUS_STALE_MS })
const pollOutOfOffice = () => {
  if (document.visibilityState === 'visible') outOfOfficeStore.load({ force: true })
}
onMounted(() => {
  outOfOfficePoll = setInterval(pollOutOfOffice, 60_000)
  window.addEventListener('focus', refreshOutOfOffice)
  window.addEventListener('focus', expireBucket)
})
onUnmounted(() => {
  clearInterval(outOfOfficePoll)
  window.removeEventListener('focus', refreshOutOfOffice)
  window.removeEventListener('focus', expireBucket)
})

watch(
  () => (isAuthenticated.value ? user.value?.sub : null),
  (sub) => {
    if (sub) {
      scheduleIdleTask(() => loadMaterialSymbols())
      // The first inbox page carries the same counts and Realtime identity,
      // so a session landing on the inbox list skips the separate state call.
      if (!landsOnInboxList()) store.loadInboxState()
      const loadMailMetadata = () => {
        // Load the full label palette so the sidebar lists every defined label,
        // not only ones on loaded emails (and without needing settings opened).
        store.loadLabels()
        // Categories are another user-defined palette used by the reader, but
        // each message can carry only one.
        store.loadCategories()
        // The sidebar's Drafts folder only renders once something is in it, so
        // its count has to be known before it is opened. Scheduled's count
        // arrives with the inbox state and first page.
        store.loadDrafts({ silent: true })
      }
      if (activeApp.value === 'email') loadMailMetadata()
      else
        scheduleIdleTask(() => {
          if (!isAuthenticated.value || user.value?.sub !== sub) return
          loadMailMetadata()
        })
    }
  },
  { immediate: true },
)

// Live inbox: pings the store to refetch when the backend broadcasts a
// content-free "inbox changed" notification (see notify_inbox_changed()).
const appScope = getCurrentScope()
const realtimeClient = shallowRef(null)
let realtimeStarted = false
watch(
  isAuthenticated,
  async (authenticated) => {
    if (!authenticated) {
      realtimeClient.value = null
      return
    }
    // Keep the live inbox and its client together off the startup path.
    const [{ getRealtimeClient }, { useRealtimeInbox }] = await Promise.all([
      import('./lib/realtimeClient.js'),
      import('./composables/useRealtimeInbox.js'),
    ])
    const client = await getRealtimeClient()
    if (!appScope?.active || !isAuthenticated.value) return
    realtimeClient.value = client
    // These watchers already handle sign-out and reconnects. Install them
    // once in the app scope so their timers and listeners stop on unmount.
    if (!realtimeStarted) {
      appScope.run(() => useRealtimeInbox(store, realtimeClient, isAuthenticated, router))
      realtimeStarted = true
    }
  },
  { immediate: true },
)

// Other routes bootstrap only the mailbox total. A paused badge needs
// actual inbox rows to determine which unread messages are Important.
watch(
  () => store.inboxPause,
  (pause) => {
    if (pause && !store.isInboxLoaded && !store.isRefreshing && !store.activeSearchQuery) {
      store.loadEmails()
    }
  },
)

// "(2) Cookie AI Inbox …" tab-title badge for emails that arrive while the
// tab is in the background.
useTitleUnreadBadge(store)

// Dock/taskbar icon badge with the unread inbox count, once installed as a PWA.
useAppBadge(store)

// A mailto: link clicked in the app or handed over by Cookie Desktop opens
// the composer instead of another mail client. A link handed over before
// sign-in waits for the mailbox to be available.
let pendingMailto = null
function openMailto(href) {
  if (!isAuthenticated.value) {
    pendingMailto = href
    return
  }
  store.openMailto(href)
}
watch(isAuthenticated, (authenticated) => {
  if (!authenticated || !pendingMailto) return
  const href = pendingMailto
  pendingMailto = null
  store.openMailto(href)
})

// Notification actions (Done, Snooze, Reply, Open) arrive either from the
// service worker (browser notifications) or from Cookie Desktop's native
// macOS notifications. Kept lazy so the startup bundle pays nothing until an
// action is clicked.
const pendingNotificationActions = []
async function handleNotificationAction(payload) {
  const action = payload?.action
  const messageId = String(payload?.messageId ?? '').trim()
  if (!messageId || !['open', 'done', 'snooze', 'reply'].includes(action)) return
  if (!isAuthenticated.value || !store.userId) {
    pendingNotificationActions.push({ action, messageId })
    return
  }
  const [{ runEmailNotificationAction }, { useAppBusStore }] = await Promise.all([
    import('./features/mail/notificationActions'),
    import('./stores/appBus'),
  ])
  await runEmailNotificationAction({
    action,
    messageId,
    store,
    router,
    appBus: useAppBusStore(),
  })
}
function onServiceWorkerMessage(event) {
  if (event.data?.type === 'NOTIFICATION_ACTION') void handleNotificationAction(event.data)
}
watch(
  () => [isAuthenticated.value, store.userId],
  ([authenticated, userId]) => {
    if (!authenticated) {
      pendingNotificationActions.length = 0
      return
    }
    if (!userId || !pendingNotificationActions.length) return
    for (const next of pendingNotificationActions.splice(0)) void handleNotificationAction(next)
  },
)

// Document level click listener to close the profile menu
function onDocumentClick(e) {
  // Close profile dropdown when clicking outside
  const profileContainer = document.querySelector('.profile-container')
  if (profileContainer && !profileContainer.contains(e.target)) {
    showLogoutMenu.value = false
  }
  if (e.defaultPrevented) return
  const target = e.target instanceof Element ? e.target : null
  const href = target?.closest('a[href]')?.getAttribute('href')?.trim() ?? ''
  if (!/^mailto:/i.test(href)) return
  e.preventDefault()
  openMailto(href)
}

// Changes made offline go out again on reconnect and when the tab comes
// back; the lists they touched (and any list hydrated from the offline
// cache meanwhile) are then refetched. The tasks, projects and documents
// stores register the outbox handlers for their own changes, and live in
// the lazy view chunks, so they are imported here on demand rather than
// pulled into the entry bundle.
let stopOutboxSync = () => {}
function onOutboxSyncError(error) {
  console.error('Background sync failed:', error)
}
async function loadOfflineStores() {
  const [{ useTaskItemsStore }, { useDocumentsStore }, { useProjectsStore }] = await Promise.all([
    import('./stores/taskItems'),
    import('./stores/documents'),
    import('./stores/projects'),
  ])
  return {
    taskItemsStore: useTaskItemsStore(),
    documentsStore: useDocumentsStore(),
    projectsStore: useProjectsStore(),
  }
}
async function refreshAfterReconnect() {
  const { taskItemsStore, documentsStore, projectsStore } = await loadOfflineStores()
  await Promise.all([
    store.refreshInbox(),
    taskItemsStore.loadedProject
      ? taskItemsStore.loadItems(taskItemsStore.loadedProject, { force: true })
      : Promise.resolve(),
    projectsStore.isLoaded ? projectsStore.loadProjects({ force: true }) : Promise.resolve(),
    documentsStore.isLoaded ? documentsStore.loadWorkspace({ force: true }) : Promise.resolve(),
  ])
}

// The window dock's tabs are stored for an hour and come back after a
// refresh (features/mail/dockTabStorage.js). It loads as its own chunk to stay off the
// entry bundle, and runs in this component's scope so it stops with it;
// without the chunk the tabs are simply not restored.
import('./features/mail/dockTabStorage.js')
  .then(({ keepDockTabs }) => {
    if (appScope?.active) appScope.run(() => keepDockTabs(store))
  })
  .catch(() => {})

onMounted(() => {
  stopOutboxSync = installOutboxSync({
    prepare: loadOfflineStores,
    onSynced: refreshAfterReconnect,
    onError: onOutboxSyncError,
  })
  document.addEventListener('keydown', onGlobalKeydown)
  document.addEventListener('click', onDocumentClick)
  globalThis.navigator?.serviceWorker?.addEventListener?.('message', onServiceWorkerMessage)
  globalThis.__cookieDesktop?.onOpenMailto?.(openMailto)
  globalThis.__cookieDesktop?.onNotificationAction?.(handleNotificationAction)
})

onUnmounted(() => {
  stopOutboxSync()
  cancelScheduledSearch()
  document.removeEventListener('keydown', onGlobalKeydown)
  document.removeEventListener('click', onDocumentClick)
  globalThis.navigator?.serviceWorker?.removeEventListener?.('message', onServiceWorkerMessage)
})
</script>

<template>
  <!-- Data-sync feedback: thin indeterminate bar across the very top while
       any email list fetch is in flight -->
  <LoadingBar />
  <DesktopMenuBarBridge v-if="isDesktop" />

  <!-- Loading State -->
  <div v-if="isLoading" class="auth-loading-container">
    <div class="spinner"></div>
    <p>Loading Cookie...</p>
  </div>

  <!-- Login/Landing State -->
  <div v-else-if="!isAuthenticated" class="auth-login-container">
    <div class="login-card">
      <div class="login-logo">
        <img class="login-logo-icon" src="/icons/cookie-mark.svg" alt="" />
      </div>
      <h1 class="login-title">Cookie</h1>
      <p class="login-subtitle">Workspace Intelligence & Automation</p>
      <button @click="loginWithRedirect" class="login-btn">Log In with Auth0</button>
    </div>
  </div>

  <!-- Authenticated App -->
  <template v-else>
    <router-view v-if="route.meta.layout === 'settings'" :key="store.composeOwnerSub" />
    <div v-else class="app-container">
      <!-- TOP HEADER -->
      <header class="app-header">
        <div class="header-left">
          <div class="app-switcher">
            <router-link
              :to="APPS[activeApp].to"
              class="logo-container"
              :aria-label="`Cookie ${APPS[activeApp].label} home`"
            >
              <img class="app-logo" src="/icons/cookie-mark.svg" alt="" />
              <span class="logo-text">Cookie</span>
              <span class="logo-suffix">{{ APPS[activeApp].label }}</span>
            </router-link>
            <button
              class="app-switcher-trigger"
              type="button"
              aria-label="Switch Cookie app"
              aria-haspopup="menu"
            >
              <span class="material-symbols-outlined" aria-hidden="true">keyboard_arrow_down</span>
            </button>
            <!-- Outer div is the hover-bridge positioner; the card inside is the
               single visual surface all app links share. Focus inside holds
               the menu open, so a link gives it up once it is used. -->
            <div class="app-switcher-menu">
              <div class="app-switcher-menu-card" role="menu">
                <router-link
                  v-for="(app, key) in APPS"
                  :key="key"
                  :to="app.to"
                  class="app-switcher-menu-item"
                  role="menuitem"
                  :aria-current="key === activeApp ? 'page' : undefined"
                  @click="$event.currentTarget.blur()"
                >
                  <span class="material-symbols-outlined" aria-hidden="true">{{ app.icon }}</span>
                  <span>{{ app.label }}</span>
                </router-link>
              </div>
            </div>
          </div>
          <button
            v-if="notificationCount"
            class="header-notification-btn"
            type="button"
            :aria-label="notificationLabel"
            @click="router.push(notificationTarget)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">notifications</span>
            <span class="header-notification-count" aria-hidden="true">{{
              notificationCount > 99 ? '99+' : notificationCount
            }}</span>
          </button>
        </div>

        <div class="header-center">
          <div class="search-bar-container">
            <span class="material-symbols-outlined search-icon">search</span>
            <input
              type="text"
              class="search-input"
              placeholder="Search..."
              aria-label="Search"
              v-model="searchInputVal"
              @keydown.enter.prevent="handleSearchEnter"
            />
            <button
              type="button"
              class="material-symbols-outlined search-clear-icon"
              v-if="searchInputVal.length > 0"
              aria-label="Clear search"
              @click="clearSearch"
            >
              close
            </button>
          </div>
        </div>

        <div class="header-right">
          <!-- The bucket's button exists only while there is a bucket: the
               first 'b' press makes both. The button is the whole raised pill
               beside the avatar (so a click on its rim toggles the panel like
               one on the icon, and the outside-click checks in the inbox and
               the panel see it); the tile inside fills while the panel is
               open. -->
          <button
            v-if="bucketsStore.hasBucket"
            type="button"
            class="bucket-trigger"
            :class="{ active: bucketsStore.isOpen }"
            :title="bucketsStore.bucket.title || 'Bucket'"
            :aria-label="`Open bucket${bucketsStore.bucket.title ? `: ${bucketsStore.bucket.title}` : ''}`"
            aria-haspopup="dialog"
            :aria-expanded="bucketsStore.isOpen"
            @click="bucketsStore.toggleOpen()"
          >
            <span class="bucket-trigger-tile" aria-hidden="true">
              <span v-if="bucketIcon.symbol" class="material-symbols-outlined">{{
                bucketIcon.symbol
              }}</span>
              <span v-else>{{ bucketIcon.emoji }}</span>
            </span>
          </button>
          <!-- The assistant drawer (Meilisearch conversational search over the
               person's mail, documents, tasks and calendar) opens from here on every app;
               the drawer itself is the same one the search page's "Ask the
               assistant" opens. -->
          <button
            type="button"
            class="ai-chat-trigger"
            :class="{ active: store.isChatDrawerActive }"
            :aria-pressed="store.isChatDrawerActive"
            :aria-label="store.isChatDrawerActive ? 'Hide AI chat' : 'Show AI chat'"
            title="AI chat"
            @click="store.isChatDrawerActive = !store.isChatDrawerActive"
          >
            <span class="material-symbols-outlined" aria-hidden="true">auto_awesome</span>
          </button>
          <button
            v-if="tasksRailAvailable"
            type="button"
            class="tasks-rail-trigger"
            :class="{ active: tasksRail.isOpen.value }"
            :aria-pressed="tasksRail.isOpen.value"
            :aria-label="tasksRail.isOpen.value ? 'Hide tasks' : 'Show tasks'"
            title="Tasks ([)"
            @click="toggleRail(tasksRail, calendarRail)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">task_alt</span>
          </button>
          <button
            v-if="calendarRailAvailable"
            type="button"
            class="calendar-rail-trigger"
            :class="{ active: calendarRail.isOpen.value }"
            :aria-pressed="calendarRail.isOpen.value"
            :aria-label="calendarRail.isOpen.value ? 'Hide calendar' : 'Show calendar'"
            title="Calendar (])"
            @click="toggleRail(calendarRail, tasksRail)"
          >
            <span class="material-symbols-outlined" aria-hidden="true">calendar_month</span>
          </button>
          <div class="profile-container" :title="user?.name || 'Account'">
            <button
              type="button"
              class="profile-trigger"
              aria-haspopup="menu"
              :aria-expanded="showLogoutMenu"
              @click="showLogoutMenu = !showLogoutMenu"
            >
              <img
                :src="user?.picture || '/rose_avatar.webp'"
                :alt="user?.name || 'Account'"
                class="profile-img"
              />
            </button>

            <!-- Dropdown/Logout menu -->
            <div class="profile-dropdown" v-if="showLogoutMenu" @click.stop>
              <div class="dropdown-user-info">
                <span class="user-name">{{ user?.name }}</span>
                <span class="user-email">{{ user?.email }}</span>
              </div>
              <div class="dropdown-divider"></div>
              <button class="dropdown-menu-btn" @click="openSettings">
                <span class="material-symbols-outlined">settings</span>
                <span>Settings</span>
              </button>
              <button class="logout-btn" @click="handleLogout">
                <span class="material-symbols-outlined">logout</span>
                <span>Log out</span>
              </button>
            </div>
          </div>
        </div>
      </header>

      <OutOfOfficeBanner />

      <button
        type="button"
        class="navigation-toggle"
        aria-controls="app-navigation"
        :aria-expanded="navigationOpen"
        @click="navigationOpen = !navigationOpen"
      >
        <span class="material-symbols-outlined" aria-hidden="true">menu</span>
        {{ navigationOpen ? 'Hide navigation' : 'Show navigation' }}
      </button>
      <div
        class="app-body"
        :class="{ 'navigation-open': navigationOpen }"
        :style="sidebarWidthStyle"
      >
        <!-- LEFT SIDEBAR -->
        <aside v-if="activeApp === 'email'" id="app-navigation" class="left-sidebar">
          <button class="compose-btn" @click="store.composeNew()">
            <span class="material-symbols-outlined">edit_square</span>
            <span>Compose</span>
          </button>

          <SidebarLayout app="email" :sections="mailSections">
            <template #areas="{ items }">
              <div class="sb-section-label">Areas</div>
              <nav class="sidebar-nav" aria-label="Areas">
                <router-link
                  v-for="area in items.filter((item) => !item.hidden)"
                  :key="area.id"
                  :to="area.to"
                  class="nav-item"
                  :class="{ active: area.active }"
                >
                  <span
                    class="material-symbols-outlined"
                    aria-hidden="true"
                    :class="{ 'fill-icon gemini-color': area.id === 'ai' }"
                    >{{ area.icon }}</span
                  >
                  <span class="nav-text">{{ area.label }}</span>
                </router-link>
              </nav>
            </template>
            <template #boxes="{ items }">
              <div class="sb-section-label">Boxes</div>
              <nav class="sidebar-nav" aria-label="Boxes">
                <template v-for="box in visibleBoxes(items)" :key="box.id">
                  <a
                    v-if="box.id === 'more'"
                    href="#"
                    class="nav-item"
                    @click.prevent="showMoreNav = !showMoreNav"
                  >
                    <span class="material-symbols-outlined">{{
                      showMoreNav ? 'keyboard_arrow_up' : 'keyboard_arrow_down'
                    }}</span>
                    <span class="nav-text">{{ showMoreNav ? 'Less' : 'More' }}</span>
                  </a>

                  <router-link v-else :to="box.to" class="nav-item" :class="{ active: box.active }">
                    <span
                      class="material-symbols-outlined"
                      aria-hidden="true"
                      :class="{ 'nav-icon-red': box.id === 'inbox' }"
                      >{{ box.icon }}</span
                    >
                    <span class="nav-text">{{ box.label }}</span>
                    <span class="nav-badge" v-if="box.id === 'inbox' && store.visibleUnreadCount">{{
                      store.visibleUnreadCount
                    }}</span>
                  </router-link>
                  <router-link
                    v-if="box.id === 'sent' && store.draftCount"
                    :to="{ path: '/drafts' }"
                    class="nav-item nav-item-nested"
                    :class="{ active: route.name === 'drafts' }"
                  >
                    <span class="material-symbols-outlined">draft</span>
                    <span class="nav-text">Drafts</span>
                    <span class="nav-badge">{{ store.draftCount }}</span>
                  </router-link>
                </template>
              </nav>
            </template>
            <template #saved><SavedViewsSidebar /></template>
            <template #labels>
              <template v-if="store.allLabels.length">
                <div class="sb-section-label">
                  <button
                    type="button"
                    class="sb-section-toggle"
                    :aria-expanded="!labelsSection.collapsed.value"
                    aria-controls="mail-labels-nav"
                    @click="labelsSection.toggle()"
                  >
                    <span>Labels</span>
                    <span class="material-symbols-outlined" aria-hidden="true">
                      {{
                        labelsSection.collapsed.value
                          ? 'keyboard_arrow_right'
                          : 'keyboard_arrow_down'
                      }}
                    </span>
                  </button>
                </div>
                <nav
                  v-show="!labelsSection.collapsed.value"
                  id="mail-labels-nav"
                  class="sidebar-nav"
                >
                  <router-link
                    v-for="label in store.allLabels"
                    :key="label.name"
                    :to="{ path: '/inbox', query: { filter: 'label', label: label.name } }"
                    class="nav-item"
                    :class="{
                      active:
                        route.query.filter === 'label' &&
                        route.query.label === label.name &&
                        !isFeedQuery(route.query),
                    }"
                  >
                    <span class="material-symbols-outlined" :style="{ color: label.color }"
                      >sell</span
                    >
                    <span class="nav-text">{{ label.name }}</span>
                  </router-link>
                </nav>
              </template>
            </template>
          </SidebarLayout>
        </aside>

        <!-- Documents: the file tree replaces the mail sidebar -->
        <DocumentsSidebar v-else-if="activeApp === 'documents'" id="app-navigation" />

        <!-- Tasks: its own sidebar replaces the mail one -->
        <TasksSidebar v-else-if="activeApp === 'tasks'" id="app-navigation" />

        <!-- Automations: its pages are listed in its own sidebar -->
        <AutomationsSidebar v-else-if="activeApp === 'automations'" id="app-navigation" />

        <SidebarResizer v-if="activeApp !== 'calendar'" />

        <!-- MAIN CONTENT PANEL -->
        <main class="main-content">
          <router-view :key="store.composeOwnerSub" />
        </main>

        <Transition name="contact-drawer">
          <ContactInsightsDrawer
            v-if="contactInsightsLoaded && contactInsightsStore.isOpen"
            :key="contactInsightsStore.contact?.address"
          />
        </Transition>

        <CalendarRail
          v-if="showCalendarRail"
          :key="user?.sub"
          :date="calendarRailDate"
          @close="calendarRail.setOpen(false)"
        />
        <TasksRail v-if="showTasksRail" :key="user?.sub" @close="tasksRail.setOpen(false)" />

        <!-- Assistant chat drawer -->
        <ChatDrawer v-if="chatDrawerLoaded" />
      </div>

      <!-- Command palette (Cmd+K) -->
      <CommandPalette v-if="commandPaletteLoaded" />
      <KeyboardShortcutsDialog v-if="shortcutsHelpLoaded" />
      <SavedViewEditor v-if="savedViewsStore.editor" />
      <BucketPanel v-if="bucketPanelLoaded && bucketsStore.isOpen" />
    </div>

    <!-- Toast notifications -->
    <div class="toast-container" role="status" aria-live="polite">
      <Transition name="toast">
        <!-- aria-live="off": the countdown re-renders every second and would
             otherwise be read out on every tick. The Undo button stays
             mounted for the whole countdown (main.css reveals it on hover or
             focus) so it can be tabbed to. -->
        <div
          v-if="store.pendingSend"
          class="toast undo-send-toast"
          :class="{ expanded: undoSendHover }"
          aria-live="off"
          @mouseenter="onUndoSendEnter"
          @mouseleave="onUndoSendLeave"
          @focusin="onUndoSendEnter"
          @focusout="onUndoSendLeave"
        >
          <span class="toast-message">Sending in {{ store.pendingSend.secondsLeft }}</span>
          <button class="undo-send-btn" @click="undoSend">Undo</button>
        </div>
      </Transition>
      <TransitionGroup name="toast">
        <div
          v-for="toast in toastStore.toasts"
          :key="toast.id"
          class="toast"
          :class="`toast-${toast.kind}`"
          :role="toast.kind === 'error' ? 'alert' : null"
          :aria-live="toast.kind === 'error' ? 'assertive' : null"
        >
          <span class="toast-message">{{ toast.message }}</span>
          <button
            v-if="toast.action"
            class="toast-action"
            @click="toastStore.runToastAction(toast.id)"
          >
            {{ toast.action.label }}
          </button>
          <button
            class="toast-close"
            title="Dismiss"
            aria-label="Dismiss notification"
            @click="toastStore.dismissToast(toast.id)"
          >
            <span class="material-symbols-outlined">close</span>
          </button>
        </div>
      </TransitionGroup>
    </div>

    <ComposerWindow v-if="composerLoaded" :self="user?.email" />
    <WindowDock v-if="store.dockTabs.length" />
  </template>
</template>

<style scoped>
/* Native buttons for keyboard access; strip the UA chrome so they keep the
   look of the icon/avatar they wrap. */
.profile-trigger,
.search-clear-icon {
  padding: 0;
  border: 0;
  background: none;
}

.profile-trigger {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 50%;
  cursor: pointer;
}

/* The bucket's header button: a raised white pill holding a round tile
   that shows the bucket's icon and fills while its panel is open. */
.bucket-trigger {
  padding: 3px;
  border: 1px solid var(--border-color);
  border-radius: 999px;
  background: var(--bg-card);
  box-shadow: var(--shadow-sm);
  color: var(--text-primary);
  display: flex;
  align-items: center;
  cursor: pointer;
}

.bucket-trigger:focus-visible {
  outline: none;
  border-color: var(--accent);
}

.bucket-trigger-tile {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  font-size: 18px;
  line-height: 1;
  display: grid;
  place-items: center;
  transition:
    background-color var(--transition-fast),
    color var(--transition-fast);
}

.bucket-trigger:hover .bucket-trigger-tile,
.bucket-trigger:focus-visible .bucket-trigger-tile {
  background: var(--bg-hover);
}

.bucket-trigger.active .bucket-trigger-tile {
  background: var(--text-primary);
  color: var(--bg-card);
}

.bucket-trigger .material-symbols-outlined {
  font-size: 20px;
}

/* Calendar rail, tasks rail and AI chat toggles: plain icon buttons that tint
   while their panel shows. */
.calendar-rail-trigger,
.tasks-rail-trigger,
.ai-chat-trigger {
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}

.calendar-rail-trigger:hover,
.tasks-rail-trigger:hover,
.ai-chat-trigger:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.calendar-rail-trigger.active,
.tasks-rail-trigger.active,
.ai-chat-trigger.active {
  background: var(--accent-soft);
  color: var(--text-blue);
}

.calendar-rail-trigger:focus-visible,
.tasks-rail-trigger:focus-visible,
.ai-chat-trigger:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.calendar-rail-trigger .material-symbols-outlined,
.tasks-rail-trigger .material-symbols-outlined,
.ai-chat-trigger .material-symbols-outlined {
  font-size: 21px;
}

/* The AI chat button tints with the assistant's own colour while the drawer
   is open. These buttons leave the header on narrow screens, where it has no
   room to spare; the search page's "Ask the assistant" still opens the
   drawer there. */
.ai-chat-trigger.active {
  color: var(--text-blue);
  background: var(--accent-soft);
}

@media (max-width: 760px) {
  .calendar-rail-trigger,
  .tasks-rail-trigger,
  .ai-chat-trigger {
    display: none;
  }
}
</style>
