import { expect, test } from './workerFixtures.js'
import { MESSAGES_API_URL } from '../src/lib/apiWorkers.js'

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
