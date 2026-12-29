import { openTools, expect, test } from './workerFixtures.js'

import {
  DRAFTS_API_URL,
  EMAILS_API_URL,
  LABELS_API_URL,
  MESSAGES_API_URL,
  TASKS_API_URL,
} from '../src/lib/apiWorkers.js'

// Every Worker the inbox talks to at boot. Aborting them stands in for a
// lost connection: the dev server still serves the page itself (the service
// worker is not registered in e2e mode), the stores fall back to IndexedDB,
// and the flag change waits in the outbox. This path does not depend on the
// service worker, so unlike service-worker.spec.js it runs on every browser.
const WORKER_ORIGINS = [
  EMAILS_API_URL,
  LABELS_API_URL,
  MESSAGES_API_URL,
  DRAFTS_API_URL,
  TASKS_API_URL,
]

async function cutWorkersOff(page) {
  for (const origin of WORKER_ORIGINS) {
    await page.route(`${origin}/**`, (route) => route.abort('failed'))
  }
}

async function restoreWorkers(page) {
  for (const origin of WORKER_ORIGINS) await page.unroute(`${origin}/**`)
}

const readOfflineStore = (page, storeName) =>
  page.evaluate(
    (name) =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('cookie-offline')
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const keys = db.transaction(name).objectStore(name).getAllKeys()
          keys.onsuccess = () => {
            db.close()
            resolve(keys.result.map(String))
          }
          keys.onerror = () => reject(keys.error)
        }
      }),
    storeName,
  )

test('the inbox and a star made offline survive the Workers being unreachable', async ({
  page,
}) => {
  // Online first, so the inbox and Starred pages are cached.
  await page.goto('/inbox?filter=starred')
  await expect(page.locator('.ni-row', { hasText: "Homeowner's Insurance" })).toBeVisible()
  await openTools(page)
  await page.locator('.nav-item', { hasText: 'Inbox' }).click()
  const row = page.locator('.ni-row', { hasText: 'City Construction' })
  await expect(row).toBeVisible()
  await expect
    .poll(() => readOfflineStore(page, 'cache'))
    .toContainEqual(expect.stringMatching(/:inbox:page$/))

  await cutWorkersOff(page)
  await page.reload()

  // Cached content stays in place without a sync banner or review prompt.
  await expect(row).toBeVisible()
  await expect(page.getByLabel('Sync status')).toHaveCount(0)
  await expect(page.locator('.toast', { hasText: 'Failed to load inbox' })).toHaveCount(0)

  // Starring queues the change instead of failing: the row leaves the inbox
  // the way a confirmed star would (starred mail lives in Starred).
  await row.hover()
  await row.locator('[title="Star"]').click()
  await expect(row).toHaveCount(0)
  await expect.poll(() => readOfflineStore(page, 'outbox')).toHaveLength(1)
  await expect(page.getByLabel('Sync status')).toHaveCount(0)
  await expect(page.locator('.toast', { hasText: 'Failed to update starred state' })).toHaveCount(0)

  // Another offline start lays the queued star over the cached page, so the
  // row stays out of the inbox while the rest of the page is still there.
  await page.reload()
  await expect(page.getByRole('tab', { name: /^Other/ })).toContainText('11')
  await expect(row).toHaveCount(0)
  expect(await readOfflineStore(page, 'outbox')).toHaveLength(1)

  // Starred offline shows its cached page too.
  await openTools(page)
  await page.locator('.nav-item', { hasText: 'Starred' }).click()
  await expect(page).toHaveURL(/filter=starred/)
  await expect(page.locator('.ni-row', { hasText: "Homeowner's Insurance" })).toBeVisible()
  await expect(page.locator('.toast', { hasText: 'Failed to load' })).toHaveCount(0)

  await expect(page.getByText('Review changes that have not synced')).toHaveCount(0)
  // Back online, the queued PATCH goes out without user intervention.
  await restoreWorkers(page)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(page.getByLabel('Sync status')).toHaveCount(0)
  await expect.poll(() => readOfflineStore(page, 'outbox')).toHaveLength(0)

  // The server now holds the star: a plain reload lists the mail in Starred.
  await page.reload()
  await expect(page.locator('.ni-row', { hasText: "Homeowner's Insurance" })).toBeVisible()
  await expect(row).toBeVisible()
})

// The tasks fixture refuses a repeating task's completion next to a schedule
// change in one request, as the Worker does ("Save schedule changes before
// completing the task"). Rescheduled and then ticked off while offline, the
// two edits wait apart and reach it one after the other once it is back.
test('a repeating task rescheduled and ticked off offline moves on once from its new date', async ({
  page,
}) => {
  const localDate = (offset) =>
    page.evaluate((days) => {
      const date = new Date()
      date.setDate(date.getDate() + days)
      const pad = (value) => String(value).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    }, offset)
  await page.goto('/tasks?project=inbox')
  const [yesterday, today, tomorrow] = [await localDate(-1), await localDate(0), await localDate(1)]
  const { item } = await (
    await page.request.post('/__e2e__/tasks-api/task-items', {
      data: { content: 'Water the plants', dueDate: yesterday, recurrence: 'every day' },
    })
  ).json()
  await page.reload()
  const row = page.locator('.task-open', { hasText: 'Water the plants' })
  await expect(row).toBeVisible()
  await expect
    .poll(() => readOfflineStore(page, 'cache'))
    .toContainEqual(expect.stringMatching(/:tasks:inbox$/))

  // The panel is opened while the task can still be read in full: a list row
  // is a summary, and its details cannot be fetched once the Worker is gone.
  await row.click()
  const moveToToday = page.getByRole('button', { name: 'Move to today' })
  await expect(moveToToday).toBeVisible()
  await cutWorkersOff(page)
  await moveToToday.click()
  await expect.poll(() => readOfflineStore(page, 'outbox')).toHaveLength(1)
  // Ticked off from the panel the reschedule was made in.
  await page
    .getByRole('dialog', { name: 'Water the plants' })
    .getByRole('button', { name: 'Complete Water the plants' })
    .click()
  await expect.poll(() => readOfflineStore(page, 'outbox')).toHaveLength(2)

  await restoreWorkers(page)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect.poll(() => readOfflineStore(page, 'outbox')).toHaveLength(0)

  const detail = await (
    await page.request.get(`/__e2e__/tasks-api/task-items?view=detail&id=${item.id}`)
  ).json()
  expect(today).not.toBe(tomorrow)
  expect(detail.item).toMatchObject({ dueDate: tomorrow, completedAt: null })
})
