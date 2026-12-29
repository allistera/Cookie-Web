import { expect, test } from './workerFixtures.js'
import { CALENDAR_API_URL, TASKS_API_URL } from '../src/lib/apiWorkers.js'

test.use({ timezoneId: 'UTC' })

const eventsUrl = CALENDAR_API_URL + '/calendar-events'
const task = { id: 'ticket', content: 'Renew railcard', dueDate: '2026-07-24', durationMinutes: 45 }
const workshop = {
  id: 'meeting',
  title: 'Studio visit',
  date: '2026-07-14',
  start: '15:00',
  duration: 60,
  calendar: 'personal',
}

async function openWeek(page) {
  await page.clock.setFixedTime(new Date('2026-07-14T10:24:00Z'))
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.route(CALENDAR_API_URL + '/calendars', (route) =>
    route.fulfill({
      json: {
        defaultCalendarId: 'personal',
        calendars: [{ id: 'personal', name: 'Personal' }],
      },
    }),
  )
  await page.goto('/plan')
}

test('Plan shows deadlines alongside calendar events, changes week and stacks at 375px', async ({
  page,
}, testInfo) => {
  await page.route(TASKS_API_URL + '/projects', (route) =>
    route.fulfill({ json: { projects: [{ id: 'studio', taskCount: 1 }] } }),
  )
  await page.route(TASKS_API_URL + '/task-items?*', (route) =>
    route.fulfill({
      json: {
        items: route.request().url().includes('project=studio')
          ? [{ id: 'quote', projectId: 'studio', content: 'Quote', dueDate: '2026-07-16' }]
          : [task],
      },
    }),
  )
  await page.route(eventsUrl + '?*', (route) =>
    route.fulfill({
      json: {
        events: [
          workshop,
          {
            ...workshop,
            id: 'write',
            title: 'Prepare quote',
            date: '2026-07-15',
            start: '10:00',
            description: new URL('/tasks?task=quote', page.url()).href,
          },
          {
            ...workshop,
            id: 'holiday',
            title: 'Studio closed',
            date: '2026-07-17',
            start: '00:00',
            duration: 1440,
            allDay: true,
          },
        ],
      },
    }),
  )
  await openWeek(page)
  await expect(page.locator('#app-navigation')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'This week' })).toBeVisible()
  await expect(page.getByText('13 July to 17 July')).toBeVisible()
  await expect(page.locator('.day')).toHaveCount(5)
  await expect(page.locator('.day.today h3')).toHaveText('Today 14')
  await expect(page.locator('.now')).toHaveText('Now 10:24')
  await expect(page.locator('.tasks li')).toHaveCount(1)
  await expect(page.getByText('Due 24 July')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Quote due' })).toHaveAttribute(
    'href',
    '/plan/tasks?project=studio&task=quote',
  )
  await expect(page.getByRole('link', { name: /Studio visit/ })).toHaveAttribute(
    'href',
    '/plan/calendar?date=2026-07-14&event=meeting',
  )
  await page.mouse.move(0, 0)
  for (const width of [1280, 375, 1600]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 800 })
    expect(
      await page.locator('.plan-view').evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true)
    expect(
      await page
        .locator('.plan-view :is(a,button,input)')
        .evaluateAll((els) => els.every((el) => el.offsetHeight >= 44 && el.offsetWidth >= 44)),
    ).toBe(true)
    await testInfo.attach('plan-' + width, {
      body: await page.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    })
  }
  await page.getByRole('button', { name: 'Next week' }).click()
  await expect(page.getByText('20 July to 24 July')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Renew railcard due' })).toBeVisible()
  await expect(page.locator('.now')).toHaveCount(0)
  await page.getByRole('button', { name: 'Previous week' }).click()
  await expect(page.locator('.now')).toBeVisible()
  await page.getByRole('link', { name: 'All tasks' }).click()
  await expect(page).toHaveURL('/plan/tasks')
})

test('Find a time checks live availability, creates one separate block and undoes just that block', async ({
  page,
}) => {
  const events = [workshop]
  const created = []
  const deleted = []
  await page.route(TASKS_API_URL + '/task-items?*', (route) =>
    route.fulfill({ json: { items: [task] } }),
  )
  await page.route(eventsUrl + '?*', (route) => route.fulfill({ json: { events } }))
  await page.route(eventsUrl, (route) => {
    const request = route.request()
    if (request.method() === 'POST') {
      const event = { ...request.postDataJSON(), id: 'booked' }
      events.push(event)
      created.push(event)
      return route.fulfill({ json: { event } })
    }
    deleted.push(request.postDataJSON())
    events.pop()
    return route.fulfill({ json: { ok: true } })
  })
  await openWeek(page)
  const choose = page.getByRole('button', { name: 'Find a time for Renew railcard' })
  await expect(choose).toBeEnabled()
  events.push({
    ...workshop,
    id: 'late',
    title: 'New meeting',
    start: '10:25',
    travelAfterMinutes: 15,
  })
  await choose.press('Enter')
  await expect(page.getByRole('link', { name: /Renew railcard.*11:45/ })).toBeVisible()
  await expect(choose).toHaveCount(0)
  expect(created).toEqual([
    expect.objectContaining({
      title: task.content,
      start: '11:45',
      duration: 45,
      date: '2026-07-14',
      calendar: 'personal',
      description: new URL('/tasks?task=ticket', page.url()).href,
    }),
  ])
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(choose).toBeEnabled()
  await expect(page.getByText('Due 24 July')).toBeVisible()
  expect(deleted).toEqual([{ id: 'booked' }])
  await expect(page.getByRole('link', { name: /New meeting/ })).toBeVisible()
})

test('Add a task keeps a plain-language date and handles an incomplete calendar safely', async ({
  page,
}) => {
  let truncated = false
  await page.route(eventsUrl + '?*', (route) => route.fulfill({ json: { events: [], truncated } }))
  await page.route(TASKS_API_URL + '/task-items/interpret', (route) =>
    route.fulfill({
      json: {
        draft: { content: 'Reserve the hall', dueDate: '2026-07-17', dueTime: null },
      },
    }),
  )
  await openWeek(page)
  await expect(page.getByText('No tasks need a time.')).toBeVisible()
  await expect(page.getByText('Nothing planned this week.')).toBeVisible()
  const field = page.getByRole('textbox', { name: 'Add a task' })
  await field.fill('Reserve the hall on Friday')
  await field.press('Enter')
  await expect(page.getByText('Due 17 July')).toBeVisible()
  await expect(field).toHaveValue('')
  await page.reload()
  const find = page.getByRole('button', { name: 'Find a time for Reserve the hall' })
  await expect(find).toBeEnabled()
  truncated = true
  await find.click()
  await expect(page.getByText(/Some events may be missing/)).toBeVisible()
  await expect(find).toBeDisabled()
  truncated = false
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(find).toBeEnabled()
})
