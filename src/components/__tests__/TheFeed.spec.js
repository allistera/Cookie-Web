import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import TheFeed from '../TheFeed.vue'
import EmailBody from '../EmailBody.vue'
import { useToastStore } from '../../stores/toasts'
import { useInboxStore } from '../../stores/inbox'
import { useSendersStore } from '../../stores/senders'
import { setAuth0Client } from '../../auth0-client'

setAuth0Client(null)

const newsletter = (id, extra = {}) => ({
  id,
  sender: 'Daily Bites',
  address: 'newsletter@example.com',
  subject: `Issue ${id}`,
  snippet: 'This week',
  date: '9:42 am',
  unread: false,
  isArchived: false,
  ...extra,
})

const body = (text) => ({ html: null, text, thread: [], attachments: [] })

let store
let lookup

function mountFeed(emails, showsImages = () => false) {
  return mount(TheFeed, {
    props: { emails, showsImages },
    slots: { default: '<p class="after-posts">After the posts</p>' },
  })
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ items: [], nextCursor: null })),
  )
  store = useInboxStore()
  lookup = vi.spyOn(useSendersStore(), 'lookup').mockResolvedValue(true)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('TheFeed', () => {
  it('checks each incoming post with one shared contact lookup', async () => {
    const pending = Promise.withResolvers()
    fetch.mockImplementation(async (url) =>
      url.endsWith('/messages/contacts')
        ? pending.promise
        : Response.json({ items: [], nextCursor: null }),
    )
    vi.spyOn(store, 'fetchMessageBody').mockResolvedValue(body('This week'))
    const wrapper = mountFeed([newsletter('one'), newsletter('two')])
    await flushPromises()
    await vi.dynamicImportSettled()
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('/messages/contacts'))).toHaveLength(1)
    pending.resolve(
      Response.json({
        contacts: [{ name: 'Daily Bites', address: 'editor@bites.example', familiar: true }],
      }),
    )
    await flushPromises()
    expect(wrapper.findAll('.impersonation-guard')).toHaveLength(2)
    wrapper.unmount()
  })

  it('shows each newsletter as a post with its content open', async () => {
    const fetchBody = vi
      .spyOn(store, 'fetchMessageBody')
      .mockImplementation(async (id) => body(`The whole of ${id}`))
    useSendersStore().known['known@example.com'] = 'accepted'
    const wrapper = mountFeed([
      newsletter('one', { unread: true }),
      newsletter('two', { isArchived: true, address: 'Known@Example.com' }),
    ])
    expect(wrapper.findAll('[role="status"]')).toHaveLength(2)
    await flushPromises()

    const posts = wrapper.findAll('.feed-post')
    expect(posts.map((post) => post.get('h2').text())).toEqual(['Issue one', 'Issue two'])
    expect(posts[0].get('.feed-post-meta').text()).toContain('Daily Bites')
    expect(posts[0].get('.feed-post-meta').text()).toContain('9:42 am')
    expect(posts[0].text()).toContain('The whole of one')
    expect(posts[1].text()).toContain('The whole of two')
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    expect(fetchBody.mock.calls).toEqual([['one'], ['two']])
    // Only a sender whose decision is not known yet is asked about.
    expect(lookup.mock.calls).toEqual([['newsletter@example.com']])

    // Unread and done show on the post; a done post offers no Done button.
    expect(posts[0].find('[aria-label="Unread"]').exists()).toBe(true)
    expect(posts[1].find('[aria-label="Unread"]').exists()).toBe(false)
    expect(posts[0].find('.feed-post-done').exists()).toBe(false)
    expect(posts[1].get('.feed-post-done').text()).toBe('Done')
    expect(posts[1].find('[title="Done"]').exists()).toBe(false)
    expect(wrapper.get('.after-posts').text()).toBe('After the posts')
  })

  it('opens a post in the reader from its title and marks it done', async () => {
    vi.spyOn(store, 'fetchMessageBody').mockResolvedValue(body('Text'))
    const emails = [newsletter('one')]
    const wrapper = mountFeed(emails)
    await flushPromises()

    await wrapper.get('.feed-post-open').trigger('click')
    expect(wrapper.emitted('open')).toEqual([[emails[0]]])
    await wrapper.get('[aria-label="Mark Issue one done"]').trigger('click')
    expect(wrapper.emitted('done')).toEqual([[emails[0]]])
  })

  it('applies the image rule per post and passes on keys pressed inside a body', async () => {
    vi.spyOn(store, 'fetchMessageBody').mockResolvedValue(body('Text'))
    const wrapper = mountFeed(
      [newsletter('trusted'), newsletter('unknown')],
      (email) => email.id === 'trusted',
    )
    await flushPromises()

    const bodies = wrapper.findAllComponents(EmailBody)
    expect(bodies.map((component) => component.props('showImages'))).toEqual([true, false])
    const press = new KeyboardEvent('keydown', { key: 'd' })
    bodies[0].vm.$emit('keydown', press)
    expect(wrapper.emitted('keydown')).toEqual([[press]])
  })

  it('offers to try again when a post fails to load', async () => {
    const fetchBody = vi.spyOn(store, 'fetchMessageBody').mockResolvedValueOnce(null)
    const wrapper = mountFeed([newsletter('one')])
    await flushPromises()
    expect(wrapper.get('.feed-post-status').text()).toContain("Couldn't load this newsletter.")

    fetchBody.mockResolvedValue(body('Second time lucky'))
    await wrapper.get('.feed-post-status button').trigger('click')
    await flushPromises()
    expect(wrapper.find('.feed-post-status').exists()).toBe(false)
    expect(wrapper.text()).toContain('Second time lucky')
  })

  it('loads the posts a longer list adds, without asking again for the others', async () => {
    const fetchBody = vi
      .spyOn(store, 'fetchMessageBody')
      .mockImplementation(async (id) => body(`The whole of ${id}`))
    const wrapper = mountFeed([newsletter('one')])
    await flushPromises()

    await wrapper.setProps({ emails: [newsletter('one'), newsletter('two')] })
    await flushPromises()
    expect(fetchBody.mock.calls).toEqual([['one'], ['two']])
    expect(wrapper.text()).toContain('The whole of two')
  })

  it('loads a post only as it nears the visible part of the feed', async () => {
    let observer
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback, options) {
          this.callback = callback
          this.options = options
          this.observed = []
          observer = this
        }
        observe(element) {
          this.observed.push(element)
        }
        unobserve(element) {
          this.observed = this.observed.filter((candidate) => candidate !== element)
        }
        disconnect() {
          this.observed = []
        }
      },
    )
    const fetchBody = vi
      .spyOn(store, 'fetchMessageBody')
      .mockImplementation(async (id) => body(`The whole of ${id}`))
    const wrapper = mountFeed([newsletter('one'), newsletter('two')])
    await flushPromises()
    expect(fetchBody).not.toHaveBeenCalled()
    expect(observer.options.root).toBe(wrapper.element)
    expect(observer.observed.map((element) => element.dataset.postId)).toEqual(['one', 'two'])

    observer.callback([
      { isIntersecting: true, target: observer.observed[0] },
      { isIntersecting: false, target: observer.observed[1] },
    ])
    await flushPromises()
    expect(fetchBody.mock.calls).toEqual([['one']])
    expect(observer.observed.map((element) => element.dataset.postId)).toEqual(['two'])
    expect(wrapper.findAll('.feed-post')[0].text()).toContain('The whole of one')
    expect(wrapper.findAll('[role="status"]')).toHaveLength(1)
  })
})

describe('Read Later', () => {
  const item = {
    id: 'save-1',
    messageId: 'one',
    url: '',
    title: '',
    sender: 'Daily Bites',
    subject: 'Issue one',
    savedAt: '2026-03-01T10:00:00Z',
  }
  beforeEach(() => {
    store.contactsLoaded = true
    vi.spyOn(store, 'fetchMessageBody').mockResolvedValue(body('This week'))
  })

  it('retries a failed list and leaves bookmarks untouched on a failed write', async () => {
    let readLaterCalls = 0
    fetch.mockImplementation(async (url, init = {}) => {
      if (url.includes('/messages/feed-items')) return Response.json({ items: [] })
      if (url.includes('/messages/read-later')) {
        if (init.method === 'POST' || init.method === 'DELETE') {
          return new Response(null, { status: 500 })
        }
        readLaterCalls += 1
        if (readLaterCalls === 1) return new Response(null, { status: 503 })
        if (readLaterCalls === 2) return Response.json({ items: [], nextCursor: null })
        return Response.json({ items: [item], nextCursor: null })
      }
      return Response.json({ items: [], nextCursor: null })
    })
    const wrapper = mountFeed([newsletter('one')])
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Couldn’t load Read Later')
    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    const save = wrapper.get('.feed-bookmarks .save')
    expect(save.attributes('disabled')).toBeUndefined()
    await save.trigger('click')
    await flushPromises()
    expect(save.attributes('aria-pressed')).toBe('false')
    expect(useToastStore().toasts.at(-1).message).toContain('Could not save')
    await wrapper.setProps({ savedOnly: true })
    await flushPromises()
    await wrapper.get('.reading-list .ni-reader-btn').trigger('click')
    await flushPromises()
    expect(wrapper.get('.reading-list').text()).toContain('Issue one')
    expect(useToastStore().toasts.at(-1).message).toContain('Could not remove')
    wrapper.unmount()
  })

  it('refreshes the new view after an in-flight save and never posts twice', async () => {
    const pending = Promise.withResolvers()
    let readLaterGets = 0
    fetch.mockImplementation(async (url, init = {}) => {
      if (url.includes('/messages/feed-items')) return Response.json({ items: [] })
      if (url.includes('/messages/read-later') && init.method === 'POST') return pending.promise
      if (url.includes('/messages/read-later')) {
        readLaterGets += 1
        return readLaterGets === 1
          ? Response.json({ items: [], nextCursor: null })
          : Response.json({ items: [item], nextCursor: null })
      }
      return Response.json({ items: [], nextCursor: null })
    })
    const wrapper = mountFeed([newsletter('one')])
    await flushPromises()
    const save = wrapper.get('.feed-bookmarks .save')
    await save.trigger('click')
    await save.trigger('click')
    await wrapper.setProps({ savedOnly: true })
    pending.resolve(Response.json({ item }))
    await flushPromises()
    expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
    expect(wrapper.findAll('.reading-list li')).toHaveLength(1)
    expect(wrapper.get('.reading-list').text()).toContain('Issue one')
    wrapper.unmount()
  })

  it('ignores a stale Today response, loads older saves, and aborts on leaving', async () => {
    const pending = Promise.withResolvers()
    let firstReadLaterSignal
    fetch.mockImplementation(async (url, init = {}) => {
      if (url.includes('/messages/feed-items')) return Response.json({ items: [] })
      if (url.includes('/messages/read-later')) {
        if (!firstReadLaterSignal) {
          firstReadLaterSignal = init.signal
          return pending.promise
        }
        if (url.includes('cursor=older')) {
          return Response.json({
            items: [
              { ...item, id: 'save-2', url: 'https://news.example/read', title: 'The article' },
            ],
            nextCursor: null,
          })
        }
        return Response.json({ items: [item], nextCursor: 'older' })
      }
      return Response.json({ items: [], nextCursor: null })
    })
    const wrapper = mountFeed([newsletter('one')])
    await flushPromises()
    await wrapper.setProps({ savedOnly: true })
    await flushPromises()
    expect(firstReadLaterSignal.aborted).toBe(true)
    pending.resolve(Response.json({ items: [], nextCursor: null }))
    await flushPromises()
    expect(wrapper.get('.reading-list').text()).toContain('Issue one')
    await wrapper.get('.ni-load-more').trigger('click')
    await flushPromises()
    expect(fetch.mock.calls.some(([url]) => url.includes('cursor=older'))).toBe(true)
    expect(wrapper.findAll('.reading-list li')).toHaveLength(2)
    expect(wrapper.find('.ni-load-more').exists()).toBe(false)
    const lastReadLaterCall = fetch.mock.calls.findLast(([url]) =>
      url.includes('/messages/read-later'),
    )
    wrapper.unmount()
    expect(lastReadLaterCall[1].signal.aborted).toBe(true)
  })
})

describe('Followed RSS posts', () => {
  const rssItem = (id, extra = {}) => ({
    id,
    feedId: 'feed-1',
    feedTitle: 'Engineering Log',
    siteUrl: 'https://eng.example/',
    url: `https://eng.example/${id}`,
    title: `Post ${id}`,
    author: 'Alex',
    summary: 'Short summary',
    contentHtml: `<p>Body of ${id}</p>`,
    publishedAt: '2026-12-28T10:00:00.000Z',
    isRead: false,
    isDone: false,
    ...extra,
  })

  it('shows RSS posts beside newsletters newest first and marks a post done', async () => {
    vi.spyOn(store, 'fetchMessageBody').mockResolvedValue(body('Newsletter body'))
    fetch.mockImplementation(async (url, init = {}) => {
      if (url.includes('/messages/feed-items') && init.method === 'PATCH') {
        return Response.json({ item: rssItem('new', { isDone: true, isRead: true }) })
      }
      if (url.includes('/messages/feed-items')) {
        return Response.json({
          items: [
            rssItem('new', { publishedAt: '2026-12-28T10:00:00.000Z' }),
            rssItem('old', { publishedAt: '2026-12-28T07:00:00.000Z', isDone: true, isRead: true }),
          ],
        })
      }
      return Response.json({ items: [], nextCursor: null })
    })

    const wrapper = mountFeed([newsletter('mid', { sentAt: '2026-12-28T08:30:00.000Z' })])
    await flushPromises()

    const posts = wrapper.findAll('.feed-post')
    expect(posts.map((post) => post.get('h2').text())).toEqual([
      'Post new',
      'Issue mid',
      'Post old',
    ])
    expect(posts[0].get('a.feed-post-open').attributes('href')).toBe('https://eng.example/new')
    expect(posts[0].text()).toContain('Engineering Log')
    expect(posts[0].text()).toContain('RSS')

    await posts[0].get('[aria-label="Mark Post new done"]').trigger('click')
    await flushPromises()
    expect(posts[0].get('.feed-post-done').text()).toBe('Done')
    expect(posts[0].find('[aria-label="Mark Post new done"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('filters between all items, newsletters only, and RSS posts only', async () => {
    vi.spyOn(store, 'fetchMessageBody').mockResolvedValue(body('Newsletter body'))
    fetch.mockImplementation(async (url) =>
      url.includes('/messages/feed-items')
        ? Response.json({ items: [rssItem('one')] })
        : Response.json({ items: [], nextCursor: null }),
    )
    const wrapper = mountFeed([newsletter('mail-1', { sentAt: '2026-12-28T09:00:00.000Z' })])
    await flushPromises()

    const filterBtn = (label) =>
      wrapper.findAll('.feed-filter-btn').find((button) => button.text() === label)

    expect(wrapper.findAll('.feed-post')).toHaveLength(2)
    expect(filterBtn('All').attributes('aria-pressed')).toBe('true')

    await filterBtn('Newsletters').trigger('click')
    expect(filterBtn('Newsletters').attributes('aria-pressed')).toBe('true')
    expect(wrapper.findAll('.feed-post').map((post) => post.get('h2').text())).toEqual([
      'Issue mail-1',
    ])

    await filterBtn('RSS').trigger('click')
    expect(filterBtn('RSS').attributes('aria-pressed')).toBe('true')
    expect(wrapper.findAll('.feed-post').map((post) => post.get('h2').text())).toEqual(['Post one'])
    expect(wrapper.find('.after-posts').exists()).toBe(false)

    await filterBtn('All').trigger('click')
    expect(wrapper.findAll('.feed-post')).toHaveLength(2)
    expect(wrapper.find('.after-posts').exists()).toBe(true)
    wrapper.unmount()
  })

  it('shows an empty message when filtering to RSS with no posts today', async () => {
    fetch.mockImplementation(async () => Response.json({ items: [], nextCursor: null }))
    const wrapper = mountFeed([newsletter('mail-1')])
    await flushPromises()

    const rssBtn = wrapper.findAll('.feed-filter-btn').find((button) => button.text() === 'RSS')
    await rssBtn.trigger('click')
    expect(wrapper.get('.feed-rss-empty').text()).toBe('No RSS posts today.')
    expect(wrapper.findAll('.feed-post')).toHaveLength(0)
    expect(wrapper.find('.after-posts').exists()).toBe(false)
    wrapper.unmount()
  })

  it('shows a retry message when loading followed sites fails', async () => {
    fetch.mockImplementation(async (url) =>
      url.includes('/messages/feed-items')
        ? new Response(null, { status: 503 })
        : Response.json({ items: [], nextCursor: null }),
    )
    const wrapper = mountFeed([])
    await flushPromises()
    expect(wrapper.get('.feed-rss-error').text()).toContain('Couldn’t load followed sites.')

    fetch.mockImplementation(async (url) =>
      url.includes('/messages/feed-items')
        ? Response.json({ items: [rssItem('retry')] })
        : Response.json({ items: [], nextCursor: null }),
    )
    await wrapper.get('.feed-rss-error button').trigger('click')
    await flushPromises()
    expect(wrapper.find('.feed-rss-error').exists()).toBe(false)
    expect(wrapper.text()).toContain('Post retry')
    wrapper.unmount()
  })
})
