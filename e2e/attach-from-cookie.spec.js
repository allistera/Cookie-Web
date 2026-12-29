import { Buffer } from 'node:buffer'

import { SEND_API_URL } from '../src/lib/apiWorkers.js'
import { expect, test } from './workerFixtures.js'
import { FIXTURE_PROJECTS_FOLDER_ID } from '../scripts/localApi/fixtures/documents.js'

const UPLOADS = `${SEND_API_URL}/send/attachments`

// Every composer upload the page makes, with what the stand-in stored for it.
function watchUploads(page) {
  const uploads = []
  page.on('response', async (response) => {
    const request = response.request()
    if (request.method() !== 'POST' || request.url() !== UPLOADS) return
    const { attachment } = await response.json()
    uploads.push({ ...attachment, body: request.postDataBuffer() })
  })
  return uploads
}

const row = (dialog, name) => dialog.locator('.attach-cookie-row', { hasText: name })
const openPicker = async (scope, page) => {
  await scope.getByRole('button', { name: 'Attach' }).click()
  await scope.getByRole('menuitem', { name: 'From Cookie' }).click()
  const dialog = page.locator('dialog.attach-cookie-dialog')
  await expect(dialog).toBeVisible()
  return dialog
}

test('The composer attaches a file, an email attachment and a document from Cookie', async ({
  page,
}) => {
  // A file kept in Documents, inside a folder.
  await page.goto(`/documents?folder=${FIXTURE_PROJECTS_FOLDER_ID}`)
  await page.locator('input[type="file"]').setInputFiles({
    name: 'brief.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4 the brief'),
  })
  await expect(
    page.locator('.browser-item[data-kind="file"]', { hasText: 'brief.pdf' }),
  ).toBeVisible()

  const uploads = watchUploads(page)
  const discarded = []
  page.on('request', (request) => {
    if (request.method() === 'DELETE' && request.url().startsWith(UPLOADS)) {
      discarded.push(request.url())
    }
  })

  await page.goto('/inbox')
  await page.locator('.compose-btn').click()
  const composer = page.locator('#composerToast')
  const dialog = await openPicker(composer, page)

  // Files: the folder tree, then a search across every folder.
  await expect(dialog.getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'true')
  const projects = dialog.locator('.attach-cookie-folder', { hasText: 'Projects' })
  await expect(projects).toHaveAttribute('aria-expanded', 'false')
  await expect(row(dialog, 'brief.pdf')).toHaveCount(0)
  await projects.click()
  await expect(
    dialog.locator('.attach-cookie-folder', { hasText: 'Kitchen Renovation' }),
  ).toBeVisible()
  await row(dialog, 'brief.pdf').getByRole('checkbox').check()

  const search = dialog.getByRole('searchbox')
  await search.fill('BRIEF')
  await expect(dialog.locator('.attach-cookie-folder')).toHaveCount(0)
  await expect(row(dialog, 'brief.pdf')).toContainText('Documents › Projects')
  await expect(row(dialog, 'brief.pdf').getByRole('checkbox')).toBeChecked()
  await search.fill('nothing called this')
  await expect(dialog.locator('.attach-cookie-none')).toHaveText(
    'No files match “nothing called this”.',
  )
  await search.fill('')
  await expect(projects).toHaveAttribute('aria-expanded', 'true')

  // Email attachments: the same list as the Email attachments folder.
  await dialog.getByRole('tab', { name: 'Email attachments' }).click()
  await expect(row(dialog, 'Revised-Floor-Plan.pdf')).toContainText(
    'From City Construction · Revised Floor Plan',
  )
  await expect(row(dialog, 'Site-Survey.pdf')).toContainText('Not stored')
  await expect(row(dialog, 'Site-Survey.pdf').getByRole('checkbox')).toBeDisabled()
  await search.fill('priya')
  await expect(row(dialog, 'Kitchen-Budget.xlsx')).toBeVisible()
  await expect(row(dialog, 'Revised-Floor-Plan.pdf')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Sent', exact: true }).click()
  await expect(row(dialog, 'bay-window.jpg')).toBeVisible()
  await expect(row(dialog, 'Kitchen-Budget.xlsx')).toHaveCount(0)
  await search.fill('')
  await dialog.getByRole('button', { name: 'All', exact: true }).click()
  await row(dialog, 'Revised-Floor-Plan.pdf').getByRole('checkbox').check()

  // Documents: the same tree, with the folder opened under Files still open.
  await dialog.getByRole('tab', { name: 'Documents' }).click()
  await expect(projects).toHaveAttribute('aria-expanded', 'true')
  await dialog.locator('.attach-cookie-folder', { hasText: 'Kitchen Renovation' }).click()
  await expect(row(dialog, 'Floor plan notes')).toBeVisible()
  await search.fill('loose notes')
  await expect(row(dialog, 'Scratchpad')).toContainText('Documents')
  await expect(row(dialog, 'Floor plan notes')).toHaveCount(0)
  await search.fill('')
  await row(dialog, 'Scratchpad').getByRole('checkbox').check()

  await expect(dialog.locator('.attach-cookie-summary')).toContainText('3 selected')
  await expect(dialog.locator('.attach-cookie-summary')).toContainText('plus 1 PDF')
  await dialog.getByRole('button', { name: 'Attach 3 files' }).click()
  await expect(dialog).toHaveCount(0)

  // The email attachment is attached where it is; the other two are copied in.
  const chips = composer.locator('.composer-attachment-chip')
  await expect(chips).toHaveCount(3, { timeout: 30_000 })
  await expect(chips.locator('.composer-attachment-name')).toHaveText([
    'Revised-Floor-Plan.pdf',
    'brief.pdf',
    'Scratchpad.pdf',
  ])
  await expect(composer.getByRole('button', { name: 'Attach' })).toBeEnabled()
  expect(uploads.map((upload) => upload.filename).toSorted()).toEqual([
    'Scratchpad.pdf',
    'brief.pdf',
  ])
  const brief = uploads.find((upload) => upload.filename === 'brief.pdf')
  expect(brief.content_type).toBe('application/pdf')
  expect(brief.body.includes('%PDF-1.4 the brief')).toBe(true)
  const pdf = uploads.find((upload) => upload.filename === 'Scratchpad.pdf')
  expect(pdf.content_type).toBe('application/pdf')
  expect(pdf.body.includes('%PDF-')).toBe(true)
  expect(pdf.size_bytes).toBeGreaterThan(1000)

  // What is on the message cannot be attached from its email a second time.
  const again = await openPicker(composer, page)
  await again.getByRole('tab', { name: 'Email attachments' }).click()
  await expect(row(again, 'Revised-Floor-Plan.pdf')).toContainText('Already attached')
  await expect(row(again, 'Revised-Floor-Plan.pdf').getByRole('checkbox')).toBeDisabled()
  await again.getByRole('button', { name: 'Cancel' }).click()
  await expect(again).toHaveCount(0)

  // Removing the email attachment leaves its email alone; removing a copy
  // discards the copy.
  await composer.getByRole('button', { name: 'Remove Revised-Floor-Plan.pdf' }).click()
  await expect(chips).toHaveCount(2)
  await composer.getByRole('button', { name: 'Remove brief.pdf' }).click()
  await expect(chips).toHaveCount(1)
  await expect.poll(() => discarded).toEqual([`${UPLOADS}/${brief.id}`])
})

test('A reply attaches from Cookie without closing the email it answers', async ({ page }) => {
  await page.goto('/inbox')
  await page.locator('.ni-row').first().click()
  await page.locator('.ni-email-card [title="Reply"]').click()
  const reply = page.locator('.ni-reply-box')
  await expect(reply).toBeVisible()

  const dialog = await openPicker(reply, page)
  await dialog.getByRole('tab', { name: 'Email attachments' }).click()
  await row(dialog, 'Signed-Contract.pdf').getByRole('checkbox').check()
  await dialog.getByRole('button', { name: 'Attach 1 file' }).click()

  await expect(dialog).toHaveCount(0)
  await expect(reply).toBeVisible()
  await expect(reply.locator('.composer-attachment-name')).toHaveText(['Signed-Contract.pdf'])

  // Escape closes the picker, not the email behind it.
  const again = await openPicker(reply, page)
  await page.keyboard.press('Escape')
  await expect(again).toHaveCount(0)
  await expect(reply).toBeVisible()
})
