import { randomUUID } from 'node:crypto'
import { outOfOfficeDefaults } from '../../src/features/mail/outOfOffice.js'

export function createMailboxSession() {
  // Fixture mutations are scoped by a same-origin cookie so separate browser
  // contexts (including parallel Playwright projects) never leak state.
  const stubMailboxState = new Map()
  const fixtureMailboxState = (req, res) => {
    const match = /(?:^|;\s*)cookie_fixture_session=([^;]+)/.exec(req.headers.cookie || '')
    const sessionId = match?.[1] || randomUUID()
    if (!match) {
      res.setHeader('Set-Cookie', `cookie_fixture_session=${sessionId}; Path=/; SameSite=Lax`)
    }
    if (!stubMailboxState.has(sessionId)) {
      stubMailboxState.set(sessionId, {
        schedules: new Map(),
        smartSnoozes: new Map(),
        archived: new Set(),
        summaries: new Map(),
        stars: new Map(),
        messageLabels: new Map(),
        messageCategories: new Map(),
        calendarEvents: null,
        calendars: null,
        calendarFeeds: new Set(),
        defaultCalendarId: null,
        workingHours: { days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00' },
        googleCalendar: null,
        labels: null,
        categories: null,
        rules: [],
        scheduledSends: [],
        outboundUploads: new Map(),
        followUps: new Map(),
        invitationAnswers: new Map(),
        contactInsights: new Map(),
        projects: [],
        taskItems: [],
        taskDependencies: [],
        taskComments: [],
        taskLabels: [],
        taskFilters: { revision: 0, filters: [] },
        todoist: null,
        automations: [],
        automationRuns: [],
        mcpConnections: {},
        drafts: [],
        composePreferences: { revision: 0, signatureHtml: '', snippets: [] },
        savedViews: { revision: 0, views: [] },
        outOfOffice: outOfOfficeDefaults(),
        senderScreening: false,
        senderDecisions: new Map(),
        screeningStates: new Map(),
        unsubscribedSenders: new Map(),
        emailExpiry: {
          code: { enabled: false, days: 1 },
          promotion: { enabled: false, days: 14 },
          other: { enabled: false, days: 7 },
        },
        keptMessages: new Set(),
      })
    }
    return stubMailboxState.get(sessionId)
  }
  return fixtureMailboxState
}
