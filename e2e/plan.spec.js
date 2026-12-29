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
    expect(
      await page.locator('.day').evaluateAll((days) =>
        days.every((day) => {
          const heading = day.querySelector('header').getBoundingClientRect()
          const timeline = day.querySelector('.timeline').getBoundingClientRect()
          return (
            heading.bottom <= day.getBoundingClientRect().bottom &&
            (!timeline.height || timeline.top >= heading.bottom)
          )
        }),
      ),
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
  await expect(page.getByRole('link', { name: 'New meeting 10:25', exact: true })).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Travel back · New meeting 11:25', exact: true }),
  ).toBeVisible()
})

test('dragging a task to a time rechecks availability and keeps its deadline through Undo', async ({
  page,
}) => {
  const events = []
  const booked = []
  await page.route(TASKS_API_URL + '/task-items?*', (route) =>
    route.fulfill({ json: { items: [task] } }),
  )
  await page.route(eventsUrl + '?*', (route) => route.fulfill({ json: { events } }))
  await page.route(eventsUrl, (route) => {
    if (route.request().method() === 'POST') {
      const event = { ...route.request().postDataJSON(), id: 'booking' }
      events.push(event)
      booked.push(event)
      return route.fulfill({ json: { event } })
    }
    events.pop()
    return route.fulfill({ json: { ok: true } })
  })
  await openWeek(page)
  const source = page.locator('.tasks .task-name', { hasText: task.content })
  const find = page.getByRole('button', { name: 'Find a time for Renew railcard' })
  await expect(find).toBeEnabled()
  const day = page.getByRole('region', { name: 'Wed 15' }).locator('.timeline')
  // This meeting was added elsewhere after the week first loaded.
  events.push({ ...workshop, date: '2026-07-15', start: '12:00' })
  await source.dragTo(day, { targetPosition: { x: 35, y: 112 } })
  await expect(page.getByText(/That time is unavailable/)).toBeVisible()
  expect(booked).toHaveLength(0)
  await source.dragTo(day, { targetPosition: { x: 35, y: 182 } })
  await expect(page.getByRole('link', { name: 'Renew railcard 13:15' })).toBeVisible()
  expect(booked).toEqual([
    expect.objectContaining({
      date: '2026-07-15',
      start: '13:15',
      duration: 45,
      calendar: 'personal',
      description: new URL('/tasks?task=ticket', page.url()).href,
    }),
  ])
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(find).toBeEnabled()
  await expect(page.getByText('Due 24 July')).toBeVisible()

  await page.setViewportSize({ width: 375, height: 812 })
  await page.getByRole('button', { name: 'Choose a time for Renew railcard' }).press('Enter')
  await page.getByLabel('Day', { exact: true }).selectOption('2026-07-16')
  await page.getByLabel('Start time', { exact: true }).fill('14:30')
  await page.getByRole('button', { name: 'Schedule', exact: true }).press('Enter')
  await expect(page.getByRole('link', { name: 'Renew railcard 14:30' })).toBeVisible()
  expect(booked[1]).toMatchObject({ date: '2026-07-16', start: '14:30' })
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

test('Plan retries a failed list and leaves a newly blocked task unscheduled', async ({ page }) => {
  let available = false
  let blocked = false
  const writes = []
  await page.route(TASKS_API_URL + '/task-items?*', (route) => {
    if (!available) return route.fulfill({ status: 503, json: { error: 'Unavailable' } })
    const blockedBy = blocked ? [{ id: 'proof', content: 'Check proof' }] : []
    return route.fulfill({ json: { items: [{ ...task, blockedBy }] } })
  })
  await page.route(eventsUrl + '?*', (route) => route.fulfill({ json: { events: [] } }))
  await page.route(eventsUrl, (route) => {
    writes.push(route.request().method())
    return route.fulfill({ status: 400, json: { error: 'Unexpected edit' } })
  })
  await openWeek(page)
  const error = page.locator('.tasks [role=alert]')
  await expect(error).toContainText('Couldn’t load all tasks.')
  available = true
  await error.getByRole('button', { name: 'Try again' }).click()
  const button = page.getByRole('button', { name: 'Find a time for Renew railcard' })
  await expect(button).toBeEnabled()
  blocked = true
  await button.click()
  await expect(page.getByText('Blocked by “Check proof”')).toBeVisible()
  await expect(button).toHaveCount(0)
  expect(writes).toHaveLength(0)
})
