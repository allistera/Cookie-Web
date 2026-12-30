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

  // Close the Doc Tabs List -> compact heading lines indicator appears on the left edge.
  await map.getByRole('button', { name: 'Hide document tabs' }).click()
  await expect(map).toHaveCount(0)
  const indicator = page.getByRole('complementary', { name: 'Document outline' })
  await expect(indicator).toBeVisible()
  const lines = indicator.locator('.doc-outline-line')
  await expect(lines).toHaveCount(3)
  // H2 headings are wider than the H3 heading underneath them.
  const h2Width = await lines.nth(0).evaluate((el) => el.getBoundingClientRect().width)
  const h3Width = await lines.nth(2).evaluate((el) => el.getBoundingClientRect().width)
  expect(h2Width).toBeGreaterThan(h3Width)

  // Indicator sits to the left of the document text without overlapping it.
  const indicatorBox = await indicator.boundingBox()
  const closedEditorBox = await page.locator('.ce-header').first().boundingBox()
  expect(indicatorBox.x + indicatorBox.width).toBeLessThanOrEqual(closedEditorBox.x)

  await testInfo.attach('doc-outline-indicator-closed', {
    body: await page.screenshot({ animations: 'disabled' }),
    contentType: 'image/png',
  })

  // Hovering the lines previews the outline and lets the user jump to a heading.
  await indicator.locator('.doc-outline-trigger').hover()
  const preview = indicator.getByRole('region', { name: 'Outline' })
  await expect(preview).toBeVisible()
  await expect(preview.getByRole('button', { name: 'Scope details' })).toBeVisible()
  await testInfo.attach('doc-outline-indicator-hover', {
    body: await page.screenshot({ animations: 'disabled' }),
    contentType: 'image/png',
  })
  await preview.getByRole('button', { name: 'Problem statement' }).click()
  await expect(preview).toHaveCount(0)

  // Clicking the lines reopens the full Doc Tabs List.
  await indicator.getByRole('button', { name: 'Show document tabs' }).click()
  await expect(map).toBeVisible()
  await expect(indicator).toHaveCount(0)

  // Switch to subtab "API Notes" (only 1 heading) -> no headings shown!
  await map.getByRole('button', { name: 'API Notes', exact: true }).click()
  await expect(map.getByRole('button', { name: 'API Notes', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await expect(page.locator('.ce-paragraph', { hasText: 'Endpoints live here.' })).toBeVisible()
  await expect(map.getByRole('list', { name: 'Headings' })).toHaveCount(0)
  // Closing tabs on a single-heading tab shows no heading-lines indicator.
  await map.getByRole('button', { name: 'Hide document tabs' }).click()
  await expect(indicator).toHaveCount(0)
  await page.getByRole('button', { name: 'Show document tabs' }).click()
  await expect(map).toBeVisible()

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
