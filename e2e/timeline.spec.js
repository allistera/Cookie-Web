import { expect, test } from './workerFixtures.js'

// Wednesday 23 December 2026, mid-afternoon: the fixture's example day.
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 23, 15, 0))
})

test('the timeline shows the day across Cookie and opens a row where it lives', async ({
  page,
}) => {
  await page.goto('/inbox')
  await page.getByRole('link', { name: 'Timeline' }).click()
  await expect(page).toHaveURL(/\/timeline$/)
  const today = page
    .locator('.timeline-day')
    .filter({ has: page.getByRole('heading', { name: 'Today' }) })
  await expect(today.locator('.timeline-line')).toContainText([
    'Completed Review proposal',
    'Sent Re: Kitchen Renovation - Tile Selection Due to info@citytileandstone.com',
    'Edited Floor plan notes',
    'Created task Review proposal',
    'Received Revised Floor Plan - Natural Light adjustments from City Construction',
  ])
  await today.getByText('Edited Floor plan notes').click()
  await expect(page).toHaveURL(/\/documents\/[^/]+$/)
  await expect(page.getByText('Open questions')).toBeVisible()
})

test('a sent email opens even though it is not in the inbox list', async ({ page }) => {
  await page.goto('/timeline')
  await page.getByText('Sent Re: Kitchen Renovation - Tile Selection Due').click()
  await expect(page).toHaveURL(/\/inbox\?open=[^&]+&linked=1$/)
  await expect(page.getByText('I confirm the selection of the White Subway Tiles')).toBeVisible()
})

test('activity types and a person narrow the timeline', async ({ page }) => {
  await page.goto('/timeline')
  const lines = page.locator('.timeline-line')
  await expect(lines.filter({ hasText: 'from City Construction' })).toBeVisible()
  await page.getByRole('button', { name: 'Mail', exact: true }).click()
  await expect(lines.filter({ hasText: 'from City Construction' })).toHaveCount(0)
  await expect(lines.filter({ hasText: 'Created task Review proposal' })).toBeVisible()
  await page.getByRole('button', { name: 'Mail', exact: true }).click()
  await page.getByLabel('Person').fill('updates@cityconstruction.com')
  await page.getByLabel('Person').press('Enter')
  await expect(page.getByText('Showing mail only: a person filter matches mail.')).toBeVisible()
  await expect(lines).toHaveCount(1)
})
