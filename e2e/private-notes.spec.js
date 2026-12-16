import { expect, test } from './workerFixtures.js'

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
  await notes.getByRole('combobox', { name: 'About' }).selectOption({ index: 1 })
  await input.press('Control+Enter')
  await expect(notes.getByRole('listitem')).toContainText('Budget is 4k, do not mention it')

  await page.reload()
  await page.getByText(SUBJECT, { exact: true }).click()
  await expect(notes.getByRole('listitem')).toContainText('Budget is 4k')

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
