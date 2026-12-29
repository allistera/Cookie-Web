import { openTools, expect, test } from './workerFixtures.js'

test('notes become tasks, decisions and a draft email, only as each is accepted', async ({
  page,
}) => {
  await page.goto('/documents')
  await openTools(page)
  await page
    .locator('.documents-sidebar')
    .getByRole('button', { name: 'New doc', exact: true })
    .click()
  await page.getByRole('button', { name: /Blank document/ }).click()
  await expect(page).toHaveURL(/\/documents\/[0-9a-f]{8}-[0-9a-f]{4}-/)
  const notesUrl = page.url()
  const title = page.locator('.document-title')
  await title.click()
  await title.pressSequentially('Practice notes')
  await page.locator('.codex-editor .ce-paragraph').first().click()
  await page.keyboard.type('Thursday practice review with Coach Mike.')

  await page.getByRole('button', { name: 'Follow through on these notes' }).click()
  const panel = page.getByTestId('follow-through')
  const titles = panel.getByRole('textbox', { name: 'Task title' })
  await expect(titles).toHaveCount(2)
  await expect(titles.nth(0)).toHaveValue('Send the practice schedule')
  // Someone else's action is listed but not ticked.
  await expect(panel.getByRole('checkbox', { name: /Confirm the pitch booking/ })).not.toBeChecked()
  await expect(panel.getByText('For Coach Mike')).toBeVisible()

  // Tasks: only the ticked one is added.
  await panel.getByRole('button', { name: 'Add 1 task' }).click()
  await expect(panel.getByText('Added 1 task to your Inbox.')).toBeVisible()
  await expect(titles).toHaveCount(1)

  // Decisions go into the notes themselves.
  const editor = page.locator('.codex-editor')
  await expect(editor.getByText('Practice moves to Thursdays.')).toHaveCount(0)
  await panel.getByRole('button', { name: 'Add to notes' }).click()
  await expect(panel.getByText('Added to your notes.')).toBeVisible()
  await expect(editor.locator('.ce-header', { hasText: 'Decisions' })).toBeVisible()
  await expect(editor.getByText('Practice moves to Thursdays.')).toBeVisible()
  await expect(editor.getByText('Thursday practice review with Coach Mike.')).toBeVisible()

  // An email opens as a draft: the contact Cookie knows is addressed, the
  // name it does not know is left to the writer.
  await expect(panel.getByText('No address found for Dana.')).toBeVisible()
  await panel.getByRole('button', { name: 'Open draft', exact: true }).click()
  const composer = page.locator('#composerToast.active')
  await expect(composer).toBeVisible()
  await expect(composer.getByPlaceholder('Hello')).toHaveValue('Practice moves to Thursdays')
  await expect(composer.getByPlaceholder('name@example.com')).toHaveValue(
    'mike.torres@leaguemail.com',
  )
  await expect(composer).toContainText('Could you confirm the pitch booking?')
  await composer.getByRole('button', { name: 'Minimise composer' }).click()
  await expect(composer).toHaveCount(0)

  // Reading again does not suggest what was already accepted.
  await panel.getByRole('button', { name: 'Read the notes again' }).click()
  await expect(titles).toHaveCount(1)
  await expect(titles.first()).toHaveValue('Confirm the pitch booking')
  await expect(panel.getByRole('heading', { name: 'Decisions' })).toHaveCount(0)

  // The task is in the Inbox and links back to its notes.
  await page.goto('/tasks?project=inbox')
  await page.getByText('Send the practice schedule').click()
  const source = page.getByRole('link', { name: 'Practice notes' })
  await expect(source).toBeVisible()
  await source.click()
  await expect(page).toHaveURL(notesUrl)
})
