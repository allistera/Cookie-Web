import { expect, openTools, test } from './workerFixtures.js'
import {
  FIXTURE_FLOOR_PLAN_DOCUMENT_ID,
  FIXTURE_SCRATCHPAD_DOCUMENT_ID,
} from '../scripts/localApi/fixtures/documents.js'

// Opening a document and looking around it is not an edit. Every content
// PATCH bumps "last edited", restarts the Worker's 10-minute version session
// and can conflict with another device, so reading must send none.

const DOC = FIXTURE_SCRATCHPAD_DOCUMENT_ID
// A link to a document that exists. (One to a deleted document is marked
// missing on open, and that mark is itself seen as an edit; not covered here.)
const LINKED = FIXTURE_FLOOR_PLAN_DOCUMENT_ID

// The seed is written in Editor.js's own key order ({ style, meta, items }).
// The fixture API stores blocks as Postgres jsonb does and serves them back
// with keys sorted shortest first (scripts/localApi/jsonb.js), so the page
// opens on the same content in a different key order, as in production.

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
  return blocks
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
  await openTools(page)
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
  expect(patches[0].tabs[0].blocks[1].data.text).toMatch(/text\.!$/)
})
