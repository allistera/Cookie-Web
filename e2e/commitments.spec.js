import { expect, test } from './workerFixtures.js'
import { EMAILS_API_URL, MESSAGES_API_URL } from '../src/lib/apiWorkers.js'

test('mail separates promises and suggests a reviewable reply to an overdue refund', async ({
  page,
}) => {
  await page.goto('/inbox')
  await page.getByRole('link', { name: 'Commitments' }).click()
  await expect(page).toHaveURL(/\/commitments$/)
  const overdue = page.getByRole('region', { name: 'Potentially overdue' })
  await expect(overdue).toContainText('Amelia Chen')
  await expect(page.getByRole('region', { name: 'You promised' })).toContainText('James Miller')
  await expect(page.getByRole('region', { name: 'Waiting on others' })).toContainText('No deadline')
  await page.getByRole('button', { name: 'Check mail' }).click()
  await expect(page.getByText('Up to date.', { exact: true })).toBeVisible()
  await overdue.getByRole('button', { name: 'Draft follow-up' }).click()
  const draft = page.locator('#composerToast')
  await expect(draft.locator('.composer-subject-inline')).toHaveValue(
    'Re: Return confirmation · Order #1842',
  )
  await expect(draft.locator('.composer-to-inline')).toHaveValue('amelia@example.com')
  await expect(draft.locator('.composer-editor')).toContainText(
    'Could you let me know where things stand?',
  )
  await expect(overdue).toBeVisible()
})

test('opening a promise on a fresh visit loads the inbox without adding the source to it', async ({
  page,
}) => {
  await page.goto('/commitments')
  await page.getByRole('button', { name: 'Design proposal' }).click()
  // The sent message is absent from the incoming page. It must stay open
  // while that page loads, and remain available if put in the dock.
  const inboxRow = page.locator('.ni-row', { hasText: 'City Construction' })
  await expect(inboxRow).toBeAttached()
  const reader = page.locator('.ni-reader')
  await expect(reader.locator('.ni-reader-subject')).toContainText('Design proposal')
  await reader.getByRole('button', { name: 'Minimise to a tab' }).click()
  await expect(inboxRow).toBeVisible()
  await expect(page.locator('.ni-row', { hasText: 'Design proposal' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Design proposal', exact: true }).click()
  await expect(reader.locator('.ni-reader-subject')).toContainText('Design proposal')
  await page.keyboard.press('Escape')
  await expect(reader).toBeHidden()
  await expect(inboxRow).toBeVisible()
})

test('a docked commitment reopens after reload without storing the message body', async ({
  page,
}) => {
  await page.goto('/commitments')
  await page.getByRole('button', { name: 'Design proposal' }).click()
  await page.getByRole('button', { name: 'Minimise to a tab' }).click()
  const tab = page.getByRole('button', { name: 'Design proposal', exact: true })
  await expect(tab).toBeVisible()
  const savedTabs = () =>
    page.evaluate(() =>
      Object.keys(localStorage)
        .filter((key) => key.startsWith('cookie.dockTabs.'))
        .map((key) => localStorage.getItem(key))
        .join(''),
    )
  await expect.poll(savedTabs).toContain('Design proposal')
  expect(await savedTabs()).not.toContain('proposal by Friday')
  await page.reload()
  await tab.click()
  await expect(page.locator('.ni-reader')).toContainText("I'll send you the proposal by Friday.")
})

const readerActions = {
  Done: (reader) => reader.getByRole('button', { name: 'Done', exact: true }).click(),
  'Report spam': async (reader) => {
    await reader.getByRole('button', { name: 'More actions' }).click()
    await reader.getByRole('menuitemcheckbox', { name: 'Report spam' }).click()
  },
  Snooze: async (reader) => {
    await reader.getByRole('button', { name: 'Snooze' }).click()
    await reader.getByRole('menuitem', { name: /Tomorrow/ }).click()
  },
}

for (const [action, perform] of Object.entries(readerActions)) {
  test(`${action} on a linked commitment leaves unrelated inbox mail closed`, async ({ page }) => {
    await page.goto('/commitments')
    await page.getByRole('button', { name: /Return confirmation/ }).click()
    await expect(page.locator('.ni-row', { hasText: 'City Construction' })).toBeAttached()
    const reader = page.locator('.ni-reader')
    await perform(reader)
    await expect(reader).toBeHidden()
    await expect(page.locator('.ni-row', { hasText: 'City Construction' })).toBeVisible()
  })
}

test('the first follow-up includes the signature even when preferences arrive late', async ({
  page,
}) => {
  const preferences = Promise.withResolvers()
  await page.route(`${EMAILS_API_URL}/emails/compose-preferences`, async (route) => {
    await preferences.promise
    await route.fulfill({
      json: { revision: 1, signatureHtml: '<p>Saved signature</p>', snippets: [] },
    })
  })
  await page.goto('/commitments')
  await page.getByRole('button', { name: 'Draft follow-up' }).click()
  preferences.resolve()
  const editor = page.locator('#composerToast .composer-editor')
  await expect(editor).toContainText('Could you let me know where things stand?')
  await expect(editor.getByText('Saved signature', { exact: true })).toHaveCount(1)
})

test('a failed scan cannot be retried while a status change is saving', async ({ page }) => {
  const save = Promise.withResolvers()
  await page.goto('/commitments')
  const overdue = page.getByRole('region', { name: 'Potentially overdue' })
  await expect(overdue).toBeVisible()
  await page.route(`${MESSAGES_API_URL}/messages/commitments`, async (route) => {
    if (route.request().method() === 'POST') return route.fulfill({ status: 503, json: {} })
    if (route.request().method() === 'PATCH') await save.promise
    await route.fallback()
  })
  await page.getByRole('button', { name: 'Check mail' }).click()
  const retry = page.getByRole('button', { name: 'Try again' })
  await expect(retry).toBeEnabled()
  await overdue.getByRole('button', { name: 'Mark done' }).click()
  await expect(retry).toBeDisabled()
  save.resolve()
  await expect(retry).toBeEnabled()
  await expect(overdue).toBeHidden()
  await page.unroute(`${MESSAGES_API_URL}/messages/commitments`)
  await retry.click()
  await expect(page.getByText('Up to date.', { exact: true })).toBeVisible()
  await expect(overdue).toBeHidden()
})

test('manual completion and dismissal survive reload and can be reopened', async ({ page }) => {
  await page.goto('/commitments')
  await page
    .getByRole('region', { name: 'Potentially overdue' })
    .getByRole('button', { name: 'Mark done' })
    .click()
  await page
    .getByRole('region', { name: 'You promised' })
    .getByRole('button', { name: 'Dismiss' })
    .click()
  await expect(page.getByRole('button', { name: 'Open · 1' })).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: 'History' }).click()
  await expect(page.getByRole('region', { name: 'Dismissed' })).toContainText('James Miller')
  await page
    .getByRole('region', { name: 'Completed' })
    .getByRole('button', { name: 'Reopen' })
    .click()
  await page.getByRole('button', { name: 'Open · 2' }).click()
  await page.getByRole('button', { name: /Return confirmation/ }).click()
  await expect(page).toHaveURL(/\/inbox$/)
  await expect(
    page.getByText("I'll get that refund processed tomorrow.", { exact: true }).first(),
  ).toBeVisible()
})

test('load failures can be retried and are distinct from an empty list', async ({ page }) => {
  await page.route(
    `${MESSAGES_API_URL}/messages/commitments`,
    (route) => route.fulfill({ status: 503, json: {} }),
    { times: 1 },
  )
  await page.goto('/commitments')
  await expect(page.getByRole('alert')).toContainText('Could not load commitments')
  await page.route(`${MESSAGES_API_URL}/messages/commitments`, (route) =>
    route.fulfill({ json: { commitments: [] } }),
  )
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByText(/No open commitments/)).toBeVisible()
})

test('the follow-up draft and Send control fit on a narrow phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/commitments')
  await page.getByRole('button', { name: 'Draft follow-up' }).click()
  const draft = page.locator('#composerToast')
  await expect(draft).toBeInViewport({ ratio: 0.99 })
  await expect(draft.getByRole('button', { name: 'Send', exact: true })).toBeInViewport({
    ratio: 1,
  })
})
