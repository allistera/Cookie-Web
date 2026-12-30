import { expect, test } from './workerFixtures.js'
import { SEARCH_API_URL } from '../src/lib/apiWorkers.js'

const shortcuts = [
  'Email',
  'Task',
  'Event',
  'Automation',
  'Documents',
  'Starred',
  'Commitments',
  'People',
  'Spaces',
  'Timeline',
  'Labels',
  'Sent',
  'All mail',
  'Documents',
  'Projects',
  'Pause inbox',
  'Settings',
]
const overlay = (page) => page.getByRole('dialog', { name: 'Find or create anything' })
async function openSearch(page) {
  await page.locator('.search-trigger').click()
  const dialog = overlay(page)
  await expect(dialog.getByRole('searchbox')).toBeFocused()
  return dialog
}

test('Search opens above Settings and keeps the keyboard inside until dismissed', async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' })
  await page.goto('/settings/account')
  const dialog = await openSearch(page)
  const input = dialog.getByRole('searchbox')
  await expect(dialog.getByRole('heading')).toHaveText(['Create', 'Go to', 'Do'])
  await expect(dialog.locator('.choices button')).toHaveText(shortcuts)
  await page.mouse.move(0, 0)
  for (const width of [1280, 375, 1600]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 800 })
    await expect(dialog).toBeVisible()
    expect(
      await dialog.evaluate(
        (el) =>
          el.clientWidth === window.innerWidth &&
          el.clientHeight === window.innerHeight &&
          el.scrollWidth <= el.clientWidth,
      ),
    ).toBe(true)
    expect(
      await dialog
        .locator('button,input')
        .evaluateAll((els) => els.every((el) => el.offsetHeight >= 44 && el.offsetWidth >= 44)),
    ).toBe(true)
    await testInfo.attach('search-' + width, {
      body: await page.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    })
  }
  await input.press('Shift+Tab')
  await expect(dialog.getByRole('button', { name: 'Settings', exact: true })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(input).toBeFocused()
  await input.press('ArrowDown')
  await expect(dialog.getByRole('button', { name: 'Email', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(page.locator('.search-trigger')).toBeFocused()
  await expect(page).toHaveURL(/\/settings\/account$/)
  await page.keyboard.press('Control+k')
  await expect(input).toBeFocused()
  await input.fill('starred')
  await expect(dialog.getByRole('button', { name: 'Starred', exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Task', exact: true })).toBeHidden()
  await input.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/mail\/inbox\?filter=starred$/)
})

test('Search opens the document picker and the library separately by keyboard', async ({
  page,
}) => {
  await page.goto('/today')
  const dialog = await openSearch(page)
  const create = dialog.getByRole('button', { name: 'Create Documents', exact: true })
  const library = dialog.getByRole('button', { name: 'Go to Documents', exact: true })
  await expect(create).toBeVisible()
  await expect(library).toBeVisible()
  await create.press('Enter')
  const picker = page.getByRole('dialog', { name: 'New document' })
  await expect(picker.getByRole('button', { name: /Blank document/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(picker).toBeHidden()

  await page.goto('/today')
  await openSearch(page)
  const input = dialog.getByRole('searchbox')
  await input.fill('documents')
  await expect(create).toHaveText('Create Documents')
  await expect(library).toHaveText('Go to Documents')
  await input.press('ArrowDown')
  await expect(create).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(library).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/documents$/)
  await expect(page.getByRole('heading', { name: 'Documents', exact: true })).toBeVisible()
  await expect(picker).toBeHidden()
})

test('matches mail, tasks and events, and keeps the full results page available', async ({
  page,
}, testInfo) => {
  await page.goto('/today')
  await page.route(SEARCH_API_URL + '/search?**', async (route) => {
    const q = new URL(route.request().url()).searchParams.get('q')
    await route.fulfill({
      json: {
        query: q,
        results: [
          {
            type: 'email',
            id: 'm1',
            subject: 'Studio availability',
            from_name: 'Bookings',
            sent_at: '2026-03-05T12:00:00Z',
          },
          { type: 'task', id: 't1', content: 'Prepare studio', projectId: 'work' },
          { type: 'event', id: 'e1', date: '2026-03-12', start: '09:30', title: 'Studio visit' },
        ],
        estimatedTotalHits: 3,
      },
    })
  })
  const dialog = await openSearch(page)
  const input = dialog.getByRole('searchbox')
  await input.fill('studio')
  const links = dialog.locator('.result')
  await expect(links).toHaveCount(3)
  await expect(links.nth(0)).toHaveAttribute('href', '/mail/inbox?open=m1&linked=1')
  await expect(links.nth(1)).toHaveAttribute('href', '/plan/tasks?project=work&task=t1')
  await expect(links.nth(2)).toHaveAttribute('href', '/calendar?date=2026-03-12&event=e1')
  await expect(links.nth(2)).toContainText('12 Mar 2026 · 09:30')
  await expect(page).toHaveURL(/\/today$/)
  await testInfo.attach('search-results', {
    body: await page.screenshot({ animations: 'disabled' }),
    contentType: 'image/png',
  })
  await input.press('ArrowDown')
  await expect(links.first()).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(links.nth(1)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(page).toHaveURL(/\/today$/)
  await openSearch(page)
  await dialog.getByRole('button', { name: 'All mail' }).click()
  await expect(page).toHaveURL(/\/search\?q=in:all&scope=mail&mode=keyword$/)
})

test('Search can pause and resume the existing inbox from another screen', async ({ page }) => {
  await page.goto('/mail/inbox')
  await expect(page.locator('.ni-pause-button')).toBeEnabled()
  const dialog = await openSearch(page)
  await dialog.getByRole('button', { name: 'Pause inbox' }).click()
  await expect(page.locator('.ni-pause-button')).toHaveAttribute('aria-label', 'Resume inbox')
  await page
    .getByRole('navigation', { name: 'Primary' })
    .getByRole('link', { name: 'Today' })
    .click()
  await openSearch(page)
  await dialog.getByRole('button', { name: 'Resume inbox' }).click()
  await expect(dialog).toBeHidden()
  await page.goto('/mail/inbox')
  await expect(page.locator('.ni-pause-button')).toHaveAttribute('aria-label', 'Pause inbox')
})

test('Create opens the automation editor, task input, event dialog and email composer', async ({
  page,
}) => {
  await page.goto('/today')
  const dialog = await openSearch(page)
  await dialog.getByRole('button', { name: 'Automation', exact: true }).click()
  await expect(page.locator('.dashboard-page textarea')).toBeFocused()
  await openSearch(page)
  await dialog.getByRole('button', { name: 'Task', exact: true }).click()
  await expect(page.locator('.add-task-row input')).toBeFocused()
  await openSearch(page)
  await dialog.getByRole('button', { name: 'Event', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'New event' })).toBeVisible()
  await page.goto('/today')
  await openSearch(page)
  await dialog.getByRole('button', { name: 'Email', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Close composer' })).toBeVisible()
})
