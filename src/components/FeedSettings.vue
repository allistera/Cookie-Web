<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import {
  addFeed,
  fetchFeeds,
  refreshFeed,
  removeFeed,
  safeFeedLink,
  validFeedInputUrl,
} from '../features/mail/rssFeeds'
import { useToastStore } from '../stores/toasts'

const toasts = useToastStore()
const feeds = ref([])
const isLoading = ref(true)
const loadError = ref('')
const feedUrl = ref('')
const addError = ref('')
const isAdding = ref(false)
const refreshing = ref(new Set())
const removing = ref(new Set())
const controller = new AbortController()

const DATE_FMT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})

function formatDate(value) {
  if (!value) return 'Not checked yet'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : `Checked ${DATE_FMT.format(date)}`
}

async function load() {
  isLoading.value = true
  loadError.value = ''
  try {
    feeds.value = await fetchFeeds(controller.signal)
  } catch (error) {
    if (controller.signal.aborted) return
    console.error('Failed to load RSS feeds:', error)
    loadError.value = 'Could not load your RSS feeds.'
  } finally {
    if (!controller.signal.aborted) isLoading.value = false
  }
}

async function submitFeed() {
  addError.value = ''
  const url = validFeedInputUrl(feedUrl.value)
  if (!url) {
    addError.value = 'Enter a valid https:// RSS or Atom feed URL.'
    return
  }
  isAdding.value = true
  try {
    const feed = await addFeed(url, controller.signal)
    if (controller.signal.aborted || !feed) return
    feeds.value = [...feeds.value, feed]
    feedUrl.value = ''
    toasts.notify(`Following ${feed.title}.`)
  } catch (error) {
    if (controller.signal.aborted) return
    addError.value = error?.userMessage || error?.message || 'Could not add this feed.'
  } finally {
    if (!controller.signal.aborted) isAdding.value = false
  }
}

function setFlag(target, id, on) {
  const next = new Set(target.value)
  if (on) next.add(id)
  else next.delete(id)
  target.value = next
}

async function handleRefresh(feed) {
  if (refreshing.value.has(feed.id)) return
  setFlag(refreshing, feed.id, true)
  try {
    const updated = await refreshFeed(feed.id, controller.signal)
    if (controller.signal.aborted || !updated) return
    feeds.value = feeds.value.map((entry) => (entry.id === feed.id ? updated : entry))
    if (updated.lastError) {
      toasts.notify(`Could not refresh ${updated.title}: ${updated.lastError}`, 'error')
    } else {
      toasts.notify(`Refreshed ${updated.title}.`)
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      toasts.notify(error?.userMessage || `Could not refresh ${feed.title}.`, 'error')
    }
  } finally {
    if (!controller.signal.aborted) setFlag(refreshing, feed.id, false)
  }
}

async function handleRemove(feed) {
  if (removing.value.has(feed.id)) return
  setFlag(removing, feed.id, true)
  try {
    await removeFeed(feed.id, controller.signal)
    if (controller.signal.aborted) return
    feeds.value = feeds.value.filter((entry) => entry.id !== feed.id)
    toasts.notify(`Unfollowed ${feed.title}.`)
  } catch (error) {
    if (!controller.signal.aborted) {
      toasts.notify(error?.userMessage || `Could not remove ${feed.title}.`, 'error')
    }
  } finally {
    if (!controller.signal.aborted) setFlag(removing, feed.id, false)
  }
}

onMounted(load)
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <div class="settings-section" data-testid="feed-settings">
    <h3 class="settings-section-title">Followed sites</h3>
    <p class="settings-section-hint">
      Add RSS or Atom feeds so blogs without a newsletter appear in The Feed beside the day’s
      newsletters.
    </p>

    <form class="feed-add-form" novalidate @submit.prevent="submitFeed">
      <label class="feed-url-label" for="rss-feed-url">Feed URL</label>
      <div class="feed-add-row">
        <input
          id="rss-feed-url"
          v-model="feedUrl"
          type="url"
          class="label-input feed-url-input"
          placeholder="https://example.com/feed.xml"
          autocomplete="url"
          :disabled="isAdding"
        />
        <button type="submit" class="btn btn-primary" :disabled="isAdding || !feedUrl.trim()">
          {{ isAdding ? 'Adding…' : 'Add feed' }}
        </button>
      </div>
      <p v-if="addError" class="feed-error-text" role="alert">{{ addError }}</p>
    </form>

    <div
      v-if="isLoading"
      class="feeds-loading loading-state"
      role="status"
      aria-label="Loading RSS feeds"
    >
      <div class="spinner"></div>
    </div>

    <div v-else-if="loadError" class="feeds-error" role="alert">
      <p>{{ loadError }}</p>
      <button type="button" class="btn btn-secondary" @click="load">Try again</button>
    </div>

    <div v-else-if="!feeds.length" class="feeds-empty empty-state">No RSS feeds followed yet.</div>

    <ul v-else class="feeds-list" aria-label="Followed RSS feeds">
      <li v-for="feed in feeds" :key="feed.id" class="feed-item">
        <div class="feed-item-info">
          <div class="feed-item-title-row">
            <a
              v-if="safeFeedLink(feed.siteUrl)"
              class="feed-item-title feed-item-link"
              :href="safeFeedLink(feed.siteUrl)"
              target="_blank"
              rel="noopener noreferrer"
            >
              {{ feed.title }}
            </a>
            <span v-else class="feed-item-title">{{ feed.title }}</span>
          </div>
          <p class="feed-item-url">{{ feed.url }}</p>
          <p v-if="feed.lastError" class="feed-item-error" role="status">
            Last check failed: {{ feed.lastError }}
          </p>
          <p v-else class="feed-item-meta">{{ formatDate(feed.lastFetchedAt) }}</p>
        </div>
        <div class="feed-item-actions">
          <button
            type="button"
            class="btn btn-secondary"
            :disabled="refreshing.has(feed.id) || removing.has(feed.id)"
            :aria-label="`Refresh ${feed.title}`"
            @click="handleRefresh(feed)"
          >
            {{ refreshing.has(feed.id) ? 'Refreshing…' : 'Refresh' }}
          </button>
          <button
            type="button"
            class="btn btn-secondary"
            :disabled="removing.has(feed.id)"
            :aria-label="`Remove ${feed.title}`"
            @click="handleRemove(feed)"
          >
            {{ removing.has(feed.id) ? 'Removing…' : 'Remove' }}
          </button>
        </div>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.feed-add-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 20px;
}

.feed-url-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
}

.feed-add-row {
  display: flex;
  gap: 8px;
  align-items: center;
}

.feed-url-input {
  flex: 1;
  min-width: 0;
}

.feed-error-text {
  margin: 0;
  font-size: 13px;
  color: var(--text-danger, #dc2626);
}

.feeds-loading,
.feeds-empty {
  padding: 20px 0;
}

.feeds-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  color: var(--text-secondary);
  font-size: 14px;
}

.feeds-list {
  list-style: none;
  margin: 0;
  padding: 0;
  border-top: 1px solid var(--border-color);
}

.feed-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 0;
  border-bottom: 1px solid var(--border-color);
}

.feed-item-info {
  min-width: 0;
  flex: 1;
}

.feed-item-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.feed-item-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.feed-item-link {
  text-decoration: none;
}

.feed-item-link:hover {
  color: var(--text-blue);
  text-decoration: underline;
}

.feed-item-url {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.feed-item-meta {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
}

.feed-item-error {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-danger, #dc2626);
  overflow-wrap: anywhere;
}

.feed-item-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

@media (max-width: 640px) {
  .feed-add-row,
  .feed-item {
    flex-direction: column;
    align-items: stretch;
  }

  .feed-item-actions {
    justify-content: flex-end;
  }
}
</style>
