import { expect, test } from './workerFixtures.js'
import { fixtureMessageId } from '../scripts/localApi/fixtures/ids.js'
import { MESSAGES_API_URL } from '../src/lib/apiWorkers.js'

const name = 'City Construction'
const address = 'updates@cityconstruction.com'
const newSender = { name, address, familiar: false }
const knownSender = { name, address: 'plans@cityconstructions.com', familiar: true }

async function openMessage(page) {
  await page.goto('/inbox')
  await page.locator('.ni-row', { hasText: name }).click()
}

test('compares the sender and visible links above the message without visiting destinations', async ({
  page,
}) => {
  const visits = []
  await page.route('https://billing.other.test/**', (route) => {
    visits.push(route.request().url())
    return route.abort()
  })
  await page.route(`${MESSAGES_API_URL}/messages/contacts`, (route) =>
    route.fulfill({
      json: { contacts: [knownSender, newSender] },
    }),
  )
  await page.route(`${MESSAGES_API_URL}/messages?id=*`, (route) =>
    route.fulfill({
      json: {
        body_html: `<p>Hi Alex,</p>
      <p>We've updated the drawings for the kitchen. Please review the revised plan.</p>
      <p><a href="https://billing.other.test/review?token=private">https://<b>cityconstructions.com</b>/plans</a></p>
      <p><a href="https://billing.other.test/other" style="display:none">hidden.example</a>
      <a href="https://help.cityconstructions.co.uk">cityconstructions.co.uk</a>
      <a href="mailto:contact@other.test">Contact us</a></p>`,
        attachments: [],
      },
    }),
  )
  await openMessage(page)
  const notice = page.getByRole('status', { name: 'Impersonation Guard' })
  await expect(notice).toContainText('Check the sender and links')
  await expect(notice).toContainText(knownSender.address)
  await expect(notice).toContainText(address)
  await expect(notice).toContainText('cityconstruction.com looks like cityconstructions.com')
  await expect(notice.locator('mark')).toHaveText('s')
  await expect(notice).toContainText('cityconstructions.com but opens billing.other.test')
  await expect(notice).not.toContainText(/hidden|private|cityconstructions\.co\.uk/)
  await expect(notice.locator('a')).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(notice).toBeVisible()
  const icon = notice.locator('.material-symbols-outlined')
  expect(
    await icon.evaluate((el) => el.clientWidth >= parseFloat(getComputedStyle(el).fontSize)),
  ).toBe(true)
  expect(await notice.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  expect(visits).toEqual([])
})

test('links still get checked when contacts are unavailable', async ({ page }) => {
  await page.route(`${MESSAGES_API_URL}/messages/contacts`, (route) =>
    route.fulfill({ status: 503 }),
  )
  await page.route(`${MESSAGES_API_URL}/messages?id=*`, (route) =>
    route.fulfill({
      json: {
        body_html: '<a href="https://login.example.com.other.test">login.example.com</a>',
        attachments: [],
      },
    }),
  )
  await openMessage(page)
  const notice = page.getByRole('status', { name: 'Impersonation Guard' })
  await expect(notice).toContainText('Check this link')
  await expect(notice).toContainText('login.example.com.other.test')
})

test('a warning belongs to its expanded incoming message and skips sent replies', async ({
  page,
}) => {
  const message = (id, day, from, snippet, isSent = false) => ({
    id,
    from_name: name,
    from_address: from,
    snippet,
    is_sent: isSent,
    sent_at: `2026-01-0${day}T09:00:00.000Z`,
    received_at: `2026-01-0${day}T09:00:00.000000Z`,
  })
  const thread = [
    message('earlier', 1, 'other@stranger.example', 'Earlier plan'),
    message('reply', 2, 'me@my.example', 'Sent reply', true),
    message(fixtureMessageId(1), 3, address, 'Latest plan'),
  ]
  await page.route(`${MESSAGES_API_URL}/messages/contacts`, (route) =>
    route.fulfill({
      json: { contacts: [{ ...newSender, familiar: true }] },
    }),
  )
  await page.route(`${MESSAGES_API_URL}/messages?id=*`, (route) => {
    const id = new URL(route.request().url()).searchParams.get('id')
    return route.fulfill({
      json: {
        thread_id: 'thread-1',
        thread,
        attachments: [],
        body_text: thread.find((entry) => entry.id === id)?.snippet,
        body_html: id === 'reply' ? '<a href="https://other.example">site.example</a>' : null,
      },
    })
  })
  await openMessage(page)
  const notice = page.getByRole('status', { name: 'Impersonation Guard' })
  await expect(page.locator('.ni-conversation')).toContainText('Latest plan')
  await expect(notice).toHaveCount(0)
  await page.locator('.ni-thread-message', { hasText: 'Earlier plan' }).click()
  await expect(notice).toContainText('other@stranger.example')
  await page.locator('.ni-thread-message', { hasText: 'Sent reply' }).click()
  await expect(page.locator('.ni-thread-message-open iframe')).toBeVisible()
  await expect(notice).toHaveCount(1)
})
