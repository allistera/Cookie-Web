import { expect, test } from './workerFixtures.js'

// Wednesday 23 December 2026, mid-afternoon: the fixture's example day.
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 23, 15, 0))
})

test('the timeline shows the day across Cookie and opens a row where it lives', async ({
  page,
}) => {
  await page.goto('/inbox')
  await page.locator('.search-trigger').click()
  await page
    .getByRole('dialog', { name: 'Find or create anything' })
    .getByRole('button', { name: 'Timeline' })
    .click()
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

test('Timeline uses the same fields and filter buttons as People', async ({ page }) => {
  await page.route('**/messages/people?*', (route) => route.fulfill({ json: { people: [] } }))
  const appearance = (locator) =>
    locator.evaluate((element) => {
      const style = getComputedStyle(element)
      return [
        style.height,
        style.backgroundColor,
        style.border,
        style.borderRadius,
        style.padding,
        style.boxShadow,
      ]
    })
  await page.goto('/people')
  const field = await appearance(page.getByLabel('Search people', { exact: true }).locator('..'))
  const active = await appearance(
    page.getByRole('group', { name: 'Filter people' }).getByRole('button', { pressed: true }),
  )
  await page.goto('/timeline')
  for (const name of ['Person', 'Project', 'Go to date']) {
    expect(await appearance(page.getByLabel(name, { exact: true }).locator('..'))).toEqual(field)
  }
  const mail = page
    .getByRole('group', { name: 'Activity types' })
    .getByRole('button', { name: 'Mail' })
  expect(await appearance(mail)).toEqual(active)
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
