import { SEND_API_URL } from '../src/lib/apiWorkers.js'
import { expect, test } from './workerFixtures.js'

// A tab loaded before a deploy (21 Dec 2026): the reply's send code is a
// chunk the new deployment no longer has, and the SPA rewrite answers its URL
// with index.html. Pressing Send must not reload the page away from the
// reply; the reply is kept, and after Reload it is back and goes once.
const SEND_CHUNK = /\/(assets\/mailSending-[\w-]+|src\/features\/mail\/mailSending)\.js(\?|$)/

test('a reply from a tab older than the deploy is kept, then sent once after Reload', async ({
  page,
}) => {
  const sends = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url() === `${SEND_API_URL}/send`) {
      sends.push(request)
    }
  })
  await page.addInitScript(() => localStorage.setItem('cookie.replyCoverage.off', '1'))
  await page.goto('/inbox')

  // The deploy lands after the app has loaded.
  const indexHtml = await (await page.request.get('/')).text()
  await page.route(SEND_CHUNK, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: indexHtml }),
  )
  await page.evaluate(() => {
    window.__sameDocument = true
  })

  await page.getByText('Revised Floor Plan - Natural Light adjustments', { exact: true }).click()
  await page.locator('.ni-reader-footer .ni-pill-btn').first().click()
  // The send code is fetched as the reply opens, so the news comes now.
  await expect(
    page.locator('.toast', {
      hasText: 'Cookie was updated. Reload before sending — your reply will be kept.',
    }),
  ).toBeVisible()
  const reply = page.locator('.ni-reply-box')
  await reply.locator('.composer-editor').click()
  await page.keyboard.type('Thanks, Tuesday works for us.')
  await reply.locator('.ni-reply-footer .btn-primary').click()

  const notice = page.locator('.toast', {
    hasText: 'Cookie was updated, so your reply was not sent. Reload to send it — it is kept.',
  })
  await expect(notice).toBeVisible()
  // Same page, reply still there, nothing sent.
  expect(await page.evaluate(() => window.__sameDocument)).toBe(true)
  await expect(reply.locator('.composer-editor')).toHaveText('Thanks, Tuesday works for us.')
  expect(sends).toHaveLength(0)

  // Reloading picks up the current deployment, whose chunks are all there.
  await page.unroute(SEND_CHUNK)
  await Promise.all([
    page.waitForEvent('load'),
    notice.getByRole('button', { name: 'Reload' }).click(),
  ])
  expect(await page.evaluate(() => window.__sameDocument)).toBeUndefined()

  await expect(reply.locator('.composer-editor')).toHaveText('Thanks, Tuesday works for us.')
  await reply.locator('.ni-reply-footer .btn-primary').click()
  await expect(page.locator('.toast', { hasText: 'Reply sent.' })).toBeVisible()
  expect(sends).toHaveLength(1)
  expect(sends[0].postDataJSON().text).toContain('Thanks, Tuesday works for us.')
})

test('an email from a tab older than the deploy comes back after Reload and goes once', async ({
  page,
}) => {
  const sends = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url() === `${SEND_API_URL}/send`) {
      sends.push(request)
    }
  })
  await page.goto('/inbox')
  const indexHtml = await (await page.request.get('/')).text()
  await page.route(SEND_CHUNK, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: indexHtml }),
  )
  await page.evaluate(() => {
    window.__sameDocument = true
  })

  const composer = page.locator('#composerToast')
  await page.locator('.compose-btn').click()
  await composer.locator('.composer-to-inline').fill('mary.brown@gmail.com')
  await composer.locator('.composer-subject-inline').fill('Tuesday')
  await composer.locator('.composer-editor').fill('Tuesday at ten works for me.')
  await composer.locator('.composer-send-btn-split').click()

  // After the undo countdown the send code is missing: the email comes back.
  const notice = page.locator('.toast', {
    hasText: 'Cookie was updated, so your email was not sent. Reload to try again — it is kept.',
  })
  await expect(notice).toBeVisible({ timeout: 15_000 })
  expect(await page.evaluate(() => window.__sameDocument)).toBe(true)
  await expect(composer.locator('.composer-editor')).toContainText('Tuesday at ten')
  expect(sends).toHaveLength(0)

  await page.unroute(SEND_CHUNK)
  await Promise.all([
    page.waitForEvent('load'),
    notice.getByRole('button', { name: 'Reload' }).click(),
  ])
  expect(await page.evaluate(() => window.__sameDocument)).toBeUndefined()

  // Its window tab opens the saved email; one Send sends it once.
  const dock = page.getByRole('navigation', { name: 'Open windows' })
  await dock.getByRole('button', { name: 'Tuesday', exact: true }).click()
  await expect(composer.locator('.composer-editor')).toContainText('Tuesday at ten')
  await composer.locator('.composer-send-btn-split').click()
  await expect(page.locator('.toast', { hasText: 'Email sent.' })).toBeVisible({
    timeout: 15_000,
  })
  expect(sends).toHaveLength(1)
})
