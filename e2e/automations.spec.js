import { openTools, expect, test } from './workerFixtures.js'
import { SEARCH_API_URL } from '../src/lib/apiWorkers.js'

async function showHistory(dashboard) {
  await dashboard.locator('summary[aria-label="More automation options"]').click()
  await dashboard.getByRole('button', { name: 'Recent activity' }).click()
}

test('Automations opens from the top bar on the dashboard and reaches each page', async ({
  page,
}) => {
  await page.goto('/inbox')
  await page
    .getByRole('navigation', { name: 'Primary' })
    .getByRole('link', { name: 'Automations' })
    .click()
  await expect(page).toHaveURL(/\/automations$/)
  await expect(page.locator('#app-navigation')).toHaveCount(0)
  const sidebar = page.getByRole('region', { name: 'Automation tools' })
  const title = page.getByTestId('automations-view').getByRole('heading', { level: 1 })
  const dashboard = page.getByTestId('automations-dashboard')
  await expect(title).toContainText('What Cookie handles.')
  await expect(title).toContainText('0 running.')
  await showHistory(dashboard)
  await expect(dashboard.getByRole('status')).toHaveText('No automation runs yet.')
  await dashboard.locator('summary').click()
  await expect(dashboard.getByRole('link', { name: /Open ChatGPT/ })).toHaveAttribute(
    'href',
    /^https:\/\/chatgpt\.com\/\?prompt=Every\+Friday/,
  )

  await dashboard.getByRole('link', { name: 'Connections', exact: true }).click()
  await expect(title).toHaveText('Connections')
  await openTools(page)
  await sidebar.getByRole('link', { name: 'MCP Server', exact: true }).click()
  await expect(title).toHaveText('MCP Server')
  await sidebar.getByRole('link', { name: 'Dashboard', exact: true }).click()
  await expect(dashboard).toBeVisible()

  await dashboard.locator('summary').click()
  await dashboard.getByRole('link', { name: 'Advanced setup' }).click()
  await expect(page).toHaveURL(/\/automations\/new$/)
  await expect(title).toHaveText('Create Automation')
})

test('an automation is created from its template, run now, switched off and deleted', async ({
  page,
}) => {
  // Two overdue tasks for the run to move, and one due later that stays put.
  for (const [content, dueDate] of [
    ['Renew passport', '2026-01-05'],
    ['Call the bank', '2026-02-10'],
    ['Book flights', '2099-01-01'],
  ]) {
    await page.request.post('/__e2e__/tasks-api/task-items', { data: { content, dueDate } })
  }

  await page.goto('/automations/templates')
  const gallery = page.getByTestId('automations-templates')
  await gallery.getByRole('link', { name: /Reschedule Overdue Tasks to Today/ }).click()
  await expect(page).toHaveURL(/\/automations\/new\?job=reschedule_overdue$/)

  // The template fills in the standard form.
  const form = page.getByTestId('automations-form')
  await expect(form.getByLabel('Name', { exact: true })).toHaveValue(
    'Reschedule Overdue Tasks to Today',
  )
  await expect(form.getByLabel('AI Task', { exact: true })).toHaveValue(
    'Move every overdue task to today.',
  )
  const schedule = form.getByLabel('Schedule', { exact: true })
  await expect(schedule).toHaveValue('Every day at 00:00')
  await expect(form.getByRole('status')).toContainText('Every day at 00:00')
  await schedule.fill('every weekday at 6:30am')
  await expect(form.getByRole('status')).toContainText('Weekdays at 06:30')
  await expect(form.getByRole('status')).toContainText('30 6 * * 1-5')
  await form.getByRole('button', { name: 'Create automation' }).click()

  await expect(page).toHaveURL(/\/automations$/)
  const dashboard = page.getByTestId('automations-dashboard')
  const row = ownAutomations(dashboard)
  await row.locator('.rule-summary').click()
  await expect(row).toContainText('Reschedule Overdue Tasks to Today')
  await expect(row).toContainText('Weekdays at 06:30 · Next run')
  await showHistory(dashboard)
  await expect(dashboard.getByRole('status')).toHaveText('No automation runs yet.')

  await row.getByRole('button', { name: /^Dry run / }).click()
  const preview = dashboard.getByTestId('dry-run-preview')
  await expect(preview).toBeVisible()
  await expect(preview).toContainText('No changes were made')
  await expect(preview.getByTestId('dry-run-summary')).toContainText('Would move 2 overdue tasks')
  await expect(preview.getByTestId('dry-run-actions')).toContainText('Reschedule overdue tasks')
  // A dry run writes nothing to recent activity and leaves tasks untouched.
  await expect(dashboard.getByRole('status')).toHaveText('No automation runs yet.')
  await preview.getByRole('button', { name: 'Dismiss dry run preview' }).click()
  await expect(preview).toBeHidden()

  await row.getByRole('button', { name: /^Run .* now$/ }).click()
  const run = dashboard.getByTestId('dashboard-run')
  await expect(run).toHaveCount(1)
  await expect(run).toContainText('I moved 2 overdue tasks to today.')
  await expect(run).toHaveClass(/is-succeeded/)
  const toggle = run.getByRole('button')
  await toggle.press('Enter')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(run.getByTestId('run-model')).toContainText('gpt-6-luna')
  await expect(run.getByRole('heading', { name: 'Inputs' })).toBeVisible()
  await expect(run.getByTestId('run-input-instruction')).toContainText(
    'Move every overdue task to today.',
  )
  await expect(run.getByRole('heading', { name: 'Output' })).toBeVisible()
  await expect(run.getByRole('heading', { name: 'Logs' })).toBeVisible()
  await expect(run.getByText('cookie_reschedule_overdue_tasks')).toBeVisible()
  await toggle.click()
  await expect(run.getByRole('heading', { name: 'Logs' })).toBeHidden()
  // A second run finds nothing left to move.
  await row.getByRole('button', { name: /^Run .* now$/ }).click()
  await expect(run).toHaveCount(2)
  await expect(run.first()).toContainText('Nothing was overdue.')

  await row.getByRole('switch').uncheck()
  await expect(row).toContainText('Switched off')
  // The automation and its activity are still there after a reload.
  await page.reload()
  await row.locator('.rule-summary').click()
  await showHistory(dashboard)
  await expect(row).toContainText('Switched off')
  await expect(run).toHaveCount(2)

  page.once('dialog', (dialog) => dialog.accept())
  await row.getByRole('button', { name: /^Delete / }).click()
  await expect(row).toHaveCount(0)
  await expect(dashboard.getByText('You have not created any automations yet.')).toBeVisible()
  await expect(dashboard.getByRole('status')).toHaveText('No automation runs yet.')
})

test('an automation can be chained to run automatically when another finishes successfully', async ({
  page,
}) => {
  await createAutomation(page, 'Europe/London', {
    name: 'First automation',
    instruction: 'Move every overdue task to today.',
    expression: '0 9 * * *',
  })

  await page.goto('/automations/new')
  const form = page.getByTestId('automations-form')
  await form.getByLabel('Name', { exact: true }).fill('Second automation')
  await form.getByLabel('AI Task', { exact: true }).fill('Rebuild AI Today.')
  await form.getByLabel('Trigger', { exact: true }).selectOption('chain')
  await form.getByLabel('Run after', { exact: true }).selectOption({ label: 'First automation' })
  await form.getByRole('button', { name: 'Create automation' }).click()

  await expect(page).toHaveURL(/\/automations$/)
  const dashboard = page.getByTestId('automations-dashboard')
  const secondRow = dashboard
    .getByTestId('dashboard-automation')
    .filter({ hasText: 'Second automation' })
  await expect(secondRow).toContainText('After “First automation” succeeds')

  const firstRow = dashboard
    .getByTestId('dashboard-automation')
    .filter({ has: page.getByRole('switch', { name: 'First automation' }) })
  await firstRow.locator('.rule-summary').click()
  await firstRow.getByRole('button', { name: 'Dry run First automation' }).click()
  await expect(dashboard.getByTestId('dry-run-chained')).toContainText('“Second automation”')
  await dashboard.getByRole('button', { name: 'Dismiss dry run preview' }).click()

  await firstRow.getByRole('button', { name: 'Run First automation now' }).click()
  const runs = dashboard.getByTestId('dashboard-run')
  await expect(runs).toHaveCount(2)
  await expect(runs.first()).toContainText('Second automation')
  await expect(runs.first()).toContainText('I rebuilt AI Today.')
})

test('an automation’s Settings change its AI Task and schedule, and a refused schedule says why', async ({
  page,
}) => {
  await createAutomation(page, 'Europe/London', {
    name: 'Weekly review',
    instruction: 'Add a task to review the week.',
    expression: '0 17 * * 5',
  })

  await page.goto('/automations')
  const dashboard = page.getByTestId('automations-dashboard')
  const row = dashboard.getByTestId('dashboard-automation').filter({ hasText: 'Weekly review' })
  await row.locator('.rule-summary').click()
  await expect(row).toContainText('Fri at 17:00 · Next run')
  await row.getByRole('link', { name: 'Settings for Weekly review' }).click()
  await expect(page).toHaveURL(/\/automations\/job\?id=[\w-]+$/)
  const settingsUrl = page.url()

  const form = page.getByTestId('automations-form')
  await expect(form.getByRole('heading', { level: 1 })).toHaveText('Automation settings')
  await expect(form.getByLabel('Name', { exact: true })).toHaveValue('Weekly review')
  await expect(form.getByText(/Next run /)).toBeVisible()
  const save = form.getByRole('button', { name: 'Save', exact: true })
  // Nothing has changed yet.
  await expect(save).toBeDisabled()

  // The form catches a minute that would run more than once an hour.
  const schedule = form.getByLabel('Schedule', { exact: true })
  const reading = form.getByRole('status')
  await schedule.fill('*/5 * * * *')
  await expect(reading).toHaveText(
    'The minute must be one number from 0 to 59: an automation runs at most once an hour.',
  )
  await expect(save).toBeDisabled()

  // Anything else is the Worker's to judge, and its reason is shown.
  await schedule.fill('0 25 * * *')
  await expect(reading).toContainText('Runs on the cron schedule “0 25 * * *”')
  await save.click()
  await expect(
    page.locator('.toast', { hasText: 'The hour "25" is not a cron value' }),
  ).toBeVisible()
  await expect(page).toHaveURL(settingsUrl)

  await form
    .getByLabel('AI Task', { exact: true })
    .fill('Add a task to review the week, and move anything overdue to today.')
  await schedule.fill('every 2 hours from 9am to 5pm on weekdays')
  await expect(reading).toContainText('Every 2 hours from 09:00 to 17:00, weekdays')
  await expect(reading).toContainText('0 9-17/2 * * 1-5')
  await save.click()

  await expect(page).toHaveURL(/\/automations$/)
  await row.locator('.rule-summary').click()
  await expect(row).toContainText('Every 2 hours from 09:00 to 17:00, weekdays · Next run')
  // The run follows the new AI Task.
  await row.getByRole('button', { name: /^Run .* now$/ }).click()
  await expect(dashboard.getByTestId('dashboard-run').first()).toContainText('Nothing was overdue.')

  // Opened directly, the page reads the automation first and shows recent run logs.
  await page.goto(settingsUrl)
  await expect(form.getByLabel('AI Task', { exact: true })).toHaveValue(
    'Add a task to review the week, and move anything overdue to today.',
  )
  await expect(schedule).toHaveValue('Every 2 hours from 09:00 to 17:00, weekdays')
  const recentRuns = form.getByTestId('automation-settings-runs')
  await expect(recentRuns.getByTestId('settings-run')).toHaveCount(1)
  await expect(recentRuns.getByTestId('run-model')).toContainText('gpt-6-luna')
  await expect(recentRuns.getByText('cookie_reschedule_overdue_tasks')).toBeVisible()

  await page.goto('/automations/job?id=not-an-automation')
  await expect(form.getByRole('heading', { level: 1 })).toHaveText('Automation not found')
  await form.getByRole('link', { name: 'Back to the Dashboard' }).click()
  await expect(page).toHaveURL(/\/automations$/)
})

// The automations the person set up, without the ones Cookie sets up itself.
const ownAutomations = (dashboard) =>
  dashboard.getByTestId('dashboard-automation').filter({ hasText: 'Reschedule Overdue' })

// The date it is now in a time zone, as YYYY-MM-DD.
const dateIn = (timeZone) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())

const createAutomation = (
  page,
  timeZone,
  {
    name = 'Reschedule Overdue Tasks to Today',
    instruction = 'Move every overdue task to today.',
    expression = '0 0 * * *',
  } = {},
) =>
  page.request.post('/__e2e__/automations-api/automations', {
    data: { name, instruction, trigger: { type: 'cron', expression, timeZone } },
  })

test('a run decides what is overdue by the date in the automation’s own time zone', async ({
  page,
}) => {
  // These two zones are 26 hours apart, so the far-east one is always at
  // least a day ahead: whatever the time, one task is due today in the west
  // and already overdue in the east. That is the minute after local midnight
  // for the eastern schedule, held still.
  const WEST = 'Etc/GMT+12'
  const EAST = 'Pacific/Kiritimati'
  await page.request.post('/__e2e__/tasks-api/task-items', {
    data: { content: 'Water the plants', dueDate: dateIn(WEST) },
  })
  await createAutomation(page, WEST)

  await page.goto('/automations')
  const dashboard = page.getByTestId('automations-dashboard')
  const rows = ownAutomations(dashboard)
  // A schedule kept in another zone names it beside its times.
  await rows.locator('.rule-summary').click()
  await expect(rows).toContainText('Every day at 00:00 · Next run')
  await expect(rows).toContainText(`${WEST} time`)

  await rows.getByRole('button', { name: /^Run .* now$/ }).click()
  const runs = dashboard.getByTestId('dashboard-run')
  await expect(runs.first()).toContainText('Nothing was overdue.')

  await createAutomation(page, EAST)
  await page.reload()
  await expect(rows).toHaveCount(2)
  await rows.nth(1).locator('.rule-summary').click()
  await rows
    .nth(1)
    .getByRole('button', { name: /^Run .* now$/ })
    .click()
  await expect(runs).toHaveCount(2)
  await expect(runs.first()).toContainText('I moved 1 overdue task to today.')

  const { items } = await (
    await page.request.get(`/__e2e__/tasks-api/task-items?project=today&date=${dateIn(EAST)}`)
  ).json()
  expect(items.map((item) => item.dueDate)).toEqual([dateIn(EAST)])
})

test('a run leaves Todoist tasks alone only while Todoist syncs tasks, and Tasks shows the move', async ({
  page,
}) => {
  const todoist = '/__e2e__/tasks-api/tasks/todoist'
  await page.request.put(todoist, { data: { token: 'fixture-token-1234' } })
  await page.request.post(`${todoist}/sync`)
  // The sync mirrors "Reply to the landlord" into the Inbox; make it overdue.
  const { items } = await (
    await page.request.get('/__e2e__/tasks-api/task-items?project=inbox')
  ).json()
  const mirror = items.find((item) => item.content === 'Reply to the landlord')
  await page.request.patch('/__e2e__/tasks-api/task-items', {
    data: { id: mirror.id, dueDate: '2026-01-05' },
  })
  await createAutomation(
    page,
    await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone),
  )

  // Open the Inbox first, so Tasks holds the task with its old date.
  await page.goto('/tasks?project=inbox')
  const task = page.locator('.task-row', { hasText: 'Reply to the landlord' })
  await expect(task.locator('.task-due.overdue')).toHaveCount(1)

  // Moving between the apps inside the page keeps what Tasks has loaded.
  await page
    .getByRole('navigation', { name: 'Primary' })
    .getByRole('link', { name: 'Automations' })
    .click()
  const dashboard = page.getByTestId('automations-dashboard')
  const runs = dashboard.getByTestId('dashboard-run')
  await ownAutomations(dashboard).locator('.rule-summary').click()
  const runNow = ownAutomations(dashboard).getByRole('button', { name: /^Run .* now$/ })
  await runNow.click()
  await expect(runs.first()).toContainText('Nothing was overdue. I left 1 Todoist task as it is.')

  // With task syncing off, Todoist no longer owns the date and the task moves.
  await page.request.put(todoist, { data: { syncTasks: false } })
  await runNow.click()
  await expect(runs).toHaveCount(2)
  await expect(runs.first()).toContainText('I moved 1 overdue task to today.')

  // Back in Tasks, the same list shows the new date rather than the rows it
  // had loaded before the run.
  await page
    .getByRole('navigation', { name: 'Primary' })
    .getByRole('link', { name: 'Plan' })
    .click()
  await page.getByRole('link', { name: 'All tasks' }).click()
  await openTools(page)
  await page
    .getByRole('navigation', { name: 'Task views' })
    .getByRole('link', { name: 'Inbox', exact: true })
    .click()
  await expect(task).toBeVisible()
  await expect(task.locator('.task-due.overdue')).toHaveCount(0)
})

test('system automations run in the background and stay hidden on the dashboard', async ({
  page,
}) => {
  await page.request.put('/__e2e__/tasks-api/tasks/todoist', {
    data: { token: 'fixture-token-1234' },
  })
  const api = '/__e2e__/automations-api/automations'
  for (const id of ['system-ai-today', 'system-todoist-sync']) {
    const response = await page.request.post(api + '/run', { data: { id } })
    expect(response.ok()).toBe(true)
    expect((await response.json()).run.status).toBe('succeeded')
  }

  await page.goto('/automations')
  const dashboard = page.getByTestId('automations-dashboard')
  await expect(dashboard.getByText('You have not created any automations yet.')).toBeVisible()
  await showHistory(dashboard)
  await expect(dashboard.getByText('No automation runs yet.')).toBeVisible()
  // News Picks, which its owner switches on, is the one that is listed.
  await expect(dashboard.getByTestId('dashboard-automation')).toHaveCount(1)
  await expect(dashboard.getByTestId('dashboard-run')).toHaveCount(0)
})

test('News Picks starts switched off and can be run, switched on and rescheduled', async ({
  page,
}) => {
  await page.goto('/automations')
  const dashboard = page.getByTestId('automations-dashboard')
  const picks = dashboard.getByTestId('dashboard-automation').filter({ hasText: 'news picks' })
  const power = picks.getByRole('switch')
  await expect(power).not.toBeChecked()

  await picks.locator('.rule-summary').click()
  await picks.getByRole('button', { name: 'Run News Picks now' }).click()
  await expect(dashboard.getByTestId('dashboard-run').first()).toContainText('Picked 8 stories.')
  await expect(power).not.toBeChecked()

  await picks.locator('.dashboard-switch').click()
  await expect(power).toBeChecked()
  await expect(picks).toContainText('Every hour')
  await picks.getByRole('link', { name: 'Settings for News Picks' }).click()
  await expect(page.getByLabel('AI Task', { exact: true })).toHaveValue('Refresh my news picks.')
})

const sse = (events) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')

test('Chat is Cookie Assistant on a page: ask, follow up, start again', async ({ page }) => {
  const requests = []
  const answers = [
    [
      {
        type: 'sources',
        sources: [{ index: 'documents', id: 'd1', title: 'Kitchen plan', subtitle: '' }],
      },
      { type: 'token', text: '**City Construction** sent a revised plan.' },
      { type: 'done' },
    ],
    [{ type: 'token', text: 'Last Tuesday.' }, { type: 'done' }],
  ]
  await page.route(`${SEARCH_API_URL}/chat`, (route) => {
    requests.push(route.request().postDataJSON())
    route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      body: sse(answers[requests.length - 1]),
    })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/automations/chat')

  const chat = page.getByRole('region', { name: 'Cookie Assistant' })
  await expect(chat.getByRole('heading', { name: 'What can I help with?' })).toBeVisible()
  const input = chat.getByLabel('Ask Cookie Assistant')
  await expect(input).toBeFocused()
  await expect(chat.getByRole('button', { name: 'Send message' })).toBeDisabled()

  // Shift+Enter is a new line; Enter sends.
  await input.fill('What happened with')
  await input.press('Shift+Enter')
  await input.pressSequentially('the renovation?')
  await input.press('Enter')

  const reply = chat.locator('.assistant-chat-msg.ai').first()
  await expect(reply).toContainText('City Construction sent a revised plan.')
  await expect(reply.locator('strong')).toHaveText('City Construction')
  await expect(reply.getByRole('button', { name: 'Kitchen plan' })).toBeVisible()
  await expect(chat.locator('.assistant-chat-msg.user')).toHaveText(
    'What happened withthe renovation?',
  )
  expect(requests[0].messages).toEqual([
    { role: 'user', content: 'What happened with\nthe renovation?' },
  ])
  // The page is the conversation: the header's assistant drawer stays shut.
  await expect(page.getByRole('dialog', { name: 'Cookie Assistant' })).toBeHidden()
  await expect(chat.getByRole('heading', { name: 'What can I help with?' })).toBeHidden()

  await input.fill('When?')
  await chat.getByRole('button', { name: 'Send message' }).click()
  await expect(chat.locator('.assistant-chat-msg.ai').nth(1)).toHaveText('Last Tuesday.')
  expect(requests[1].messages).toHaveLength(3)

  // The header's drawer shows the same conversation.
  await page.getByRole('button', { name: 'Account', exact: true }).click()
  await page.getByRole('button', { name: 'Show AI chat' }).click()
  await expect(
    page.getByRole('dialog', { name: 'Cookie Assistant' }).locator('.chat-msg'),
  ).toHaveCount(4)
  await page.getByRole('button', { name: 'Account', exact: true }).click()
  await page.getByRole('button', { name: 'Hide AI chat' }).click()

  await chat.getByRole('button', { name: 'New chat' }).click()
  await expect(chat.getByRole('heading', { name: 'What can I help with?' })).toBeVisible()
  await expect(chat.locator('.assistant-chat-msg')).toHaveCount(0)
  await expect(input).toBeFocused()
})

test('Connections lists Todoist, which is connected by signing in and lists its tools', async ({
  page,
}) => {
  await page.goto('/automations/connections')

  const directory = page.getByTestId('automations-connections')
  await expect(directory.getByRole('heading', { level: 1 })).toHaveText('Connections')
  await expect(directory.getByRole('heading', { level: 2 })).toHaveText([
    'Built in',
    'Productivity',
  ])
  const productivity = directory.getByRole('region', { name: 'Productivity' })
  await expect(productivity.getByRole('link')).toHaveCount(1)

  await directory.getByRole('searchbox', { name: 'Search connections' }).fill('unknown')
  await expect(directory.getByRole('status')).toHaveText('No connections match “unknown”.')
  await directory.getByRole('searchbox', { name: 'Search connections' }).fill('todoist')

  await productivity.getByRole('link', { name: /Todoist/ }).click()
  await expect(page).toHaveURL(/\/automations\/connection\?id=todoist$/)

  const details = page.getByTestId('automations-connection')
  await expect(details.getByRole('heading', { level: 1 })).toHaveText('Todoist')
  const status = details.getByRole('region', { name: 'Connection' })
  await expect(status).toContainText('Not connected.')
  const tools = details.getByRole('region', { name: 'Tools' })
  await expect(tools).toContainText('Connect to see the tools')
  await expect(details.getByRole('region', { name: 'Server' })).toContainText(
    'https://ai.todoist.net/mcp',
  )
  // Its row in the sidebar stays lit on the details page.
  await openTools(page)
  await expect(
    page
      .getByRole('region', { name: 'Automation tools' })
      .getByRole('link', { name: 'Connections', exact: true }),
  ).toHaveClass(/active/)

  // The fixture's sign-in address comes straight back with a code, as
  // Todoist sends the person back once they agree.
  await status.getByRole('button', { name: 'Connect to Todoist' }).click()
  await expect(page).toHaveURL(/\/automations\/connection\?id=todoist$/)
  await expect(status).toContainText(/Connected since /)
  await expect(tools.getByRole('heading', { level: 2 })).toHaveText('Tools (3)')
  // The list is folded until asked for.
  await expect(tools.getByRole('listitem')).toHaveCount(0)
  await tools.getByRole('button', { name: 'Show tools' }).click()
  await expect(tools.getByRole('listitem')).toHaveText([
    /find-tasks\s*Read only/,
    /add-tasks\s*Makes changes/,
    /complete-tasks\s*Makes changes/,
  ])

  // A used code is refused, and says so.
  await page.goto('/automations/connection?code=fixture-code&state=stale')
  await expect(details.getByRole('alert')).toHaveText(
    'This sign-in is not one Cookie started, or it was already used. Start again.',
  )

  // Connected, Todoist can be given to an automation in its settings.
  await page.goto('/automations/new')
  const form = page.getByTestId('automations-form')
  const connections = form.getByRole('group', { name: 'MCP Connections' })
  await form.getByLabel('Name', { exact: true }).fill('Plan the day')
  await form.getByLabel('AI Task', { exact: true }).fill('List what is due in Todoist today.')
  await connections.getByLabel('Todoist').check()
  await form.getByRole('button', { name: 'Create automation' }).click()
  await page
    .getByTestId('dashboard-automation')
    .filter({ hasText: 'Plan the day' })
    .locator('.rule-summary')
    .click()
  await page
    .getByTestId('automations-dashboard')
    .getByRole('link', { name: 'Settings for Plan the day' })
    .click()
  await expect(connections.getByLabel('Todoist')).toBeChecked()
  await connections.getByLabel('Todoist').uncheck()
  await form.getByRole('button', { name: 'Save' }).click()
  await page
    .getByTestId('dashboard-automation')
    .filter({ hasText: 'Plan the day' })
    .locator('.rule-summary')
    .click()
  await page
    .getByTestId('automations-dashboard')
    .getByRole('link', { name: 'Settings for Plan the day' })
    .click()
  await expect(connections.getByLabel('Todoist')).not.toBeChecked()

  await page.goto('/automations/connection?id=todoist')
  await status.getByRole('button', { name: 'Disconnect' }).click()
  await expect(status).toContainText('Not connected.')
  await expect(status.getByRole('button', { name: 'Connect to Todoist' })).toBeVisible()

  // Without the connection the box cannot be ticked, and says where to connect.
  await page.goto('/automations/new')
  await expect(connections.getByLabel('Todoist')).toBeDisabled()
  await expect(connections.getByRole('link', { name: 'Connect Todoist' })).toHaveAttribute(
    'href',
    '/automations/connection?id=todoist',
  )
})

test('Custom MCP servers can be added by address, used in automations, and removed', async ({
  page,
}) => {
  await page.goto('/automations/connections')
  const directory = page.getByTestId('automations-connections')
  await directory.getByTestId('add-custom-mcp-toggle').click()
  const addForm = directory.getByTestId('add-custom-mcp-form')
  await addForm.getByLabel('Server address').fill('https://docs.example.com/mcp')
  await addForm.getByLabel('Name (optional)').fill('Docs MCP')
  await addForm.getByRole('button', { name: 'Add server' }).click()

  await expect(page).toHaveURL(/\/automations\/connection\?id=mcp_[0-9a-f]{8}$/)
  const details = page.getByTestId('automations-connection')
  await expect(details.getByRole('heading', { level: 1 })).toHaveText('Docs MCP')
  await expect(details.getByRole('region', { name: 'Connection' })).toContainText(
    'This server needs no sign-in.',
  )
  await details.getByRole('button', { name: 'Show tools' }).click()
  await expect(details.getByText('search-docs')).toBeVisible()

  // The custom server appears in the directory and can be selected in Create Automation.
  await page.goto('/automations/connections')
  await expect(directory.getByRole('heading', { level: 2 })).toHaveText([
    'Built in',
    'Productivity',
    'Custom',
  ])
  await expect(directory.getByRole('link', { name: /Docs MCP/ })).toBeVisible()

  await page.goto('/automations/new')
  const form = page.getByTestId('automations-form')
  const connections = form.getByRole('group', { name: 'MCP Connections' })
  await expect(connections.getByLabel('Docs MCP')).toBeEnabled()
  await form.getByLabel('Name', { exact: true }).fill('Check docs')
  await form.getByLabel('AI Task', { exact: true }).fill('Search docs for release notes.')
  await connections.getByLabel('Docs MCP').check()
  await form.getByRole('button', { name: 'Create automation' }).click()
  await expect(page).toHaveURL(/\/automations$/)

  // Removing the custom server returns to the Connections directory.
  await page.goto('/automations/connections')
  await directory.getByRole('link', { name: /Docs MCP/ }).click()
  page.once('dialog', (dialog) => dialog.accept())
  await details.getByTestId('remove-custom-mcp').click()
  await expect(page).toHaveURL(/\/automations\/connections$/)
  await expect(directory.getByRole('heading', { level: 2 })).toHaveText([
    'Built in',
    'Productivity',
  ])
})

test('MCP Server gives the Claude and Codex commands for the MCP server', async ({ page }) => {
  await page.goto('/automations/mcp-server')

  const guide = page.getByTestId('automations-mcp-server')
  await expect(guide.getByRole('heading', { level: 1 })).toHaveText('MCP Server')
  await expect(guide.getByRole('heading', { level: 2 })).toHaveText([
    'Server details',
    'Claude Code',
    'Claude desktop app and claude.ai',
    'Codex',
    'Check the connection',
    'Send confirmations',
    'If sign-in fails',
  ])

  const claude = guide.getByRole('region', { name: 'Claude Code' })
  await expect(claude.locator('pre')).toHaveText(
    /^claude mcp add --transport http --scope user --client-id \S+ --callback-port 8765 cookie https:\/\/mcp\.infinitywave\.online\/mcp$/,
  )
  const codex = guide.getByRole('region', { name: 'Codex' })
  await expect(codex.locator('pre')).toHaveText([
    'mcp_oauth_callback_port = 8766',
    /^codex mcp add cookie --url https:\/\/mcp\.infinitywave\.online\/mcp --oauth-client-id \S+$/,
    'codex mcp login cookie',
  ])

  await expect(codex.getByRole('button', { name: 'Copy Codex login command' })).toBeVisible()

  // Send confirmations are created here, not in Settings.
  await expect(
    guide
      .getByRole('region', { name: 'Send confirmations' })
      .getByRole('button', { name: 'Create send confirmation' }),
  ).toBeVisible()
})

test('Cookie has its own connection and can be turned off per automation', async ({ page }) => {
  await page.goto('/automations/connections')
  const directory = page.getByTestId('automations-connections')
  await directory
    .getByRole('region', { name: 'Built in' })
    .getByRole('link', { name: /Cookie/ })
    .click()

  const details = page.getByTestId('automations-connection')
  await expect(details.getByRole('heading', { level: 1 })).toHaveText('Cookie')
  await expect(details.getByText('Available through your Cookie account.')).toBeVisible()
  await details.getByRole('button', { name: 'Show tools' }).click()
  await expect(details.getByText('cookie_list_emails')).toBeVisible()

  await page.goto('/automations/new')
  const form = page.getByTestId('automations-form')
  const cookie = form.getByRole('checkbox', { name: 'Cookie', exact: true })
  await expect(cookie).toBeChecked()
  await form.getByLabel('Name', { exact: true }).fill('Daily report')
  await form.getByLabel('AI Task', { exact: true }).fill('Write a daily report.')
  await cookie.uncheck()
  await form.getByRole('button', { name: 'Create automation' }).click()
  const summary = page
    .getByTestId('dashboard-automation')
    .filter({ hasText: 'Daily report' })
    .locator('.rule-summary')
  const settings = page.getByRole('link', { name: 'Settings for Daily report' })
  await summary.click()
  await settings.click()
  await expect(cookie).not.toBeChecked()
  await cookie.check()
  await form.getByRole('button', { name: 'Save' }).click()
  await summary.click()
  await settings.click()
  await page.reload()
  await expect(cookie).toBeChecked()
})

test('Templates is a gallery of ideas that can be searched and expanded', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/automations/templates')

  const gallery = page.getByTestId('automations-templates')
  await expect(gallery.getByRole('heading', { level: 1 })).toHaveText(
    'Find an automation that works for you',
  )
  await expect(gallery.getByRole('heading', { level: 2 })).toHaveText([
    'Staff picks',
    'Push Notifications',
    'Email',
    'Calendar',
    'Tasks',
  ])
  const picks = gallery.getByRole('region', { name: 'Staff picks' })
  await expect(picks.getByRole('link')).toHaveCount(4)

  // See all swaps the sideways row for a grid.
  const row = picks.getByRole('list')
  await expect(row).toHaveCSS('display', 'flex')
  await picks.getByRole('button', { name: 'See all Staff picks' }).click()
  await expect(row).toHaveCSS('display', 'grid')

  // Search narrows every group and drops the empty ones.
  await gallery.getByRole('searchbox', { name: 'Search ideas' }).fill('overdue')
  await expect(gallery.getByRole('heading', { level: 2 })).toHaveText(['Staff picks'])
  await expect(
    gallery.getByRole('link', { name: /Reschedule Overdue Tasks to Today/ }),
  ).toBeVisible()
  await gallery.getByRole('searchbox', { name: 'Search ideas' }).fill('zzzz')
  await expect(gallery.getByRole('status')).toHaveText('No ideas match “zzzz”.')

  // The prompt box leads to Create Automation.
  const send = gallery.getByRole('button', { name: 'Create automation' })
  await expect(send).toBeDisabled()
  await gallery.getByLabel('Describe an automation').fill('Archive old newsletters')
  await send.click()
  await expect(page).toHaveURL(/\/automations\/new$/)
})

test('Automation switches, review and keyboard controls work across widths', async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  const zone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)
  await createAutomation(page, zone, {
    name: 'Weekly review',
    instruction: 'Review my open tasks',
    expression: '0 9 * * 1-5',
  })
  await createAutomation(page, zone, {
    name: 'Weekly summary',
    instruction: 'Summarise my notes',
    expression: '0 16 * * 5',
  })
  const rules = [
    ['expense', 'create_task'],
    ['travel', 'star'],
    ['offers', 'mark_done'],
  ]
  for (const [value, type] of rules) {
    const res = await page.request.post('/__e2e__/labels-api/labels/rules', {
      data: {
        name: value,
        kind: 'conditions',
        match_type: 'all',
        enabled: value !== 'offers',
        conditions: [{ field: 'subject', operator: 'contains', value }],
        actions: [type === 'create_task' ? { type, task_due: 'today' } : { type }],
      },
    })
    expect(res.ok()).toBe(true)
  }
  const ruleRequests = []
  const saves = []
  page.on('request', (req) => {
    const { pathname } = new URL(req.url())
    if (pathname.endsWith('/labels/rules') || pathname.endsWith('/rule-draft'))
      ruleRequests.push(pathname)
    if (pathname.endsWith('/automations') && req.method() === 'POST') saves.push(req.postDataJSON())
  })
  await page.goto('/automations/dashboard')
  await expect(page).toHaveURL(/\/automations$/)
  const dashboard = page.getByTestId('automations-dashboard')
  const heading = dashboard.getByRole('heading', { level: 1 })
  await expect(heading).toContainText('2 running.')
  // The two above, and News Picks, which starts switched off.
  await expect(dashboard.getByRole('switch')).toHaveCount(3)
  await expect(dashboard.locator('a[href="/settings/rules"]')).toHaveCount(0)
  await page.mouse.move(0, 0)
  for (const width of [1280, 375, 1600]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 800 })
    expect(await dashboard.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    expect(
      await dashboard
        .locator('.rule-summary, [role=switch], summary, .primary')
        .evaluateAll((els) => els.every((el) => el.offsetHeight >= 44 && el.offsetWidth >= 44)),
    ).toBe(true)
    const list = await dashboard.locator('.dashboard-list').boundingBox()
    const panel = await dashboard.locator('aside').boundingBox()
    expect(panel.y >= list.y + list.height).toBe(width === 375)
    await testInfo.attach('automations-' + width, {
      body: await page.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    })
  }
  const weekly = dashboard.getByRole('switch', { name: 'Weekly summary' })
  await weekly.press('Space')
  await expect(heading).toContainText('1 running.')
  await expect(weekly).toBeEnabled()
  await page.reload()
  await expect(weekly).not.toBeChecked()
  const menu = dashboard.locator('summary')
  await menu.press('Enter')
  const advanced = dashboard.getByRole('link', { name: 'Advanced setup' })
  await advanced.press('Escape')
  await expect(advanced).toBeHidden()
  await expect(menu).toBeFocused()

  const field = dashboard.getByRole('textbox')
  const description = 'Every weekday at 9am, Review my notes'
  await field.fill(description)
  await dashboard.getByRole('button', { name: 'Create automation' }).click()
  await expect(dashboard.locator('aside')).toContainText('Weekdays at 09:00')
  await expect(dashboard.locator('aside')).toContainText('Review my notes')
  expect(saves).toHaveLength(0)
  await testInfo.attach('automations-review', {
    body: await page.screenshot({ animations: 'disabled' }),
    contentType: 'image/png',
  })
  await dashboard.getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(field).toHaveValue(description)
  await dashboard.getByRole('button', { name: 'Create automation' }).click()
  await dashboard.getByRole('button', { name: 'Confirm and turn on' }).click()
  await expect(heading).toContainText('2 running.')
  expect(saves).toHaveLength(1)
  await page.reload()
  await expect(dashboard.getByRole('switch', { name: 'Review my notes' })).toBeChecked()
  await expect(dashboard.getByRole('switch')).toHaveCount(4)
  expect(ruleRequests).toHaveLength(0)

  await page.goto('/settings/rules')
  await expect(page.locator('.rule-row')).toHaveCount(3)
  await expect(page.getByLabel('Enable expense')).toBeChecked()
  await expect(page.getByLabel('Enable offers')).not.toBeChecked()
})
