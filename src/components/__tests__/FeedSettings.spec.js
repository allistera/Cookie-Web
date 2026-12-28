import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import FeedSettings from '../FeedSettings.vue'
import { setAuth0Client } from '../../auth0-client'
import { useToastStore } from '../../stores/toasts'

setAuth0Client(null)

const sampleFeed = {
  id: 'feed-1',
  url: 'https://blog.example/feed.xml',
  title: 'Example Blog',
  siteUrl: 'https://blog.example/',
  lastFetchedAt: '2026-12-28T09:00:00.000Z',
  lastError: null,
  createdAt: '2026-12-28T08:00:00.000Z',
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ feeds: [] })),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('FeedSettings', () => {
  it('shows the empty state when no feeds are followed', async () => {
    const wrapper = mount(FeedSettings)
    await flushPromises()
    expect(wrapper.text()).toContain('No RSS feeds followed yet.')
  })

  it('shows validation error for non-https feed URLs without calling the API', async () => {
    const wrapper = mount(FeedSettings)
    await flushPromises()
    fetch.mockClear()

    await wrapper.get('#rss-feed-url').setValue('http://blog.example/rss.xml')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toContain('https://')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('adds, refreshes, and removes a followed RSS feed', async () => {
    const wrapper = mount(FeedSettings)
    await flushPromises()

    fetch.mockResolvedValueOnce(Response.json({ feed: sampleFeed }, { status: 201 }))
    await wrapper.get('#rss-feed-url').setValue('https://blog.example/feed.xml')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(wrapper.text()).toContain('Example Blog')
    expect(wrapper.get('#rss-feed-url').element.value).toBe('')
    expect(useToastStore().toasts.at(-1).message).toContain('Following Example Blog.')

    const refreshed = { ...sampleFeed, lastError: 'Feed responded with status 503' }
    fetch.mockResolvedValueOnce(Response.json({ feed: refreshed }))
    await wrapper.get('[aria-label="Refresh Example Blog"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Last check failed: Feed responded with status 503')

    fetch.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await wrapper.get('[aria-label="Remove Example Blog"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('No RSS feeds followed yet.')
  })

  it('shows a retry control when loading feeds fails', async () => {
    fetch.mockResolvedValueOnce(new Response(null, { status: 500 }))
    const wrapper = mount(FeedSettings)
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Could not load your RSS feeds.')

    fetch.mockResolvedValueOnce(Response.json({ feeds: [sampleFeed] }))
    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Example Blog')
  })
})
