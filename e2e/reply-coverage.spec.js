import { expect, test } from './workerFixtures.js'

// The fixture AI finds one question in the floor plan email unanswered until
// the reply mentions the placement (scripts/localApi/plugin.js).
test('a reply that leaves a question open is held, and the question is shown in the email', async ({
  page,
}) => {
  await page.goto('/inbox')
  await page.getByText('Revised Floor Plan - Natural Light adjustments', { exact: true }).click()
  await page.locator('.ni-reader-footer .ni-pill-btn').first().click()
  const reply = page.locator('.ni-reply-box')
  await reply.locator('.composer-editor').click()
  await page.keyboard.type('Thanks, this looks great.')
  await reply.locator('.ni-reply-footer .btn-primary').click()

  const warnings = reply.getByRole('alert', { name: 'Check before sending' })
  const question = warnings.getByRole('button', {
    name: 'Not answered: “Can you confirm the window placement by Friday?”',
  })
  await expect(question).toBeVisible()

  // The same words are marked in the email, across the emphasis inside them.
  const marks = page.frameLocator('iframe.ni-email-frame').locator('mark[data-cookie-unanswered]')
  await expect(marks).toHaveText(['Can you ', 'confirm the window placement', ' by Friday?'])
  await question.click()
  await expect(marks.first()).toBeInViewport()

  // Answering it and pressing Send again lets the reply go and clears the marks.
  await warnings.getByRole('button', { name: 'Keep editing' }).click()
  await expect(marks).toHaveCount(3)
  await reply.locator('.composer-editor').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' The placement works for us.')
  await reply.locator('.ni-reply-footer .btn-primary').click()
  await expect(page.locator('.toast', { hasText: 'Reply sent.' })).toBeVisible()
  await expect(marks).toHaveCount(0)
})

test('reply coverage can be switched off', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('cookie.replyCoverage.off', '1'))
  await page.goto('/inbox')
  await page.getByText('Revised Floor Plan - Natural Light adjustments', { exact: true }).click()
  await page.locator('.ni-reader-footer .ni-pill-btn').first().click()
  const reply = page.locator('.ni-reply-box')
  await reply.locator('.composer-editor').click()
  await page.keyboard.type('Thanks, this looks great.')
  await reply.locator('.ni-reply-footer .btn-primary').click()
  await expect(page.locator('.toast', { hasText: 'Reply sent.' })).toBeVisible()
})
