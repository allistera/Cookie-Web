import { expect, test } from './workerFixtures.js'

test('Doc Tabs List switches tabs and subtabs and nests active-tab headings when there are at least two', async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1280, height: 800 })

  // Seed a document with tabs, a nested subtab, and headings so we can verify
  // both rendering and live interactions end-to-end.
  const created = await page.request.post('/__e2e__/tasks-api/documents', {
    data: { title: 'Product Spec' },
  })
  const { document: doc } = await created.json()

  const seededTabs = [
    {
      id: 'tab-overview',
      parentId: null,
      title: 'Overview',
      blocks: [
        { id: 'h-problem', type: 'header', data: { text: 'Problem statement', level: 2 } },
        { id: 'p-1', type: 'paragraph', data: { text: 'Why we are building this.' } },
        { id: 'h-goals', type: 'header', data: { text: 'Goals', level: 2 } },
        { id: 'h-scope', type: 'header', data: { text: 'Scope details', level: 3 } },
      ],
    },
    {
      id: 'tab-api',
      parentId: 'tab-overview',
      title: 'API Notes',
      blocks: [
        { id: 'h-single', type: 'header', data: { text: 'Single heading only', level: 2 } },
        { id: 'p-api', type: 'paragraph', data: { text: 'Endpoints live here.' } },
      ],
    },
    {
      id: 'tab-decisions',
      parentId: null,
      title: 'Decisions',
      blocks: [
        { id: 'h-d1', type: 'header', data: { text: 'Storage format', level: 2 } },
        { id: 'h-d2', type: 'header', data: { text: 'Rollout plan', level: 2 } },
      ],
    },
  ]

  await page.request.patch('/__e2e__/tasks-api/documents', {
    data: {
      id: doc.id,
      blocks: seededTabs[0].blocks,
      tabs: seededTabs,
    },
  })

  await page.goto(`/documents/${doc.id}`)
  const map = page.getByRole('complementary', { name: 'Document tabs' })
  await expect(map).toBeVisible()

  // All 3 tabs (including nested subtab) appear beside the editor text.
  await expect(map.getByRole('button', { name: 'Overview', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await expect(map.getByRole('button', { name: 'API Notes', exact: true })).toBeVisible()
  await expect(map.getByRole('button', { name: 'Decisions', exact: true })).toBeVisible()

  // Overview has 3 headings -> nested outline appears under Overview only.
  const headingsList = map.getByRole('list', { name: 'Headings' })
  await expect(headingsList).toBeVisible()
  await expect(headingsList.getByRole('button', { name: 'Problem statement' })).toBeVisible()
  await expect(headingsList.getByRole('button', { name: 'Goals' })).toBeVisible()
  await expect(headingsList.getByRole('button', { name: 'Scope details' })).toBeVisible()
  // Non-active tab's headings must not appear.
  await expect(map.getByRole('button', { name: 'Storage format' })).toHaveCount(0)

  // Verify the Doc Tabs List sits to the left of the editor column on desktop.
  const mapBox = await map.boundingBox()
  const editorBox = await page.locator('.editor-column').boundingBox()
  expect(mapBox.x + mapBox.width).toBeLessThanOrEqual(editorBox.x + 2)

  await testInfo.attach('doc-tabs-overview', {
    body: await page.screenshot({ animations: 'disabled' }),
    contentType: 'image/png',
  })

  // Click a heading in the outline to jump to it.
  await headingsList.getByRole('button', { name: 'Goals' }).click()
  await expect(page.locator('.ce-header', { hasText: 'Goals' })).toBeInViewport()

  // Switch to subtab "API Notes" (only 1 heading) -> no headings shown!
  await map.getByRole('button', { name: 'API Notes', exact: true }).click()
  await expect(map.getByRole('button', { name: 'API Notes', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await expect(page.locator('.ce-paragraph', { hasText: 'Endpoints live here.' })).toBeVisible()
  await expect(map.getByRole('list', { name: 'Headings' })).toHaveCount(0)

  // Switch to "Decisions" (2 headings) -> its 2 headings appear nested under Decisions.
  await map.getByRole('button', { name: 'Decisions', exact: true }).click()
  await expect(map.getByRole('list', { name: 'Headings' })).toBeVisible()
  await expect(map.getByRole('button', { name: 'Storage format' })).toBeVisible()
  await expect(map.getByRole('button', { name: 'Rollout plan' })).toBeVisible()

  // Add a new tab and a subtab, rename, and confirm persistence across reload.
  await map.getByRole('button', { name: 'Add tab' }).click()
  await expect(map.getByRole('button', { name: 'Tab 4', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await map.getByRole('button', { name: 'Options for Tab 4' }).click()
  await map.getByRole('menuitem', { name: 'Rename' }).click()
  const rename = map.getByLabel('Rename Tab 4')
  await rename.fill('Appendix')
  await rename.press('Enter')
  await expect(map.getByRole('button', { name: 'Appendix', exact: true })).toBeVisible()

  await map.getByRole('button', { name: 'Options for Appendix' }).click()
  await map.getByRole('menuitem', { name: 'Add subtab' }).click()
  await expect(map.getByRole('button', { name: 'Subtab 1', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  )

  // Wait for save to settle, reload, and confirm tabs persisted.
  await expect(page.getByText('All changes saved')).toBeVisible()
  await page.reload()
  await expect(map.getByRole('button', { name: 'Appendix', exact: true })).toBeVisible()
  await expect(map.getByRole('button', { name: 'Subtab 1', exact: true })).toBeVisible()
})
