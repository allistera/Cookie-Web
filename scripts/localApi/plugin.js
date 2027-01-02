import healthHandler from '../../api/health.js'
import { URL } from 'node:url'
import { createMailboxSession } from './session.js'
import { createEmailsHandlers } from './emails.js'
import { createReceiptsHandlers } from './receipts.js'
import { createSearchHandlers } from './search.js'
import { createAiHandlers } from './ai.js'
import { createCalendarHandlers } from './calendar.js'
import { createTasksHandlers } from './tasks.js'
import { createLabelsHandlers } from './labels.js'
import { createMessagesHandlers } from './messages.js'
import { createDraftsHandlers } from './drafts.js'
import { createSendHandlers } from './send.js'
import { createAutomationsHandlers } from './automations.js'

// Serves the local fixture API and the /__e2e__/* Worker fixtures, answered
// from per-session fixture state.
export function localApiPlugin() {
  const fixtureMailboxState = createMailboxSession()
  const { handleEmails, handleWorkerEmailsApi } = createEmailsHandlers(fixtureMailboxState)
  const { handleReadReceipts, handleWorkerReceiptsApi } = createReceiptsHandlers()
  const { handleSearch, handleAsk, handleWorkerSearchApi } =
    createSearchHandlers(fixtureMailboxState)
  const { handleCompose, handleSummarize, handleWorkerAiApi } =
    createAiHandlers(fixtureMailboxState)
  const { handleCalendarEvents, handleWorkerCalendarApi } =
    createCalendarHandlers(fixtureMailboxState)
  const { handleWorkerTasksApi } = createTasksHandlers(fixtureMailboxState)
  const { handleWorkerLabelsApi } = createLabelsHandlers(fixtureMailboxState)
  const { handleLegacyMessagesApi, handleWorkerMessagesApi } =
    createMessagesHandlers(fixtureMailboxState)
  const { handleWorkerDraftsApi } = createDraftsHandlers(fixtureMailboxState)
  const { handleWorkerSendApi } = createSendHandlers(fixtureMailboxState)
  const { handleWorkerAutomationsApi } = createAutomationsHandlers(
    fixtureMailboxState,
    handleWorkerTasksApi,
  )

  const mount = (server) => {
    server.middlewares.use((req, res, next) => {
      if (new URL(req.url, 'http://localhost').pathname !== '/api/health') return next()
      return healthHandler(req, res)
    })
    server.middlewares.use('/api/messages', handleLegacyMessagesApi)
    server.middlewares.use('/api/read-receipts', handleReadReceipts)
    server.middlewares.use('/api/calendar-events', handleCalendarEvents)
    server.middlewares.use('/api/emails', handleEmails)
    server.middlewares.use('/api/search', handleSearch)
    server.middlewares.use('/api/ask', handleAsk)
    server.middlewares.use('/api/compose', handleCompose)
    server.middlewares.use('/api/summarize', handleSummarize)
    // Worker origins, reached via e2e/workerFixtures.js's request routing.
    server.middlewares.use('/__e2e__/tasks-api', handleWorkerTasksApi)
    server.middlewares.use('/__e2e__/labels-api', handleWorkerLabelsApi)
    server.middlewares.use('/__e2e__/messages-api', handleWorkerMessagesApi)
    server.middlewares.use('/__e2e__/send-api', handleWorkerSendApi)
    server.middlewares.use('/__e2e__/receipts-api', handleWorkerReceiptsApi)
    server.middlewares.use('/__e2e__/emails-api', handleWorkerEmailsApi)
    server.middlewares.use('/__e2e__/ai-api', handleWorkerAiApi)
    server.middlewares.use('/__e2e__/search-api', handleWorkerSearchApi)
    server.middlewares.use('/__e2e__/calendar-api', handleWorkerCalendarApi)
    server.middlewares.use('/__e2e__/drafts-api', handleWorkerDraftsApi)
    server.middlewares.use('/__e2e__/automations-api', handleWorkerAutomationsApi)
  }
  return {
    name: 'local-api',
    configureServer: mount,
    configurePreviewServer: mount,
  }
}
