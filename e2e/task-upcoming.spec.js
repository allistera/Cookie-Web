import { openTools, expect, test } from './workerFixtures.js'

test('Upcoming shows the week ahead and reschedules a task dragged to another day', async ({
  page,
}) => {
  await page.goto('/tasks?project=inbox')
  for (const name of ['Pay rent', 'Book dentist']) {
    await page.locator('.add-task-btn').click()
    await page.locator('.add-task-row input').fill(name)
    await page.locator('.add-task-row input').press('Enter')
  }
  await expect(page.locator('.task-content')).toHaveText(['Pay rent', 'Book dentist'])

  // Both become due today, then show under the first day of Upcoming.
  await openTools(page)
  const sidebar = page.locator('.tasks-sidebar')
  for (const name of ['Pay rent', 'Book dentist']) {
    await page
      .locator('.task-row', { hasText: name })
      .locator('.task-grip')
      .dragTo(sidebar.locator('.nav-item', { hasText: 'Today' }))
  }
  await sidebar.locator('.nav-item', { hasText: 'Upcoming' }).click()
  await expect(page).toHaveURL(/project=upcoming/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Upcoming')

  // Close the project list to put both ends of the drag in view.
  await page.getByRole('button', { name: 'Projects and filters' }).click()
  await expect(sidebar.locator('.tools-grid')).toBeHidden()
  const days = page.locator('.task-day')
  await expect(days).toHaveCount(7)
  await expect(days.nth(0).locator('.task-column-title')).toContainText('Today ·')
  await expect(days.nth(1).locator('.task-column-title')).toContainText('Tomorrow ·')
  await expect(days.nth(0).locator('.task-content')).toHaveText(['Pay rent', 'Book dentist'])
  await expect(days.nth(2).locator('.task-row')).toHaveCount(0)
  await expect(days.nth(5)).toContainText('No tasks')

  // Dragged onto the third day, the task is due that day — on the server
  // too, so it is still there after a reload.
  await days
    .nth(0)
    .locator('.task-row', { hasText: 'Book dentist' })
    .locator('.task-grip')
    .dragTo(days.nth(2))
  await expect(days.nth(0).locator('.task-content')).toHaveText(['Pay rent'])
  await expect(days.nth(2).locator('.task-content')).toHaveText(['Book dentist'])
  await page.reload()
  await expect(days.nth(0).locator('.task-content')).toHaveText(['Pay rent'])
  await expect(days.nth(2).locator('.task-content')).toHaveText(['Book dentist'])

  // The keyboard twin: Alt+Down on the grip moves it a day later, Alt+Up
  // back, and never before today.
  const grip = page.locator('.task-row', { hasText: 'Pay rent' }).locator('.task-grip')
  await grip.focus()
  await page.keyboard.press('Alt+ArrowDown')
  await expect(days.nth(1).locator('.task-content')).toHaveText(['Pay rent'])
  await expect(grip).toBeFocused()
  await page.keyboard.press('Alt+ArrowUp')
  await page.keyboard.press('Alt+ArrowUp')
  await expect(days.nth(0).locator('.task-content')).toHaveText(['Pay rent'])

  // The board lays the same week out as a column per day, and takes the
  // same drop.
  await page.getByRole('button', { name: 'Display', exact: true }).click()
  await page.getByRole('button', { name: 'Board', exact: true }).click()
  await page.keyboard.press('Escape')
  const columns = page.locator('.task-column')
  await expect(columns).toHaveCount(7)
  await columns
    .nth(0)
    .locator('.task-row', { hasText: 'Pay rent' })
    .locator('.task-grip')
    .dragTo(columns.nth(1))
  await expect(columns.nth(1).locator('.task-content')).toHaveText(['Pay rent'])

  // Completing a task takes it off the week.
  await page.getByRole('button', { name: 'Complete Pay rent' }).click()
  await expect(page.locator('.task-content')).toHaveText(['Book dentist'])
})
