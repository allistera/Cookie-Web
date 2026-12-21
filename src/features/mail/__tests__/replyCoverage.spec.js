import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setAuth0Client } from '../../../auth0-client'
import { AI_API_URL } from '../../../lib/apiWorkers'
import {
  COVERAGE_TIMEOUT_MS,
  REPLY_COVERAGE_STORAGE_KEY,
  findUnanswered,
  replyCoverageEnabled,
  setReplyCoverageEnabled,
} from '../replyCoverage'
import { markSegments } from '../textMarks'

const REPLY = { replyToMessageId: 'm1', text: 'Thursday works.' }

describe('findUnanswered', () => {
  beforeEach(() => {
    localStorage.clear()
    setAuth0Client({ getAccessTokenSilently: async () => 'token' })
  })
  afterEach(() => {
    setAuth0Client(null)
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  const answer = (value) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => value),
    )

  it('asks Cookie AI about the reply and returns the open questions', async () => {
    answer(Response.json({ unanswered: ['Is the budget OK?'] }))
    expect(await findUnanswered(REPLY)).toEqual(['Is the budget OK?'])
    const [url, options] = fetch.mock.calls[0]
    expect(url).toBe(`${AI_API_URL}/reply-coverage`)
    expect(options.method).toBe('POST')
    expect(options.headers.Authorization).toBe('Bearer token')
    expect(JSON.parse(options.body)).toEqual(REPLY)
  })

  it.each([
    ['a refusal', () => new Response(null, { status: 429 })],
    ['an outage', () => new Response(null, { status: 502 })],
    ['an answer of the wrong shape', () => Response.json({ unanswered: 'all of them' })],
    ['an unreadable answer', () => new Response('<html>')],
  ])('cannot say after %s', async (_name, response) => {
    answer(response())
    expect(await findUnanswered(REPLY)).toBeNull()
  })

  it('cannot say when the request fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    expect(await findUnanswered(REPLY)).toBeNull()
  })

  it('keeps only usable quotes, five at most', async () => {
    answer(Response.json({ unanswered: [null, '', ' ', ' a? ', 'b?', 'c?', 'd?', 'e?', 'f?'] }))
    expect(await findUnanswered(REPLY)).toEqual(['a?', 'b?', 'c?', 'd?', 'e?'])
  })

  it.each([
    ['a message that is not a reply', { ...REPLY, replyToMessageId: null }],
    ['an empty reply', { ...REPLY, text: '  \n' }],
  ])('does not ask about %s', async (_name, reply) => {
    answer(Response.json({ unanswered: ['x'] }))
    expect(await findUnanswered(reply)).toEqual([])
    expect(fetch).not.toHaveBeenCalled()
  })

  it('does not ask once switched off, and asks again when switched back on', async () => {
    answer(Response.json({ unanswered: ['Is the budget OK?'] }))
    setReplyCoverageEnabled(false)
    expect(replyCoverageEnabled()).toBe(false)
    expect(localStorage.getItem(REPLY_COVERAGE_STORAGE_KEY)).toBe('1')
    expect(await findUnanswered(REPLY)).toEqual([])
    expect(fetch).not.toHaveBeenCalled()
    setReplyCoverageEnabled(true)
    expect(await findUnanswered(REPLY)).toHaveLength(1)
  })

  it('gives up when signing the request is what is slow', async () => {
    vi.useFakeTimers()
    setAuth0Client({ getAccessTokenSilently: () => new Promise(() => {}) })
    answer(Response.json({ unanswered: ['x?'] }))
    const pending = findUnanswered(REPLY)
    await vi.advanceTimersByTimeAsync(COVERAGE_TIMEOUT_MS)
    expect(await pending).toBeNull()
  })

  it('gives up on a slow answer so the reply can go', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url, { signal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new DOMException('', 'AbortError')))
          }),
      ),
    )
    const pending = findUnanswered(REPLY)
    await vi.advanceTimersByTimeAsync(COVERAGE_TIMEOUT_MS)
    expect(await pending).toBeNull()
  })
})

describe('markSegments', () => {
  const TEXT = 'Hi Sam,\nCan you do Thursday\nat 3pm? Also, is it “OK”?'

  it('marks a quote however it is spaced, cased or quoted', () => {
    expect(markSegments(TEXT, ['can you do thursday at 3PM?', 'is it "ok"?'])).toEqual([
      { text: 'Hi Sam,\n', index: null },
      { text: 'Can you do Thursday\nat 3pm?', index: 0 },
      { text: ' Also, ', index: null },
      { text: 'is it “OK”?', index: 1 },
    ])
  })

  it.each([
    ['a quote that is not there', ['Will you pay today?']],
    ['a quote too short to place', ['OK?']],
    ['no quotes', []],
  ])('leaves the text whole for %s', (_name, quotes) => {
    expect(markSegments(TEXT, quotes)).toEqual([{ text: TEXT, index: null }])
  })

  it('keeps the first of two quotes that overlap', () => {
    const marked = markSegments(TEXT, ['Can you do Thursday at 3pm?', 'Thursday at 3pm? Also'])
    expect(marked.filter((segment) => segment.index !== null)).toEqual([
      { text: 'Can you do Thursday\nat 3pm?', index: 0 },
    ])
  })
})
