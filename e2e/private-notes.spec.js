import { expect, test } from './workerFixtures.js'
import { FIXTURE_EARLIER_MESSAGE_ID } from '../scripts/localApi/fixtures/ids.js'
import { SEND_API_URL } from '../src/lib/apiWorkers.js'

const SUBJECT = 'Revised Floor Plan - Natural Light adjustments'

test('a private note stays with the conversation and out of a reply and a forward', async ({
  page,
}) => {
  await page.goto('/inbox')
  await page.getByText(SUBJECT, { exact: true }).click()
  const notes = page.getByRole('region', { name: 'Private notes' })
  await notes.getByRole('button', { name: 'Add private note' }).click()
  const input = notes.getByRole('textbox', { name: 'Private note' })
  await expect(input).toBeFocused()
  // Reader shortcuts must not fire while a note is being typed.
  await input.pressSequentially('Budget is 4k, do not mention it')
  await notes.getByRole('combobox', { name: 'About' }).selectOption(FIXTURE_EARLIER_MESSAGE_ID)
  await input.press('Control+Enter')
  await expect(notes.getByRole('listitem')).toContainText('Budget is 4k, do not mention it')

  await page.reload()
  await page.getByText(SUBJECT, { exact: true }).click()
  await expect(notes.getByRole('listitem')).toContainText('Budget is 4k')
  await expect(notes.getByRole('listitem')).toContainText('About City Construction')

  const reader = page.locator('.ni-reader')
  await reader.getByRole('button', { name: 'Reply', exact: true }).first().click()
  await expect(reader.locator('.ni-reply-box')).toBeVisible()
  await expect(reader.locator('.ni-reply-box')).not.toContainText('Budget')
  await reader.getByRole('button', { name: 'Forward', exact: true }).first().click()
  const composer = page.locator('#composerToast')
  await expect(composer.locator('.composer-editor')).toContainText('Forwarded message')
  await expect(composer.locator('.composer-editor')).not.toContainText('Budget')
  await composer.getByRole('button', { name: 'Close', exact: false }).first().click()

  page.on('dialog', (dialog) => dialog.accept())
  await notes.getByRole('button', { name: 'Delete' }).click()
  await expect(notes.getByRole('listitem')).toHaveCount(0)
})

test('a reply sends only mail even with notes on both the email and conversation', async ({
  page,
}) => {
  await page.goto('/inbox')
  await page.getByText(SUBJECT, { exact: true }).click()
  const notes = page.getByRole('region', { name: 'Private notes' })
  for (const scope of ['This email', 'Whole conversation']) {
    await notes.getByRole('button', { name: 'Add private note' }).click()
    await notes.getByRole('combobox', { name: 'About' }).selectOption({ label: scope })
    await notes.getByRole('textbox').fill(`Confidential reminder for ${scope}`)
    await notes.getByRole('button', { name: 'Save note' }).click()
    await expect(notes.getByRole('listitem').last()).toContainText(
      `Confidential reminder for ${scope}`,
    )
  }

  await page.locator('.ni-reader-footer .ni-pill-btn', { hasText: 'Reply' }).click()
  const reply = page.locator('.ni-reply-box')
  await reply.locator('.composer-editor').fill('Thanks for the plans.')
  const sending = page.waitForRequest(`${SEND_API_URL}/send`)
  await reply.getByRole('button', { name: 'Send', exact: true }).click()
  const payload = (await sending).postData()
  expect(payload).toContain('Thanks for the plans.')
  expect(payload).not.toContain('Confidential reminder')
  await expect(reply).toHaveCount(0)
  page.on('dialog', (dialog) => dialog.accept())
  for (const remaining of [1, 0]) {
    await notes.getByRole('button', { name: 'Delete' }).first().click()
    await expect(notes.getByRole('listitem')).toHaveCount(remaining)
  }
})
