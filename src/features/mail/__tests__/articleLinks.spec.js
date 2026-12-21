import { describe, expect, it } from 'vitest'
import { articleLinks, articleUrl } from '../articleLinks'

describe('articles offered for Read Later', () => {
  it('keeps the headline, query and fragment of repeated links, including linked images', () => {
    const url = 'https://daily.example/long-read?a=1&b=2#part-2'
    expect(
      articleLinks({
        html: `
      <a href="${url}"><img src="cid:image"></a>
      <a href="https://daily.example/long-read?a=1&amp;b=2#part-2">A <b>long</b>   read</a>
      <a href="${url}">Read more</a>
      <a href="https://daily.example/pictures"><img alt="Photo essay"></a>
      <a href="https://daily.example/prefs">Manage your preferences</a>
      <a href="https://daily.example/unsubscribe?id=x">Leave</a>
      <a href="mailto:test@example.org">Reply</a>
      <a href="javascript:alert(1)">Unsafe</a>
      <a href="/news">Relative</a>`,
      }),
    ).toEqual([
      { url, title: 'A long read', host: 'daily.example' },
      { url: 'https://daily.example/pictures', title: 'Photo essay', host: 'daily.example' },
    ])
  })

  it('finds links in plain text without appending sentence punctuation', () => {
    expect(
      articleLinks({
        text: 'The sky: https://news.example/sky.\nUnsubscribe: https://mail.example/prefs\nhttp://news.example/archive',
      }),
    ).toEqual([
      { title: 'The sky', url: 'https://news.example/sky', host: 'news.example' },
      {
        title: 'http://news.example/archive',
        url: 'http://news.example/archive',
        host: 'news.example',
      },
    ])
  })

  it('disambiguates repeated Read more links under separate headlines', () => {
    const html =
      '<h2>First story</h2><a href="https://news.example/one">Read more</a>' +
      '<h2>Second story</h2><a href="https://news.example/two">Read more →</a>'
    expect(articleLinks({ html }).map((link) => link.title)).toEqual([
      'First story',
      'Second story',
    ])
    expect(
      articleLinks({ html: '<p>Text only</p>', text: 'https://news.example/One_(film)' }).at(0)
        ?.url,
    ).toBe('https://news.example/One_(film)')
  })

  it('checks saved URLs again before rendering them', () => {
    for (const raw of [
      'javascript:evil()',
      'file:///path',
      'data:text/plain,x',
      'https://host@other.example',
      '/inbox',
      'https://example.org/' + 'a'.repeat(8192),
    ]) {
      expect(articleUrl(raw)).toBeNull()
    }
  })
})
