<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowReactive, watch } from 'vue'

import EmailBody from './EmailBody.vue'
import FeedReadingList from './FeedReadingList.vue'
import FeedBookmarks from './FeedBookmarks.vue'
import { useReadLater } from '../features/mail/useReadLater'
import { useRssFeedItems } from '../features/mail/useRssFeedItems'
import { safeFeedLink } from '../features/mail/rssFeeds'
import { useInboxStore } from '../stores/inbox'
import { normalizeSender, useSendersStore } from '../stores/senders'

// The Feed, read like a blog: each of today's newsletters and followed RSS
// posts appears open, newest first. A newsletter's title opens it in the
// reader (keeping reply, labels and unsubscribe); an RSS post links to its
// original site.
const props = defineProps({
  // The Feed's list rows (see features/mail/theFeed.js).
  emails: { type: Array, required: true },
  savedOnly: Boolean,
  // Whether an email's remote images load without asking: the reader's rule,
  // which the inbox view owns.
  showsImages: { type: Function, required: true },
})

const emit = defineEmits(['open', 'done', 'keydown'])

const store = useInboxStore()
const senders = useSendersStore()
const scroller = ref(null)
const {
  items,
  loading,
  changing,
  failed: listFailed,
  nextCursor,
  load: loadList,
  saved,
  toggle,
} = useReadLater(props)
const {
  items: rssItems,
  loading: rssLoading,
  failed: rssFailed,
  pending: rssPending,
  load: loadRssItems,
  markDone: markRssDone,
} = useRssFeedItems(props)

const TIME_FMT = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

function formatPublishedTime(value) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : TIME_FMT.format(date)
}

function entryTime(entry) {
  const raw = entry.kind === 'email' ? entry.email.sentAt : entry.item.publishedAt
  const ms = raw ? new Date(raw).getTime() : 0
  return Number.isFinite(ms) ? ms : 0
}

const entries = computed(() => {
  const emails =
    feedFilter.value === 'rss'
      ? []
      : props.emails.map((email) => ({ kind: 'email', key: `email:${email.id}`, email }))
  const rss =
    feedFilter.value === 'newsletters'
      ? []
      : rssItems.value.map((item) => ({ kind: 'rss', key: `rss:${item.id}`, item }))
  return [...emails, ...rss].sort((a, b) => entryTime(b) - entryTime(a))
})

const FILTER_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: 'newsletters', label: 'Newsletters' },
  { value: 'rss', label: 'RSS' },
]
const feedFilter = ref('all')
const showRss = computed(() => feedFilter.value !== 'newsletters')
const showNewsletters = computed(() => feedFilter.value !== 'rss')
const visibleRssCount = computed(() => (showRss.value ? rssItems.value.length : 0))

// Bodies by email id, held here as well as in the store's cache: that cache
// is bounded, and a post must keep its content once it has been shown.
const bodies = shallowReactive(new Map())
const failed = reactive(new Set())
const requested = new Set()
let observer = null

// A whole body per post is the heaviest request the mailbox has, so a post
// loads as it nears the visible part of the feed instead of all at once.
const LOAD_AHEAD = '800px'

async function load(email) {
  requested.add(email.id)
  failed.delete(email.id)
  // Accepted senders are read with their images; a decision not yet known
  // arrives here, as it does when the reader opens an email.
  if (!(normalizeSender(email.address) in senders.known)) void senders.lookup(email.address)
  const body = await store.fetchMessageBody(email.id)
  if (body) bodies.set(email.id, body)
  else failed.add(email.id)
}

function loadPost(element) {
  const email = props.emails.find((candidate) => candidate.id === element.dataset.postId)
  if (email && !requested.has(email.id)) load(email)
}

// Runs for the first posts and again whenever the list changes (Load more, a
// reload on the next visit), picking up the posts not asked for yet.
function loadNewPosts() {
  for (const element of scroller.value.querySelectorAll('[data-post-id]')) {
    if (requested.has(element.dataset.postId)) continue
    if (observer) observer.observe(element)
    else loadPost(element)
  }
}

onMounted(() => {
  if (globalThis.IntersectionObserver) {
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries.filter((candidate) => candidate.isIntersecting)) {
          observer.unobserve(entry.target)
          loadPost(entry.target)
        }
      },
      { root: scroller.value, rootMargin: `${LOAD_AHEAD} 0px` },
    )
  }
  loadNewPosts()
})
watch(() => props.emails, loadNewPosts, { flush: 'post' })
watch(
  feedFilter,
  () => {
    if (feedFilter.value !== 'rss') loadNewPosts()
  },
  { flush: 'post' },
)
watch(
  () => props.savedOnly,
  () => {
    observer?.disconnect()
    scroller.value.scrollTop = 0
    loadNewPosts()
  },
  { flush: 'post' },
)
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div ref="scroller" class="feed">
    <p v-if="listFailed" class="feed-post-status" role="alert">
      Couldn’t load Read Later.
      <button type="button" class="btn btn-text" @click="loadList(nextCursor)">Try again</button>
    </p>
    <template v-if="savedOnly">
      <FeedReadingList
        v-if="items.length"
        :items="items"
        :busy="changing || loading"
        @remove="toggle"
      />
      <div v-else-if="!listFailed && !loading && !changing" class="ni-empty">
        <p>Nothing saved yet.</p>
        <p>Choose Save newsletter or Save article in Today to read it here.</p>
      </div>
      <p v-if="loading || changing" class="feed-post-status" role="status">
        {{ loading ? 'Loading Read Later…' : 'Updating Read Later…' }}
      </p>
      <button
        v-else-if="nextCursor && !listFailed"
        type="button"
        class="ni-load-more"
        @click="loadList(nextCursor)"
      >
        Load more
      </button>
    </template>
    <template v-else>
      <div class="feed-filters-wrap">
        <div class="feed-filters" role="group" aria-label="Filter feed">
          <button
            v-for="option in FILTER_OPTIONS"
            :key="option.value"
            type="button"
            class="feed-filter-btn"
            :aria-pressed="feedFilter === option.value"
            @click="feedFilter = option.value"
          >
            {{ option.label }}
          </button>
        </div>
      </div>
      <p v-if="showRss && rssFailed" class="feed-post-status feed-rss-error" role="alert">
        Couldn’t load followed sites.
        <button type="button" class="btn btn-text" @click="loadRssItems">Try again</button>
      </p>
      <p
        v-if="feedFilter === 'rss' && !rssItems.length && !rssLoading && !rssFailed"
        class="ni-empty feed-rss-empty"
      >
        No RSS posts today.
      </p>
      <template v-for="entry in entries" :key="entry.key">
        <article
          v-if="entry.kind === 'email'"
          class="feed-post"
          :data-post-id="entry.email.id"
          :aria-labelledby="`feed-post-${entry.email.id}`"
        >
          <header class="feed-post-header">
            <div class="feed-post-heading">
              <p class="feed-post-meta">
                <span
                  v-if="entry.email.unread"
                  class="feed-post-unread"
                  role="img"
                  aria-label="Unread"
                ></span>
                <span class="feed-post-sender">{{ entry.email.sender }}</span>
                <span>{{ entry.email.date }}</span>
                <span v-if="entry.email.isArchived" class="feed-post-done">Done</span>
              </p>
              <h2 :id="`feed-post-${entry.email.id}`" class="feed-post-title">
                <!-- feed-post-open: the inbox view keeps the reader open on it. -->
                <button
                  type="button"
                  class="feed-post-open"
                  title="Open in the reader"
                  @click="emit('open', entry.email)"
                >
                  {{ entry.email.subject }}
                </button>
              </h2>
            </div>
            <button
              v-if="!entry.email.isArchived"
              type="button"
              class="ni-reader-btn"
              title="Done"
              :aria-label="`Mark ${entry.email.subject} done`"
              @click="emit('done', entry.email)"
            >
              <span class="material-symbols-outlined">check_box</span>
            </button>
          </header>
          <FeedBookmarks
            :email="entry.email"
            :body="bodies.get(entry.email.id)"
            :saved="saved"
            :busy="changing || loading || listFailed"
            @toggle="toggle"
          />

          <p v-if="failed.has(entry.email.id)" class="feed-post-status">
            Couldn't load this newsletter.
            <button type="button" class="btn btn-text" @click="load(entry.email)">Try again</button>
          </p>
          <div
            v-else-if="!bodies.has(entry.email.id)"
            class="feed-post-loading"
            role="status"
            aria-label="Loading newsletter"
          >
            <div class="spinner feed-post-spinner" aria-hidden="true"></div>
          </div>
          <EmailBody
            v-else
            :html="bodies.get(entry.email.id).html"
            :text="bodies.get(entry.email.id).text ?? entry.email.body ?? entry.email.snippet ?? ''"
            :sender="entry.email.sender"
            :from-address="entry.email.isSent ? null : entry.email.address || ''"
            body-resolved
            :show-images="showsImages(entry.email)"
            @keydown="emit('keydown', $event)"
            @mailto="store.openMailto($event)"
          />
        </article>
        <article
          v-else
          class="feed-post feed-post-rss"
          :data-rss-item-id="entry.item.id"
          :aria-labelledby="`feed-rss-${entry.item.id}`"
        >
          <header class="feed-post-header">
            <div class="feed-post-heading">
              <p class="feed-post-meta">
                <span
                  v-if="!entry.item.isRead"
                  class="feed-post-unread"
                  role="img"
                  aria-label="Unread"
                ></span>
                <span class="feed-post-sender">{{ entry.item.feedTitle }}</span>
                <span v-if="entry.item.author">{{ entry.item.author }}</span>
                <span>{{ formatPublishedTime(entry.item.publishedAt) }}</span>
                <span class="feed-post-source">RSS</span>
                <span v-if="entry.item.isDone" class="feed-post-done">Done</span>
              </p>
              <h2 :id="`feed-rss-${entry.item.id}`" class="feed-post-title">
                <a
                  v-if="safeFeedLink(entry.item.url)"
                  class="feed-post-open feed-post-external"
                  :href="safeFeedLink(entry.item.url)"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {{ entry.item.title }}
                </a>
                <span v-else>{{ entry.item.title }}</span>
              </h2>
            </div>
            <button
              v-if="!entry.item.isDone"
              type="button"
              class="ni-reader-btn"
              title="Done"
              :aria-label="`Mark ${entry.item.title} done`"
              :disabled="rssPending.has(entry.item.id)"
              @click="markRssDone(entry.item)"
            >
              <span class="material-symbols-outlined">check_box</span>
            </button>
          </header>
          <EmailBody
            :html="entry.item.contentHtml"
            :text="entry.item.summary || ''"
            :sender="entry.item.feedTitle"
            :from-address="null"
            body-resolved
            show-images
            @keydown="emit('keydown', $event)"
            @mailto="store.openMailto($event)"
          />
          <p v-if="!entry.item.contentHtml && safeFeedLink(entry.item.url)" class="feed-rss-link">
            <a :href="safeFeedLink(entry.item.url)" target="_blank" rel="noopener noreferrer">
              Read original post
              <span class="material-symbols-outlined" aria-hidden="true">open_in_new</span>
            </a>
          </p>
        </article>
      </template>
      <slot v-if="showNewsletters" :has-rss-items="visibleRssCount > 0" />
    </template>
  </div>
</template>

<style scoped>
.feed {
  min-height: 0;
  overflow-y: auto;
  padding: 0 0 24px;
}

.feed-filters-wrap,
.feed-rss-empty {
  max-width: 720px;
  margin: 0 auto;
}

.feed-filters {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-top: 12px;
  padding: 3px;
  border-radius: 9px;
  background: var(--bg-input);
}

.feed-filter-btn {
  border: 0;
  background: none;
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  height: 28px;
  padding: 0 12px;
  border-radius: 7px;
  cursor: pointer;
}

.feed-filter-btn:hover {
  color: var(--text-primary);
}

.feed-filter-btn[aria-pressed='true'] {
  color: var(--text-primary);
  background: var(--bg-dialog);
  box-shadow: var(--shadow-sm);
}

.feed-post {
  max-width: 720px;
  margin: 0 auto;
  padding: 32px 0 40px;
}

.feed-post + .feed-filters-wrap,
.feed-rss-empty {
  max-width: 720px;
  margin: 0 auto;
}

.feed-filters {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-top: 12px;
  padding: 3px;
  border-radius: 9px;
  background: var(--bg-input);
}

.feed-filter-btn {
  border: 0;
  background: none;
  color: var(--text-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  height: 28px;
  padding: 0 12px;
  border-radius: 7px;
  cursor: pointer;
}

.feed-filter-btn:hover {
  color: var(--text-primary);
}

.feed-filter-btn[aria-pressed='true'] {
  color: var(--text-primary);
  background: var(--bg-dialog);
  box-shadow: var(--shadow-sm);
}

.feed-post {
  border-top: 1px solid var(--border-color);
}

.feed-post-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 24px;
}

.feed-post-heading {
  min-width: 0;
}

.feed-post-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 6px;
  color: var(--text-secondary);
  font-size: 13px;
}

.feed-post-unread {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent);
}

.feed-post-sender {
  color: var(--text-primary);
  font-weight: 600;
}

.feed-post-done,
.feed-post-source {
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--bg-input);
  font-size: 12px;
}

.feed-post-external {
  text-decoration: none;
}

.feed-rss-error {
  max-width: 720px;
  margin: 12px auto 0;
}

.feed-rss-link {
  margin: 12px 0 0;
  font-size: 14px;
}

.feed-rss-link a {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--text-blue);
  text-decoration: none;
}

.feed-rss-link a:hover {
  text-decoration: underline;
}

.feed-rss-link .material-symbols-outlined {
  font-size: 16px;
}

.feed-post-title {
  font-size: var(--page-title-size);
  font-weight: 600;
  line-height: 1.25;
  letter-spacing: -0.01em;
}

.feed-post-open {
  padding: 0;
  border: 0;
  background: none;
  color: var(--text-primary);
  font: inherit;
  letter-spacing: inherit;
  text-align: left;
  overflow-wrap: anywhere;
  cursor: pointer;
}

.feed-post-open:hover {
  color: var(--text-blue);
}

/* Holds the place of a body still to come, so the posts below it stay out of
   the part of the feed that loads. */
.feed-post-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 240px;
}

.feed-post-spinner {
  width: 28px;
  height: 28px;
  border-width: 3px;
  margin-bottom: 0;
}

.feed-post-status {
  color: var(--text-secondary);
  font-size: 14px;
}
</style>
