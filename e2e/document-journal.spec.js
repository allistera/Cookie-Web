import { openTools, expect, test } from './workerFixtures.js'
import { FIXTURE_SCRATCHPAD_DOCUMENT_ID as DOC } from '../scripts/localApi/fixtures/documents.js'
import { CALENDAR_API_URL, EMAILS_API_URL, TASKS_API_URL } from '../src/lib/apiWorkers.js'

test.use({ timezoneId: 'America/New_York' })

test('A daily note brings the local day together and saves only the reflection', async ({
  page,
}) => {
  // Start of daylight saving. At this hour the UTC date is already March 9.
  await page.clock.setFixedTime(new Date('2026-03-09T01:00:00Z'))
  const add = async (content, dueDate) => {
    const response = await page.request.post('/__e2e__/tasks-api/task-items', {
      data: { content, dueDate, projectId: null, dueTime: '10:00' },
    })
    await expect(response).toBeOK()
    return (await response.json()).item
  }
  const task = await add('Review the garden plan', '2026-03-08')
  await add('Overdue task', '2026-03-07')
  await add('Tomorrow’s task', '2026-03-09')
  let reads = 0
  await page.route(CALENDAR_API_URL + '/calendar-events?**', (route) => {
    reads++
    return route.fulfill({
      json: {
        events: [
          { id: 'meet', date: '2026-03-08', start: '11:30', duration: 30, title: 'Design review' },
          {
            id: 'overnight',
            date: '2026-03-07',
            start: '23:30',
            duration: 60,
            title: 'Sydney catch-up',
          },
          {
            id: 'past',
            date: '2026-03-07',
            start: '11:30',
            duration: 30,
            title: 'Yesterday’s call',
          },
        ],
      },
    })
  })
  const message = 'e09a2910-8756-4b13-bbfb-a4578b3cfb4e'
  let mailWindow
  await page.route(EMAILS_API_URL + '/emails/journal?**', (route) => {
    mailWindow = Object.fromEntries(new URL(route.request().url()).searchParams)
    return route.fulfill({
      json: {
        emails: [
          {
            id: message,
            subject: 'Spring planting dates',
            from_name: 'Ada Lane',
            sent_at: '2026-03-09T00:15:00Z',
          },
        ],
      },
    })
  })
  const saves = []
  page.on('request', (req) => {
    if (req.method() === 'PATCH' && req.url() === TASKS_API_URL + '/documents')
      saves.push(req.postData())
  })
  await page.goto('/documents')
  await openTools(page)
  await page.locator('.time-management-nav').getByRole('button', { name: 'Today' }).click()
  const journal = page.getByRole('region', { name: 'Daily journal' })
  await expect(journal).toContainText('Sunday 8 March')
  await expect(journal.getByText('Design review')).toBeVisible()
  await expect(journal.getByRole('link', { name: /Sydney/ })).toHaveAttribute(
    'href',
    '/calendar?date=2026-03-07&event=overnight',
  )
  await expect(journal).not.toContainText('Yesterday’s call')
  await expect(journal.getByRole('link', { name: /Spring planting dates/ })).toHaveAttribute(
    'href',
    '/inbox?open=' + message,
  )
  expect(mailWindow).toEqual({ from: '2026-03-08T05:00:00.000Z', to: '2026-03-09T04:00:00.000Z' })
  const tick = journal.getByRole('checkbox', { name: task.content })
  await expect(tick).toBeVisible()
  await expect(journal).not.toContainText('Overdue task')
  await expect(journal).not.toContainText('Tomorrow’s task')
  await tick.click()
  await expect(tick).toBeChecked()
  // Only Today's original template seed has been written.
  expect(saves).toHaveLength(1)
  expect(JSON.parse(saves[0]).blocks).toEqual([
    { type: 'header', data: { text: 'Tasks', level: 2 } },
  ])
  expect(reads).toBe(1)
  const reflect = journal.getByRole('button', { name: 'Write a reflection' })
  await reflect.click()
  const paragraph = page.locator('.document-blocks .ce-paragraph').last()
  await expect(paragraph).toBeFocused()
  const thought = 'I made time to plant the first seeds.'
  const saved = page.waitForResponse(
    (response) =>
      response.ok() &&
      response.url() === TASKS_API_URL + '/documents' &&
      response.request().method() === 'PATCH' &&
      response.request().postData().includes(thought),
  )
  await page.keyboard.type(thought)
  await saved
  expect(saves.at(-1)).not.toContain('Spring planting dates')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await expect(tick).toBeChecked()
  await expect(paragraph).toHaveText(thought)
  expect((await journal.boundingBox()).width).toBeGreaterThan(280)
  expect(await journal.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await reflect.click()
  await expect(paragraph).toBeFocused()
  await expect(page.locator('.ce-header', { hasText: 'Reflections' })).toHaveCount(1)
  await expect(page.locator('.ce-header').first()).toHaveText('Tasks')
  await tick.click()
  await expect(tick).not.toBeChecked()
  await page.goto('/documents/' + DOC)
  await expect(page.locator('.document-blocks .ce-block').first()).toBeVisible()
  await expect(journal).toHaveCount(0)
})
