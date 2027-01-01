import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setAuth0Client } from '../../../auth0-client'
import { fetchMentions } from '../documentMentions'

setAuth0Client({ getAccessTokenSilently: async () => 't' })

const mention = { documentId: 'd1', title: 'Plan', emoji: '📄', updatedAt: '2026-12-01T00:00:00Z' }

describe('fetchMentions', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn())
  })
  afterEach(() => vi.unstubAllGlobals())

  it('encodes the type and id and returns the mentions', async () => {
    fetch.mockResolvedValue({ ok: true, json: async () => ({ mentions: [mention] }) })
    const result = await fetchMentions('event', 'a b/c?d')
    expect(result).toEqual([mention])
    const [url, options] = fetch.mock.calls[0]
    expect(url).toMatch(/\/documents\/links\?type=event&id=a\+b%2Fc%3Fd$/)
    expect(options.headers.Authorization).toBe('Bearer t')
  })

  it('returns [] on an error status', async () => {
    fetch.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) })
    expect(await fetchMentions('task', '1')).toEqual([])
  })

  it('returns [] on a network error or malformed body', async () => {
    fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect(await fetchMentions('task', '1')).toEqual([])
    fetch.mockResolvedValueOnce({ ok: true, json: async () => ({}) })
    expect(await fetchMentions('task', '1')).toEqual([])
  })

  it('passes the abort signal through', async () => {
    fetch.mockResolvedValue({ ok: true, json: async () => ({ mentions: [] }) })
    const controller = new AbortController()
    await fetchMentions('email', 'x', { signal: controller.signal })
    expect(fetch.mock.calls[0][1].signal.aborted).toBe(false)
    controller.abort()
    expect(fetch.mock.calls[0][1].signal.aborted).toBe(true)
  })
})
