import { expect, test } from './workerFixtures.js'
import {
  DRAFTS_API_URL,
  EMAILS_API_URL,
  MESSAGES_API_URL,
  SEND_API_URL,
} from '../src/lib/apiWorkers.js'

const email = {
  id: 'booking',
  from_name: 'Maya Patel',
  from_address: 'maya@example.org',
  sent_at: '2026-07-13T10:30:00Z',
  subject: 'Autumn workshop booking',
  priority: 'high',
  is_unread: true,
  ai_preview: 'A preview of the booking.',
}
const other = {
  ...email,
  id: 'report',
  from_name: 'Print studio',
  subject: 'Proofs ready to review',
  sent_at: '2026-07-11T12:00:00Z',
  ai_preview: 'Please check the latest proofs.',
}
const quiet = { ...email, id: 'notice', subject: 'Building information', priority: 'normal' }
const summary =
  'The studio is available for two afternoons in September. The estimate includes setup and equipment. Confirm the dates by Friday to keep the booking.'
const text =
  'Hi Maya,\n\nBoth afternoons work for us. Please keep the room booked and let me know when the final guest list is due.\n\nThanks'
const emailsUrl = EMAILS_API_URL + '/emails?*'

test('Needs you moves through visible mail and marks one message done per keypress', async ({
  page,
}) => {
  const archived = []
  await page.route(emailsUrl, (route) => route.fulfill({ json: { emails: [email, quiet, other] } }))
  await page.route('https://example.org/proofs.jpg', (route) => route.fulfill({ status: 204 }))
  await page.route(MESSAGES_API_URL + '/messages?*', (route) => {
    const id = new URL(route.request().url()).searchParams.get('id')
    return route.fulfill({
      json: {
        id,
        body_html:
          '<p><a href="https://example.org/">View proofs</a></p><img src="https://example.org/proofs.jpg" width="300" height="200" alt="Proofs">',
      },
    })
  })
  await page.route(MESSAGES_API_URL + '/messages', (route) => {
    const change = route.request().postDataJSON()
    if (change.is_archived) archived.push(change.id)
    return route.fulfill({ json: { ok: true } })
  })
  await page.goto('/mail')
  const rows = page.locator('.mail-row')
  const heading = page.locator('#mail-heading')
  await expect(heading).toHaveText(email.subject)
  const images = page.getByRole('button', { name: 'Show images' })
  await expect(images).toBeVisible()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Shift+ArrowDown')
  await expect(heading).toHaveText(email.subject)
  await page.keyboard.press('ArrowDown')
  await expect(heading).toHaveText(other.subject)
  await expect(rows.last()).toHaveAttribute('aria-current', 'true')
  await page.keyboard.press('ArrowDown')
  await expect(heading).toHaveText(other.subject)
  await page.keyboard.press('b')
  await expect(page.getByText('Pinned to the bucket.')).toBeVisible()

  const link = page
    .frameLocator('iframe[title="Email content"]')
    .getByRole('link', { name: 'View proofs' })
  await expect(page.getByText(other.ai_preview)).toBeVisible()
  await link.focus()
  await expect(images).toHaveCount(0)
  await page.keyboard.press('ArrowUp')
  await expect(heading).toHaveText(email.subject)
  await expect(page.getByRole('article')).toBeFocused()
  await page.keyboard.down('d')
  await expect(heading).toHaveText(other.subject)
  await page.keyboard.down('d')
  await page.keyboard.up('d')
  await expect(rows).toHaveCount(1)
  await expect.poll(() => archived).toEqual([email.id])

  await link.focus()
  await page.keyboard.press('d')
  await expect(page.getByRole('heading', { name: 'No emails in your inbox.' })).toBeVisible()
  await expect.poll(() => archived).toEqual([email.id, other.id])
})

test('Mail shows key points above the full message, retains edits and sends only on click', async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await page.clock.setFixedTime(new Date(2026, 6, 14, 11))
  await page.setViewportSize({ width: 1280, height: 800 })
  const sends = []
  const changes = []
  let draft = {
    id: 'd1',
    replyToMessageId: email.id,
    to: email.from_address,
    subject: 'Re: ' + email.subject,
    text,
    attachments: [],
  }
  await page.route(emailsUrl, (route) => route.fulfill({ json: { emails: [email, quiet, other] } }))
  await page.route(MESSAGES_API_URL + '/messages?*', (route) => {
    const id = new URL(route.request().url()).searchParams.get('id')
    return route.fulfill({
      json: {
        id,
        body_text: 'This is the original message.',
        thread_id: 'thread-' + id,
        thread_summary: id === email.id ? summary : null,
      },
    })
  })
  await page.route(MESSAGES_API_URL + '/messages', (route) => {
    changes.push(route.request().postDataJSON())
    return route.fulfill({ json: { ok: true } })
  })
  await page.route(DRAFTS_API_URL + '/drafts**', (route) => {
    const request = route.request()
    if (request.method() === 'DELETE') {
      draft = null
      return route.fulfill({ status: 204 })
    }
    if (request.method() === 'PATCH') {
      draft = { ...draft, ...request.postDataJSON() }
      return route.fulfill({
        json: { draft: { id: draft.id, updatedAt: new Date().toISOString() } },
      })
    }
    if (request.url().endsWith('/d1')) return route.fulfill({ json: { draft } })
    return route.fulfill({
      json: {
        drafts: draft
          ? [{ id: draft.id, replyToMessageId: draft.replyToMessageId, isSummary: true }]
          : [],
      },
    })
  })
  await page.route(SEND_API_URL + '/send', (route) => {
    sends.push(route.request().postDataJSON())
    return route.fulfill({ json: { id: 'sent' } })
  })
  await page.goto('/today')
  await page
    .getByRole('navigation', { name: 'Primary' })
    .getByRole('link', { name: 'Mail' })
    .click()
  await expect(page).toHaveURL(/\/mail$/)
  await expect(page.locator('#app-navigation')).toHaveCount(0)
  const folders = page.getByRole('navigation', { name: 'Mail folders' })
  await expect(folders.getByRole('link')).toHaveText(['Needs you', 'Feed', 'Paper trail', 'Inbox'])
  const rows = page.locator('.mail-row')
  await expect(rows).toHaveCount(2)
  await expect(page.getByRole('heading', { name: email.subject })).toBeVisible()
  const points = page.locator('.key-points')
  await expect(points.getByRole('heading', { name: 'Key points' })).toBeVisible()
  await expect(points.getByRole('listitem')).toHaveCount(3)
  const original = page.getByText('This is the original message.')
  await expect(original).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open conversation' })).toBeVisible()
  const editor = page.getByRole('textbox', { name: 'Reply', exact: true })
  await expect(editor).toContainText('Both afternoons work')
  expect(changes).toHaveLength(0)
  await page.mouse.move(0, 0)
  for (const width of [1280, 375, 1600]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 800 })
    const group = await points.boundingBox()
    expect((await original.boundingBox()).y).toBeGreaterThanOrEqual(group.y + group.height)
    expect(
      await page.locator('.mail-view').evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true)
    expect(
      await page.locator('.mail-header').evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true)
    await testInfo.attach('mail-' + width, {
      body: await page.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    })
  }
  await editor.fill('Please hold the room for both afternoons.')
  await editor.press('Control+End')
  await editor.press('ArrowDown')
  await editor.press('d')
  await expect(editor).toContainText('afternoons.d')
  await expect(rows).toHaveCount(2)
  await editor.press('Backspace')
  await expect.poll(() => draft.text).toContain('Please hold the room')
  await rows.last().press('Enter')
  await expect(editor).toHaveCount(0)
  await expect(page.getByText(other.ai_preview)).toBeVisible()
  await expect(page.getByRole('article')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(rows.last()).toBeFocused()
  await rows.first().click()
  await expect(editor).toContainText('Please hold the room')
  expect(sends).toHaveLength(0)
  await page.getByRole('button', { name: 'Send reply' }).click()
  await expect(page.locator('.toast', { hasText: 'Reply sent.' })).toBeVisible()
  expect(sends).toHaveLength(1)
  expect(sends[0].text).toContain('Please hold the room')
  expect(sends[0].replyToMessageId).toBe(email.id)
  await expect(editor).toHaveCount(0)
  await page.getByRole('button', { name: 'Archive', exact: true }).click()
  await expect(rows).toHaveCount(1)
  await expect(page.getByRole('heading', { name: other.subject })).toBeVisible()
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(rows).toHaveCount(2)
})

test('Feed includes today’s newsletters and RSS, Paper trail loads its label, Inbox opens full inbox', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date(2026, 6, 14, 11))
  await page.route(emailsUrl, (route) => {
    const label = new URL(route.request().url()).searchParams.get('label')
    const emails =
      label === 'Newsletters'
        ? [
            {
              ...quiet,
              id: 'issue',
              subject: 'Daily issue',
              sent_at: '2026-07-14T07:00:00Z',
              is_archived: true,
            },
            { ...quiet, id: 'previous', subject: 'Previous issue' },
            {
              ...quiet,
              id: 'outgoing',
              subject: 'Sent issue',
              sent_at: '2026-07-14T09:00:00Z',
              is_sent: true,
            },
          ]
        : label === 'Paper Trail'
          ? [{ ...quiet, id: 'receipt', subject: 'Studio receipt' }]
          : [quiet]
    return route.fulfill({ json: { emails } })
  })
  await page.route(MESSAGES_API_URL + '/messages?*', (route) =>
    route.fulfill({ json: { body_text: 'Full email text' } }),
  )
  await page.route(MESSAGES_API_URL + '/messages/feed-items?*', (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: 'one',
            feedTitle: 'Design weekly',
            title: 'The studio visit',
            summary: 'Behind the scenes.',
            publishedAt: '2026-07-14T08:00:00Z',
            url: 'https://example.org/post',
          },
        ],
      },
    }),
  )
  await page.goto('/mail')
  await expect(page.getByRole('heading', { name: 'No emails in your inbox.' })).toBeVisible()
  await expect(
    page.getByText('Nothing to do here but nap. New mail that needs you will show up on its own.'),
  ).toBeVisible()
  await expect(
    page.getByRole('img', { name: 'A cookie in a nightcap, asleep in an open envelope' }),
  ).toBeVisible()
  await page.getByRole('link', { name: 'Feed', exact: true }).click()
  const rows = page.locator('.mail-row')
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText('The studio visit')
  await expect(rows.last()).toContainText('Daily issue')
  await rows.first().click()
  await expect(page.getByRole('button', { name: 'Read the full post' })).toBeVisible()
  await expect(page.locator('.mail-body')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Open original' })).toHaveAttribute(
    'href',
    'https://example.org/post',
  )
  await rows.last().click()
  await expect(page.locator('.key-points')).toContainText(quiet.ai_preview)
  await expect(page.locator('.mail-body')).toContainText('Full email text')
  await page.getByRole('link', { name: 'Paper trail' }).click()
  await expect(rows).toHaveCount(1)
  await expect(page.getByRole('heading', { name: 'Studio receipt' })).toBeVisible()
  await expect(page.locator('.key-points')).toContainText(quiet.ai_preview)
  await expect(page.locator('.mail-body')).toContainText('Full email text')
  const options = page.getByLabel('More mail options')
  await options.click()
  await expect(page.locator('.mail-options').getByRole('link', { name: 'All mail' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(options).toBeFocused()
  await page
    .getByRole('navigation', { name: 'Mail folders' })
    .getByRole('link', { name: 'Inbox' })
    .click()
  await expect(page).toHaveURL(/\/mail\/inbox$/)
})

test('Mail distinguishes a slow or unavailable inbox from an empty one and retries', async ({
  page,
}) => {
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  await page.route(emailsUrl, (route) => route.fulfill({ json: { emails: [] } }))
  await page.route(
    emailsUrl,
    async (route) => {
      await gate
      await route.fulfill({ status: 503, json: { error: 'Unavailable' } })
    },
    { times: 1 },
  )
  await page.goto('/mail')
  await expect(page.getByText('Loading mail…')).toBeVisible()
  release()
  await expect(page.getByText('Couldn’t load emails.', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'No emails in your inbox.' })).toBeVisible()
})
