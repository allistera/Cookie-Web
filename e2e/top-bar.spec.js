import { expect, test } from './workerFixtures.js'
import { SEARCH_API_URL } from '../src/lib/apiWorkers.js'

test('the five places stay reachable from Settings and fit on small screens', async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' })
  await page.goto('/settings/account')
  const header = page.locator('.app-header')
  const places = header.getByRole('navigation', { name: 'Primary' })
  await expect(places.getByRole('link')).toHaveText([
    'Today',
    'Mail',
    'Plan',
    'Docs',
    'Automations',
  ])
  const dot = header.locator('.unread-dot')
  await expect(dot).toBeVisible()
  await expect(header.getByRole('status')).toHaveText('Unread email')
  for (const width of [1280, 375, 840, 960, 1600]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(header).toBeVisible()
    const mail = await places.getByRole('link', { name: 'Mail' }).boundingBox()
    const indicator = await dot.boundingBox()
    expect(indicator.x).toBeGreaterThanOrEqual(mail.x)
    expect(indicator.x + indicator.width).toBeLessThan(mail.x + mail.width / 2)
    expect(indicator.y).toBeGreaterThanOrEqual(mail.y)
    expect(indicator.y + indicator.height).toBeLessThan(mail.y + mail.height / 2)
    expect(indicator.width).toBe(indicator.height)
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
  await places.getByRole('link', { name: 'Docs' }).click()
  await expect(page).toHaveURL(/\/documents$/)
  await expect(places.getByRole('link', { name: 'Docs' })).toHaveAttribute('aria-current', 'page')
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
  await expect(page.locator('.left-sidebar, .app-switcher, #app-navigation')).toHaveCount(0)
  await page.getByRole('link', { name: 'Cookie home' }).hover()
  await expect(page.locator('.tools-grid')).toBeHidden()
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

test('old addresses retain filters and selections without restoring app navigation', async ({
  page,
}) => {
  for (const [path, target] of [
    ['/ai-today', '/today'],
    ['/inbox?filter=starred', '/mail/inbox?filter=starred'],
    ['/tasks?project=inbox', '/plan/tasks?project=inbox'],
    ['/tasks/habits', '/plan/tasks/habits'],
    ['/calendar?date=2026-03-12', '/plan/calendar?date=2026-03-12'],
    ['/automations/dashboard', '/automations'],
    ['/subscriptions', '/settings/subscriptions'],
  ]) {
    await page.goto(path)
    await expect(page).toHaveURL(target)
    await expect(page.getByRole('navigation', { name: 'Primary' }).getByRole('link')).toHaveCount(5)
    await expect(
      page.locator('.app-switcher, .left-sidebar, .settings-sidebar, #app-navigation'),
    ).toHaveCount(0)
  }
})

test('Desktop shortcut links work without a visible switcher', async ({ page }) => {
  await page.addInitScript(() => {
    window.__cookieDesktop = {}
  })
  await page.goto('/today')
  const shortcuts = page.locator('a.app-switcher-menu-item')
  await expect(shortcuts).toHaveCount(4)
  for (const [path, target] of [
    ['/inbox', '/today'],
    ['/tasks', '/mail'],
    ['/calendar', '/plan'],
    ['/documents', '/documents'],
  ]) {
    const shortcut = page.locator('a.app-switcher-menu-item[href="' + path + '"]')
    await expect(shortcut).toBeHidden()
    // Same click as the released Desktop preload script.
    await shortcut.evaluate((link) => link.click())
    await expect(page).toHaveURL(target)
  }
  for (const target of ['/today', '/mail', '/plan', '/documents', '/automations']) {
    const navLink = page.locator('.app-header nav a[href="' + target + '"]')
    await navLink.evaluate((link) => link.click())
    await expect(page).toHaveURL(target)
  }
})

test('tools sit above the full inbox with no left column', async ({ page }, testInfo) => {
  await page.goto('/inbox')
  await expect(page.locator('.ni-row').first()).toBeVisible()
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 800 })
    const trigger = page.getByRole('button', { name: 'Folders and labels' })
    await trigger.click()
    const tools = page.locator('.tools-grid')
    const region = await tools.boundingBox()
    const content = await page.locator('.main-content').boundingBox()
    expect(
      await tools
        .locator('button:visible,a:visible')
        .evaluateAll((controls) =>
          controls.every((el) => el.offsetHeight >= 44 && el.offsetWidth >= 44),
        ),
    ).toBe(true)
    expect(content.y).toBeGreaterThanOrEqual(region.y + region.height)
    expect(content.width).toBeGreaterThan(width - 24)
    expect(await tools.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await testInfo.attach('tools-' + width, {
      body: await page.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    })
    await tools.getByRole('link', { name: 'Commitments' }).press('Escape')
    await expect(trigger).toBeFocused()
    await expect(tools).toBeHidden()
  }
})

test('using Account, Search and folder shortcuts leaves the email open', async ({
  page,
}, testInfo) => {
  await page.goto('/inbox')
  await page.locator('.ni-row').first().click()
  const reader = page.locator('.ni-reader-topbar')
  await expect(reader).toBeVisible()
  await page.getByRole('button', { name: 'Account', exact: true }).click()
  await expect(page.locator('.profile-dropdown')).toBeVisible()
  await testInfo.attach('tools-account', {
    body: await page.screenshot({ animations: 'disabled' }),
    contentType: 'image/png',
  })
  await page.keyboard.press('Escape')
  await expect(reader).toBeVisible()
  await page.locator('.search-trigger').click()
  await page.getByRole('searchbox', { name: 'Search' }).fill('project')
  await page
    .getByRole('dialog', { name: 'Find or create anything' })
    .getByRole('button', { name: 'Close', exact: true })
    .click()
  await expect(reader).toBeVisible()
  await page.locator('.tools-toggle').click()
  await page.locator('.tools-grid a').first().press('Escape')
  await expect(page.locator('.tools-grid')).toBeHidden()
  await expect(reader).toBeVisible()
})
