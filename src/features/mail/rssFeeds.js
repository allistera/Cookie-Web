// Client for followed RSS/Atom feeds shown in The Feed beside the day's
// newsletters (Cookie-Worker cookie-web-messages, feeds.js).
import { api } from '../../lib/api'
import { MESSAGES_API_URL } from '../../lib/apiWorkers'
import { articleUrl } from './articleLinks'

const messages = api(MESSAGES_API_URL)
const FEEDS_PATH = '/messages/feeds'
const FEED_ITEMS_PATH = '/messages/feed-items'

export function startOfTodayIso(now = new Date()) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString()
}

export function safeFeedLink(value) {
  return articleUrl(value)?.href ?? null
}

export function validFeedInputUrl(raw) {
  const value = String(raw ?? '').trim()
  if (!value || value.length > 2000) return null
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null
  return parsed.href
}

export async function fetchFeeds(signal) {
  const data = await messages.get(FEEDS_PATH, { signal })
  return Array.isArray(data?.feeds) ? data.feeds : []
}

export async function addFeed(url, signal) {
  const data = await messages.post(FEEDS_PATH, { body: { url }, signal })
  return data?.feed ?? null
}

export async function refreshFeed(id, signal) {
  const data = await messages.patch(FEEDS_PATH, { body: { id, action: 'refresh' }, signal })
  return data?.feed ?? null
}

export async function removeFeed(id, signal) {
  await messages.delete(FEEDS_PATH, { params: { id }, signal })
}

export async function fetchFeedItems({ since = startOfTodayIso(), signal } = {}) {
  const data = await messages.get(FEED_ITEMS_PATH, { params: { since }, signal })
  return Array.isArray(data?.items) ? data.items : []
}

export async function updateFeedItem(id, patch, signal) {
  const data = await messages.patch(FEED_ITEMS_PATH, { body: { id, ...patch }, signal })
  return data?.item ?? null
}
