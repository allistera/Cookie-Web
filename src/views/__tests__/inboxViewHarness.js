// What the TraditionalInboxView suites share: mounting the view as the app
// does, a router to drive its ?filter, and the background-request stub every
// test starts from. Each suite file calls setupInboxViewTests() at its top.
import { beforeEach, afterEach, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import { getActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { AUTH0_INJECTION_KEY } from '@auth0/auth0-vue'

import TraditionalInboxView from '../TraditionalInboxView.vue'
import { setAuth0Client } from '../../auth0-client'

// The store's authHeaders sees no Auth0 client, matching stubbed-auth mode.
setAuth0Client(null)

// The view reads route.query.filter; tests that need a filter set it with
// `await router.replace({ path: '/inbox', query: {...} })` before mounting.
// `routerPush` spies on the real router's push so navigations don't resolve.
export let router
export let routerPush

// The signed-in account's address; reply-all leaves it out of the recipients.
export const SELF_EMAIL = 'me@example.com'

export const HOUR = 60 * 60 * 1000
export const DAY = 24 * HOUR

// The reader keeps only daily triage actions (Done, Snooze, Star, Category)
// in the toolbar; everything else lives behind its More menu.
export async function openMoreMenu(wrapper) {
  await wrapper.get('.ni-reader-topbar [title="More"]').trigger('click')
}

export function mountView(options = {}) {
  // useAuth0() is inject()-based, so providing under its key feeds the view a
  // signed-in user through the real interface. The test's Pinia is installed
  // as in the app, so a lazily loaded component (The Feed) reaches the same
  // stores as the view however late its chunk arrives: views left mounted by
  // earlier tests can switch the active Pinia in the meantime.
  return mount(TraditionalInboxView, {
    ...options,
    global: {
      plugins: [router, getActivePinia()],
      provide: { [AUTH0_INJECTION_KEY]: { user: ref({ email: SELF_EMAIL }) } },
    },
  })
}

// The bulk bar is a lazy chunk (prefetched on idle); waits until it is on
// screen.
export async function bulkBar(wrapper) {
  await vi.waitFor(() => wrapper.get('.ni-bulk-bar'))
  return wrapper.get('.ni-bulk-bar')
}

export function makeEmail(id, sentAt) {
  return {
    id,
    sender: `Sender ${id}`,
    address: `sender-${id}@example.com`,
    subject: `Subject ${id}`,
    snippet: 'Snippet',
    body: 'Body',
    date: '10:00',
    sentAt: new Date(sentAt).toISOString(),
    unread: true,
    starred: false,
    labels: [],
  }
}

// View tests exercise optimistic store actions, but authentication and the
// network belong to the store's own unit suite. Give incidental background
// requests a deterministic success response; tests that care about a request
// replace this stub with a purpose-built mock.
export function setupInboxViewTests() {
  beforeEach(async () => {
    // Fixtures are built from Date.now() (an hour ago, a day ago) and grouped
    // by day, so on the real clock they fall into "Yesterday" during the first
    // hour after midnight. Pin the date, at midday, so they never do. Only Date
    // is faked: timers and promises run as normal.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 6, 14, 12) })
    // Reply Coverage asks Cookie AI before a reply goes; these tests are about
    // everything else a reply does (components/__tests__/SendChecks.spec.js
    // covers it).
    localStorage.setItem('cookie.replyCoverage.off', '1')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }))
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/inbox', name: 'traditional-inbox', component: { template: '<div />' } },
        { path: '/calendar', name: 'calendar', component: { template: '<div />' } },
      ],
    })
    await router.push('/inbox')
    await router.isReady()
    routerPush = vi.spyOn(router, 'push').mockResolvedValue()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    // Mail-to-Calendar links are remembered in localStorage.
    localStorage.clear()
  })
}
