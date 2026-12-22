import { Buffer } from 'node:buffer'
import { expect, test } from './workerFixtures.js'
import { FIXTURE_SCRATCHPAD_DOCUMENT_ID as DOC } from '../scripts/localApi/fixtures/documents.js'
import { AI_API_URL, TASKS_API_URL } from '../src/lib/apiWorkers.js'

test('link an upload from the editor, see files used in Document AI and turn them off', async ({
  page,
}) => {
  const fileName = 'Nursery estimate.pdf'
  const upload = await page.request.post('/__e2e__/tasks-api/files', {
    multipart: {
      file: {
        name: fileName,
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-1.4 fixture bytes'),
      },
    },
  })
  await expect(upload).toBeOK()
  const { file } = await upload.json()
  const href = '/documents/file/' + file.id
  const image = 'https://fixture.private.blob.vercel-storage.com/documents/fixture-user/plan.png'
  await expect(
    await page.request.patch('/__e2e__/tasks-api/documents', {
      data: {
        id: DOC,
        blocks: [
          { type: 'paragraph', data: { text: 'Garden plan' } },
          { type: 'image', data: { file: { url: image }, caption: 'Planting beds' } },
        ],
      },
    }),
  ).toBeOK()
  const requests = []
  await page.route(AI_API_URL + '/document-chat', async (route) => {
    const body = route.request().postDataJSON()
    requests.push(body)
    const result = body.includeFiles
      ? {
          reply: 'The estimate covers twelve plants.',
          sources: [
            { name: fileName, status: 'included', blocks: ['b0'] },
            { name: 'Image in block 2', status: 'unavailable', blocks: ['b1'] },
          ],
        }
      : { reply: 'Using the page text alone.' }
    await route.fulfill({ json: { ...result, proposal: null } })
  })
  await page.goto('/documents/' + DOC)
  await expect(page.locator('.document-blocks')).toHaveAttribute('aria-busy', 'false')
  const paragraph = page.locator('.ce-paragraph').first()
  await paragraph.click()
  await page.keyboard.press('End')
  await page.keyboard.type(' See [[nursery')
  const item = page.getByRole('option', { name: /Nursery estimate.pdf/ })
  await expect(item).toBeVisible()
  const saved = page.waitForResponse(
    (response) =>
      response.url() === TASKS_API_URL + '/documents' &&
      response.request().method() === 'PATCH' &&
      response.request().postData().includes(href) &&
      response.ok(),
  )
  await item.click()
  await expect(paragraph.locator('a')).toHaveAttribute('href', href)
  await saved
  await page.reload()
  await expect(paragraph.locator('a')).toHaveAttribute('href', href)
  await page.getByRole('button', { name: 'Open document AI' }).click()
  const panel = page.getByRole('complementary', { name: 'Document AI' })
  const toggle = panel.getByRole('checkbox', { name: 'Include page images and linked files' })
  await expect(toggle).toBeChecked()
  const ask = async (text) => {
    await panel.getByRole('textbox').fill(text)
    await panel.getByRole('button', { name: 'Send message' }).click()
  }
  await ask('How many plants are in the estimate?')
  await expect(panel.getByText('The estimate covers twelve plants.')).toBeVisible()
  await expect(panel.getByText('Skipped · unavailable')).toBeVisible()
  await expect(panel.getByText(fileName)).toBeVisible()
  expect(requests[0].includeFiles).toBe(true)
  expect(JSON.stringify(requests[0].document.blocks)).toContain(href)
  expect(requests[0].document.blocks[1].data.file.url).toBe(image)
  expect(JSON.stringify(requests[0])).not.toContain('fixture bytes')
  expect(JSON.stringify(requests[0])).not.toContain('base64')
  await toggle.uncheck()
  await ask('Now use just the page text.')
  await expect(panel.getByText('Using the page text alone.')).toBeVisible()
  expect(requests[1].includeFiles).toBe(false)
  expect(requests[1].history).toHaveLength(2)
  await panel.getByRole('button', { name: 'Close document AI' }).click()
  await paragraph.locator('a').click()
  await expect(page.locator('.file-preview h1')).toHaveText(fileName)
})
