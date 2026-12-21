import { vi } from 'vitest'

// Shared by the documents stores' specs.
export const FOLDERS = [{ id: 'f-1', parent_id: null, title: 'Projects', emoji: '📁' }]
export const DOCS = [
  {
    id: 'd-1',
    folder_id: 'f-1',
    title: 'Plan',
    emoji: '🔹',
    starred: false,
    tags: ['project', 'home'],
    updated_at: 't0',
  },
  {
    id: 'd-2',
    folder_id: null,
    title: 'Scratch',
    emoji: '🔹',
    starred: true,
    tags: ['home'],
    updated_at: 't0',
  },
]

export function stubFetch(routes) {
  const fetchMock = vi.fn(async (url, options = {}) => {
    const method = options.method || 'GET'
    // Uploads send FormData; everything else sends a JSON string.
    const body =
      options.body instanceof FormData
        ? options.body
        : options.body
          ? JSON.parse(options.body)
          : undefined
    const handler = routes[method]
    if (!handler) throw new Error(`Unexpected fetch: ${method} ${url}`)
    return handler(url, body)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

export const ok = (payload) => ({ ok: true, json: async () => payload })
export const fail = () => ({ ok: false, status: 500, json: async () => ({}) })
