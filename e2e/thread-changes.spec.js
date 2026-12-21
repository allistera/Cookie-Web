import { expect, test } from './workerFixtures.js'
import { fixtureMessageId } from '../scripts/localApi/fixtures/ids.js'
import { MESSAGES_API_URL } from '../src/lib/apiWorkers.js'

const SUBJECT = 'Revised Floor Plan - Natural Light adjustments'

test('a conversation read before opens on what arrived since', async ({ page }) => {
  const message = (id, day, text) => ({
    id,
    from_name: 'City Construction',
    from_address: 'updates@cityconstruction.com',
    snippet: text,
    sent_at: `2026-01-0${day}T09:00:00.000Z`,
    received_at: `2026-01-0${day}T09:00:00.000000Z`,
    is_sent: false,
  })
  const thread = [
    message('earlier', 1, 'The first plan'),
    message(fixtureMessageId(1), 2, 'The new plan'),
  ]
  let readThrough = null
  await page.route(`${MESSAGES_API_URL}/messages?*`, (route) => {
    const id = new URL(route.request().url()).searchParams.get('id')
    return route.fulfill({
      json: {
        thread_id: 'thread-1',
        thread_read_through: readThrough,
        body_text: thread.find((entry) => entry.id === id)?.snippet,
        thread,
        attachments: [],
      },
    })
  })
  await page.route(`${MESSAGES_API_URL}/messages`, async (route) => {
    const body = route.request().method() === 'POST' ? route.request().postDataJSON() : null
    if (body?.action !== 'read_thread') return route.fallback()
    readThrough = body.read_through
    await route.fulfill({ json: { thread: { id: 'thread-1', read_through: readThrough } } })
  })

  const reader = page.locator('.ni-reader')
  const toolbar = reader.locator('.ni-thread-toolbar')
  const cards = reader.locator('.ni-conversation > *')
  const open = async () => {
    await page.goto('/inbox')
    await page.getByText(SUBJECT, { exact: true }).click()
  }

  // Nothing to compare a first read with: the whole conversation shows.
  await open()
  await expect(toolbar).toContainText('2 messages')
  await expect(cards).toHaveCount(2)
  await expect.poll(() => readThrough).toBe(thread[1].received_at)

  thread.push(message('reply', 3, 'One more window'))
  await open()
  await expect(toolbar).toContainText('1 new message since you last read this')
  await expect(reader.locator('.ni-thread-message-open')).toContainText('One more window')
  await expect(reader.locator('.ni-conversation')).not.toContainText('The first plan')

  await toolbar.getByRole('button', { name: 'Show all 3 messages' }).click()
  await expect(reader.locator('.ni-conversation')).toContainText('The first plan')
  await toolbar.getByRole('button', { name: 'Show only changes' }).click()
  await expect(cards).toHaveCount(2)

  // Read now, so the next visit starts from the whole conversation again.
  await expect.poll(() => readThrough).toBe(thread[2].received_at)
  await open()
  await expect(toolbar).toContainText('3 messages')
  await expect(cards).toHaveCount(3)
})
