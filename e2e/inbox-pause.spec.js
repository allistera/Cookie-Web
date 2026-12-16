import { expect, test } from './workerFixtures.js'

test('a paused inbox holds new mail unless it is important, until it is resumed', async ({
  page,
}) => {
  await page.goto('/inbox')
  const tabs = page.getByRole('tablist', { name: 'Inbox tabs' })
  const other = tabs.getByRole('tab', { name: /^Other/ })
  const important = tabs.getByRole('tab', { name: /^Important/ })
  const badge = page.locator('.nav-item', { hasText: 'Inbox' }).locator('.nav-badge')
  await expect(other).toBeVisible()
  const everything = await tabs.getByRole('tab').allTextContents()
  const unread = Number(await badge.textContent())

  // Mail that was already there stays.
  await page.getByRole('button', { name: 'Pause inbox' }).click()
  await expect(page.getByRole('button', { name: 'Resume inbox' })).toBeVisible()
  await expect(tabs.getByRole('tab')).toHaveText(everything)

  // Move the pause back to 2020, so all the fixture mail came after it.
  await page.evaluate(() => {
    const key = 'cookie:inbox-pause'
    const pauses = JSON.parse(localStorage.getItem(key))
    for (const id of Object.keys(pauses)) pauses[id].at = '2020-01-01T00:00:00.000Z'
    localStorage.setItem(key, JSON.stringify(pauses))
  })
  await page.reload()
  await expect(page.locator('.ni-pause-status')).toHaveText(/^Paused · \d+ held$/)
  await expect(important).toBeVisible()
  await expect(other).toHaveCount(0)
  expect(Number(await badge.textContent())).toBeLessThan(unread)

  await page.getByRole('button', { name: 'Resume inbox' }).click()
  await expect(other).toBeVisible()
  await expect(tabs.getByRole('tab')).toHaveText(everything)
  await expect(badge).toHaveText(String(unread))
  await expect(page.locator('.ni-pause-status')).toHaveText('')
})
