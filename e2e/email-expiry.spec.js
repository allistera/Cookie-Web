import { expect, test } from './workerFixtures.js'
import { fixtureMessageId } from '../scripts/localApi/fixtures/ids.js'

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

  await page.goto('/inbox')
  // The sale sits in the Other tab's collapsed Earlier group.
  await page.getByRole('tab', { name: /Other/ }).click()
  const earlier = page.getByRole('button', { name: /Earlier/ })
  await earlier.click()
  const row = page.locator('.ni-row', { hasText: SUBJECT })
  const marker = row.getByLabel('Will be deleted in 3 days')
  await expect(marker).toHaveAttribute('title', 'Will be deleted in 3 days')
  await row.screenshot({ path: test.info().outputPath('row.png') })
  await row.click()
  const notice = page.locator('.ni-reader .ni-expiry-notice')
  await expect(notice.locator('.ni-expiry-title')).toHaveText(
    'This email will be deleted automatically in 3 days.',
  )
  await expect(notice.locator('.ni-expiry-detail')).toHaveText('Promotion · Change in Settings')
  await expect(notice.getByRole('link', { name: 'Change in Settings' })).toHaveAttribute(
    'href',
    '/settings/email-expiry',
  )
  await page.screenshot({ path: test.info().outputPath('notice.png') })
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
  await page.screenshot({ path: test.info().outputPath('notice-dark.png') })
  await notice.getByRole('button', { name: 'Keep' }).click()
  await expect(notice).toHaveCount(0)
  await expect(row).toBeVisible()
  await expect(marker).toHaveCount(0)

  await page.goto(`/inbox?open=${fixtureMessageId(11)}`)
  await expect(page.locator('.ni-reader-subject-text')).toHaveText(SUBJECT)
  await expect(notice).toHaveCount(0)
  await earlier.click()
  await expect(row).toBeVisible()
  await expect(row.locator('.ni-row-expiry-icon')).toHaveCount(0)
})

test('search results mark it, and the banner links to the Email Expiry settings', async ({
  page,
}) => {
  await page.goto('/settings/email-expiry')
  const pane = page.getByTestId('email-expiry-section')
  await pane.getByRole('checkbox', { name: 'Delete promotions' }).check()
  await pane.getByRole('button', { name: 'Save' }).click()
  await expect(page.locator('.toast', { hasText: 'Email expiry settings saved.' })).toBeVisible()

  await page.goto('/search?q=patio&scope=mail')
  await expect(
    page
      .locator('.ni-row', { hasText: SUBJECT })
      .getByRole('img', { name: 'Will be deleted in 3 days' }),
  ).toBeVisible()

  await page.goto(`/inbox?open=${fixtureMessageId(11)}`)
  await page.locator('.ni-reader .ni-expiry-notice').getByRole('link').click()
  await expect(page).toHaveURL(/\/settings\/email-expiry$/)
  await expect(page.getByTestId('email-expiry-section')).toBeVisible()
})
