<script setup>
import { computed, getCurrentScope, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useInboxStore } from './stores/inbox'
import { useToastStore } from './stores/toasts'
import { useSavedViewsStore } from './stores/savedViews'
import { useOutOfOfficeStore } from './stores/outOfOffice'
import { useSendersStore } from './stores/senders'
import { useBucketsStore } from './stores/buckets'
import { useContactInsightsStore } from './stores/contactInsights'
import { clearOfflineData, setOfflineOwner } from './lib/offlineCache'
import { drainDraftRecoveryWrites } from './features/mail/draftRecovery'
import { clearAwayPresence, recordActivity } from './features/mail/awayPresence'
import { installOutboxSync, outboxPending, refreshOutboxPending, syncOutbox } from './lib/outbox'
import { isOnline } from './lib/connectivity'
import { clearCachedMail } from './lib/serviceWorker'
import { loadMaterialSymbols } from './lib/iconFont'
import { scheduleIdleTask } from './lib/scheduleIdleTask'
import MailSidebar from './components/MailSidebar.vue'
import LoadingBar from './components/LoadingBar.vue'
import { useAuth } from './composables/useAuth'
import { useBucketPin } from './composables/useBucketCandidate'
import { setCalendarsOwner } from './composables/calendarOwner'
import { useCalendarRail } from './composables/useCalendarRail'
import { useTasksRail } from './composables/useTasksRail'
import { useTitleUnreadBadge } from './composables/useTitleUnreadBadge'
import ToastStack from './components/ToastStack.vue'
import { isEditableTarget } from './lib/dom'
import { useAppBadge } from './composables/useAppBadge'
import { useVisibleInterval } from './composables/useVisibleInterval'
import { lazyComponent } from './router/chunkReload'

// Lazy chunks: one retry, then the stale-chunk reload (see router/chunkReload).
const AppTopBar = lazyComponent(() => import('./components/AppTopBar.vue'))
const OutOfOfficeBanner = lazyComponent(() => import('./components/OutOfOfficeBanner.vue'))
const ChatDrawer = lazyComponent(() => import('./components/ChatDrawer.vue'))
const ContactInsightsDrawer = lazyComponent(() => import('./components/ContactInsightsDrawer.vue'))
const SearchOverlay = lazyComponent(() => import('./components/SearchOverlay.vue'))
const CommandPalette = lazyComponent(() => import('./components/CommandPalette.vue'))
const KeyboardShortcutsDialog = lazyComponent(
  () => import('./components/KeyboardShortcutsDialog.vue'),
)
const ComposerWindow = lazyComponent(() => import('./components/ComposerWindow.vue'))
const WindowDock = lazyComponent(() => import('./components/WindowDock.vue'))
const DocumentsSidebar = lazyComponent(() => import('./components/DocumentsSidebar.vue'))
const TasksSidebar = lazyComponent(() => import('./components/TasksSidebar.vue'))
const AutomationsSidebar = lazyComponent(() => import('./components/AutomationsSidebar.vue'))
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
// Released versions of Cookie Desktop dispatch Cmd+1 to Cmd+4 by clicking
// these legacy switcher links. Map them onto the first four top-bar views so
// older desktop builds follow the new menu bar order; newer builds click the
// top-bar links directly for all five views.
const desktopLinks = [
  { href: '/inbox', to: '/today' },
  { href: '/tasks', to: '/mail' },
  { href: '/calendar', to: '/plan' },
  { href: '/documents', to: '/documents' },
]
const usesTopBarOnly = computed(
  () =>
    ['today', 'mail', 'plan'].includes(route.meta.layout) ||
    (route.name === 'automations' && !route.params.section),
)
const activeApp = computed(() => {
  if (route.name === 'calendar' || route.name === 'plan') return 'calendar'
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

// The account menu tracks both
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
  clearAwayPresence(owner)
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

// Keep the last submitted query in the bar. Typing in Search never changes
// the page or the query underneath it.
const searchOpen = ref(false)
const searchInputVal = ref('')
watch(
  [() => route.fullPath, () => user.value?.sub],
  () => {
    searchOpen.value = false
    const q = route.name === 'search' ? route.query.q : ''
    searchInputVal.value = String((Array.isArray(q) ? q[0] : q) ?? '')
  },
  { immediate: true },
)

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
    (route.name === 'mail' && !route.params.tab) ||
    (route.name === 'traditional-inbox' && !LIST_ONLY_FOLDERS.includes(String(route.query.filter)))
  )
}

function isWindowActive() {
  return (
    document.visibilityState !== 'hidden' &&
    globalThis.__cookieDesktop?.isWindowVisible?.() !== false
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
      if (isWindowActive()) recordActivity(sub)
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
const trackActivity = () => {
  if (!isWindowActive()) return
  recordActivity(store.composeOwnerSub)
}
const refreshOutOfOffice = () =>
  outOfOfficeStore.load({ force: true, maxAgeMs: OUT_OF_OFFICE_FOCUS_STALE_MS })
const pollOutOfOffice = () => {
  if (!isWindowActive()) return
  outOfOfficeStore.load({ force: true })
}
onMounted(() => {
  outOfOfficePoll = setInterval(pollOutOfOffice, 60_000)
  window.addEventListener('focus', refreshOutOfOffice)
  window.addEventListener('focus', expireBucket)
  window.addEventListener('focus', trackActivity)
  document.addEventListener('visibilitychange', trackActivity)
  window.addEventListener('pointerdown', trackActivity, { passive: true })
  window.addEventListener('keydown', trackActivity, { passive: true })
})
onUnmounted(() => {
  clearInterval(outOfOfficePoll)
  window.removeEventListener('focus', refreshOutOfOffice)
  window.removeEventListener('focus', expireBucket)
  window.removeEventListener('focus', trackActivity)
  document.removeEventListener('visibilitychange', trackActivity)
  window.removeEventListener('pointerdown', trackActivity)
  window.removeEventListener('keydown', trackActivity)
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
        // Load the full label palette so the folder list includes every defined label,
        // not only ones on loaded emails (and without needing settings opened).
        store.loadLabels()
        // Categories are another user-defined palette used by the reader, but
        // each message can carry only one.
        store.loadCategories()
        // The Drafts folder only renders once something is in it, so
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

function onDocumentClick(e) {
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
    <div class="app-shell">
      <AppTopBar
        :key="user?.sub"
        :search="searchInputVal"
        :user="user"
        :has-unread-mail="store.visibleUnreadCount > 0"
        @search="searchOpen = !store.isCommandPaletteOpen"
        @clear="searchInputVal = ''"
        @logout="handleLogout"
      >
        <template v-if="route.meta.layout !== 'settings'" #tools="{ close }">
          <button
            v-if="notificationCount"
            type="button"
            class="header-notification-btn"
            :aria-label="notificationLabel"
            @click="
              close();
              router.push(notificationTarget)
            "
          >
            Mail notifications
            <span class="header-notification-count">{{
              notificationCount > 99 ? '99+' : notificationCount
            }}</span>
          </button>
          <button
            v-if="bucketsStore.hasBucket"
            type="button"
            class="bucket-trigger"
            :aria-label="`Open bucket${bucketsStore.bucket.title ? ': ' + bucketsStore.bucket.title : ''}`"
            aria-haspopup="dialog"
            :aria-expanded="bucketsStore.isOpen"
            @click="
              close();
              bucketsStore.toggleOpen()
            "
          >
            <span class="bucket-trigger-tile" aria-hidden="true">
              <span v-if="bucketIcon.symbol" class="material-symbols-outlined">{{
                bucketIcon.symbol
              }}</span>
              <span v-else>{{ bucketIcon.emoji }}</span>
            </span>
            {{ bucketsStore.bucket.title || 'Open bucket' }}
          </button>
          <button
            type="button"
            class="ai-chat-trigger"
            :aria-pressed="store.isChatDrawerActive"
            @click="
              close();
              store.isChatDrawerActive = !store.isChatDrawerActive
            "
          >
            {{ store.isChatDrawerActive ? 'Hide AI chat' : 'Show AI chat' }}
          </button>
          <button
            v-if="tasksRailAvailable"
            type="button"
            class="tasks-rail-trigger"
            :aria-pressed="tasksRail.isOpen.value"
            @click="
              close();
              toggleRail(tasksRail, calendarRail)
            "
          >
            {{ tasksRail.isOpen.value ? 'Hide tasks' : 'Show tasks' }}
          </button>
          <button
            v-if="calendarRailAvailable"
            type="button"
            class="calendar-rail-trigger"
            :aria-pressed="calendarRail.isOpen.value"
            @click="
              close();
              toggleRail(calendarRail, tasksRail)
            "
          >
            {{ calendarRail.isOpen.value ? 'Hide calendar' : 'Show calendar' }}
          </button>
        </template>
      </AppTopBar>
      <div v-if="isDesktop" hidden>
        <a
          v-for="link in desktopLinks"
          :key="link.href"
          class="app-switcher-menu-item"
          :href="link.href"
          @click.prevent="router.push(link.to)"
          >{{ link.to }}</a
        >
      </div>
      <SearchOverlay
        v-if="searchOpen"
        :initial-query="searchInputVal"
        @close="searchOpen = false"
      />
      <router-view v-if="route.meta.layout === 'settings'" :key="store.composeOwnerSub" />
      <div v-else class="app-container">
        <OutOfOfficeBanner />

        <template v-if="!usesTopBarOnly">
          <MailSidebar
            v-if="
              ['traditional-inbox', 'drafts', 'scheduled-sends', 'search', 'recycle-bin'].includes(
                route.name,
              )
            "
          />
          <DocumentsSidebar v-else-if="activeApp === 'documents'" />
          <TasksSidebar v-else-if="activeApp === 'tasks'" />
          <AutomationsSidebar v-else-if="activeApp === 'automations'" />
        </template>
        <div class="app-body" :class="{ 'top-bar-only': usesTopBarOnly }">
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
      </div>
      <!-- Command palette -->
      <CommandPalette v-if="commandPaletteLoaded" />
      <KeyboardShortcutsDialog v-if="shortcutsHelpLoaded" />
      <SavedViewEditor v-if="savedViewsStore.editor" />
      <BucketPanel v-if="bucketPanelLoaded && bucketsStore.isOpen" />
    </div>

    <!-- Toast notifications -->
    <ToastStack />

    <ComposerWindow v-if="composerLoaded" :self="user?.email" />
    <WindowDock v-if="store.dockTabs.length" />
  </template>
</template>

<style scoped>
.top-bar-only {
  padding: 0;
}
.top-bar-only > .main-content {
  background: var(--bg-app);
  border: 0;
  border-radius: 0;
  box-shadow: none;
}

.header-notification-count {
  margin-left: auto;
  color: var(--heading-accent);
}
.bucket-trigger-tile {
  margin-right: var(--space-1);
}
</style>
