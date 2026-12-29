import { expect, test } from './workerFixtures.js'
import { SEARCH_API_URL } from '../src/lib/apiWorkers.js'

test('the four places stay reachable from Settings and wrap on small screens', async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' })
  await page.goto('/settings/account')
  const header = page.locator('.app-header')
  const places = header.getByRole('navigation', { name: 'Primary' })
  await expect(places.getByRole('link')).toHaveText(['Today', 'Mail', 'Plan', 'Automations'])
  for (const width of [1280, 375, 840, 960, 1600]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(header).toBeVisible()
    const bounds = await header.locator('a, button, input').evaluateAll((elements) =>
      elements.map((element) => {
        const { x, right, width, height } = element.getBoundingClientRect()
        return { x, right, width, height }
      }),
    )
    for (const box of bounds) {
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.right).toBeLessThanOrEqual(width)
      expect(box.width).toBeGreaterThanOrEqual(44)
      expect(box.height).toBeGreaterThanOrEqual(44)
    }
    await testInfo.attach(`top-bar-${width}`, {
      body: await header.screenshot(),
      contentType: 'image/png',
    })
  }
  await places.getByRole('link', { name: 'Plan' }).click()
  await expect(page).toHaveURL(/\/plan$/)
  await expect(places.getByRole('link', { name: 'Plan' })).toHaveAttribute('aria-current', 'page')
  for (const key of ['Control+k', 'Meta+k']) {
    await page.keyboard.press(key)
    await expect(page.getByRole('searchbox', { name: 'Search' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: 'Find or create anything' })).toBeHidden()
  }
  await page.setViewportSize({ width: 1280, height: 800 })
  await places.getByRole('link', { name: 'Today' }).click()
  await expect(page).toHaveURL(/\/today$/)
  await expect(places.getByRole('link', { name: 'Today' })).toHaveAttribute('aria-current', 'page')
  await page.mouse.move(0, 0)
  await testInfo.attach('today-header', {
    body: await header.screenshot(),
    contentType: 'image/png',
  })
})

test('returning from Settings leaves Compose accessible under the pointer', async ({ page }) => {
  await page.goto('/settings/account')
  await page.getByRole('link', { name: 'Back to app' }).click()
  await expect(page).toHaveURL(/\/inbox$/)
  await expect(page.getByRole('button', { name: 'Switch Cookie app' })).toBeVisible()
  await page.getByRole('link', { name: 'Cookie Email home' }).hover()
  await expect(page.getByRole('menuitem', { name: 'Tasks' })).toBeHidden()
  await page.locator('.compose-btn').click()
  await expect(page.locator('#composerToast')).toBeVisible()
})

test('Spaces lists saved spaces, closes on dismissal or selection and creates a named space', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 375, height: 812 })
  let space = { id: 'notes', title: 'Travel notes', icon: 'ms:work', items: [], revision: 1 }
  await page.route(`${SEARCH_API_URL}/spaces`, async (route) => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON()
      space = { ...body, id: 'new-notes', revision: 1 }
      return route.fulfill({ status: 201, json: space })
    }
    return route.fulfill({ json: { spaces: [space] } })
  })
  await page.route(`${SEARCH_API_URL}/spaces/*`, (route) => route.fulfill({ json: space }))
  await page.goto('/inbox')
  const button = page.getByRole('button', { name: 'Spaces', exact: true })
  const menu = page.getByRole('group', { name: 'Your spaces' })
  await expect(button).toHaveAttribute('title', 'Spaces')
  await button.click()
  await expect(menu.getByRole('link')).toHaveText(['Travel notes', 'New space'])
  const bounds = await menu.boundingBox()
  expect(bounds.x).toBeGreaterThanOrEqual(0)
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(375)
  await testInfo.attach('spaces-menu', {
    body: await menu.screenshot(),
    contentType: 'image/png',
  })
  await page.keyboard.press('Tab')
  await expect(menu.getByRole('link').first()).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(button).toBeFocused()
  await button.click()
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await expect(menu).toBeHidden()
  await expect(page.getByRole('searchbox', { name: 'Search' })).toBeFocused()
  await page.keyboard.press('Escape')
  await button.click()
  await menu.getByRole('link', { name: 'Travel notes' }).click()
  await expect(page).toHaveURL(/\/spaces\/notes$/)
  await expect(menu).toBeHidden()
  await expect(page.getByRole('heading', { name: 'Travel notes' })).toBeVisible()
  await button.click()
  await menu.getByRole('link', { name: 'New space' }).click()
  await expect(menu).toBeHidden()
  const submit = page.getByRole('button', { name: 'Create space' })
  await expect(submit).toBeDisabled()
  await page.getByLabel('Space name', { exact: true }).fill('  Studio  ')
  await submit.click()
  await expect(page).toHaveURL(/\/spaces\/new-notes$/)
  await expect(page.getByRole('heading', { name: 'Studio' })).toBeVisible()
  expect(space.items).toEqual([])
  expect(space.title).toBe('Studio')
})
