import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setAuth0Client } from '../../../auth0-client'
import {
  detectLinkTrigger,
  insertCookieLink,
  linkTriggerAt,
  mergeSuggestions,
} from '../linkAutocomplete'
import { createLinkSuggester } from '../linkSuggestions'

setAuth0Client({ getAccessTokenSilently: async () => 't' })

const DOC_A = '11111111-1111-4111-8111-111111111111'
const DOC_SELF = '22222222-2222-4222-8222-222222222222'
const MAIL = '33333333-3333-4333-8333-333333333333'

describe('detectLinkTrigger', () => {
  it('opens at [[ plus two characters', () => {
    expect(detectLinkTrigger('see [[me')).toEqual({ query: 'me', start: 4 })
  })

  it('needs at least two characters', () => {
    expect(detectLinkTrigger('[[m')).toBeNull()
    expect(detectLinkTrigger('[[')).toBeNull()
    expect(detectLinkTrigger('[[  ')).toBeNull()
    expect(detectLinkTrigger('[[ a')).toBeNull()
  })

  it('closes once ]] is typed', () => {
    expect(detectLinkTrigger('[[me]]')).toBeNull()
    expect(detectLinkTrigger('[[me]')).toEqual({ query: 'me]', start: 0 })
  })

  it('does not span a line break', () => {
    expect(detectLinkTrigger('[[a\nb')).toBeNull()
  })

  it('uses the last [[', () => {
    expect(detectLinkTrigger('[[x]] and [[pro')).toEqual({ query: 'pro', start: 10 })
  })

  it('allows spaces inside the query', () => {
    expect(detectLinkTrigger('[[q4 plan')).toEqual({ query: 'q4 plan', start: 0 })
  })
})

const documentRow = (id, title) => ({ type: 'document', id, title, tags: [], updated_at: 'x' })
const emailRow = {
  type: 'email',
  id: MAIL,
  subject: 'Meeting notes',
  from_name: 'Ana',
  from_address: 'ana@example.com',
  sent_at: '2026-12-18T10:00:00Z',
}
const taskRow = { type: 'task', id: 't1', content: 'Prepare meeting', projectId: 'p1' }
const inboxTaskRow = { type: 'task', id: 't2', content: 'Meet Bob', projectId: null }
const event = (id, date, title, extra = {}) => ({ id, date, title, start: '09:30', ...extra })

describe('mergeSuggestions', () => {
  const today = new Date(2026, 11, 20)

  it('groups document → email → task → event and maps rows', () => {
    const items = mergeSuggestions({
      search: [taskRow, emailRow, documentRow(DOC_A, 'Meeting plan')],
      events: [event('e1:2026-12-21', '2026-12-21', 'Team meeting')],
      query: 'meet',
      excludeDocumentId: DOC_SELF,
      today,
      projectName: (id) => (id === 'p1' ? 'Work' : undefined),
    })
    expect(items.map((item) => item.type)).toEqual(['document', 'email', 'task', 'event'])
    expect(items[0]).toEqual({
      type: 'document',
      id: DOC_A,
      date: null,
      title: 'Meeting plan',
      hint: '',
      projectId: null,
    })
    expect(items[1]).toMatchObject({ type: 'email', id: MAIL, title: 'Meeting notes', date: null })
    expect(items[1].hint).toMatch(/^Ana · /)
    expect(items[2]).toEqual({
      type: 'task',
      id: 't1',
      date: null,
      title: 'Prepare meeting',
      hint: 'Work',
      projectId: 'p1',
    })
    expect(items[3]).toMatchObject({
      type: 'event',
      id: 'e1:2026-12-21',
      date: '2026-12-21',
      title: 'Team meeting',
      projectId: null,
    })
    expect(items[3].hint).toMatch(/09:30$/)
  })

  it('names the Inbox for a task with no project', () => {
    const [item] = mergeSuggestions({ search: [inboxTaskRow], events: [], query: 'meet' })
    expect(item.hint).toBe('Inbox')
  })

  it('excludes the current document', () => {
    const items = mergeSuggestions({
      search: [documentRow(DOC_SELF, 'Me'), documentRow(DOC_A, 'Meeting')],
      events: [],
      query: 'me',
      excludeDocumentId: DOC_SELF,
    })
    expect(items.map((item) => item.id)).toEqual([DOC_A])
  })

  it('matches events by title substring, nearest to today first', () => {
    const items = mergeSuggestions({
      search: [],
      events: [
        event('far', '2027-02-01', 'Standup'),
        event('past', '2026-12-18', 'standup'),
        event('next', '2026-12-21', 'Daily STANDUP'),
        event('other', '2026-12-20', 'Lunch'),
      ],
      query: 'stand',
      today,
    })
    expect(items.map((item) => item.id)).toEqual(['next', 'past', 'far'])
  })

  it('caps at 8 while keeping every group represented', () => {
    const search = Array.from({ length: 8 }, (_, index) =>
      documentRow(`aaaaaaaa-aaaa-4aaa-8aaa-00000000000${index}`, `Doc ${index}`),
    )
    const events = [event('e1', '2026-12-20', 'Doc review'), event('e2', '2026-12-21', 'Doc day')]
    const items = mergeSuggestions({ search, events, query: 'doc', today })
    expect(items).toHaveLength(8)
    expect(items.filter((item) => item.type === 'event')).toHaveLength(2)
    expect(items.at(-1).type).toBe('event')
  })

  it('skips rows it cannot link to', () => {
    const items = mergeSuggestions({
      search: [
        { type: 'document', id: 'not-a-uuid', title: 'X' },
        { type: 'contact', id: 'c' },
      ],
      events: [{ id: 'bad', title: 'Doc', date: 'nope' }],
      query: 'do',
    })
    expect(items).toEqual([])
  })
})

function paragraphBlock(html) {
  document.body.innerHTML = `<div class="ce-block"><div class="ce-block__content"><div class="ce-paragraph cdx-block" contenteditable="true">${html}</div></div></div>`
  return document.querySelector('.ce-paragraph')
}

function placeCaret(node, offset) {
  const range = document.createRange()
  range.setStart(node, offset)
  range.collapse(true)
  const selection = window.getSelection()
  selection.removeAllRanges()
  selection.addRange(range)
  return selection
}

describe('linkTriggerAt', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('finds the trigger in a paragraph', () => {
    const paragraph = paragraphBlock('see [[me')
    const context = linkTriggerAt(placeCaret(paragraph.firstChild, 8))
    expect(context.trigger).toEqual({ query: 'me', start: 4 })
    expect(context.root).toBe(paragraph)
  })

  it('reads across inline markup and stops at a <br>', () => {
    const paragraph = paragraphBlock('a <b>[[pl</b>an')
    expect(linkTriggerAt(placeCaret(paragraph.lastChild, 2)).trigger).toEqual({
      query: 'plan',
      start: 2,
    })
    const broken = paragraphBlock('[[a<br>bc')
    expect(linkTriggerAt(placeCaret(broken.lastChild, 2))).toBeNull()
  })

  it('works in headers and list items', () => {
    document.body.innerHTML = `
      <div class="ce-block"><div class="ce-block__content"><h2 class="ce-header" contenteditable="true">[[pro</h2></div></div>
      <div class="ce-block"><div class="ce-block__content"><ul class="cdx-list"><li class="cdx-list__item"><div class="cdx-list__item-content" contenteditable="true">[[pro</div></li></ul></div></div>`
    const header = document.querySelector('.ce-header')
    const item = document.querySelector('.cdx-list__item-content')
    expect(linkTriggerAt(placeCaret(header.firstChild, 5))?.root).toBe(header)
    expect(linkTriggerAt(placeCaret(item.firstChild, 5))?.root).toBe(item)
  })

  it.each([
    ['code', '<div class="code-block"><pre contenteditable="true">[[pro</pre></div>'],
    ['table', '<div class="univer-sheet"><div contenteditable="true">[[pro</div></div>'],
    [
      'kanban',
      '<div class="kanban"><div class="kanban-task__title" contenteditable="true">[[pro</div><div class="ce-paragraph" contenteditable="true">[[pro</div></div>',
    ],
    ['excalidraw', '<div class="excalidraw-block"><div contenteditable="true">[[pro</div></div>'],
    [
      'toc',
      '<div class="toc-block"><div class="ce-paragraph" contenteditable="true">[[pro</div></div>',
    ],
  ])('never opens inside a %s block', (_name, html) => {
    document.body.innerHTML = `<div class="ce-block"><div class="ce-block__content">${html}</div></div>`
    for (const editable of document.querySelectorAll('[contenteditable]')) {
      expect(linkTriggerAt(placeCaret(editable.firstChild, 5))).toBeNull()
    }
  })

  it('ignores a selection that is not collapsed', () => {
    const paragraph = paragraphBlock('[[meet')
    const range = document.createRange()
    range.setStart(paragraph.firstChild, 2)
    range.setEnd(paragraph.firstChild, 6)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    expect(linkTriggerAt(selection)).toBeNull()
  })
})

describe('insertCookieLink', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('replaces [[query with the link and a space, caret after', () => {
    const paragraph = paragraphBlock('see [[me later')
    const selection = placeCaret(paragraph.firstChild, 8)
    insertCookieLink(
      selection.getRangeAt(0),
      { query: 'me', start: 4 },
      { type: 'document', id: DOC_A, date: null, title: 'Meeting <plan>' },
    )
    const anchor = paragraph.querySelector('a')
    expect(anchor.getAttribute('href')).toBe(`/documents/${DOC_A}`)
    expect(anchor.textContent).toBe('Meeting <plan>')
    expect(paragraph.innerHTML).toBe(
      `see <a href="/documents/${DOC_A}">Meeting &lt;plan&gt;</a>&nbsp; later`,
    )
    const caret = window.getSelection().getRangeAt(0)
    expect(caret.collapsed).toBe(true)
    expect(caret.startContainer.textContent).toBe('\u00a0')
    expect(caret.startOffset).toBe(1)
  })

  it('handles a query split across inline markup and encodes event ids', () => {
    const paragraph = paragraphBlock('x [[st<b>and</b>')
    const bold = paragraph.querySelector('b')
    const selection = placeCaret(bold.firstChild, 3)
    insertCookieLink(
      selection.getRangeAt(0),
      { query: 'stand', start: 2 },
      { type: 'event', id: 'ev 1:2026-12-21', date: '2026-12-21', title: 'Standup' },
    )
    const anchor = paragraph.querySelector('a')
    expect(anchor.getAttribute('href')).toBe('/calendar?date=2026-12-21&event=ev%201%3A2026-12-21')
    expect(paragraph.textContent).toBe('x Standup\u00a0')
    expect(paragraph.textContent).not.toContain('[[')
    expect(paragraph.querySelector('b')).toBeNull()
  })

  it('leaves empty markup elsewhere in the block alone', () => {
    const paragraph = paragraphBlock('<i></i>a [[me<span class="x"></span>')
    const selection = placeCaret(paragraph.childNodes[1], 6)
    insertCookieLink(
      selection.getRangeAt(0),
      { query: 'me', start: 2 },
      { type: 'document', id: DOC_A, date: null, title: 'Meeting' },
    )
    expect(paragraph.querySelector('i')).not.toBeNull()
    expect(paragraph.querySelector('span.x')).not.toBeNull()
    expect(paragraph.querySelector('a').textContent).toBe('Meeting')
  })
})

describe('createLinkSuggester', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 20, 12))
    vi.stubGlobal('fetch', vi.fn())
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  function deferred() {
    let resolve
    const promise = new Promise((done) => {
      resolve = done
    })
    return { promise, resolve }
  }

  const ok = (body) => ({ ok: true, json: async () => body })

  function routeFetch(searchResponses) {
    fetch.mockImplementation((url, { signal } = {}) => {
      if (String(url).includes('/calendar-events')) return Promise.resolve(ok({ events: [] }))
      if (String(url).endsWith('/calendars')) return Promise.resolve(ok({ calendars: [] }))
      const query = new URL(url).searchParams.get('q')
      const pending = searchResponses[query]
      return new Promise((resolve, reject) => {
        signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        )
        pending.promise.then(resolve)
      })
    })
  }

  it('debounces, uses keyword search and fetches the events window once', async () => {
    const meet = deferred()
    routeFetch({ meet })
    const suggester = createLinkSuggester({ excludeDocumentId: DOC_SELF })
    const first = suggester.query('mee')
    const second = suggester.query('meet')
    await vi.advanceTimersByTimeAsync(149)
    expect(fetch).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    meet.resolve(ok({ results: [documentRow(DOC_A, 'Meeting')] }))
    expect(await first).toBeNull()
    expect((await second).map((item) => item.id)).toEqual([DOC_A])

    const urls = fetch.mock.calls.map(([url]) => String(url))
    const search = new URL(urls.find((url) => url.includes('/search')))
    expect(Object.fromEntries(search.searchParams)).toEqual({
      q: 'meet',
      scope: 'all',
      mode: 'keyword',
      limit: '8',
    })
    const events = urls.filter((url) => url.includes('/calendar-events'))
    expect(events).toHaveLength(1)
    expect(events[0]).toContain('from=2026-09-21&to=2027-03-20')

    suggester.query('meet')
    await vi.advanceTimersByTimeAsync(150)
    expect(
      fetch.mock.calls.filter(([url]) => String(url).includes('/calendar-events')),
    ).toHaveLength(1)
    suggester.dispose()
  })

  it('drops a slow response that resolves after a newer query', async () => {
    const me = deferred()
    const mee = deferred()
    routeFetch({ me, mee })
    const suggester = createLinkSuggester({})
    const older = suggester.query('me')
    await vi.advanceTimersByTimeAsync(150)
    const newer = suggester.query('mee')
    await vi.advanceTimersByTimeAsync(150)
    mee.resolve(ok({ results: [documentRow(DOC_A, 'Meeting')] }))
    me.resolve(ok({ results: [documentRow(DOC_SELF, 'Me')] }))
    expect(await older).toBeNull()
    expect((await newer).map((item) => item.id)).toEqual([DOC_A])
  })

  it('finds uploaded files separately by name and shows their type and size', async () => {
    fetch.mockImplementation(async (url) => {
      if (new URL(url).pathname.endsWith('/files')) {
        return ok({
          files: [{ id: DOC_A, name: 'Plan.pdf', size_bytes: 4096, mime_type: 'application/pdf' }],
        })
      }
      return ok({})
    })
    const suggester = createLinkSuggester({})
    const pending = suggester.query('plan')
    await vi.advanceTimersByTimeAsync(150)
    expect(await pending).toMatchObject([
      { type: 'file', id: DOC_A, title: 'Plan.pdf', hint: 'PDF · 4.0 KB' },
    ])
    expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/files?q=plan'))).toBe(true)
    suggester.dispose()
  })

  it('yields nothing once disposed mid-request', async () => {
    const me = deferred()
    routeFetch({ me })
    const suggester = createLinkSuggester({})
    const pending = suggester.query('me')
    await vi.advanceTimersByTimeAsync(150)
    suggester.dispose()
    me.resolve(ok({ results: [documentRow(DOC_A, 'Meeting')] }))
    expect(await pending).toBeNull()
    expect(await suggester.query('mee')).toBeNull()
  })

  it('still offers events when search fails', async () => {
    fetch.mockImplementation((url) => {
      if (String(url).includes('/calendar-events'))
        return Promise.resolve(ok({ events: [event('e1', '2026-12-21', 'Meetup')] }))
      if (String(url).endsWith('/calendars')) return Promise.resolve(ok({ calendars: [] }))
      return Promise.resolve({ ok: false, status: 503, json: async () => ({}) })
    })
    const suggester = createLinkSuggester({})
    const pending = suggester.query('meet')
    await vi.advanceTimersByTimeAsync(150)
    expect((await pending).map((item) => item.id)).toEqual(['e1'])
  })

  it('does not suggest events of subscribed calendars', async () => {
    const onCalendar = (id, calendar, title) => ({ ...event(id, '2026-12-21', title), calendar })
    fetch.mockImplementation((url) => {
      if (String(url).includes('/calendar-events'))
        return Promise.resolve(
          ok({
            events: [
              onCalendar('feed1', 'holidays', 'Meet feed'),
              onCalendar('own1', 'personal', 'Meet own'),
              onCalendar('google:g1', 'google:work', 'Meet google'),
            ],
          }),
        )
      if (String(url).endsWith('/calendars'))
        return Promise.resolve(
          ok({
            calendars: [
              { id: 'holidays', name: 'Holidays', subscriptionUrl: 'https://example.com/a.ics' },
              { id: 'personal', name: 'Personal' },
              { id: 'google:work', name: 'Work', source: 'google' },
            ],
          }),
        )
      return Promise.resolve(ok({ results: [] }))
    })
    const suggester = createLinkSuggester({})
    const pending = suggester.query('meet')
    await vi.advanceTimersByTimeAsync(150)
    expect((await pending).map((item) => item.id)).toEqual(['own1', 'google:g1'])
  })
})
