import { expect, test } from './workerFixtures.js'
import {
  CALENDAR_API_URL,
  DRAFTS_API_URL,
  MESSAGES_API_URL,
  SEND_API_URL,
  TASKS_API_URL,
} from '../src/lib/apiWorkers.js'

const tasksUrl = `${TASKS_API_URL}/tasks?*`
const promisesUrl = `${MESSAGES_API_URL}/messages/commitments`
const eventsUrl = `${CALENDAR_API_URL}/calendar-events?*`

test('Today opens by default, combines real response shapes and lets one row expand at a time', async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' })
  await page.clock.setFixedTime(new Date(2026, 6, 14, 9, 20))
  await page.setViewportSize({ width: 1280, height: 800 })
  const sends = []
  await page.route(`${SEND_API_URL}/send`, (route) => {
    sends.push(route.request().method())
    return route.fulfill({ json: { ok: true } })
  })
  await page.route(`${DRAFTS_API_URL}/drafts?view=summary`, (route) =>
    route.fulfill({
      json: {
        drafts: [
          { id: 'draft1', replyToMessageId: 'm1', isSummary: true, subject: 'Re: Studio booking' },
        ],
      },
    }),
  )
  await page.route(`${DRAFTS_API_URL}/drafts/draft1`, (route) =>
    route.fulfill({
      json: {
        draft: {
          id: 'draft1',
          replyToMessageId: 'm1',
          subject: 'Re: Studio booking',
          to: 'studio@example.org',
          text: 'Please hold the afternoon.',
          html: '<p>Please hold the afternoon.</p>',
        },
      },
    }),
  )
  await page.route(tasksUrl, (route) =>
    route.fulfill({
      json: {
        tasks: [
          {
            id: 't1',
            source: 'email',
            content: 'Confirm the studio booking',
            message_id: 'm1',
            due_date: '2026-07-16',
            description:
              'The studio has held the afternoon for your team. Confirm the number of people and the equipment you need by Thursday.',
          },
        ],
        digest: {
          topics: [
            { title: 'Review', items: [{ message_id: 'm1', headline: 'Duplicate mail summary' }] },
          ],
          noise: { count: 3 },
        },
      },
    }),
  )
  await page.route(promisesUrl, (route) =>
    route.fulfill({
      json: {
        commitments: [
          {
            id: 'c1',
            status: 'open',
            dueOn: '2026-07-24',
            quote: 'I will send the final artwork.',
            message: {
              id: 'm2',
              subject: 'Send the final artwork',
              is_sent: true,
              recipients: { to: [{ name: 'Fin' }] },
            },
          },
        ],
      },
    }),
  )
  await page.route(eventsUrl, (route) =>
    route.fulfill({
      json: {
        events: [
          { id: 'early', title: 'Breakfast', date: '2026-07-14', start: '08:00', duration: 45 },
          { id: 'call', title: 'Design review', date: '2026-07-14', start: '13:45', duration: 30 },
        ],
      },
    }),
  )
  await page.goto('/')
  await expect(page).toHaveURL(/\/today$/)
  const title = page.getByRole('heading', { level: 1 })
  await expect(title).toContainText('Clear until 13:45.')
  await expect(title).toContainText('Two things need you.')
  await expect(page.getByText('Tuesday 14 July')).toBeVisible()
  const awayLink = page.getByRole('link', { name: 'Catch up on time away' })
  await expect(awayLink).toBeVisible()
  expect(await awayLink.evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe('none')
  const pauseButton = page.getByRole('button', { name: 'Pause inbox' })
  await expect(pauseButton).toBeVisible()
  await expect(pauseButton).toHaveAttribute('title', 'Pause inbox')
  const awayBox = await awayLink.boundingBox()
  const pauseBox = await pauseButton.boundingBox()
  expect(pauseBox.width).toBe(44)
  expect(pauseBox.height).toBe(44)
  expect(pauseBox.x).toBeGreaterThanOrEqual(awayBox.x + awayBox.width)
  expect(
    await pauseButton.evaluate((el) => ({
      background: getComputedStyle(el).backgroundColor,
      radius: getComputedStyle(el).borderRadius,
    })),
  ).toEqual({ background: 'rgb(215, 225, 220)', radius: '50%' })
  await expect(page.getByText(/Your inbox is paused\./)).toHaveCount(0)
  await pauseButton.click()
  await page.mouse.move(0, 0)
  const resumeButton = page.getByRole('button', { name: 'Resume inbox' })
  await expect(resumeButton).toBeVisible()
  await expect(resumeButton).toHaveAttribute('title', 'Resume inbox')
  expect(await resumeButton.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
    'rgb(14, 39, 29)',
  )
  await expect(
    page.getByText(
      'Your inbox is paused. Only important mail and notifications will appear until you resume.',
    ),
  ).toBeVisible()
  await testInfo.attach('today-paused-1280', {
    body: await page.screenshot({ animations: 'disabled' }),
    contentType: 'image/png',
  })
  await resumeButton.click()
  await expect(pauseButton).toBeVisible()
  await expect(page.getByText(/Your inbox is paused\./)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Evening edition' })).toHaveCount(0)
  const list = page.getByRole('list', { name: 'Needs your attention' })
  const rows = list.getByRole('listitem')
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText('Due Thursday')
  await expect(rows.last()).toContainText('Due 24 July')
  await expect(rows.first().getByText(/The studio has held/)).toBeVisible()
  const review = page.getByRole('button', { name: 'Review reply' })
  await expect(review).toBeVisible()
  await expect(page.getByText('4 hr 25 min free')).toBeVisible()
  const calendar = page.getByRole('complementary', { name: "Today's calendar" })
  expect(await calendar.evaluate((el) => getComputedStyle(el).scrollbarWidth)).toBe('none')
  const breakfast = calendar.getByRole('link', { name: 'Breakfast' })
  await expect(calendar.getByText('Now', { exact: true })).toBeInViewport()
  await expect(breakfast).not.toBeInViewport()
  await calendar.hover()
  await page.mouse.wheel(0, -300)
  await expect(breakfast).toBeInViewport()
  await expect(breakfast).toHaveAttribute('href', '/plan/calendar?date=2026-07-14&event=early')
  await expect(title).toContainText('Clear until 13:45.')
  await page.mouse.wheel(0, 300)
  await expect(breakfast).not.toBeInViewport()
  await expect(page.getByRole('link', { name: 'Design review' })).toHaveAttribute(
    'href',
    '/plan/calendar?date=2026-07-14&event=call',
  )
  await expect(page.locator('#app-navigation')).toHaveCount(0)
  for (const width of [1280, 375, 1600]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 800 })
    expect(
      await page.locator('.today-view').evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true)
    await testInfo.attach(`today-${width}`, {
      body: await page.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    })
  }
  await rows
    .last()
    .getByRole('button', { name: /^Send the final artwork/ })
    .press('Enter')
  await expect(rows.last().getByText(/I will send/)).toBeVisible()
  await expect(rows.first().getByText(/The studio has held/)).toBeHidden()
  await rows
    .last()
    .getByRole('button', { name: /^Mark / })
    .click()
  await expect(title).toContainText('One thing needs you.')
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(title).toContainText('Two things need you.')
  await expect(rows).toHaveCount(2)
  await rows
    .first()
    .getByRole('button', { name: /^Confirm the studio booking/ })
    .click()
  await review.click()
  await expect(page.locator('#composerToast .composer-editor')).toContainText(
    'Please hold the afternoon.',
  )
  expect(sends).toHaveLength(0)
})

test('Today keeps the last list and calendar visible while the tab regains focus', async ({
  page,
}) => {
  await page.clock.install({ time: new Date(2026, 6, 14, 9) })
  let commitments = []
  let events = []
  let pending
  await page.route(tasksUrl, (route) => route.fulfill({ json: { tasks: [] } }))
  await page.route(promisesUrl, async (route) => {
    await pending?.promise
    await route.fulfill({ json: { commitments } })
  })
  await page.route(eventsUrl, async (route) => {
    await pending?.promise
    await route.fulfill({ json: { events } })
  })
  await page.goto('/today')
  const heading = page.getByRole('heading', { level: 1 })
  const empty = "You're all caught up."
  await expect(heading).toContainText(empty)
  await expect(heading).toContainText('Clear for the rest of today.')

  async function refocus() {
    pending = Promise.withResolvers()
    await page.clock.fastForward(31_000)
    await Promise.all([
      page.waitForRequest(promisesUrl),
      page.waitForRequest(eventsUrl),
      page.evaluate(() => {
        window.dispatchEvent(new Event('focus'))
        document.dispatchEvent(new Event('visibilitychange'))
      }),
    ])
  }

  await refocus()
  await expect(heading).toContainText(empty)
  await expect(heading).toContainText('Clear for the rest of today.')
  await expect(page.getByText('No more events today')).toBeVisible()
  await expect(page.locator('.today-view [role="status"]')).toHaveCount(0)
  commitments = [
    {
      id: 'c1',
      status: 'open',
      quote: 'I will review the brief.',
      message: {
        id: 'm1',
        subject: 'Review the brief',
        is_sent: true,
        recipients: { to: [{ name: 'Fin' }] },
      },
    },
  ]
  events = [
    { id: 'call', title: 'Design review', date: '2026-07-14', start: '14:00', duration: 30 },
  ]
  pending.resolve()
  await expect(heading).toContainText('One thing needs you.')
  await expect(heading).toContainText('Clear until 14:00.')

  await refocus()
  await expect(heading).toContainText('One thing needs you.')
  await expect(page.getByRole('button', { name: /^Review the brief/ })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Design review' })).toBeVisible()
  commitments = []
  events = []
  pending.resolve()
  await expect(heading).toContainText(empty)
  await expect(heading).toContainText('Clear for the rest of today.')
})

test('an old Today link preserves its query and handles empty, slow and failed sources independently', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date(2026, 6, 14, 8))
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  await page.route(tasksUrl, async (route) => {
    await gate
    await route.fulfill({ json: { tasks: [], digest: null } })
  })
  await page.route(promisesUrl, (route) => route.fulfill({ json: { commitments: [] } }))
  await page.route(eventsUrl, (route) => route.fulfill({ json: { events: [] } }))
  await page.route(
    eventsUrl,
    (route) => route.fulfill({ status: 503, json: { error: 'Offline' } }),
    { times: 1 },
  )
  await page.goto('/ai-today?from=bookmark')
  await expect(page).toHaveURL(/\/today\?from=bookmark$/)
  await expect(page.getByText(/Loading mail, tasks/)).toBeVisible()
  release()
  const heading = page.getByRole('heading', { level: 1 })
  await expect(heading).toContainText("You're all caught up.")
  await expect(heading).not.toContainText('Clear')
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(heading).toContainText('Clear for the rest of today.')
})

test('Today surfaces live OTP codes, live important mail and lets unscheduled today tasks be added to the calendar', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' })
  await page.clock.setFixedTime(new Date('2026-07-14T09:20:00Z'))
  await page.setViewportSize({ width: 1280, height: 800 })

  const messagePatches = []
  const taskPatches = []
  await page.route(`${MESSAGES_API_URL}/messages`, async (route) => {
    if (route.request().method() === 'PATCH') {
      messagePatches.push(route.request().postDataJSON())
      return route.fulfill({ status: 204, body: '' })
    }
    return route.continue()
  })
  await page.route(`${TASKS_API_URL}/task-items`, async (route) => {
    if (route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON()
      taskPatches.push(body)
      return route.fulfill({
        json: {
          item: {
            id: body.id,
            content: 'Pay electricity bill',
            dueDate: body.dueDate,
            dueTime: body.dueTime,
            timeZone: body.timeZone,
            durationMinutes: 30,
          },
        },
      })
    }
    return route.continue()
  })
  await page.route(tasksUrl, (route) =>
    route.fulfill({
      json: {
        tasks: [
          {
            id: 't-unscheduled',
            source: 'task',
            content: 'Pay electricity bill',
            description: 'Account ends in 4910.',
            due_date: '2026-07-14',
            due_time: null,
            duration_minutes: 30,
          },
        ],
        digest: null,
        live: {
          codes: [
            {
              message_id: 'm-otp-1',
              from_name: 'GitHub',
              from_address: 'noreply@github.com',
              subject: '482910 is your GitHub verification code',
              code: '482910',
              snippet: 'Enter 482910 to sign in.',
              received_at: '2026-07-14T09:19:00Z',
            },
          ],
          mail: [
            {
              message_id: 'm-live-1',
              from_name: 'Maya',
              from_address: 'maya@example.com',
              subject: 'Need numbers before standup',
              preview: 'Can you confirm the Q3 forecast before 10 am?',
              sent_at: '2026-07-14T09:15:00Z',
              sort_at: '2026-07-14T09:15:00Z',
              reason: 'important',
              unread: true,
              is_sent: false,
            },
          ],
        },
      },
    }),
  )
  await page.route(promisesUrl, (route) => route.fulfill({ json: { commitments: [] } }))
  await page.route(eventsUrl, (route) =>
    route.fulfill({
      json: {
        events: [
          {
            id: 'ev-soon',
            title: 'Design review',
            date: '2026-07-14',
            start: '13:45',
            duration: 30,
          },
        ],
      },
    }),
  )

  await page.goto('/today')

  // Live OTP card appears above the list with copy and done actions.
  const otpRegion = page.getByRole('region', { name: 'Live verification codes' })
  await expect(otpRegion).toBeVisible()
  await expect(otpRegion).toContainText('GitHub')
  await expect(otpRegion).toContainText('482910')
  await otpRegion.getByRole('button', { name: 'Copy code' }).click()
  await expect(otpRegion.getByRole('button', { name: 'Copied' })).toBeVisible()
  await otpRegion.getByRole('button', { name: 'Archive verification code from GitHub' }).click()
  await expect(otpRegion).toHaveCount(0)
  await expect
    .poll(() => messagePatches)
    .toContainEqual({
      id: 'm-otp-1',
      is_archived: true,
      is_unread: false,
    })

  // Live important mail leads the list, followed by the unscheduled today task.
  const list = page.getByRole('list', { name: 'Needs your attention' })
  const rows = list.getByRole('listitem')
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText('Need numbers before standup')
  await expect(rows.first()).toContainText('5 min ago')
  await expect(rows.last()).toContainText('Pay electricity bill')
  await expect(rows.last()).toContainText('Today · Not in calendar')

  // Expanding the unscheduled task lets the user add it straight to today's calendar.
  await rows
    .last()
    .getByRole('button', { name: /^Pay electricity bill/ })
    .click()
  const addButton = rows.last().getByRole('button', { name: /^Add to calendar \(\d{2}:\d{2}\)$/ })
  await expect(addButton).toBeVisible()
  const slotMatch = (await addButton.textContent()).match(/(\d{2}:\d{2})/)
  const chosenTime = slotMatch[1]
  await addButton.click()

  await expect
    .poll(() => taskPatches[0])
    .toMatchObject({
      id: 't-unscheduled',
      dueDate: '2026-07-14',
      dueTime: chosenTime,
    })
  await expect(rows.last()).toContainText(`In calendar · ${chosenTime}`)
  const calendar = page.getByRole('complementary', { name: "Today's calendar" })
  await expect(calendar.getByRole('link', { name: /Pay electricity bill/ })).toBeVisible()
})
