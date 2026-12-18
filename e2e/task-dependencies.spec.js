import { expect, test } from './workerFixtures.js'
import { CALENDAR_API_URL } from '../src/lib/apiWorkers.js'

const NOW = new Date(2026, 11, 18, 11, 0)
const TODAY = '2026-12-18'

async function createTask(page, data) {
  const response = await page.request.post('/__e2e__/tasks-api/task-items', { data })
  return (await response.json()).item
}

test('a task is blocked until the task it waits on is completed', async ({ page }) => {
  await page.clock.install({ time: NOW })
  await page.route(`${CALENDAR_API_URL}/calendar-events?*`, (route) =>
    route.fulfill({ json: { events: [] } }),
  )
  await createTask(page, { content: 'Sign the lease', dueDate: TODAY, durationMinutes: 60 })
  const keys = await createTask(page, {
    content: 'Collect the keys',
    dueDate: TODAY,
    durationMinutes: 120,
  })

  await page.goto(`/tasks?task=${keys.id}`)
  const capacity = page.getByTestId('daily-capacity')
  await expect(capacity).toContainText('3h of tasks')

  // Block it from its panel.
  const section = page.getByTestId('task-dependencies')
  await section.getByRole('button', { name: 'Add a task this is blocked by' }).click()
  await section.getByRole('searchbox').fill('lease')
  await section.getByRole('button', { name: 'Sign the lease' }).click()
  await expect(section.getByRole('list', { name: 'Blocked by' })).toContainText('Sign the lease')

  // The list shows it locked and dimmed, and the day no longer counts it.
  const row = page.locator('.task-row', { hasText: 'Collect the keys' })
  await expect(row).toHaveClass(/blocked/)
  const blockedBy = row.getByRole('button', { name: 'Blocked by “Sign the lease”' })
  await expect(blockedBy).toBeVisible()
  await expect(capacity).toContainText('1h of tasks')

  // It survives a reload: the Worker, not the page, holds the link.
  await page.goto('/tasks')
  await expect(row).toHaveClass(/blocked/)

  // The link in the row opens the task it is waiting on, which says what it blocks.
  await blockedBy.click()
  await expect(page).toHaveURL(/task=/)
  await expect(section.getByRole('list', { name: 'Blocking' })).toContainText('Collect the keys')

  // A loop is refused, in words.
  await section.getByRole('button', { name: 'Add a task this is blocked by' }).click()
  await section
    .getByRole('list', { name: 'Tasks to wait on' })
    .getByRole('button', { name: 'Collect the keys' })
    .click()
  await expect(section.getByRole('alert')).toContainText('already waiting on this one')
  await section.getByRole('button', { name: 'Cancel' }).click()

  await page.goto('/tasks')

  // Completing the blocker unblocks the task at once.
  await page.getByRole('button', { name: 'Complete Sign the lease' }).click()
  await expect(row).not.toHaveClass(/blocked/)
  await expect(row.getByRole('button', { name: /Blocked by/ })).toHaveCount(0)
  await expect(capacity).toContainText('2h of tasks')
})

test('a blocked task can still be completed, with a note that it was blocked', async ({ page }) => {
  const lease = await createTask(page, { content: 'Sign the lease', dueDate: TODAY })
  const keys = await createTask(page, { content: 'Collect the keys', dueDate: TODAY })
  await page.request.post('/__e2e__/tasks-api/task-dependencies', {
    data: { taskId: keys.id, blockerId: lease.id },
  })
  await page.clock.install({ time: NOW })

  await page.goto('/tasks')
  await expect(page.locator('.task-row', { hasText: 'Collect the keys' })).toHaveClass(/blocked/)
  await page.getByRole('button', { name: 'Complete Collect the keys' }).click()

  await expect(page.getByText('Completed. It was blocked by “Sign the lease”.')).toBeVisible()
  await expect(page.locator('.task-row', { hasText: 'Collect the keys' })).toHaveCount(0)
})
