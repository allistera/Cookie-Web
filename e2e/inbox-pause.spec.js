import { expect, test } from './workerFixtures.js'

test('Pause shows only Important and its unread badge until Resume', async ({ page }) => {
  await page.goto('/inbox')
  const tabs = page.getByRole('tablist', { name: 'Inbox tabs' })
  const other = tabs.getByRole('tab', { name: /^Other/ })
  const important = tabs.getByRole('tab', { name: /^Important/ })
  const badge = page.locator('.nav-item', { hasText: 'Inbox' }).locator('.nav-badge')
  await expect(other).toBeVisible()
  const everything = await tabs.getByRole('tab').allTextContents()
  const unread = Number(await badge.textContent())

  // Even a populated, selected tab disappears immediately. One of the
  // two Important messages in the fixture is unread.
  await other.click()
  const pause = page.getByRole('button', { name: 'Pause inbox' })
  const resume = page.getByRole('button', { name: 'Resume inbox' })
  await expect(pause).toHaveText('Pause')
  await pause.click()
  await expect(resume).toBeVisible()
  await expect(resume).toHaveText('Resume')
  await expect(tabs.getByRole('tab')).toHaveCount(1)
  await expect(important).toHaveAttribute('aria-selected', 'true')
  await expect(badge).toHaveText('1')

  // A saved pause predating all fixture mail must not announce a held count.
  await page.evaluate(() => {
    const key = 'cookie:inbox-pause'
    const pauses = JSON.parse(localStorage.getItem(key))
    for (const id of Object.keys(pauses)) pauses[id].at = '2020-01-01T00:00:00.000Z'
    localStorage.setItem(key, JSON.stringify(pauses))
  })
  await page.reload()
  const status = page.locator('.ni-inbox-actions').getByRole('status')
  await expect(status).toHaveText('Paused')
  await expect(page.getByText(/^\d+ held$/)).toHaveCount(0)
  await expect(important).toBeVisible()
  await expect(other).toHaveCount(0)
  await expect(badge).toHaveText('1')
  expect(Number(await badge.textContent())).toBeLessThan(unread)

  await expect(resume).toHaveText('Resume')
  await resume.click()
  await expect(pause).toHaveText('Pause')
  await expect(other).toBeVisible()
  await expect(tabs.getByRole('tab')).toHaveText(everything)
  await expect(badge).toHaveText(String(unread))
  await expect(status).toHaveText('')
})
