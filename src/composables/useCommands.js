import { computed, getCurrentScope, onScopeDispose, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { settingsSections } from '../lib/settingsSections'
import { getStoredTheme, resolveTheme, setTheme } from '../lib/theme'
import { useCalendars } from './useCalendars'
import {
  useInboxStore,
  inboxTabForCategory,
  isImportantCategory,
  PRIORITY_TAB,
  OTHER_TAB,
} from '../stores/inbox'
import { useAppBusStore } from '../stores/appBus'
import { useToastStore } from '../stores/toasts'
import { useTaskItemsStore } from '../stores/taskItems'
import { useDocumentsStore } from '../stores/documents'
import { useDocumentTemplatesStore } from '../stores/documentTemplates'
import { allMail } from '../features/mail/mailView'
import { pauseInbox, resumeInbox } from '../features/mail/inboxPause'
import { useSavedViewsStore } from '../stores/savedViews'
import { useBucketsStore } from '../stores/buckets'
import { useBucketPin } from './useBucketCandidate'
import {
  SAVED_VIEW_SCOPES,
  savedViewDraftFromQuery,
  savedViewIcon,
  savedViewRoute,
} from '../features/mail/savedViews'
import { scheduleChoices } from '../utils/schedule'

// Snooze presets offered as palette entries. Filtered against the live
// choices, so a day that scheduleChoices drops as a duplicate is not listed.
const SNOOZE_PRESETS = ['tomorrow', 'next-week']

// Command registry for the '/' palette. Commands are declarative:
// { id, title, icon, keyHint?, visible?, iconColor?, run() }.
// Email-context commands only appear while an email is open in the reading
// panel. keyHint names a real single-key shortcut bound elsewhere in the app.
export function useCommands() {
  const store = useInboxStore()
  const appBus = useAppBusStore()
  const toasts = useToastStore()
  const tasks = useTaskItemsStore()
  const documents = useDocumentsStore()
  const documentTemplates = useDocumentTemplatesStore()
  const savedViews = useSavedViewsStore()
  const buckets = useBucketsStore()
  const pinToBucket = useBucketPin()
  const router = useRouter()
  const route = useRoute()
  const { subscribedCalendars, loadCalendars, syncCalendar } = useCalendars(
    (init) => store.authHeaders(init),
    (message, kind) => toasts.notify(message, kind),
  )

  // The palette stays mounted, so the theme entry has to follow changes made
  // anywhere (Settings, this palette, the OS). Every change lands on
  // <html data-theme>, so that attribute is watched to re-resolve the theme.
  const resolvedTheme = ref(resolveTheme(getStoredTheme()))
  if (globalThis.MutationObserver) {
    const observer = new MutationObserver(() => {
      resolvedTheme.value = resolveTheme(getStoredTheme())
    })
    observer.observe(document.documentElement, { attributeFilter: ['data-theme'] })
    if (getCurrentScope()) onScopeDispose(() => observer.disconnect())
  }

  // Pulls every subscribed feed; each failure is reported by name.
  async function syncSubscribedCalendars() {
    await loadCalendars()
    const targets = subscribedCalendars.value
    if (!targets.length) {
      toasts.notify('No subscribed calendars to sync.')
      return
    }
    const results = await Promise.all(
      targets.map((calendar) =>
        syncCalendar(calendar.id)
          .then((result) => ({ calendar, ...result }))
          .catch((error) => {
            console.error('Failed to sync calendar:', error)
            return { calendar, ok: false, errorMessage: null }
          }),
      ),
    )
    const failed = results.filter((result) => !result.ok)
    for (const { calendar, errorMessage } of failed) {
      toasts.notify(`Sync failed for ${calendar.name}: ${errorMessage || 'unknown error'}`, 'error')
    }
    if (failed.length < results.length) toasts.notify('Calendars synced.', 'success')
  }

  // Views own their dialogs, so a command raised from elsewhere first goes to
  // the route and only then raises the request; the target view consumes a
  // request that was pending when it mounted.
  async function goThen(target, isThere, request) {
    if (!isThere) await router.push(target)
    request()
  }

  function inboxTabCommand(id, name, iconColor) {
    return {
      id: `tab-${id}`,
      title: `Switch to ${name} tab`,
      visible: !store.inboxPause || id === PRIORITY_TAB,
      icon: 'tab',
      iconColor,
      run: () => {
        store.setInboxTab(id)
        if (route.name !== 'traditional-inbox' || Object.keys(route.query).length) {
          router.push('/inbox')
        }
      },
    }
  }

  const commands = computed(() => {
    const email = store.openEmail
    // The reading panel is on the inbox, and on the search results once one
    // of them is opened: its commands run there without leaving the page.
    const readerHere = ['traditional-inbox', 'search'].includes(route.name)
    // A preview may belong to a newsletter or receipt outside the loaded Inbox.
    const readerTarget =
      route.name === 'mail' && email
        ? { path: '/mail/inbox', query: { open: email.id, linked: '1' } }
        : '/inbox'
    const isDark = resolvedTheme.value === 'dark'
    const onCalendar = route.name === 'calendar'
    const onTasks = route.name === 'tasks'
    const onTaskList =
      onTasks && !!route.query.project && !['today', 'upcoming'].includes(route.query.project)
    const documentOpen = route.name === 'documents' && !!route.params.id
    const snoozes = scheduleChoices().filter((choice) => SNOOZE_PRESETS.includes(choice.id))
    const list = [
      {
        id: 'mark-done',
        title: 'Mark Done',
        icon: 'check_box',
        keyHint: 'D',
        visible: !!email,
        run: () => store.archiveEmail(email),
      },
      {
        id: 'reply',
        title: 'Reply',
        icon: 'reply',
        visible: !!email,
        run: () => goThen(readerTarget, readerHere, () => appBus.requestReaderAction('reply')),
      },
      {
        id: 'reply-all',
        title: 'Reply All',
        icon: 'reply_all',
        visible: !!email,
        run: () => goThen(readerTarget, readerHere, () => appBus.requestReaderAction('reply-all')),
      },
      {
        id: 'forward',
        title: 'Forward',
        icon: 'forward',
        visible: !!email,
        run: () => goThen(readerTarget, readerHere, () => appBus.requestReaderAction('forward')),
      },
      ...snoozes.map((choice) => ({
        id: `snooze-${choice.id}`,
        title: `Snooze until ${choice.label.toLowerCase()}`,
        icon: 'schedule',
        visible: !!email,
        // Through the reader so the panel advances to the next email as it
        // does for the Snooze menu. The date is recomputed at run time since
        // the list can be built long before the command is picked.
        run: () => {
          const fresh = scheduleChoices().find((item) => item.id === choice.id) ?? choice
          return goThen(readerTarget, readerHere, () => appBus.requestReaderAction('snooze', fresh))
        },
      })),
      {
        id: 'star',
        title: email?.starred ? 'Unstar' : 'Star',
        icon: 'star',
        visible: !!email,
        run: () => store.toggleStar(email),
      },
      ...store.allLabels.map((label) => {
        const applied = (email?.labels || []).some((item) => item.name === label.name)
        return {
          id: `label-${label.name}`,
          title: applied ? `Remove label ${label.name}` : `Label as ${label.name}`,
          icon: 'sell',
          iconColor: label.color,
          visible: !!email,
          run: () => store.toggleMessageLabel(email, label),
        }
      }),
      {
        id: 'toggle-read',
        title: email?.unread ? 'Mark Read' : 'Mark Unread',
        icon: email?.unread ? 'mark_email_read' : 'mark_email_unread',
        visible: !!email,
        run: () => store.setUnread(email, !email.unread),
      },
      {
        id: 'compose',
        title: 'Compose',
        icon: 'edit_square',
        run: () => store.composeNew(),
      },
      {
        id: 'bucket-pin',
        title: buckets.isCandidatePinned ? 'Unpin from Bucket' : 'Pin to Bucket',
        icon: 'push_pin',
        keyHint: 'B',
        visible: !!buckets.candidate,
        run: () => pinToBucket(),
      },
      {
        id: 'bucket-open',
        title: 'Open Bucket',
        icon: 'work',
        visible: buckets.hasBucket,
        run: () => buckets.open(),
      },
      {
        id: 'spaces-open',
        title: 'Open Spaces',
        icon: 'grid_view',
        run: () => router.push('/spaces'),
      },
      {
        id: 'create-automation',
        title: 'Create automation',
        icon: 'bolt',
        run: () =>
          goThen('/automations', route.path === '/automations', () => {
            appBus.automationCreatePending = true
          }),
      },
      {
        id: 'pause-inbox',
        title: store.inboxPause ? 'Resume inbox' : 'Pause inbox',
        icon: store.inboxPause ? 'play_arrow' : 'pause',
        run: () => {
          if (!store.userId) {
            toasts.notify('Your inbox is unavailable. Please try again.', 'error')
          } else if (store.inboxPause) {
            resumeInbox(store.userId)
            toasts.notify('Inbox resumed.')
          } else {
            pauseInbox(store.userId)
            toasts.notify('Inbox paused. Only important mail and notifications will appear.')
          }
        },
      },
      {
        id: 'calendar-create-event',
        title: 'Create Event',
        icon: 'add',
        run: () => goThen({ name: 'calendar' }, onCalendar, () => appBus.requestCalendarNewEvent()),
      },
      {
        id: 'calendar-today',
        title: 'Calendar: Go to Today',
        icon: 'today',
        visible: onCalendar,
        run: () => appBus.requestCalendarAction('today'),
      },
      ...['day', 'week', 'month'].map((mode) => ({
        id: `calendar-view-${mode}`,
        title: `Calendar: ${mode[0].toUpperCase()}${mode.slice(1)} view`,
        icon: 'calendar_month',
        visible: onCalendar,
        run: () => appBus.requestCalendarAction(`view:${mode}`),
      })),
      {
        id: 'calendar-previous',
        title: 'Calendar: Previous period',
        icon: 'arrow_back',
        visible: onCalendar,
        run: () => appBus.requestCalendarAction('previous'),
      },
      {
        id: 'calendar-next',
        title: 'Calendar: Next period',
        icon: 'arrow_forward',
        visible: onCalendar,
        run: () => appBus.requestCalendarAction('next'),
      },
      {
        id: 'calendar-sync',
        title: 'Sync Calendars Now',
        icon: 'sync',
        run: syncSubscribedCalendars,
      },
      {
        id: 'new-document',
        title: 'New Document',
        icon: 'note_add',
        run: () =>
          goThen({ name: 'documents' }, route.name === 'documents', () =>
            documentTemplates.openNewDocumentDialog(),
          ),
      },
      {
        id: 'open-daily-note',
        title: "Open Today's Daily Note",
        icon: 'today',
        run: async () => {
          const doc = await documentTemplates.openTodayNote()
          if (doc) router.push(`/documents/${doc.id}`)
        },
      },
      {
        id: 'new-folder',
        title: 'New Folder',
        icon: 'create_new_folder',
        run: () =>
          goThen({ name: 'documents' }, route.name === 'documents', () =>
            documents.requestViewAction('new-folder'),
          ),
      },
      {
        id: 'export-markdown',
        title: 'Export Document to Markdown',
        icon: 'download',
        visible: documentOpen,
        run: () => documents.requestViewAction('export-markdown'),
      },
      {
        id: 'export-pdf',
        title: 'Export Document to PDF',
        icon: 'picture_as_pdf',
        visible: documentOpen,
        run: () => documents.requestViewAction('export-pdf'),
      },
      {
        id: 'new-task',
        title: 'New Task',
        icon: 'add_task',
        // Today has no compose row, so a new task lands in the tasks Inbox.
        run: () =>
          goThen({ name: 'tasks', query: { project: 'inbox' } }, onTaskList, () =>
            tasks.requestViewAction('new-task'),
          ),
      },
      {
        id: 'new-project',
        title: 'New Project',
        icon: 'create_new_folder',
        run: () => goThen({ name: 'tasks' }, onTasks, () => tasks.requestViewAction('new-project')),
      },
      {
        id: 'add-divider',
        title: 'Add Divider',
        icon: 'horizontal_rule',
        visible: onTaskList,
        run: () => tasks.requestViewAction('add-divider'),
      },
      {
        id: 'theme-dark',
        title: 'Switch to dark theme',
        icon: 'dark_mode',
        visible: !isDark,
        run: () => setTheme('dark'),
      },
      {
        id: 'theme-light',
        title: 'Switch to light theme',
        icon: 'light_mode',
        visible: isDark,
        run: () => setTheme('light'),
      },
      {
        id: 'keyboard-shortcuts',
        title: 'Keyboard Shortcuts',
        icon: 'keyboard',
        keyHint: '?',
        run: () => {
          store.isShortcutsHelpOpen = true
        },
      },
      {
        id: 'go-ai-today',
        title: 'Go to AI Today',
        icon: 'auto_awesome',
        run: () => router.push({ name: 'ai-inbox' }),
      },
      {
        id: 'go-commitments',
        title: 'Go to Commitments',
        icon: 'flag',
        run: () => router.push({ name: 'commitments' }),
      },
      {
        id: 'go-timeline',
        title: 'Go to Timeline',
        icon: 'history',
        run: () => router.push({ name: 'timeline' }),
      },
      {
        id: 'go-people',
        title: 'Go to People',
        icon: 'person',
        run: () => router.push({ name: 'people' }),
      },
      {
        id: 'go-all-mail',
        title: 'All mail',
        icon: 'mail',
        run: () => router.push(allMail),
      },
      {
        id: 'go-inbox',
        title: 'Go to Inbox',
        icon: 'inbox',
        run: () => router.push('/inbox'),
      },
      {
        id: 'new-saved-view',
        title: 'New saved view',
        icon: 'filter_alt',
        // On a search, start from that search and its active scope.
        run: () => {
          if (route.name === 'search' && route.query.q) {
            const query = String(route.query.q)
            const scope = SAVED_VIEW_SCOPES.some((option) => option.value === route.query.scope)
              ? route.query.scope
              : 'all'
            savedViews.openEditor({
              draft:
                scope === 'mail'
                  ? { ...savedViewDraftFromQuery(query), scope: 'mail' }
                  : { query: query.trim(), scope },
            })
            return
          }
          savedViews.openEditor()
        },
      },
      ...savedViews.views.map((view) => ({
        id: `go-saved-view-${view.id}`,
        title: `Go to saved view ${view.name}`,
        icon: savedViewIcon(view),
        run: () => router.push(savedViewRoute(view)),
      })),
      {
        id: 'go-calendar',
        title: 'Go to Calendar',
        icon: 'calendar_month',
        run: () => router.push({ name: 'calendar' }),
      },
      {
        id: 'go-documents',
        title: 'Go to Documents',
        icon: 'description',
        run: () => router.push({ name: 'documents' }),
      },
      {
        id: 'go-tasks',
        title: 'Go to Tasks',
        icon: 'task_alt',
        run: () => router.push({ name: 'tasks' }),
      },
      {
        id: 'go-automations',
        title: 'Go to Automations',
        icon: 'bolt',
        run: () => router.push({ name: 'automations' }),
      },
      {
        id: 'go-recycle-bin',
        title: 'Go to Recycle Bin',
        icon: 'delete',
        run: () => router.push({ name: 'recycle-bin' }),
      },
      {
        id: 'go-starred',
        title: 'Go to Starred',
        icon: 'star',
        run: () => router.push({ path: '/inbox', query: { filter: 'starred' } }),
      },
      {
        id: 'go-snoozed',
        title: 'Go to Snoozed',
        icon: 'schedule',
        run: () => router.push({ path: '/inbox', query: { filter: 'snoozed' } }),
      },
      {
        id: 'go-scheduled',
        title: 'Go to Scheduled',
        icon: 'upcoming',
        run: () => router.push({ path: '/scheduled' }),
      },
      {
        id: 'go-drafts',
        title: 'Go to Drafts',
        icon: 'draft',
        run: () => router.push({ name: 'drafts' }),
      },
      {
        id: 'go-done',
        title: 'Go to Done',
        icon: 'task_alt',
        run: () => router.push({ path: '/inbox', query: { filter: 'done' } }),
      },
      {
        id: 'go-sent',
        title: 'Go to Sent',
        icon: 'send',
        run: () => router.push({ path: '/inbox', query: { filter: 'sent' } }),
      },
      {
        id: 'go-spam',
        title: 'Go to Spam',
        icon: 'report',
        run: () => router.push({ path: '/inbox', query: { filter: 'spam' } }),
      },
      ...[
        ['blocked', 'Blocked', '/mail/inbox?filter=blocked'],
        ['screening', 'New senders', '/mail/inbox?filter=screening'],
        ['feed', 'Feed', '/mail/feed'],
        ['paper-trail', 'Paper trail', '/mail/paper-trail'],
        ['briefing', 'Daily briefing', '/today/briefing'],
        ['habits', 'Habits', '/plan/tasks/habits'],
        ['projects', 'Projects', '/plan/projects'],
        ['plan', 'Plan', '/plan'],
        ['mail', 'Mail', '/mail'],
      ].map(([id, label, path]) => ({
        id: 'go-' + id,
        title: 'Go to ' + label,
        icon: 'arrow_forward',
        run: () => router.push(path),
      })),
      {
        id: 'open-ai-chat',
        title: 'Open AI chat',
        icon: 'auto_awesome',
        run: () =>
          goThen('/today', route.name !== 'settings', () => {
            store.isChatDrawerActive = true
          }),
      },
      ...store.allLabels.map((label) => ({
        id: `go-label-${label.name}`,
        title: `Go to label ${label.name}`,
        icon: 'sell',
        iconColor: label.color,
        run: () => router.push({ path: '/inbox', query: { filter: 'label', label: label.name } }),
      })),
      inboxTabCommand(PRIORITY_TAB, 'Important'),
      ...store.allCategories
        .filter((category) => !isImportantCategory(category))
        .map((category) =>
          inboxTabCommand(inboxTabForCategory(category.id), category.name, category.color),
        ),
      inboxTabCommand(OTHER_TAB, 'Other'),
      {
        id: 'open-settings',
        title: 'Open Settings',
        icon: 'settings',
        run: () => router.push({ name: 'settings', params: { section: 'account' } }),
      },
      ...settingsSections.map((section) => ({
        id: `settings-${section.id}`,
        title: `Settings: ${section.label}`,
        icon: section.icon,
        run: () => router.push({ name: 'settings', params: { section: section.id } }),
      })),
    ]
    return list.filter((c) => c.visible !== false)
  })

  // Substring matches rank above in-order subsequence matches; among
  // substring matches, an earlier position ranks higher. Non-matches drop.
  function filterCommands(list, query) {
    const q = query.trim().toLowerCase()
    if (!q) return list
    return list
      .map((cmd) => {
        const title = cmd.title.toLowerCase()
        const idx = title.indexOf(q)
        if (idx !== -1) return { cmd, score: 100 - idx }
        let ti = 0
        for (const ch of q) {
          ti = title.indexOf(ch, ti)
          if (ti === -1) return null
          ti++
        }
        return { cmd, score: 0 }
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.cmd)
  }

  return { commands, filterCommands }
}
