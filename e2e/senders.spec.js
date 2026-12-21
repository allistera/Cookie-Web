import { expect, test } from './workerFixtures.js'
import { fixtureMessageId } from '../scripts/localApi/fixtures/ids.js'

async function saveSender(page, action, interact) {
  const saved = page.waitForResponse(
    (response) =>
      response.url().includes('/emails/senders') &&
      response.request().method() === 'PUT' &&
      response.request().postDataJSON()?.action === action,
  )
  await interact()
  expect((await saved).ok()).toBe(true)
}

async function screening(page, enabled) {
  const toggle = page.locator('.sender-settings').getByRole('checkbox')
  await saveSender(page, 'settings', () => toggle.setChecked(enabled))
  // The response must also have been applied by the store before reload.
  await expect(toggle).toBeEnabled()
  await expect(toggle).toHaveJSProperty('checked', enabled)
}

test('settings block is recoverable and screening decisions stay explicit across reloads', async ({
  page,
}) => {
  await page.goto('/inbox')
  await page.getByText('Revised Floor Plan - Natural Light adjustments', { exact: true }).click()
  // Ordinary mail has no sender decisions in the reader; those live in Settings.
  const controls = page.locator('.sender-controls')
  const readerDecisions = page.locator('.ni-reader-topbar .ni-reader-pill')
  await expect(controls).toHaveCount(0)
  await expect(readerDecisions).toHaveCount(0)
  await page.goto('/settings/senders')
  const settings = page.locator('.sender-settings')
  const row = settings.locator('.sender-row', { hasText: 'updates@cityconstruction.com' })
  await settings.getByLabel('Email address or domain').fill('updates@cityconstruction.com')
  await settings.getByLabel('Decision').selectOption('block')
  await saveSender(page, 'block', () =>
    settings.getByRole('button', { name: 'Save sender', exact: true }).click(),
  )
  await expect(row).toContainText('Blocked')
  await page.reload()
  await expect(row).toContainText('Blocked')
  await expect(settings.getByRole('checkbox')).not.toBeChecked()
  // The search narrows the saved list as you type and clears back to it.
  const searchBox = settings.getByRole('searchbox', { name: 'Search senders' })
  await searchBox.fill('cityconstruction')
  await expect(row).toBeVisible()
  await searchBox.fill('nobody')
  await expect(settings.getByText('No senders match “nobody”.', { exact: true })).toBeVisible()
  await settings.getByRole('button', { name: 'Clear search', exact: true }).click()
  await expect(searchBox).toHaveValue('')
  await expect(row).toContainText('Blocked')
  await screening(page, true)
  await page.reload()
  await expect(settings.getByRole('checkbox')).toBeChecked()
  // A Settings block leaves ordinary mail where it is, so hold the message
  // with the fixture-only action: a block naming it moves it to Blocked, and
  // Unblock with screening on returns it to New senders, where opening it
  // offers Accept and Block in the reader.
  const held = await page.request.put('/__e2e__/emails-api/emails/senders', {
    data: {
      action: 'block',
      address: 'updates@cityconstruction.com',
      messageId: fixtureMessageId(1),
    },
  })
  expect(held.ok()).toBe(true)
  await saveSender(page, 'unblock', () =>
    settings.getByRole('button', { name: 'Unblock', exact: true }).click(),
  )
  await expect(settings.getByRole('button', { name: 'Unblock', exact: true })).toHaveCount(0)
  await page.goto('/inbox?filter=screening')
  await page.getByText('Revised Floor Plan - Natural Light adjustments', { exact: true }).click()
  await expect(controls).toHaveCount(0)
  await expect(readerDecisions.filter({ hasText: 'Block' })).toBeEnabled()
  await saveSender(page, 'accept', () => readerDecisions.filter({ hasText: 'Accept' }).click())
  await expect(page.getByText('No senders awaiting review.', { exact: true })).toBeVisible()
  await page.goto('/settings/senders')
  await expect(row).toContainText('Accepted')
  await screening(page, false)
  await expect(settings.getByRole('checkbox')).not.toBeChecked()
})

test('New senders restores one selected message without accepting the sender', async ({ page }) => {
  await page.goto('/settings/senders')
  await screening(page, true)
  // Seed two held messages from the same unknown sender using fixture-only
  // actions. Unblock with screening enabled returns blocked mail to review.
  const address = 'no-reply@resalemarketplace.com'
  for (const messageId of [fixtureMessageId(5), fixtureMessageId(13)]) {
    const result = await page.request.put('/__e2e__/emails-api/emails/senders', {
      data: { action: 'block', address, messageId },
    })
    expect(result.ok()).toBe(true)
  }
  const result = await page.request.put('/__e2e__/emails-api/emails/senders', {
    data: { action: 'unblock', address },
  })
  expect(result.ok()).toBe(true)
  await page.goto('/inbox?filter=screening')
  await expect(page.locator('.ni-row')).toHaveCount(2)
  const heldMessage = page
    .locator('.ni-row')
    .filter({ hasText: 'Item Sold! Baby winter coat bundle' })
  await heldMessage.hover()
  await heldMessage.locator('.ni-checkbox').click()
  await saveSender(page, 'restore', () =>
    page.getByRole('button', { name: 'Restore this message only', exact: true }).click(),
  )
  await expect(page.locator('.ni-row')).toHaveCount(1)
  await expect(page.locator('.ni-row')).toContainText('Inquiry: Toddler shoe lot availability')
  await page.reload()
  await expect(page.locator('.ni-row')).toHaveCount(1)
  await page.goto('/settings/senders')
  await expect(page.locator('.sender-settings .sender-row', { hasText: address })).toHaveCount(0)
  await expect(page.locator('.sender-settings').getByRole('checkbox')).toBeChecked()
})
