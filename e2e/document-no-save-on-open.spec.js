import { expect, test } from './workerFixtures.js'

// Opening a document and looking around it is not an edit. Every content
// PATCH bumps "last edited", restarts the Worker's 10-minute version session
// and can conflict with another device, so reading must send none.

const DOC = 'stub-doc-scratchpad'
const LINKED = '7f0c2a4e-1b3d-4c5e-8f9a-0b1c2d3e4f5a'

// Postgres stores blocks as jsonb, which keeps no key order: objects come
// back with their keys sorted shortest first, then bytewise. Editor.js writes
// its own order ({ style, meta, items }), so the two differ for the same
// content. The fixture API keeps whatever it is sent, so the seed is put in
// jsonb's order here to match what production serves.
function jsonbOrder(value) {
  if (Array.isArray(value)) return value.map(jsonbOrder)
  if (Object(value) !== value) return value
  const keys = Object.keys(value).sort((a, b) => a.length - b.length || (a < b ? -1 : a > b))
  return Object.fromEntries(keys.map((key) => [key, jsonbOrder(value[key])]))
}

const item = (content, items = []) => ({ content, meta: {}, items })
const check = (content, checked) => ({ content, meta: { checked }, items: [] })

function realisticBlocks() {
  const blocks = [
    { id: 'h1', type: 'header', data: { text: 'Kitchen renovation', level: 1 } },
    {
      id: 'p1',
      type: 'paragraph',
      data: {
        text: `Notes from the site visit. See <a href="/documents/${LINKED}">Floor plan</a> and <b>bold</b>, <i>italic</i> text.`,
      },
    },
    { id: 'h2', type: 'header', data: { text: 'Decisions', level: 2 } },
    {
      id: 'l1',
      type: 'list',
      data: {
        style: 'unordered',
        meta: {},
        items: [item('Keep the bay window', [item('Measure it first')]), item('Oak worktops')],
      },
    },
    {
      id: 'l2',
      type: 'list',
      data: {
        style: 'ordered',
        meta: { start: 1, counterType: 'numeric' },
        items: [item('Strip out'), item('Rewire'), item('Plaster')],
      },
    },
    {
      id: 'c1',
      type: 'list',
      data: {
        style: 'checklist',
        meta: {},
        items: [check('Order tiles', true), check('Book electrician', false)],
      },
    },
    { id: 'd1', type: 'delimiter', data: {} },
    {
      id: 'k1',
      type: 'code',
      data: { code: 'const budget = 12000\nconsole.log(budget)', language: 'javascript' },
    },
    { id: 'h3', type: 'header', data: { text: 'Schedule', level: 3 } },
  ]
  // A long document, like the one this was reported on.
  for (let index = 0; index < 60; index++) {
    blocks.push(
      index % 3 === 0
        ? { id: `x${index}`, type: 'header', data: { text: `Week ${index}`, level: 3 } }
        : { id: `x${index}`, type: 'paragraph', data: { text: `Line ${index} of the plan.` } },
    )
  }
  return blocks.map(jsonbOrder)
}

async function seed(page) {
  const seeded = await page.request.patch('/__e2e__/tasks-api/documents', {
    data: { id: DOC, blocks: realisticBlocks(), emoji: '🏠', color: '#1a73e8' },
  })
  await expect(seeded).toBeOK()
  const named = await page.request.post('/__e2e__/tasks-api/documents/versions', {
    data: { document: DOC, name: 'Plan agreed' },
  })
  await expect(named).toBeOK()
}

// Every PATCH the page sends to /documents: content, metadata or tag style.
function recordDocumentPatches(page) {
  const patches = []
  page.on('request', (request) => {
    if (request.method() !== 'PATCH') return
    if (new URL(request.url()).pathname !== '/documents') return
    patches.push(request.postDataJSON())
  })
  return patches
}

async function openDocument(page) {
  await page.goto(`/documents/${DOC}`)
  await expect(page.locator('.document-blocks')).toHaveAttribute('aria-busy', 'false')
  await expect(page.locator('.codex-editor')).toContainText('Week 57')
}

// Well past both debounces (300 ms serialize, then 800 ms in the store).
// Showing that nothing is sent has no event to wait for, only time.
// eslint-disable-next-line playwright/no-wait-for-timeout
const settle = (page) => page.waitForTimeout(2500)

test.beforeEach(async ({ page }) => seed(page))

test('opening a document sends no save', async ({ page }) => {
  const patches = recordDocumentPatches(page)
  await openDocument(page)
  await settle(page)
  expect(patches).toEqual([])
})

test('opening and closing Version history sends no save', async ({ page }) => {
  const patches = recordDocumentPatches(page)
  await openDocument(page)
  await settle(page)
  await page.getByRole('button', { name: 'Version history' }).click()
  const panel = page.locator('.document-versions-panel')
  await expect(panel.getByRole('button', { name: /Plan agreed/ })).toBeVisible()
  await settle(page)
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await settle(page)
  expect(patches).toEqual([])
})

test('comparing a version sends no save', async ({ page }) => {
  const patches = recordDocumentPatches(page)
  await openDocument(page)
  await page.getByRole('button', { name: 'Version history' }).click()
  const panel = page.locator('.document-versions-panel')
  await panel.getByRole('button', { name: /Plan agreed/ }).click()
  await expect(page.locator('.document-version-view h2')).toContainText('Plan agreed')
  await settle(page)
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await expect(page.locator('.codex-editor')).toBeVisible()
  await settle(page)
  expect(patches).toEqual([])
})

test('leaving the document or hiding the tab sends no save', async ({ page }) => {
  const patches = recordDocumentPatches(page)
  // Opened from the dashboard, so Back is an in-app route leave.
  await page.goto('/documents')
  await page
    .getByRole('link', { name: /Scratchpad/ })
    .first()
    .click()
  await expect(page).toHaveURL(new RegExp(`/documents/${DOC}$`))
  await expect(page.locator('.document-blocks')).toHaveAttribute('aria-busy', 'false')
  await expect(page.locator('.codex-editor')).toContainText('Week 57')
  await settle(page)
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    delete document.visibilityState
    window.dispatchEvent(new Event('pagehide'))
  })
  await page.goBack()
  await expect(page.locator('.document-blocks')).toHaveCount(0)
  await settle(page)
  expect(patches).toEqual([])
})

test('typing one character after opening saves once', async ({ page }) => {
  const patches = recordDocumentPatches(page)
  await openDocument(page)
  await settle(page)
  await page.locator('.codex-editor .ce-paragraph').first().click()
  await page.keyboard.press('End')
  await page.keyboard.type('!')
  await expect.poll(() => patches.length, { timeout: 5000 }).toBe(1)
  await settle(page)
  expect(patches).toHaveLength(1)
  expect(patches[0].blocks[1].data.text).toMatch(/text\.!$/)
})
