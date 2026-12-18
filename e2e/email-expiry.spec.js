import { expect, test } from './workerFixtures.js'

const SUBJECT = '20% Off Patio Furniture this weekend only'

test('an expiring email says when it will be deleted, until it is kept', async ({ page }) => {
  await page.goto('/settings/email-expiry')
  const pane = page.getByTestId('email-expiry-section')
  await pane.getByRole('checkbox', { name: 'Delete promotions' }).check()
  await pane.getByRole('spinbutton', { name: 'Days to keep promotions' }).fill('21')
  await pane.getByRole('button', { name: 'Save' }).click()
  await expect(page.locator('.toast', { hasText: 'Email expiry settings saved.' })).toBeVisible()
  await page.reload()
  await expect(pane.getByRole('spinbutton', { name: 'Days to keep promotions' })).toHaveValue('21')
  await page.screenshot({ path: test.info().outputPath('settings.png') })

  await page.goto('/inbox?open=fixture-11')
  const notice = page.locator('.ni-reader .ni-expiry-notice')
  await expect(notice).toContainText('Will be deleted in 3 days · Promotion')
  await page.screenshot({ path: test.info().outputPath('notice.png') })
  await notice.getByRole('button', { name: 'Keep' }).click()
  await expect(notice).toHaveCount(0)

  await page.goto('/inbox?open=fixture-11')
  await expect(page.locator('.ni-reader-subject-text')).toHaveText(SUBJECT)
  await expect(notice).toHaveCount(0)
})
