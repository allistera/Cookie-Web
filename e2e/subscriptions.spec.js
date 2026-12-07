import { expect, test } from './workerFixtures.js'

test('Subscriptions lists every sender and unsubscribes from the list', async ({ page }) => {
  await page.goto('/settings/account')
  const email = page
    .locator('.settings-nav-group')
    .filter({ has: page.getByRole('heading', { name: 'Email', exact: true }) })
  await email.getByRole('link', { name: 'Subscriptions', exact: true }).click()
  await expect(page).toHaveURL(/\/settings\/subscriptions$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Subscriptions' })).toBeVisible()

  const rows = page.getByTestId('subscription-settings').locator('.subscriptions-row')
  // The fixture has four senders; Old Forum Digest was unsubscribed from
  // earlier and has been quiet since, so it is not listed.
  await expect(rows).toHaveCount(3)
  await expect(rows.filter({ hasText: 'Old Forum Digest' })).toHaveCount(0)
  const daily = rows.filter({ hasText: 'Daily Bites' })
  await expect(daily).toContainText('newsletter@dailybites.example · 12 emails')

  await daily.getByRole('button', { name: 'Unsubscribe from Daily Bites' }).click()
  await expect(page.locator('.toast', { hasText: 'Unsubscribed from Daily Bites' })).toBeVisible()
  await expect(daily).toHaveCount(0)
  await expect(rows).toHaveCount(2)

  // A sender that cannot be unsubscribed automatically hands over its page.
  const gadget = rows.filter({ hasText: 'Gadget Weekly' })
  await gadget.getByRole('button', { name: 'Unsubscribe from Gadget Weekly' }).click()
  await expect(gadget.getByRole('link', { name: 'Open unsubscribe page' })).toHaveAttribute(
    'href',
    'https://account.gadgetweekly.example/preferences',
  )

  // The unsubscribe is remembered: the sender is still gone after a reload.
  await page.reload()
  await expect(rows).toHaveCount(2)
  await expect(daily).toHaveCount(0)
  await expect(gadget.getByRole('button')).toHaveText('Unsubscribe')
})

test('Subscriptions scrolls to senders below the bottom of the window', async ({ page }) => {
  // Short enough that the three listed fixture senders do not fit.
  await page.setViewportSize({ width: 1280, height: 240 })
  await page.goto('/subscriptions')

  await expect(page).toHaveURL(/\/settings\/subscriptions$/)
  const view = page.getByRole('main')
  const last = view.locator('.subscriptions-row').last()
  await expect(last).toBeAttached()
  await expect(last).not.toBeInViewport()

  await view.hover()
  await page.mouse.wheel(0, 2000)
  await expect(last).toBeInViewport()
})
