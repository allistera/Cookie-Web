import { expect, test } from './workerFixtures.js'

test('a message that promises an attachment is held until it is sent anyway', async ({ page }) => {
  await page.goto('/inbox')
  await page.locator('.compose-btn').click()
  const composer = page.locator('#composerToast')
  await composer.locator('.composer-to-inline').fill('mary.brown@gmial.com')
  const editor = composer.locator('.composer-editor')
  await editor.click()
  await page.keyboard.type('Hi Tom,')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Please find attached the report.')
  await composer.locator('.composer-send-btn-split').click()

  const warnings = composer.getByRole('alert', { name: 'Check before sending' })
  await expect(warnings.getByRole('listitem')).toHaveText([
    'You mention an attachment, but nothing is attached.',
    'You greet “Tom”, but this is going to mary.brown@gmial.com.',
    'mary.brown@gmial.com looks like a slip for mary.brown@gmail.com.',
  ])
  await expect(warnings.getByRole('button', { name: 'Keep editing' })).toBeFocused()

  // Putting one thing right takes its warning away and leaves the others.
  await composer.locator('.composer-to-inline').fill('mary.brown@gmail.com')
  await expect(warnings.getByRole('listitem')).toHaveCount(2)

  await warnings.getByRole('button', { name: 'Send anyway' }).click()
  await expect(composer).not.toHaveClass(/active/)
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeVisible()
})

test('the reply box checks a reply before sending it', async ({ page }) => {
  await page.goto('/inbox')
  await page.getByText('Revised Floor Plan - Natural Light adjustments', { exact: true }).click()
  await page.locator('.ni-reader-footer .ni-pill-btn').first().click()
  const reply = page.locator('.ni-reply-box')
  await reply.locator('.composer-editor').click()
  await page.keyboard.type('The report is attached.')
  await reply.locator('.ni-reply-footer .btn-primary').click()
  const warnings = reply.getByRole('alert', { name: 'Check before sending' })
  await expect(warnings).toContainText('nothing is attached')
  await warnings.getByRole('button', { name: 'Keep editing' }).click()
  await expect(warnings).toHaveCount(0)
  await expect(reply.locator('.composer-editor')).toHaveText('The report is attached.')
})
