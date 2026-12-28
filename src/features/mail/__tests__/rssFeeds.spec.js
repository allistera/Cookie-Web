import { describe, expect, it } from 'vitest'
import { safeFeedLink, startOfTodayIso, validFeedInputUrl } from '../rssFeeds'

describe('rssFeeds helpers', () => {
  it('validates https feed URLs without credentials', () => {
    expect(validFeedInputUrl(' https://blog.example/rss.xml ')).toBe('https://blog.example/rss.xml')
    expect(validFeedInputUrl('http://blog.example/rss.xml')).toBeNull()
    expect(validFeedInputUrl('https://user:pass@blog.example/rss.xml')).toBeNull()
    expect(validFeedInputUrl('not a url')).toBeNull()
    expect(validFeedInputUrl('')).toBeNull()
  })

  it('allows only safe external http(s) links', () => {
    expect(safeFeedLink('https://blog.example/post')).toBe('https://blog.example/post')
    expect(safeFeedLink('http://blog.example/post')).toBe('http://blog.example/post')
    expect(safeFeedLink('javascript:alert(1)')).toBeNull()
    expect(safeFeedLink('data:text/html,hi')).toBeNull()
    expect(safeFeedLink('')).toBeNull()
  })

  it('computes the viewer local start-of-day timestamp', () => {
    const now = new Date(2026, 11, 28, 15, 45)
    expect(startOfTodayIso(now)).toBe(new Date(2026, 11, 28, 0, 0, 0, 0).toISOString())
  })
})
