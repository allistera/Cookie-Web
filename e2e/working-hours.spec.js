import { expect, test } from './workerFixtures.js'
import { CALENDAR_API_URL } from '../src/lib/apiWorkers.js'

// Friday 18 December 2026 at 08:00 local time.
const NOW = new Date(2026, 11, 18, 8, 0)
const FRIDAY = '2026-12-18'
const MONDAY = '2026-12-21'

test('Working Hours set once in Calendar settings apply to Daily Capacity and Share availability', async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await page.clock.install({ time: NOW })
  await page.setViewportSize({ width: 1280, height: 800 })

  const calendarId = '11111111-1111-1111-1111-111111111111'
  let workingHours = { days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00' }

  await page.route(`${CALENDAR_API_URL}/calendars*`, async (route) => {
    const req = route.request()
    if (req.method() === 'PATCH') {
      const body = req.postDataJSON()
      if ('workingHours' in body) {
        workingHours = body.workingHours
        return route.fulfill({ json: { workingHours } })
      }
    }
    return route.fulfill({
      json: {
        calendars: [{ id: calendarId, name: 'Work', color: '#4f7c6b' }],
        defaultCalendarId: calendarId,
        workingHours,
      },
    })
  })
  await page.route(`${CALENDAR_API_URL}/calendar-events?*`, (route) =>
    route.fulfill({ json: { events: [] } }),
  )
  await page.route(`${CALENDAR_API_URL}/calendar-availability`, (route) =>
    route.fulfill({
      json: {
        complete: true,
        busy: [],
        // Covers Friday Dec 18, Saturday Dec 19, Sunday Dec 20, Monday Dec 21
        window: {
          start: Date.parse('2026-12-18T00:00Z'),
          end: Date.parse('2026-12-22T00:00Z'),
        },
        checkedAt: '2026-12-18T08:00:00Z',
        sources: [{ id: calendarId, complete: true }],
      },
    }),
  )

  for (const task of [
    { content: 'Finish Friday report', dueDate: FRIDAY, durationMinutes: 60 },
    { content: 'Plan Monday sprint', dueDate: MONDAY, durationMinutes: 120 },
  ]) {
    await page.request.post('/__e2e__/tasks-api/task-items', { data: task })
  }

  // 1. Set Working Hours to Mon–Thu, 10:00–16:00 in Settings → Calendar.
  await page.goto('/settings/calendar')
  const section = page.getByRole('region', { name: 'Working hours' })
  await expect(section).toContainText('Mon–Fri, 09:00–17:00')
  await section.getByRole('button', { name: 'Friday' }).click()
  const startInput = section.getByLabel('Start')
  const endInput = section.getByLabel('End')
  await startInput.fill('10:00')
  await startInput.dispatchEvent('change')
  await endInput.fill('16:00')
  await endInput.dispatchEvent('change')
  await expect(section).toContainText('Mon–Thu, 10:00–16:00')
  await testInfo.attach('working-hours-settings', {
    body: await page.screenshot({ animations: 'disabled' }),
    contentType: 'image/png',
  })

  // 2. Daily Capacity uses 10:00–16:00 (6h) on Monday and marks Friday a non-working day.
  await page.goto('/tasks')
  const todayCapacity = page.getByTestId('daily-capacity')
  await expect(todayCapacity).toContainText('1h of tasks · Not a working day')
  await expect(todayCapacity).not.toHaveClass(/over/)

  await page.goto('/tasks?project=upcoming')
  const mondayCapacity = page
    .getByRole('region', { name: /Monday|21 Dec/ })
    .getByTestId('daily-capacity')
  await expect(mondayCapacity).toContainText('2h of tasks · 6h free')

  // 3. Share availability uses saved Mon–Thu 10:00–16:00 without asking every time.
  await page.goto('/inbox')
  await page.locator('.compose-btn').click()
  const composer = page.locator('#composerToast')
  await composer.getByRole('button', { name: 'Share availability' }).click()
  const dialog = page.getByRole('dialog', { name: 'Share availability' })
  await expect(dialog).toContainText('Working hours: Mon–Thu, 10:00–16:00')
  await expect(dialog.getByLabel('Working hours start')).toHaveCount(0)
  await dialog.getByLabel('From date', { exact: true }).fill(FRIDAY)
  await dialog.getByLabel('Through date', { exact: true }).fill(MONDAY)
  await dialog
    .getByRole('combobox', { name: 'Proposal and working-hours timezone' })
    .selectOption('UTC')
  await dialog
    .getByRole('combobox', { name: 'Calendar interpretation timezone' })
    .selectOption('UTC')
  await dialog.getByLabel('I confirm this timezone', { exact: false }).check()
  await dialog.getByRole('button', { name: 'Find available times' }).click()
  // Friday, Saturday, and Sunday are skipped; first suggestion is Monday 10:00.
  await expect(dialog.locator('.availability-slots label').first()).toContainText(
    'Mon, 21 Dec 2026, 10:00 GMT',
  )
})
