import { expect, test } from './workerFixtures.js'
import { savedBlocks } from './documentSaves.js'
import {
  FIXTURE_FLOOR_PLAN_DOCUMENT_ID as FLOOR,
  FIXTURE_SCRATCHPAD_DOCUMENT_ID as DOC,
} from '../scripts/localApi/fixtures/documents.js'
import { TASKS_API_URL } from '../src/lib/apiWorkers.js'

const documents = '/__e2e__/tasks-api/documents'
const related = (page) => page.getByRole('region', { name: 'Suggested connections' })
const paragraph = (text) => ({ type: 'paragraph', data: { text } })
const waitForSave = (page) =>
  page.waitForResponse(
    (response) =>
      response.url() === TASKS_API_URL + '/documents' &&
      response.request().method() === 'PATCH' &&
      response.ok(),
  )

async function save(page, id, fields) {
  const response = await page.request.patch(documents, { data: { id, ...fields } })
  await expect(response).toBeOK()
}

test('related notes appear automatically, can be dismissed or opened, and only Add link edits the document', async ({
  page,
}) => {
  await save(page, DOC, {
    title: 'Kitchen renovation',
    emoji: '🪴',
    tags: ['home'],
    blocks: [
      paragraph('Check the bay window dimensions before ordering the cabinets.'),
      paragraph('Compare oak worktops and brass handles with the samples.'),
    ],
  })
  const created = await page.request.post(documents, { data: { title: 'Cabinet finishes' } })
  const { document } = await created.json()
  await save(page, document.id, {
    emoji: '🎨',
    blocks: [paragraph('Brass handles and oak worktops')],
  })
  let patches = 0
  page.on('request', (req) => {
    if (req.method() === 'PATCH' && req.url() === TASKS_API_URL + '/documents') patches++
  })
  await page.goto('/documents/' + DOC)
  const panel = related(page)
  await expect(panel.getByText('Shared tag #home')).toBeVisible()
  await expect(panel.getByText(/Both mention/)).toBeVisible()
  const floor = panel.getByRole('link', { name: /Floor plan notes/ })
  await expect(floor).toHaveAttribute('href', '/documents/' + FLOOR)
  await panel.getByRole('button', { name: 'Dismiss Floor plan notes' }).click()
  await expect(floor).toHaveCount(0)
  await page.reload()
  await panel.getByRole('button', { name: 'Show dismissed (1)' }).click()
  await floor.click()
  await expect(page.locator('.document-title')).toHaveText('Floor plan notes')
  await page.goBack()
  await expect(floor).toBeVisible()
  expect(patches).toBe(0)

  const saved = waitForSave(page)
  await panel.getByRole('button', { name: 'Add link to Floor plan notes' }).click()
  const chip = page.locator(`.document-blocks a[href="/documents/${FLOOR}"]`)
  await expect(chip).toHaveText('Floor plan notes')
  await expect(floor).toHaveCount(0)
  const blocks = savedBlocks((await saved).request())
  expect(blocks).toHaveLength(3)
  expect(blocks[0].data.text).toContain('bay window')
  expect(blocks[2].data.text).toContain('/documents/' + FLOOR)
  await page.reload()
  await expect(chip).toHaveCount(1)
  await expect(panel.getByText('Cabinet finishes')).toBeVisible()
  await expect(floor).toHaveCount(0)
  await chip.click()
  await expect(page.locator('.document-linked-from')).toContainText('Kitchen renovation')
  await expect(related(page).getByText('Kitchen renovation')).toHaveCount(0)
})

test('refreshes after a save, inserts a plain title safely, and supports undo', async ({
  page,
}) => {
  const title = 'Orchard <b>design</b> & layout'
  await save(page, FLOOR, { title, blocks: [paragraph('Plum harvest')] })
  await page.goto('/documents/' + DOC)
  const panel = related(page)
  const text = page.locator('.ce-paragraph').first()
  await expect(text).toBeVisible()
  await expect(panel).toHaveCount(0)
  const saved = waitForSave(page)
  await text.fill('Plum harvest')
  await saved
  const add = panel.getByRole('button', { name: 'Add link to ' + title })
  await expect(add).toBeVisible({ timeout: 8000 })
  await add.click()
  const chip = page.locator('.document-blocks a')
  await expect(chip).toHaveText(title)
  await expect(chip.locator('b')).toHaveCount(0)
  await page.keyboard.press('Control+z')
  await expect(chip).toHaveCount(0)
  await expect(text).toHaveText('Plum harvest')
  await expect(add).toBeVisible({ timeout: 8000 })
})
