import { expect, test } from './workerFixtures.js'
import {
  CALENDAR_API_URL,
  MESSAGES_API_URL,
  SEARCH_API_URL,
  TASKS_API_URL,
} from '../src/lib/apiWorkers.js'

test.use({ timezoneId: 'Europe/London' })

async function prepare(page, events = []) {
  await page.clock.setFixedTime(new Date('2026-07-14T09:15:00Z'))
  await page.route(CALENDAR_API_URL + '/calendar-events?*', (route) =>
    route.fulfill({ json: { events } }),
  )
  await page.route(TASKS_API_URL + '/task-items?*', (route) =>
    route.fulfill({ json: { items: [] } }),
  )
  await page.route(TASKS_API_URL + '/tasks?*', (route) => route.fulfill({ json: { tasks: [] } }))
  await page.route(MESSAGES_API_URL + '/messages/commitments', (route) =>
    route.fulfill({ json: { commitments: [] } }),
  )
}

test('Today opens a personal briefing for real leave dates with source links and date controls', async ({
  page,
}, testInfo) => {
  await prepare(page, [
    {
      id: 'leave',
      date: '2026-07-10',
      title: 'Annual leave',
      allDay: true,
      duration: 5760,
      start: '00:00',
    },
    { id: 'meet', date: '2026-07-15', title: 'Budget review', start: '14:00', duration: 30 },
  ])
  const mail = [
    { id: 'decision', subject: 'Layout', snippet: 'We decided to use the smaller room.' },
    { id: 'move', subject: 'Budget review has moved', snippet: 'Now on Wednesday at 14:00.' },
    { id: 'due', subject: 'Board report', snippet: 'Please submit by 22 July.' },
    { id: 'first', subject: 'Missing charger', snippet: 'Can you check the spare room?' },
    { id: 'finished', subject: 'Missing charger', snippet: 'All sorted.' },
  ]
  const requests = []
  await page.route(SEARCH_API_URL + '/timeline?*', (route) => {
    const params = new URL(route.request().url()).searchParams
    requests.push([params.get('from'), params.get('to')])
    const at = '2026-07-11T10:00:00Z'
    const items = [
      ...mail.map((row) => ({ kind: 'mail_received', ref: row.id, at })),
      { id: 'c', kind: 'task_completed', ref: 'a', title: 'Pay deposit', at },
      { id: 'n', kind: 'task_created', ref: 'b', title: 'Check contracts', at },
    ]
    return route.fulfill({ json: { items: params.get('from') <= '2026-07-11' ? items : [] } })
  })
  await page.route(TASKS_API_URL + '/task-items?*', (route) =>
    route.fulfill({
      json: { items: [{ id: 'b', content: 'Check contracts', dueDate: '2026-07-20' }] },
    }),
  )
  await page.route(SEARCH_API_URL + '/search?ids=*', (route) =>
    route.fulfill({ json: { emails: mail } }),
  )
  await page.route(MESSAGES_API_URL + '/messages?id=finished*', (route) =>
    route.fulfill({
      json: {
        thread_latest_message_id: 'finished',
        thread: [{ id: 'first' }, { id: 'finished' }],
      },
    }),
  )
  await page.addInitScript(() => {
    if (!localStorage.getItem('cookie:away-presence')) {
      localStorage.setItem(
        'cookie:away-presence',
        JSON.stringify({
          'auth0|e2e-user': { lastActiveAt: '2026-07-13T18:00:00.000Z', awaySince: null },
        }),
      )
    }
  })
  await page.goto('/today')
  const awayLink = page.getByRole('link', { name: 'Catch up on time away' })
  await expect(awayLink).toBeVisible()
  expect(await awayLink.evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe('none')
  const pauseBox = await page.getByRole('button', { name: 'Pause inbox' }).boundingBox()
  const awayBox = await awayLink.boundingBox()
  expect(pauseBox.x).toBeGreaterThanOrEqual(awayBox.x + awayBox.width)
  await awayLink.click()
  await expect(page).toHaveURL(/\/today\/away$/)
  const briefing = page.locator('.brief')
  const heading = briefing.getByRole('heading', { level: 1 })
  await expect(heading).toContainText('Two things need you.')
  await expect(briefing).toContainText('Covers 10 to 13 July')
  await expect(briefing).toContainText('We decided to use the smaller room.')
  await expect(briefing).toContainText('Budget review has moved')
  await expect(briefing.getByRole('link', { name: 'View plan' })).toHaveAttribute(
    'href',
    /event=meet/,
  )
  await expect(briefing).toContainText('Please submit by 22 July.')
  await expect(briefing).toContainText('Check contracts')
  await expect(briefing).toContainText('Pay deposit')
  await briefing.locator('summary').press('Enter')
  await expect(briefing.getByText('Missing charger', { exact: false }).first()).toBeVisible()
  await expect(briefing.locator('details a')).toHaveAttribute('href', /open=finished/)
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 850 })
    expect(await briefing.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await testInfo.attach('away-' + width, {
      body: await page.screenshot({ fullPage: true }),
      contentType: 'image/png',
    })
  }
  await briefing.getByRole('button', { name: 'Since yesterday' }).click()
  await expect(heading).toContainText("You're all caught up.")
  expect(requests.at(-1)).toEqual(['2026-07-13', '2026-07-15'])
  await briefing.getByRole('button', { name: 'Since Friday' }).click()
  await expect(heading).toContainText('Two things need you.')
  expect(requests.at(-1)).toEqual(['2026-07-10', '2026-07-15'])
  await briefing.getByRole('button', { name: 'Choose dates' }).click()
  await briefing.getByLabel('From').fill('2026-07-12')
  await briefing.getByLabel('To', { exact: true }).fill('2026-07-11')
  await expect(briefing.getByRole('button', { name: 'Show briefing' })).toBeDisabled()
  await briefing.getByLabel('To', { exact: true }).fill('2026-07-12')
  await briefing.getByRole('button', { name: 'Show briefing' }).click()
  await expect(heading).toContainText("You're all caught up.")
  expect(requests.at(-1)).toEqual(['2026-07-12', '2026-07-13'])

  await page.goto('/today')
  await expect(page.getByRole('link', { name: 'Catch up on time away' })).toHaveCount(0)
})

test('briefing handles a failed timeline, missing leave and incomplete results', async ({
  page,
}) => {
  await prepare(page)
  await page.route(SEARCH_API_URL + '/timeline?*', (route) =>
    route.fulfill({ json: { items: [], truncated: true } }),
  )
  await page.route(
    SEARCH_API_URL + '/timeline?*',
    (route) => route.fulfill({ status: 503, json: {} }),
    { times: 1 },
  )
  await page.goto('/today/away')
  const briefing = page.locator('.brief')
  await expect(briefing).toContainText('Couldn’t load your briefing.')
  await briefing.getByRole('button', { name: 'Try again' }).click()
  await expect(briefing).toContainText('Some activity may be missing.')
  await briefing.getByRole('button', { name: 'While I was away' }).click()
  await expect(briefing).toContainText('No recent time away found')
})
