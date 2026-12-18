import { expect, test } from './workerFixtures.js'
import { CALENDAR_API_URL } from '../src/lib/apiWorkers.js'

// A Friday at 11:00: six working hours are left of today.
const NOW = new Date(2026, 11, 18, 11, 0)
const TODAY = '2026-12-18'
const MONDAY = '2026-12-21'

test('Today and Upcoming weigh the tasks against the calendar and warn when they do not fit', async ({
  page,
}) => {
  await page.clock.install({ time: NOW })
  await page.route(`${CALENDAR_API_URL}/calendar-events?*`, (route) =>
    route.fulfill({
      json: {
        events: [
          { id: 'review', title: 'Design review', date: TODAY, start: '13:00', duration: 120 },
          { id: 'offsite', title: 'Offsite', date: MONDAY, start: '09:00', duration: 420 },
          {
            id: 'leave',
            title: 'Sam on leave',
            date: MONDAY,
            start: '00:00',
            duration: 1440,
            allDay: true,
          },
        ],
      },
    }),
  )
  for (const task of [
    { content: 'Write the proposal', dueDate: TODAY, durationMinutes: 150 },
    { content: 'Reply to the council', dueDate: TODAY },
    { content: 'Prepare the budget', dueDate: MONDAY, durationMinutes: 90 },
  ]) {
    await page.request.post('/__e2e__/tasks-api/task-items', { data: task })
  }

  await page.goto('/tasks')
  const line = page.getByTestId('daily-capacity')
  await expect(line).toContainText('3h of tasks · 4h free')
  await expect(line).not.toHaveClass(/over/)

  // One more task than the afternoon holds.
  await page.request.post('/__e2e__/tasks-api/task-items', {
    data: { content: 'Review the contract', dueDate: TODAY, durationMinutes: 120 },
  })
  await page.reload()
  await expect(line).toContainText('Overcommitted: 5h of tasks · 4h free · 1h over')
  await expect(line).toHaveClass(/over/)

  await page.goto('/tasks?project=upcoming')
  const monday = page.getByRole('region', { name: /Monday|21 Dec/ }).getByTestId('daily-capacity')
  await expect(monday).toContainText('Overcommitted: 1h 30m of tasks · 1h free · 30m over')
  // A day with nothing to do says nothing.
  await expect(page.getByTestId('daily-capacity')).toHaveCount(2)
})
