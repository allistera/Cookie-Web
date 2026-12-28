import { SEARCH_API_URL } from './apiWorkers'
import { authHeaders } from './authHeaders'
import { jsonRequest, UNTRACKED } from './jsonRequest'
import {
  bucketItemRoute,
  documentBucketItem,
  emailBucketItem,
  eventBucketItem,
  fileBucketItem,
  taskBucketItem,
} from './bucketItems'
import { useBucketsStore } from '../stores/buckets'

export function spaceBody({ title, icon, revision, items }) {
  return { title: title.trim(), icon, revision, items: items.map(({ kind, id }) => ({ kind, id })) }
}

// The account can switch during token refresh or a request. Never use the
// next account's token for a previous account's links.
async function request(path, options) {
  const store = useBucketsStore()
  const owner = store.ownerSub
  const check = () => {
    if (!owner || owner !== store.ownerSub) throw new DOMException('Account changed', 'AbortError')
  }
  const headers = await authHeaders(options.body ? { 'Content-Type': 'application/json' } : {})
  check()
  const result = await jsonRequest(SEARCH_API_URL + path, { ...UNTRACKED, ...options, headers })
  check()
  return result
}

export function spaceRequest(path = '', options = {}) {
  return request('/spaces' + path, options)
}

export function spaceItemRoute(item) {
  return item.kind === 'email'
    ? { path: '/inbox', query: { open: item.id, linked: '1' } }
    : bucketItemRoute(item)
}

function asItem(row) {
  switch (row.type) {
    case 'email':
      return emailBucketItem({
        ...row,
        sender: row.from_name || row.from_address,
        sentAt: row.sent_at,
      })
    case 'task':
      return taskBucketItem(row, row.projectId ? 'Tasks' : 'Inbox')
    case 'event':
      return eventBucketItem(row)
    case 'document':
      return documentBucketItem(row)
    case 'file':
      return fileBucketItem(row, row.messageId)
    default:
      return null
  }
}

export async function findSpaceItems(q, signal) {
  const { results } = await request('/search', {
    params: {
      q,
      scope: 'all',
      limit: 24,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
    signal,
  })
  return results.map(asItem).filter(Boolean)
}

// Use the project's distinctive words, falling back to the first saved title.
// A single term also matches calendar events and files that omit the rest.
export function suggestionTerm(space) {
  const generic = new Set([
    'the',
    'and',
    'for',
    'with',
    'project',
    'space',
    'holiday',
    'trip',
    'new',
    'untitled',
    'booking',
    'confirmation',
  ])
  const words = (title) => title.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []
  const titles = space.items.filter((item) => !item.unavailable).map((item) => item.title)
  const terms = words(space.title)
  const candidates = terms.filter((word) => !generic.has(word))
  const score = (word) => titles.filter((title) => title.toLowerCase().includes(word)).length
  return (
    candidates.sort((a, b) => score(b) - score(a))[0] ??
    titles.flatMap(words).find((word) => !generic.has(word)) ??
    terms[0] ??
    ''
  )
}
