import { expect, test } from './workerFixtures.js'
import { SEARCH_API_URL } from '../src/lib/apiWorkers.js'

test('convert a Bucket, accept a suggestion and ask only the saved Space', async ({ page }) => {
  let space
  let question
  const task = {
    kind: 'task',
    id: 'pack',
    title: 'Packing checklist',
    meta: { projectName: 'Trips' },
  }
  await page.route(`${SEARCH_API_URL}/search?*`, (route) =>
    route.fulfill({
      json: {
        results: [
          { type: 'task', id: 'pack', content: task.title },
          { type: 'file', id: 'ticket', messageId: 'flight', title: 'Japan ticket.pdf' },
        ],
      },
    }),
  )
  await page.route(
    (url) => url.origin === SEARCH_API_URL && url.pathname.startsWith('/spaces'),
    (route) => {
      const request = route.request()
      if (request.url().endsWith('/ask')) {
        question = request.postDataJSON()
        return route.fulfill({ json: { answer: 'See the checklist [2].', sources: space.items } })
      }
      if (request.method() === 'POST') {
        const body = request.postDataJSON()
        space = {
          ...body,
          id: 'holiday',
          revision: 1,
          items: [{ ...body.items[0], title: 'Revised Floor Plan', meta: {} }],
        }
      }
      if (request.method() === 'PUT') {
        const body = request.postDataJSON()
        space = {
          ...space,
          revision: space.revision + 1,
          items: body.items.map((item) => (item.id === task.id ? task : space.items[0])),
        }
      }
      return route.fulfill({
        json:
          request.method() === 'GET' && request.url().endsWith('/spaces')
            ? { spaces: [{ ...space, count: space.items.length }] }
            : space,
      })
    },
  )
  await page.goto('/inbox')
  await page.locator('.ni-row', { hasText: 'City Construction' }).click()
  await expect(page.locator('.ni-reader-topbar')).toBeVisible()
  await page.keyboard.press('b')
  await page.getByRole('button', { name: 'Account', exact: true }).click()
  await page.getByRole('button', { name: /^Open bucket/i }).click()
  await page.getByRole('textbox', { name: 'Bucket name' }).fill('Japan Holiday')
  await page.getByRole('button', { name: 'Turn into Space' }).click()
  await expect(page).toHaveURL(/\/spaces\/holiday$/)
  await expect(page.getByRole('button', { name: /^Open bucket/i })).toBeHidden()
  await expect(page.getByRole('link', { name: /Japan ticket.pdf/ })).toHaveAttribute(
    'href',
    '/inbox?open=flight&linked=1',
  )
  await page.getByRole('button', { name: 'Add Packing checklist to Space' }).click()
  await expect(page.getByRole('heading', { name: 'Saved items (2)' })).toBeVisible()
  await page.reload()
  await page.getByRole('link', { name: 'All Spaces' }).click()
  await page.getByRole('link', { name: /Japan Holiday/ }).click()
  await page.getByRole('textbox', { name: 'Ask this Space' }).fill('What should I pack?')
  await page.getByRole('button', { name: 'Ask', exact: true }).click()
  await expect(page.getByText('See the checklist [2].')).toBeVisible()
  expect(question).toEqual({ question: 'What should I pack?', revision: 2 })
  await page.getByRole('button', { name: 'Remove Packing checklist from Space' }).click()
  await expect(page.getByRole('heading', { name: 'Saved items (1)' })).toBeVisible()
  await expect(page.getByText('See the checklist [2].')).toBeHidden()
})
