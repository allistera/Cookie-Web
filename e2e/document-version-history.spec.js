import { expect, test } from './workerFixtures.js'
import { FIXTURE_SCRATCHPAD_DOCUMENT_ID } from '../scripts/localApi/fixtures/documents.js'

const DOC = FIXTURE_SCRATCHPAD_DOCUMENT_ID
const paragraph = (id, text) => ({ id, type: 'paragraph', data: { text } })

async function seedDocument(page, blocks) {
  const response = await page.request.patch('/__e2e__/tasks-api/documents', {
    data: { id: DOC, blocks },
  })
  await expect(response).toBeOK()
}

async function nameVersion(page, name) {
  const response = await page.request.post('/__e2e__/tasks-api/documents/versions', {
    data: { document: DOC, name },
  })
  await expect(response).toBeOK()
}

async function openDocument(page) {
  await page.goto(`/documents/${DOC}`)
  await expect(page.locator('.document-blocks')).toHaveAttribute('aria-busy', 'false')
}

test('a named version shows its diff against the current document and restores', async ({
  page,
}) => {
  await seedDocument(page, [paragraph('p1', 'Keep this'), paragraph('p2', 'the quick fox')])
  await nameVersion(page, 'Before rewrite')
  await seedDocument(page, [
    paragraph('p1', 'Keep this'),
    paragraph('p2', 'the slow fox'),
    paragraph('p3', 'New paragraph'),
  ])

  await openDocument(page)
  await page.getByRole('button', { name: 'Version history' }).click()
  const panel = page.locator('.document-versions-panel')
  await expect(panel.getByRole('heading', { name: 'Version history' })).toBeFocused()
  await panel.getByRole('button', { name: /Before rewrite/ }).click()

  const view = page.locator('.document-version-view')
  await expect(view.locator('h2')).toHaveText('Changes from Before rewrite to Current version')
  await expect(view.locator('.version-block-added')).toContainText('New paragraph')
  await expect(view.locator('del')).toHaveText('quick')
  await expect(view.locator('ins')).toHaveText('slow')
  await expect(page.locator('.codex-editor')).toBeHidden()

  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: 'Restore this version' }).click()
  await expect(view).toHaveCount(0)
  await expect(page.locator('.codex-editor')).toContainText('the quick fox')
  await expect(page.locator('.codex-editor')).not.toContainText('New paragraph')
  // Before rewrite, and the state the restore replaced.
  await expect(panel.locator('[data-version-id]')).toHaveCount(2)
  await expect(panel.locator('[data-version-id]').first()).toContainText('You')

  // The document as saved is the restored one.
  const saved = await page.request.get(`/__e2e__/tasks-api/documents?id=${DOC}`)
  const { document } = await saved.json()
  expect(document.blocks.map((block) => block.data.text)).toEqual(['Keep this', 'the quick fox'])
})

test('typing just before restore is kept as a version, not lost', async ({ page }) => {
  await seedDocument(page, [paragraph('p1', 'Keep this')])
  await nameVersion(page, 'Original')

  await openDocument(page)
  const editorParagraph = page.locator('.codex-editor .ce-paragraph').first()
  await editorParagraph.click()
  await page.keyboard.press('End')
  await page.keyboard.type(' typed just now')
  // No wait for the autosave: opening the panel flushes it.
  await page.getByRole('button', { name: 'Version history' }).click()
  const panel = page.locator('.document-versions-panel')
  await panel.getByRole('button', { name: /Original/ }).click()
  await expect(page.locator('.document-version-view ins')).toContainText('typed just now')

  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: 'Restore this version' }).click()
  await expect(page.locator('.codex-editor')).not.toContainText('typed just now')
  await expect(panel.locator('[data-version-id]')).toHaveCount(2)

  // The replaced state, typing included, is the newest version.
  await panel.locator('[data-version-id]').first().click()
  await expect(page.locator('.document-version-view')).toContainText('typed just now')
})

test('Version history from the documents browser opens the panel', async ({ page }) => {
  await page.goto('/documents')
  await page.getByRole('button', { name: 'Actions for Scratchpad' }).click()
  await page.getByRole('menuitem', { name: 'Version history' }).click()
  await expect(page).toHaveURL(new RegExp(`/documents/${DOC}$`))
  const panel = page.locator('.document-versions-panel')
  await expect(panel.getByRole('heading', { name: 'Version history' })).toBeVisible()
  await expect(panel).toContainText('No earlier versions yet.')

  // Escape hands focus back to the toolbar button, once the editor shows it.
  await expect(page.locator('.document-blocks')).toHaveAttribute('aria-busy', 'false')
  await expect(page.getByRole('button', { name: 'Version history', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Version history' })).toBeFocused()
})
