import { expect, test } from './workerFixtures.js'

import { MESSAGES_API_URL } from '../src/lib/apiWorkers.js'

test('the reader blocks a tracking image and tells the reader so', async ({ page }) => {
  await page.route(`${MESSAGES_API_URL}/messages?id=*`, (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        body_html:
          '<p>Site progress update</p>' +
          '<img src="https://news.example/logo.png" width="600" height="120" alt="Logo">' +
          '<img src="https://news.example/track/open.php?u=1" width="1" height="1" alt="">',
        body_text: 'Site progress update',
        unsubscribe: null,
      }),
    }),
  )

  await page.goto('/inbox')
  await page.locator('.ni-row', { hasText: 'City Construction' }).click()

  const notice = page.locator('.ni-email-trackers-notice')
  await expect(notice).toHaveText(/This email contained a tracking image, which was blocked\./)

  // The fixture email is Important, so the reader loads its images at once
  // rather than asking: the real image is there to show, the pixel is gone.
  await expect(page.locator('.ni-email-images-notice:not(.ni-email-trackers-notice)')).toHaveCount(
    0,
  )
  const frame = page.frameLocator('iframe[title="Email content"]')
  await expect(frame.locator('img')).toHaveCount(1)
  await expect(frame.locator('img')).toHaveAttribute('src', 'https://news.example/logo.png')
})

test('the reader checks links without waiting for a slow image', async ({ page }) => {
  await page.route(`${MESSAGES_API_URL}/messages?id=*`, (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        body_html:
          '<p>Sign in at <a href="https://other.example.org/">https://bank.com</a></p>' +
          '<img src="https://slow.example/hero.png" width="600" height="120" alt="Hero">',
        body_text: 'Sign in',
        unsubscribe: null,
      }),
    }),
  )
  // Never answered, so the frame's load event does not fire.
  const requested = page.waitForRequest('https://slow.example/hero.png')
  await page.route('https://slow.example/hero.png', () => {})

  await page.goto('/inbox')
  await page.locator('.ni-row', { hasText: 'City Construction' }).click()
  await requested
  await expect(page.locator('.impersonation-guard')).toContainText('Check this link')
})
