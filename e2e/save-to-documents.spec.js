import { TASKS_API_URL } from '../src/lib/apiWorkers.js'
import { expect, test } from './workerFixtures.js'
import {
  FIXTURE_KITCHEN_FOLDER_ID,
  FIXTURE_PROJECTS_FOLDER_ID,
} from '../scripts/localApi/fixtures/documents.js'
import { fixtureMessageId } from '../scripts/localApi/fixtures/ids.js'

// Every file the page stores in Documents, as the stand-in answered.
function watchSaves(page) {
  const saves = []
  page.on('response', async (response) => {
    const request = response.request()
    if (request.method() !== 'POST' || request.url() !== `${TASKS_API_URL}/files`) return
    saves.push({ status: response.status(), ...(await response.json()) })
  })
  return saves
}

const choice = (dialog, name) => dialog.getByRole('radio', { name, exact: true })

async function openFloorPlanEmail(page) {
  await page.goto('/inbox')
  await page.locator('.ni-row', { hasText: 'City Construction' }).click()
  const reader = page.locator('.ni-reader')
  await expect(reader.locator('.ni-attachment')).toContainText('Revised-Floor-Plan.pdf')
  return reader
}

test('An attachment of an open email is saved into a Documents folder and links back to its email', async ({
  page,
}) => {
  const saves = watchSaves(page)
  const reader = await openFloorPlanEmail(page)

  await reader.getByRole('button', { name: 'Save Revised-Floor-Plan.pdf to Documents' }).click()
  const dialog = page.locator('dialog.save-documents-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.save-documents-file')).toHaveText('Revised-Floor-Plan.pdf')

  // The top of Documents is picked to begin with; folders open like a tree.
  await expect(choice(dialog, 'Documents')).toBeChecked()
  await expect(choice(dialog, 'Kitchen Renovation')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Open Projects' }).click()
  await choice(dialog, 'Kitchen Renovation').click()
  await expect(choice(dialog, 'Kitchen Renovation')).toBeChecked()
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()

  await expect(dialog).toHaveCount(0)
  const saved = page.locator('.toast', {
    hasText: 'Saved to Documents › Projects › Kitchen Renovation',
  })
  await expect(saved).toBeVisible()
  expect(saves).toHaveLength(1)
  expect(saves[0].status).toBe(201)
  expect(saves[0].file).toMatchObject({
    name: 'Revised-Floor-Plan.pdf',
    folder_id: FIXTURE_KITCHEN_FOLDER_ID,
    mime_type: 'application/pdf',
    source_email: { message_id: fixtureMessageId(1) },
  })
  // The email keeps its file.
  await expect(reader.locator('.ni-attachment')).toContainText('Revised-Floor-Plan.pdf')

  // Open goes to the folder, where the copy is.
  await saved.getByRole('button', { name: 'Open' }).click()
  await expect(page).toHaveURL(new RegExp(`/documents\\?folder=${FIXTURE_KITCHEN_FOLDER_ID}$`))
  const file = page.locator('.browser-item[data-kind="file"]', {
    hasText: 'Revised-Floor-Plan.pdf',
  })
  await expect(file).toBeVisible()

  // Its page names the email it came from, and that opens the email.
  await file.dblclick()
  await expect(page).toHaveURL(/\/documents\/file\//)
  const source = page.locator('button.file-preview-source')
  await expect(source).toContainText(
    'From email: Revised Floor Plan - Natural Light adjustments · City Construction',
  )
  await source.click()
  await expect(page).toHaveURL(/\/inbox$/)
  await expect(page.locator('.ni-attachment', { hasText: 'Revised-Floor-Plan.pdf' })).toBeVisible()
})

test('Saving the same attachment into the same folder again makes no second copy', async ({
  page,
}) => {
  const saves = watchSaves(page)
  await page.goto('/documents?folder=email-attachments')
  const plan = page
    .getByTestId('email-attachments')
    .locator('.attachment-row', { hasText: 'Revised-Floor-Plan.pdf' })
  const dialog = page.locator('dialog.save-documents-dialog')
  const save = async () => {
    await plan.getByRole('button', { name: 'Save Revised-Floor-Plan.pdf to Documents' }).click()
    await choice(dialog, 'Projects').click()
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(dialog).toHaveCount(0)
  }

  await save()
  await expect(page.locator('.toast', { hasText: 'Saved to Documents › Projects' })).toBeVisible()
  await save()
  await expect(
    page.locator('.toast', { hasText: 'Already saved in Documents › Projects' }),
  ).toBeVisible()
  expect(saves.map((entry) => entry.status)).toEqual([201, 409])

  await page.goto(`/documents?folder=${FIXTURE_PROJECTS_FOLDER_ID}`)
  const copies = page.locator('.browser-item[data-kind="file"]', {
    hasText: 'Revised-Floor-Plan.pdf',
  })
  await expect(copies).toHaveCount(1)
  // The folder's own menu leads back to the email too.
  await copies.getByRole('button', { name: 'Actions for Revised-Floor-Plan.pdf' }).click()
  await page.getByRole('menuitem', { name: 'Open email' }).click()
  await expect(page).toHaveURL(/\/inbox$/)
  await expect(page.locator('.ni-attachment', { hasText: 'Revised-Floor-Plan.pdf' })).toBeVisible()
})

test('A file that was never stored, or a picture in an email, cannot be saved', async ({
  page,
}) => {
  await page.goto('/documents?folder=email-attachments')
  const library = page.getByTestId('email-attachments')
  await expect(
    library
      .locator('.attachment-row', { hasText: 'Revised-Floor-Plan.pdf' })
      .getByRole('button', { name: /to Documents$/ }),
  ).toBeVisible()
  await expect(
    library
      .locator('.attachment-row', { hasText: 'Site-Survey.pdf' })
      .getByRole('button', { name: /to Documents$/ }),
  ).toHaveCount(0)
})
