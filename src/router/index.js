import { nextTick, watch } from 'vue'
import { startTiming } from '../lib/performance'
import { createRouter, createWebHistory } from 'vue-router'

import { getAuth0 } from '../auth0-client'
import { PAPER_TRAIL_LABEL } from '../features/mail/paperTrail'
import { isFeedQuery } from '../features/mail/theFeed'
import { installRouterChunkReload } from './chunkReload'

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    { path: '/', redirect: '/today' },
    { path: '/ai-today', redirect: '/today' },
    {
      path: '/today',
      name: 'ai-inbox',
      component: () => import('../views/TodayView.vue'),
      meta: { requiresAuth: true, layout: 'today' },
    },
    {
      path: '/today/away',
      name: 'away-briefing',
      component: () => import('../views/AwayBriefingView.vue'),
      meta: { requiresAuth: true, layout: 'today' },
    },
    {
      path: '/today/briefing',
      name: 'daily-briefing',
      component: () => import('../views/AIInboxView.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/commitments',
      name: 'commitments',
      component: () => import('../views/CommitmentsView.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/timeline',
      name: 'timeline',
      component: () => import('../views/TimelineView.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/spaces/:spaceId?',
      name: 'spaces',
      component: () => import('../views/SpacesView.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/people',
      name: 'people',
      component: () => import('../views/PeopleView.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/people/:address',
      name: 'person-detail',
      component: () => import('../views/PeopleView.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/mail/:tab(feed|paper-trail)?',
      name: 'mail',
      component: () => import('../views/MailView.vue'),
      meta: { requiresAuth: true, layout: 'mail' },
    },
    {
      path: '/inbox',
      redirect: ({ query }) => {
        // Keep explicit reader, action and reading-list links in the full inbox.
        if (!query.open && !query.readLater && !query.action) {
          if (isFeedQuery(query)) return '/mail/feed'
          if (query.filter === 'label' && query.label === PAPER_TRAIL_LABEL)
            return '/mail/paper-trail'
        }
        return '/mail/inbox'
      },
    },
    {
      path: '/mail/inbox',
      name: 'traditional-inbox',
      component: () => import('../views/TraditionalInboxView.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/plan/:tab(projects)?',
      name: 'plan',
      component: () => import('../views/PlanView.vue'),
      meta: { requiresAuth: true, layout: 'plan' },
    },
    { path: '/calendar', redirect: '/plan/calendar' },
    {
      path: '/plan/calendar',
      name: 'calendar',
      component: () => import('../views/CalendarView.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/drafts',
      name: 'drafts',
      component: () => import('../views/DraftsView.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/scheduled',
      name: 'scheduled-sends',
      component: () => import('../views/ScheduledSendsView.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/subscriptions',
      name: 'subscriptions',
      redirect: { name: 'settings', params: { section: 'subscriptions' } },
    },
    {
      // Declared ahead of /documents/:id? so "file" is never read as a
      // document id.
      path: '/documents/file/:fileId',
      name: 'document-file',
      component: () => import('../views/DocumentsView.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/documents/:id?',
      name: 'documents',
      component: () => import('../views/DocumentsView.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/search',
      name: 'search',
      component: () => import('../views/SearchResultsView.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/recycle-bin',
      name: 'recycle-bin',
      component: () => import('../views/RecycleBinView.vue'),
      meta: { requiresAuth: true },
    },
    { path: '/tasks', redirect: '/plan/tasks' },
    { path: '/tasks/habits', redirect: '/plan/tasks/habits' },
    {
      path: '/plan/tasks',
      name: 'tasks',
      component: () => import('../views/TasksView.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/plan/tasks/habits',
      name: 'task-habits',
      component: () => import('../views/HabitsView.vue'),
      meta: { requiresAuth: true },
    },
    { path: '/automations/dashboard', redirect: '/automations' },
    {
      path: '/automations/:section?',
      name: 'automations',
      component: () => import('../views/AutomationsView.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/settings/:section?',
      name: 'settings',
      component: () => import('../views/SettingsView.vue'),
      meta: { requiresAuth: true, layout: 'settings' },
    },
    // Unknown paths would otherwise render an empty shell.
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})

// Structural backstop alongside App.vue's template-level gating (which already
// keeps <router-view> unmounted while unauthenticated, by nesting it inside
// v-else-if="!isAuthenticated"). This guard never itself calls
// loginWithRedirect — the app's own "Log In with Auth0" button still owns
// that — it only blocks navigation into an authenticated route if one is ever
// reached before or without that template gate, so protection isn't solely
// incidental to App.vue's current structure. getAuth0() returns the same
// singleton client instance installed via app.use() in main.js, so this reads
// the identical isLoading/isAuthenticated state components observe through
// useAuth0(). Returns null in E2E mode, where auth is stubbed as always
// authenticated.
let completeRouteTiming = () => {}
router.beforeEach(() => {
  completeRouteTiming()
  completeRouteTiming = startTiming('route-ready')
})
router.afterEach(async () => {
  const complete = completeRouteTiming
  await nextTick()
  if (globalThis.requestAnimationFrame) requestAnimationFrame(complete)
  else complete()
})

router.beforeEach(async (to) => {
  if (!to.meta.requiresAuth) return true
  const auth0 = getAuth0()
  if (!auth0) return true

  if (auth0.isLoading.value) {
    await new Promise((resolve) => {
      const stop = watch(auth0.isLoading, (loading) => {
        if (!loading) {
          stop()
          resolve()
        }
      })
    })
  }
  return auth0.isAuthenticated.value
})

// A view chunk that 404s after a deploy reloads the tab onto the route it was
// opening; see chunkReload.js.
installRouterChunkReload(router)

export default router
