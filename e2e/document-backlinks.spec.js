import { expect, test } from './workerFixtures.js'
import {
  FIXTURE_FLOOR_PLAN_DOCUMENT_ID,
  FIXTURE_SCRATCHPAD_DOCUMENT_ID,
} from '../scripts/localApi/fixtures/documents.js'
import { CALENDAR_API_URL, SEARCH_API_URL, TASKS_API_URL } from '../src/lib/apiWorkers.js'

const DOC = FIXTURE_SCRATCHPAD_DOCUMENT_ID
const OTHER_DOC = '4c1f2f3a-8f0e-4a39-9b6a-2a7d2b0c9e11'
const GONE_DOC = '9d7e5a40-1b6f-4d0a-8c52-0f3e6a1b7c22'

const fillBody = (page, body) =>
  page.route(`${SEARCH_API_URL}/search*`, (route) => route.fulfill({ json: body }))

async function createTask(page, data) {
  const response = await page.request.post('/__e2e__/tasks-api/task-items', { data })
  return (await response.json()).item
}

async function seedDocument(page, id, blocks) {
  const response = await page.request.patch('/__e2e__/tasks-api/documents', {
    data: { id, blocks },
  })
  await expect(response).toBeOK()
}

// Stand-in for GET /documents/links, which the fixture server does not model.
// `outgoing` answers ?document=, `mentions` answers ?type=&id=.
async function routeLinks(page, { outgoing = [], mentions = [] } = {}) {
  await page.route(new RegExp(`^${TASKS_API_URL}/documents/links\\?`), (route) => {
    const params = new URL(route.request().url()).searchParams
    return route.fulfill({
      json: params.has('document') ? { links: outgoing } : { mentions },
    })
  })
}

test('[[ autocomplete lists documents, tasks and events, and Enter inserts a saved chip', async ({
  page,
}) => {
  const task = await createTask(page, { content: 'Project budget review' })
  await routeLinks(page)
  await fillBody(page, {
    results: [
      { type: 'document', id: OTHER_DOC, title: 'Project plan', tags: [], updated_at: 1 },
      {
        type: 'task',
        id: task.id,
        content: 'Project budget review',
        description: null,
        projectId: null,
      },
    ],
  })
  await page.route(`${CALENDAR_API_URL}/calendar-events*`, (route) => {
    const today = new Date()
    const date = [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, '0'),
      String(today.getDate()).padStart(2, '0'),
    ].join('-')
    return route.fulfill({
      json: {
        events: [
          {
            id: 'evt-project-kickoff',
            title: 'Project kickoff',
            date,
            start: '10:00',
            end: '11:00',
            allDay: false,
          },
          { id: 'evt-lunch', title: 'Lunch', date, start: '12:00', end: '13:00', allDay: false },
        ],
      },
    })
  })

  await page.goto(`/documents/${DOC}`)
  await expect(page.locator('.document-blocks')).toHaveAttribute('aria-busy', 'false')

  const paragraph = page.locator('.codex-editor .ce-paragraph').first()
  await paragraph.click()
  await page.keyboard.press('End')
  await page.keyboard.type(' See [[pr')

  const popup = page.getByRole('listbox', { name: 'Link to' })
  await expect(popup).toBeVisible()
  await expect(popup.getByRole('heading', { name: 'Documents' })).toBeVisible()
  await expect(popup.getByRole('heading', { name: 'Tasks' })).toBeVisible()
  await expect(popup.getByRole('heading', { name: 'Events' })).toBeVisible()
  await expect(popup.getByRole('option', { name: /Project plan/ })).toBeVisible()
  await expect(popup.getByRole('option', { name: /Project kickoff/ })).toBeVisible()
  // The event window is filtered in the browser: "Lunch" does not match "pr".
  await expect(popup.getByRole('option', { name: /Lunch/ })).toHaveCount(0)

  // Documents come first, so one ArrowDown reaches the task.
  const taskRow = popup.getByRole('option', { name: /Project budget review/ })
  await page.keyboard.press('ArrowDown')
  await expect(taskRow).toHaveAttribute('aria-selected', 'true')

  const saved = page.waitForResponse(
    (response) =>
      response.url().includes('/documents') &&
      response.request().method() === 'PATCH' &&
      (response.request().postData() || '').includes('/tasks?task=') &&
      response.ok(),
  )
  await page.keyboard.press('Enter')

  const chip = paragraph.locator('a[href^="/tasks?task="]')
  await expect(chip).toHaveText('Project budget review')
  await expect(chip).toHaveAttribute('href', `/tasks?task=${encodeURIComponent(task.id)}`)
  await expect(popup).toHaveCount(0)
  // Enter picked the row; it did not split the paragraph.
  await expect(page.locator('.codex-editor .ce-paragraph')).toHaveCount(1)
  await expect(paragraph).not.toContainText('[[')

  const response = await saved
  expect(response.request().postData()).toContain(encodeURIComponent(task.id))
})

test('a task shows the documents that mention it under "Mentioned in"', async ({ page }) => {
  const task = await createTask(page, { content: 'Book the venue' })
  await routeLinks(page, {
    mentions: [
      {
        documentId: FIXTURE_FLOOR_PLAN_DOCUMENT_ID,
        title: 'Offsite plan',
        emoji: '📍',
        updatedAt: '2026-12-19T10:00:00.000Z',
      },
    ],
  })
  const asked = page.waitForRequest((request) => {
    const url = new URL(request.url())
    return (
      url.pathname.endsWith('/documents/links') &&
      url.searchParams.get('type') === 'task' &&
      url.searchParams.get('id') === task.id
    )
  })

  await page.goto(`/tasks?task=${encodeURIComponent(task.id)}`)
  await asked

  const section = page.locator('.document-mentions')
  await expect(section.getByRole('heading', { name: 'Mentioned in' })).toBeVisible()
  const row = section.getByRole('button', { name: /Offsite plan/ })
  await expect(row).toBeVisible()
  await row.click()
  await expect(page).toHaveURL(new RegExp(`/documents/${FIXTURE_FLOOR_PLAN_DOCUMENT_ID}$`))
})

test('a chip whose target was deleted toasts on click and does not navigate', async ({ page }) => {
  await routeLinks(page, {
    outgoing: [{ type: 'document', id: GONE_DOC, date: null, exists: false, projectId: null }],
  })
  await seedDocument(page, DOC, [
    {
      type: 'paragraph',
      data: { text: `Old notes: <a href="/documents/${GONE_DOC}">Retired plan</a>` },
    },
  ])

  await page.goto(`/documents/${DOC}`)
  const chip = page.locator('.codex-editor a', { hasText: 'Retired plan' })
  await expect(chip).toHaveClass(/cookie-link-missing/)

  await chip.click()
  await expect(page.getByText('This item no longer exists')).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/documents/${DOC}$`))
})

test('[[ inside a code block opens no popup', async ({ page }) => {
  await routeLinks(page)
  const queries = []
  await page.route(`${SEARCH_API_URL}/search*`, (route) => {
    queries.push(new URL(route.request().url()).searchParams.get('q'))
    return route.fulfill({
      json: { results: [{ type: 'document', id: OTHER_DOC, title: 'Project plan' }] },
    })
  })
  await seedDocument(page, DOC, [
    { type: 'paragraph', data: { text: 'Before' } },
    { type: 'code', data: { code: '', language: 'javascript' } },
  ])

  await page.goto(`/documents/${DOC}`)
  const code = page.locator('.codex-editor .code-block textarea')
  await expect(code).toBeVisible()
  await code.click()
  await page.keyboard.type('[[zq')
  await expect(code).toHaveValue('[[zq')
  await expect(page.getByRole('listbox', { name: 'Link to' })).toHaveCount(0)

  // The same trigger in a paragraph does open it, which also outlasts the
  // 150 ms debounce: had the code block opened one, "zq" would be searched by now.
  const paragraph = page.locator('.codex-editor .ce-paragraph').first()
  await paragraph.click()
  await page.keyboard.press('End')
  await page.keyboard.type(' [[pr')
  await expect(page.getByRole('option', { name: /Project plan/ })).toBeVisible()
  expect(queries).toContain('pr')
  expect(queries).not.toContain('zq')
})
