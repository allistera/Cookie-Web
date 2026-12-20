import { describe, expect, it } from 'vitest'

import { LINK_TYPES, cookieLinkHref, cookieLinkType, parseCookieLink } from '../documentLinks'
import { convertBlocksToHTML, convertBlocksToMarkdown } from '../documentExport'

const UUID = '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b'

describe('parseCookieLink', () => {
  it('parses the four link shapes', () => {
    expect(parseCookieLink(`/documents/${UUID}`)).toEqual({ type: 'document', id: UUID, date: null })
    expect(parseCookieLink(`/inbox?open=${UUID}`)).toEqual({ type: 'email', id: UUID, date: null })
    expect(parseCookieLink('/tasks?task=abc123')).toEqual({ type: 'task', id: 'abc123', date: null })
    expect(
      parseCookieLink('/calendar?date=2026-12-18&event=google%3Awork%3Aabc%402026-12-18'),
    ).toEqual({ type: 'event', id: 'google:work:abc@2026-12-18', date: '2026-12-18' })
  })

  it.each([
    `https://x.com/documents/${UUID}`,
    `//evil.com/documents/${UUID}`,
    '/documents/not-a-uuid',
    `/documents/${UUID}/extra`,
    '/tasks?task=',
    '/tasks?task=a&next=https://evil',
    '/calendar?event=x',
    '/calendar?date=2026-13-40&event=x',
    '/tasks?task=a%2Fb',
    `/inbox?open=${UUID}#x`,
    '/tasks?task=%E0%A4%A',
    `/tasks?task=${'a'.repeat(513)}`,
    '/tasks?task=a%20b',
    '/tasks?task=a%00b',
    undefined,
    null,
  ])('rejects %s', (href) => {
    expect(parseCookieLink(href)).toBeNull()
  })
})

describe('cookieLinkHref', () => {
  it.each([
    [{ type: 'document', id: UUID }],
    [{ type: 'email', id: UUID }],
    [{ type: 'task', id: 'a:b@c#d' }],
    [{ type: 'event', id: 'google:work:abc@2026-12-18#1', date: '2026-12-18' }],
  ])('round-trips %j', (link) => {
    const parsed = parseCookieLink(cookieLinkHref(link))
    expect(parsed).toEqual({ date: null, ...link })
  })

  it('writes the exact hrefs', () => {
    expect(cookieLinkHref({ type: 'task', id: 'a@b' })).toBe('/tasks?task=a%40b')
    expect(cookieLinkHref({ type: 'event', id: 'x:y', date: '2026-12-18' })).toBe(
      '/calendar?date=2026-12-18&event=x%3Ay',
    )
  })
})

describe('cookieLinkType', () => {
  it('reads the type of a Cookie anchor and ignores others', () => {
    const a = (href) => {
      const el = document.createElement('a')
      el.setAttribute('href', href)
      return el
    }
    expect(cookieLinkType(a('/tasks?task=1'))).toBe('task')
    expect(cookieLinkType(a('https://x.com'))).toBeNull()
    expect(cookieLinkType(document.createElement('a'))).toBeNull()
  })

  it('lists the types', () => {
    expect(LINK_TYPES).toEqual(['document', 'email', 'task', 'event'])
  })
})

describe('export', () => {
  const blocks = [
    { type: 'paragraph', data: { text: 'Met <a href="/tasks?task=1">Ship it</a>' } },
    { type: 'paragraph', data: { text: '<a href="https://x.com">x</a>' } },
  ]

  it('unwraps Cookie links in Markdown', () => {
    const md = convertBlocksToMarkdown(blocks)
    expect(md).toContain('Met Ship it\n')
    expect(md).toContain('<a href="https://x.com">x</a>')
  })

  it('unwraps Cookie links in HTML', () => {
    const html = convertBlocksToHTML(blocks)
    expect(html).toContain('<p>Met Ship it</p>')
    expect(html).not.toContain('/tasks?task=1')
    expect(html).toContain('<a href="https://x.com">x</a>')
  })
})
