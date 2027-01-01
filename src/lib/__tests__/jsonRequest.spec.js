import { afterEach, describe, expect, it, vi } from 'vitest'

import { setAuth0Client } from '../../auth0-client'
import { api } from '../api'
import { isOnline, noteNetworkSuccess } from '../connectivity'
import { jsonRequest, UNTRACKED } from '../jsonRequest'

function respond(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => {
      if (body === undefined) throw new SyntaxError('Unexpected end of JSON input')
      return body
    },
    blob: async () => new Blob([JSON.stringify(body)]),
    text: async () => String(body),
  }
}

function stubFetch(...responses) {
  const fetchMock = vi.fn()
  for (const response of responses) {
    if (response instanceof Error || response instanceof DOMException)
      fetchMock.mockRejectedValueOnce(response)
    else fetchMock.mockResolvedValueOnce(response)
  }
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
  setAuth0Client(null)
  noteNetworkSuccess()
})

describe('jsonRequest', () => {
  it('sends a JSON body and resolves to the parsed answer', async () => {
    const fetchMock = stubFetch(respond(200, { ok: true }))

    await expect(
      jsonRequest('https://w.test/things', { method: 'POST', body: { a: 1 }, headers: { X: '1' } }),
    ).resolves.toEqual({ ok: true })
    expect(fetchMock).toHaveBeenCalledWith('https://w.test/things', {
      method: 'POST',
      headers: { X: '1' },
      body: '{"a":1}',
      signal: expect.any(AbortSignal),
    })
  })

  it('leaves GET implicit, appends params and passes fetch options through', async () => {
    const fetchMock = stubFetch(respond(200, {}))

    await jsonRequest('https://w.test/things?x=1', {
      headers: {},
      params: { q: 'a b', skip: undefined, none: null, n: 2 },
      cache: 'no-store',
      redirect: 'error',
    })
    expect(fetchMock).toHaveBeenCalledWith('https://w.test/things?x=1&q=a+b&n=2', {
      headers: {},
      cache: 'no-store',
      redirect: 'error',
      signal: expect.any(AbortSignal),
    })
  })

  it('sends FormData and Blob bodies as they are', async () => {
    const fetchMock = stubFetch(respond(200, {}), respond(200, {}))
    const form = new FormData()
    form.append('file', 'x')
    const blob = new Blob(['bytes'])

    await jsonRequest('https://w.test/files', { method: 'POST', body: form })
    await jsonRequest('https://w.test/files', { method: 'PUT', body: blob })
    expect(fetchMock.mock.calls[0][1].body).toBe(form)
    expect(fetchMock.mock.calls[1][1].body).toBe(blob)
  })

  it('resolves a 204 to null and honours the other response types', async () => {
    stubFetch(respond(204), respond(200, 'x'), respond(200, 'hello'), respond(200), respond(200))

    await expect(jsonRequest('https://w.test/a', { method: 'DELETE' })).resolves.toBeNull()
    await expect(
      jsonRequest('https://w.test/a', { responseType: 'blob' }).then((blob) => blob.text()),
    ).resolves.toBe('"x"')
    await expect(jsonRequest('https://w.test/a', { responseType: 'text' })).resolves.toBe('hello')
    // An answer the caller does not read is never parsed.
    await expect(jsonRequest('https://w.test/a', { responseType: 'none' })).resolves.toBeNull()
    const response = await jsonRequest('https://w.test/a', { responseType: 'response' })
    expect(response.status).toBe(200)
  })

  it('throws an HTTP failure with its status, headers, body and the Worker’s message', async () => {
    stubFetch(respond(409, { error: ' Taken ', current: { id: 'c' } }, { 'Retry-After': '5' }))

    const error = await jsonRequest('https://w.test/things', { method: 'PATCH' }).catch((e) => e)
    expect(error).toBeInstanceOf(Error)
    expect(error.status).toBe(409)
    expect(error.headers.get('Retry-After')).toBe('5')
    expect(error.body).toEqual({ error: ' Taken ', current: { id: 'c' } })
    expect(error.message).toBe('Taken')
    expect(error.userMessage).toBe('Taken')
  })

  it('keeps a generic message when the failure has no JSON body', async () => {
    stubFetch(respond(500))

    const error = await jsonRequest('https://w.test/things?id=1').catch((e) => e)
    expect(error.message).toBe('GET /things responded 500')
    expect(error.status).toBe(500)
    expect(error.body).toBeUndefined()
    expect(error.userMessage).toBeUndefined()
  })

  it('marks the app offline when the network fails and online when anything answers', async () => {
    stubFetch(new TypeError('Failed to fetch'), respond(503, {}))

    await expect(jsonRequest('https://w.test/a')).rejects.toThrow('Failed to fetch')
    expect(isOnline.value).toBe(false)
    await expect(jsonRequest('https://w.test/a')).rejects.toMatchObject({ status: 503 })
    expect(isOnline.value).toBe(true)
  })

  it('leaves the online state alone for an untracked call', async () => {
    stubFetch(new TypeError('Failed to fetch'), new TypeError('Failed to fetch'), respond(200, {}))

    await expect(jsonRequest('https://w.test/a', UNTRACKED)).rejects.toThrow('Failed to fetch')
    expect(isOnline.value).toBe(true)
    await expect(jsonRequest('https://w.test/a')).rejects.toThrow('Failed to fetch')
    expect(isOnline.value).toBe(false)
    await jsonRequest('https://w.test/a', UNTRACKED)
    expect(isOnline.value).toBe(false)
  })

  it('times a call under its resource unless told otherwise', async () => {
    const measure = vi.fn()
    vi.stubGlobal('performance', { now: () => 0, clearMeasures: () => {}, measure })
    stubFetch(respond(200, {}), respond(200, {}), respond(200, {}), respond(200, {}))

    await jsonRequest('https://w.test/documents?id=1')
    await jsonRequest('https://w.test/things', { method: 'POST', body: {} })
    await jsonRequest('https://w.test/documents', { timing: 'document-search' })
    await jsonRequest('https://w.test/documents', UNTRACKED)

    expect(measure.mock.calls.map(([key]) => key)).toEqual([
      'cookie:documents:get',
      'cookie:request:post',
      'cookie:document-search',
    ])
  })

  it('does not mark the app offline for an abort', async () => {
    noteNetworkSuccess()
    stubFetch(new DOMException('aborted', 'AbortError'))

    await expect(jsonRequest('https://w.test/a')).rejects.toMatchObject({ name: 'AbortError' })
    expect(isOnline.value).toBe(true)
  })

  it.each([
    ['marks the app offline', {}, 30_000, false],
    ['leaves the online state alone when untracked', UNTRACKED, 180_000, true],
  ])('a request with no answer in time %s', async (_name, options, wait, online) => {
    vi.useFakeTimers()
    try {
      noteNetworkSuccess()
      vi.stubGlobal(
        'fetch',
        vi.fn(() => new Promise(() => {})),
      )
      const pending = jsonRequest('https://w.test/slow', options).catch((e) => e)
      await vi.advanceTimersByTimeAsync(wait)
      expect(await pending).toMatchObject({ name: 'TimeoutError' })
      expect(isOnline.value).toBe(online)
    } finally {
      vi.useRealTimers()
    }
  })

  it('aborts a stalled request after timeoutMs', async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = vi.fn(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(init.signal.reason))
          }),
      )
      vi.stubGlobal('fetch', fetchMock)
      const pending = jsonRequest('https://w.test/slow', { timeoutMs: 250 }).catch((e) => e)
      await vi.advanceTimersByTimeAsync(250)
      expect(await pending).toMatchObject({ name: 'TimeoutError' })
      expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('aborts the fetch when the default timeout expires', async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = vi.fn(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(init.signal.reason))
          }),
      )
      vi.stubGlobal('fetch', fetchMock)
      const pending = jsonRequest('https://w.test/slow').catch((e) => e)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(await pending).toMatchObject({ name: 'TimeoutError' })
      expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('still times out when the caller passes a lifetime abort signal', async () => {
    vi.useFakeTimers()
    try {
      const lifetime = new AbortController()
      const fetchMock = vi.fn(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(init.signal.reason))
          }),
      )
      vi.stubGlobal('fetch', fetchMock)
      const pending = jsonRequest('https://w.test/slow', { signal: lifetime.signal }).catch(
        (e) => e,
      )
      await vi.advanceTimersByTimeAsync(30_000)
      expect(await pending).toMatchObject({ name: 'TimeoutError' })
      expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true)
      expect(lifetime.signal.aborted).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves a request open when the caller turns the timeout off', async () => {
    vi.useFakeTimers()
    try {
      let resolveFetch
      vi.stubGlobal(
        'fetch',
        vi.fn(
          () =>
            new Promise((resolve) => {
              resolveFetch = resolve
            }),
        ),
      )
      const pending = jsonRequest('https://w.test/slow', { timeoutMs: 0 })
      await vi.advanceTimersByTimeAsync(30_000)
      resolveFetch(respond(200, { ok: true }))
      await expect(pending).resolves.toEqual({ ok: true })
    } finally {
      vi.useRealTimers()
    }
  })

  it('marks the app online when a response arrives around a timeout', async () => {
    vi.useFakeTimers()
    try {
      noteNetworkSuccess()
      let resolveFetch
      vi.stubGlobal(
        'fetch',
        vi.fn(
          () =>
            new Promise((resolve) => {
              resolveFetch = resolve
            }),
        ),
      )
      const pending = jsonRequest('https://w.test/slow', { timeoutMs: 250 }).catch((e) => e)
      await vi.advanceTimersByTimeAsync(250)
      expect(await pending).toMatchObject({ name: 'TimeoutError' })
      expect(isOnline.value).toBe(false)
      resolveFetch(respond(200, { ok: true }))
      await Promise.resolve()
      expect(isOnline.value).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('api', () => {
  it('signs each call and sends JSON bodies with their content type', async () => {
    setAuth0Client({ getAccessTokenSilently: async () => 'tok' })
    const fetchMock = stubFetch(respond(200, { rules: [] }), respond(200, { ok: true }))
    const labels = api('https://labels.test')

    await expect(labels.get('/labels/rules', { params: { id: 'r 1' } })).resolves.toEqual({
      rules: [],
    })
    await labels.delete('/labels/rules', { body: { id: 'r1' }, headers: { 'X-Extra': '1' } })

    expect(fetchMock.mock.calls[0]).toEqual([
      'https://labels.test/labels/rules?id=r+1',
      { headers: { Authorization: 'Bearer tok' }, signal: expect.any(AbortSignal) },
    ])
    expect(fetchMock.mock.calls[1]).toEqual([
      'https://labels.test/labels/rules',
      {
        method: 'DELETE',
        headers: {
          Authorization: 'Bearer tok',
          'Content-Type': 'application/json',
          'X-Extra': '1',
        },
        body: '{"id":"r1"}',
        signal: expect.any(AbortSignal),
      },
    ])
  })

  it('refreshes the Auth0 token once and retries on 401', async () => {
    const getAccessTokenSilently = vi
      .fn()
      .mockResolvedValueOnce('stale-tok')
      .mockResolvedValueOnce('fresh-tok')
    setAuth0Client({ getAccessTokenSilently })
    const fetchMock = stubFetch(respond(401, { error: 'Expired' }), respond(200, { ok: true }))

    await expect(api('https://labels.test').get('/labels')).resolves.toEqual({ ok: true })
    expect(getAccessTokenSilently).toHaveBeenNthCalledWith(1)
    expect(getAccessTokenSilently).toHaveBeenNthCalledWith(2, { cacheMode: 'off' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe('Bearer fresh-tok')
  })

  it('uploads FormData without a JSON content type, through the given headers', async () => {
    const fetchMock = stubFetch(respond(200, { file: { id: 'f' } }))
    const headersFor = vi.fn(async (extra) => ({ ...extra, Authorization: 'Bearer own' }))
    const form = new FormData()

    await api('https://tasks.test', headersFor).post('/files', { body: form })
    expect(headersFor).toHaveBeenCalledWith({})
    expect(fetchMock.mock.calls[0][1]).toEqual({
      method: 'POST',
      headers: { Authorization: 'Bearer own' },
      body: form,
      signal: expect.any(AbortSignal),
    })
  })

  it('throws the same error shape as jsonRequest', async () => {
    stubFetch(respond(400, { error: 'Bad name' }))

    await expect(api('https://w.test').put('/x', { body: {} })).rejects.toMatchObject({
      status: 400,
      userMessage: 'Bad name',
      body: { error: 'Bad name' },
    })
  })

  it('does not send when signing fails and marks auth network failures offline unless untracked', async () => {
    const fetchMock = stubFetch()

    await expect(
      api('https://w.test', async () => {
        throw new Error('login_required')
      }).get('/x'),
    ).rejects.toThrow('login_required')
    expect(isOnline.value).toBe(true)

    await expect(
      api('https://w.test', async () => {
        throw new TypeError('Failed to fetch')
      }).get('/x', UNTRACKED),
    ).rejects.toThrow('Failed to fetch')
    expect(isOnline.value).toBe(true)

    await expect(
      api('https://w.test', async () => {
        throw new TypeError('Failed to fetch')
      }).get('/x'),
    ).rejects.toThrow('Failed to fetch')
    expect(isOnline.value).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
