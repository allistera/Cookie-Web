import { expect, test } from './workerFixtures.js'
import { fixtureEmails } from '../scripts/localApi/fixtures/emails.js'
import { MESSAGES_API_URL } from '../src/lib/apiWorkers.js'

const issue = fixtureEmails().find((email) => email.from_name === 'Netflix')
const subject = issue.subject
const feed = '/mail/inbox?filter=label&label=Newsletters&received=today'
const first = 'Behind the scenes of a nature documentary'
const url = 'https://journal.example/nature?part=1&season=summer'
const article = 'How the soundtrack came together'

test('Read Later keeps articles and newsletters independently after Today empties', async ({
  page,
}) => {
  let today = true
  const changes = []
  page.on('request', (req) => {
    if (req.url() === MESSAGES_API_URL + '/messages' && req.method() === 'PATCH')
      changes.push(req.url())
  })
  await page.route(
    (url) => url.pathname === '/emails' && url.searchParams.get('label') === 'Newsletters',
    (route) =>
      route.fulfill({
        json: {
          emails: today
            ? [{ ...issue, sent_at: new Date().toISOString(), is_unread: true, has_html: true }]
            : [],
          nextCursor: null,
          readReceiptsAvailable: false,
        },
      }),
  )
  await page.route(
    (url) =>
      url.href.startsWith(MESSAGES_API_URL + '/messages?') &&
      url.searchParams.get('id') === issue.id,
    (route) =>
      route.fulfill({
        json: {
          id: issue.id,
          subject,
          body_html: `<h2>The summer film guide</h2>
      <p>Take a closer look at the stories behind the screen.</p>
      <p><a href="${url}">${first}</a></p>
      <p><a href="https://music.example/interview">${article}</a></p>
      <p><a href="https://mail.example/unsubscribe">Unsubscribe</a></p>`,
          body_text: 'The summer film guide',
          unsubscribe: null,
          thread: [],
          attachments: [],
        },
      }),
  )
  const button = (name) => page.getByRole('button', { name, exact: true })
  const save = (name) => button(`Save ${name} to Read Later`)
  const remove = (name) => button(`Remove ${name} from Read Later`)
  const nav = page.getByRole('navigation', { name: 'The Feed' })
  await page.goto(feed)
  await save(subject).click()
  await expect(remove(subject)).toBeEnabled()
  await button('Save article').click()
  await expect(page.locator('.article-options li')).toHaveCount(2)
  await save(first).click()
  await expect(remove(first)).toBeEnabled()
  await expect(save(article)).toBeEnabled()
  await expect(page.locator('.feed-post-unread')).toBeVisible()
  expect(changes).toEqual([])

  await page.reload()
  await expect(remove(subject)).toBeVisible()
  await button('Save article').click()
  await expect(remove(first)).toBeVisible()
  await nav.getByText('Read Later').click()
  await expect(page.locator('.reading-list li')).toHaveCount(2)
  today = false
  await page.reload()
  const link = page.getByRole('link', { name: first })
  await expect(link).toHaveAttribute('href', url)
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(page.locator('.reading-list li').first()).toContainText(first)
  await button(subject).click()
  await expect(page.locator('.ni-reader .ni-reader-subject-text')).toHaveText(subject)
  await page.keyboard.press('Escape')
  await expect(page.locator('.ni-reader')).toHaveCount(0)
  await remove(subject).click()
  await expect(page.locator('.reading-list li')).toHaveCount(1)
  await nav.getByText('Today').click()
  await expect(page.getByText('No newsletters today.')).toBeVisible()
  await nav.getByText('Read Later').click()
  await remove(first).click()
  await expect(page.getByText('Nothing saved yet.')).toBeVisible()
  await page.reload()
  await expect(page.getByText('Nothing saved yet.')).toBeVisible()
})
