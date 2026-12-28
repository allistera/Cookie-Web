import { expect, test } from './workerFixtures.js'

import { MESSAGES_API_URL } from '../src/lib/apiWorkers.js'

test('a mailto link in an email opens the composer in the browser', async ({ page }) => {
  await page.route(`${MESSAGES_API_URL}/messages?id=*`, (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        body_html:
          '<p>Contact <a href="mailto:ada@example.org?cc=grace@example.org&subject=Hello%20there&body=Line%201%0A%0ALine%202">Ada</a></p>',
        body_text: 'Contact Ada',
        unsubscribe: null,
      }),
    }),
  )

  await page.goto('/inbox')
  await page.locator('.ni-row', { hasText: 'City Construction' }).click()
  const frame = page.frameLocator('iframe[title="Email content"]')
  await expect(frame.getByRole('link', { name: 'Ada' })).toBeVisible()
  await expect(frame.locator('html')).toHaveAttribute('data-cookie-email-bridge', 'ready')
  // The frame resizes as its content settles; click the link itself so a
  // coordinate click cannot race the moving iframe.
  await frame.getByRole('link', { name: 'Ada' }).evaluate((link) => link.click())

  const composer = page.locator('#composerToast')
  await expect(composer).toHaveClass(/active/)
  await expect(composer.locator('.composer-to-inline')).toHaveValue('ada@example.org')
  await expect(composer.locator('.composer-subject-inline')).toHaveValue('Hello there')
  await expect(composer.locator('.composer-editor')).toContainText('Line 1')
  await expect(composer.locator('.composer-editor')).toContainText('Line 2')
})

test('a mailto link clicked in the app opens the composer in the browser', async ({ page }) => {
  await page.goto('/inbox')
  await page.evaluate(() => {
    const anchor = document.createElement('a')
    anchor.href = 'mailto:browser@example.org?subject=From%20the%20page'
    anchor.textContent = 'Mail'
    document.body.append(anchor)
    anchor.click()
    anchor.remove()
  })

  const composer = page.locator('#composerToast')
  await expect(composer).toHaveClass(/active/)
  await expect(composer.locator('.composer-to-inline')).toHaveValue('browser@example.org')
  await expect(composer.locator('.composer-subject-inline')).toHaveValue('From the page')
})
