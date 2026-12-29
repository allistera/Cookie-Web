import { openTools, expect, test } from './workerFixtures.js'
import {
  FIXTURE_FLOOR_PLAN_DOCUMENT_ID as FLOOR_PLAN,
  FIXTURE_KITCHEN_FOLDER_ID,
} from '../scripts/localApi/fixtures/documents.js'

test('Document properties: a custom property, a background and a tag colour are saved and survive a reload', async ({
  page,
}) => {
  await page.goto(`/documents/${FLOOR_PLAN}`)
  await expect(page.locator('.document-title')).toHaveText('Floor plan notes')

  const panel = page.getByRole('region', { name: 'Properties' })
  const editorPage = page.locator('.document-editor')
  await openTools(page)
  const sidebar = page.locator('.documents-sidebar')
  const saved = (fragment) =>
    page.waitForResponse(
      (response) =>
        response.url().includes('/documents') &&
        response.request().method() === 'PATCH' &&
        (response.request().postData() || '').includes(fragment) &&
        response.ok(),
    )

  // A document saved before properties existed has Tags and Background, and
  // nothing else.
  await expect(panel.locator('.doc-prop')).toHaveCount(2)
  await expect(editorPage).not.toHaveClass(/tinted/)

  // A Text property: its name takes focus, then its value.
  const propertySaved = saved('"value":"Sam"')
  await panel.getByRole('button', { name: 'Add property' }).click()
  await panel.getByRole('menuitem', { name: 'Text' }).click()
  const name = panel.getByLabel('Text property name')
  await expect(name).toBeFocused()
  await name.fill('Owner')
  await panel.getByLabel('Owner', { exact: true }).fill('Sam')
  await propertySaved

  // A background colour tints the whole page at once.
  const colourSaved = saved('"color":"#1a73e8"')
  await panel
    .getByRole('group', { name: 'Background colour' })
    .getByRole('button', { name: 'Blue' })
    .click()
  await expect(editorPage).toHaveClass(/tinted/)
  await colourSaved

  // The tag's colour belongs to the tag: it shows in the sidebar too.
  const styleSaved = saved('"kind":"tag"')
  await panel.getByRole('button', { name: 'Change the icon or colour of #project' }).click()
  await page
    .getByRole('dialog', { name: '#project' })
    .getByRole('group', { name: 'Colour of #project' })
    .getByRole('button', { name: 'Green' })
    .click()
  await styleSaved
  const sidebarTag = sidebar.getByRole('link', { name: /^#project, / })
  await expect(sidebarTag.locator('.document-tag-symbol')).toHaveCSS('color', 'rgb(47, 158, 68)')

  await expect(page.getByText('All changes saved')).toBeVisible()
  await page.reload()
  await openTools(page)

  await expect(page.locator('.document-title')).toHaveText('Floor plan notes')
  await expect(panel.getByLabel('Text property name')).toHaveValue('Owner')
  await expect(panel.getByLabel('Owner', { exact: true })).toHaveValue('Sam')
  await expect(editorPage).toHaveClass(/tinted/)
  await expect(
    panel.getByRole('group', { name: 'Background colour' }).getByRole('button', { name: 'Blue' }),
  ).toHaveAttribute('aria-pressed', 'true')
  await expect(panel.locator('.doc-tag', { hasText: 'project' })).toHaveCSS(
    '--tag-color',
    '#2f9e44',
  )
  await expect(sidebarTag.locator('.document-tag-symbol')).toHaveCSS('color', 'rgb(47, 158, 68)')

  // The documents browser tints the document's card as well.
  await page.goto(`/documents?folder=${FIXTURE_KITCHEN_FOLDER_ID}`)
  await expect(page.locator(`.browser-item[data-id="${FLOOR_PLAN}"]`)).toHaveClass(/tinted/)
})

test('A background colour fills the whole page, below the fold too', async ({ page }) => {
  // A short window, so the document scrolls.
  await page.setViewportSize({ width: 1200, height: 420 })
  await page.goto(`/documents/${FLOOR_PLAN}`)
  await expect(page.locator('.document-title')).toHaveText('Floor plan notes')

  await page
    .getByRole('region', { name: 'Properties' })
    .getByRole('group', { name: 'Background colour' })
    .getByRole('button', { name: 'Blue' })
    .click()
  await expect(page.locator('.document-editor')).toHaveClass(/tinted/)

  const size = await page.evaluate(() => {
    const scroller = document.querySelector('.editor-with-sidebar')
    const editor = document.querySelector('.document-editor')
    return {
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
      editorHeight: editor.getBoundingClientRect().height,
    }
  })
  expect(size.scrollHeight).toBeGreaterThan(size.clientHeight)
  // The tinted box reaches the bottom of what scrolls, not just the first screen.
  expect(size.editorHeight).toBeGreaterThanOrEqual(size.scrollHeight - 1)
})

test('A background colour fills a short page to the bottom without making it scroll', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 1600 })
  await page.goto(`/documents/${FLOOR_PLAN}`)
  await expect(page.locator('.document-title')).toHaveText('Floor plan notes')
  await page
    .getByRole('region', { name: 'Properties' })
    .getByRole('group', { name: 'Background colour' })
    .getByRole('button', { name: 'Blue' })
    .click()

  const size = await page.evaluate(() => {
    const scroller = document.querySelector('.editor-with-sidebar')
    const editor = document.querySelector('.document-editor')
    return {
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
      editorHeight: editor.getBoundingClientRect().height,
    }
  })
  expect(size.scrollHeight).toBe(size.clientHeight)
  expect(size.editorHeight).toBeGreaterThanOrEqual(size.clientHeight - 1)
})
