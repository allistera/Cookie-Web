import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setAuth0Client } from '../../auth0-client'
import { cookieLinkRoute, createLinkChips, fetchOutgoingLinks } from '../documentLinkStatus'

setAuth0Client({ getAccessTokenSilently: async () => 't' })

const DOC = '11111111-2222-4333-8444-555555555555'
const OTHER = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const EMAIL = 'ffffffff-0000-4111-8222-333333333333'

function respond(links) {
  fetch.mockResolvedValue({ ok: true, json: async () => ({ links }) })
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('fetchOutgoingLinks', () => {
  it('asks for the document and keys each link by type and id', async () => {
    respond([
      { type: 'task', id: 't 1', date: null, exists: true, projectId: 'p1' },
      { type: 'document', id: OTHER, date: null, exists: false, projectId: null },
    ])
    const links = await fetchOutgoingLinks(DOC)
    const [url, options] = fetch.mock.calls[0]
    expect(url).toMatch(new RegExp(`/documents/links\\?document=${DOC}$`))
    expect(options.headers.Authorization).toBe('Bearer t')
    expect(links).toEqual(
      new Map([
        ['task:t 1', { exists: true, projectId: 'p1' }],
        [`document:${OTHER}`, { exists: false, projectId: null }],
      ]),
    )
  })

  it('returns an empty map on an error status, a network error or a malformed body', async () => {
    fetch.mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({}) })
    expect((await fetchOutgoingLinks(DOC)).size).toBe(0)
    fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect((await fetchOutgoingLinks(DOC)).size).toBe(0)
    fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ links: 'nope' }) })
    expect((await fetchOutgoingLinks(DOC)).size).toBe(0)
    fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ links: [null, 4] }) })
    expect((await fetchOutgoingLinks(DOC)).size).toBe(0)
  })
})

describe('cookieLinkRoute', () => {
  const present = { exists: true, projectId: null }

  it('routes documents, emails and events to their own hrefs', () => {
    expect(cookieLinkRoute({ type: 'document', id: OTHER, date: null }, present)).toBe(
      `/documents/${OTHER}`,
    )
    expect(cookieLinkRoute({ type: 'email', id: EMAIL, date: null }, present)).toBe(
      `/inbox?open=${EMAIL}`,
    )
    expect(cookieLinkRoute({ type: 'event', id: 'g/1 2', date: '2026-12-24' }, present)).toBe(
      '/calendar?date=2026-12-24&event=g%2F1%202',
    )
  })

  it('opens a task in its current project, or the Inbox when it has none', () => {
    const task = { type: 'task', id: 't/1', date: null }
    expect(cookieLinkRoute(task, { exists: true, projectId: 'p9' })).toEqual({
      path: '/tasks',
      query: { project: 'p9', task: 't/1' },
    })
    expect(cookieLinkRoute(task, present)).toEqual({
      path: '/tasks',
      query: { project: 'inbox', task: 't/1' },
    })
  })

  it('treats a link with no known status as existing', () => {
    expect(cookieLinkRoute({ type: 'document', id: OTHER, date: null }, undefined)).toBe(
      `/documents/${OTHER}`,
    )
    // No status: the project is unknown, so none is sent.
    expect(cookieLinkRoute({ type: 'task', id: 't', date: null })).toEqual({
      path: '/tasks',
      query: { task: 't' },
    })
  })

  it('gives null for a deleted target', () => {
    const gone = { exists: false, projectId: null }
    for (const parsed of [
      { type: 'document', id: OTHER, date: null },
      { type: 'email', id: EMAIL, date: null },
      { type: 'task', id: 't', date: null },
      { type: 'event', id: 'e', date: '2026-12-24' },
    ]) {
      expect(cookieLinkRoute(parsed, gone)).toBeNull()
    }
  })
})

describe('createLinkChips', () => {
  function setup(links = []) {
    respond(links)
    const holder = document.createElement('div')
    holder.innerHTML = `
      <p><a href="/documents/${OTHER}">Gone doc</a>
      <a href="/tasks?task=t1">Task</a>
      <a href="/inbox?open=${EMAIL}">Mail</a>
      <a href="https://example.com/">External</a></p>`
    document.body.append(holder)
    const router = { push: vi.fn() }
    const notify = vi.fn()
    const chips = createLinkChips({
      documentId: DOC,
      holder,
      ready: Promise.resolve(),
      router,
      notify,
    })
    const anchor = (text) => [...holder.querySelectorAll('a')].find((a) => a.textContent === text)
    return { holder, router, notify, chips, anchor }
  }

  function click(chips, target, init = {}, type = 'click') {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init })
    Object.defineProperty(event, 'target', { value: target })
    chips.click(event)
    return event
  }

  const LINKS = [
    { type: 'document', id: OTHER, date: null, exists: false, projectId: null },
    { type: 'task', id: 't1', date: null, exists: true, projectId: 'p2' },
  ]

  it('marks chips whose target is gone once the editor is ready', async () => {
    const { anchor } = setup(LINKS)
    await vi.waitFor(() =>
      expect(anchor('Gone doc').classList.contains('cookie-link-missing')).toBe(true),
    )
    expect(anchor('Task').classList.contains('cookie-link-missing')).toBe(false)
    expect(anchor('Mail').classList.contains('cookie-link-missing')).toBe(false)
  })

  it('opens a chip in the app on a plain click, with the task in its project', async () => {
    const { chips, anchor, router } = setup(LINKS)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve))
    const event = click(chips, anchor('Task').firstChild)
    expect(event.defaultPrevented).toBe(true)
    expect(router.push).toHaveBeenCalledWith({
      path: '/tasks',
      query: { project: 'p2', task: 't1' },
    })
    click(chips, anchor('Mail'))
    expect(router.push).toHaveBeenLastCalledWith(`/inbox?open=${EMAIL}`)
  })

  it('shows a toast instead of navigating for a deleted target', async () => {
    const { chips, anchor, router, notify } = setup(LINKS)
    await vi.waitFor(() =>
      expect(anchor('Gone doc').classList.contains('cookie-link-missing')).toBe(true),
    )
    const event = click(chips, anchor('Gone doc'))
    expect(event.defaultPrevented).toBe(true)
    expect(notify).toHaveBeenCalledWith('This item no longer exists')
    expect(router.push).not.toHaveBeenCalled()
    click(chips, anchor('Gone doc'), { metaKey: true })
    expect(notify).toHaveBeenCalledTimes(2)
  })

  it('opens a new tab on a Ctrl, Cmd or middle click', async () => {
    const open = vi.fn()
    vi.stubGlobal('open', open)
    const { chips, anchor, router } = setup(LINKS)
    await new Promise((resolve) => setTimeout(resolve))
    expect(click(chips, anchor('Task'), { ctrlKey: true }).defaultPrevented).toBe(true)
    click(chips, anchor('Mail'), { metaKey: true })
    click(chips, anchor('Mail'), { button: 1 }, 'auxclick')
    expect(open.mock.calls).toEqual([
      ['/tasks?task=t1', '_blank', 'noopener'],
      [`/inbox?open=${EMAIL}`, '_blank', 'noopener'],
      [`/inbox?open=${EMAIL}`, '_blank', 'noopener'],
    ])
    expect(router.push).not.toHaveBeenCalled()
    // A right click (auxclick button 2) keeps the browser's own menu.
    expect(click(chips, anchor('Mail'), { button: 2 }, 'auxclick').defaultPrevented).toBe(false)
  })

  it('blocks the middle-press paste on Cookie chips only', async () => {
    const { chips, anchor, holder } = setup(LINKS)
    const press = (target, button, type = 'mousedown') => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button })
      Object.defineProperty(event, 'target', { value: target })
      chips.mousedown(event)
      return event
    }
    expect(press(anchor('Task').firstChild, 1).defaultPrevented).toBe(true)
    expect(press(anchor('Mail'), 1).defaultPrevented).toBe(true)
    expect(press(anchor('Mail'), 0).defaultPrevented).toBe(false)
    expect(press(anchor('External'), 1).defaultPrevented).toBe(false)
    expect(press(holder.querySelector('p'), 1).defaultPrevented).toBe(false)
    // The listener is really attached on the holder, in the capture phase.
    const real = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 1 })
    anchor('Mail').dispatchEvent(real)
    expect(real.defaultPrevented).toBe(true)
    // mouseup is blocked too, for browsers that paste on release.
    const up = new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 1 })
    anchor('Mail').dispatchEvent(up)
    expect(up.defaultPrevented).toBe(true)
    const plainUp = new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 1 })
    anchor('External').dispatchEvent(plainUp)
    expect(plainUp.defaultPrevented).toBe(false)
  })

  it('leaves external links and plain text alone', async () => {
    const { chips, anchor, holder, router, notify } = setup(LINKS)
    expect(click(chips, anchor('External')).defaultPrevented).toBe(false)
    expect(click(chips, holder.querySelector('p')).defaultPrevented).toBe(false)
    expect(router.push).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
  })

  it('treats chips as existing when the status request fails', async () => {
    fetch.mockRejectedValue(new TypeError('Failed to fetch'))
    const holder = document.createElement('div')
    holder.innerHTML = `<a href="/documents/${OTHER}">Doc</a>`
    const router = { push: vi.fn() }
    const chips = createLinkChips({
      documentId: DOC,
      holder,
      ready: Promise.resolve(),
      router,
      notify: vi.fn(),
    })
    await new Promise((resolve) => setTimeout(resolve))
    expect(holder.querySelector('.cookie-link-missing')).toBeNull()
    click(chips, holder.querySelector('a'))
    expect(router.push).toHaveBeenCalledWith(`/documents/${OTHER}`)
  })

  it('marks nothing once disposed', async () => {
    let resolveReady
    respond(LINKS)
    const holder = document.createElement('div')
    holder.innerHTML = `<a href="/documents/${OTHER}">Doc</a>`
    const chips = createLinkChips({
      documentId: DOC,
      holder,
      ready: new Promise((resolve) => (resolveReady = resolve)),
      router: { push: vi.fn() },
      notify: vi.fn(),
    })
    chips.dispose()
    resolveReady()
    await new Promise((resolve) => setTimeout(resolve))
    expect(holder.querySelector('.cookie-link-missing')).toBeNull()
  })
})
