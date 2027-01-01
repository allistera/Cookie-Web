<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'

import { isEditableTarget } from '../lib/dom'
import { useInboxStore } from '../stores/inbox'
import { isWithheld } from '../stores/messageUpdates'
import { useBucketCandidate } from '../composables/useBucketCandidate'
import { emailBucketItem } from '../lib/bucketItems'
import { useInboxTabs } from '../composables/useInboxTabs'
import { forwardEmailKeydown, useEmailDisplay } from '../composables/useEmailDisplay'
import { useReplyDraft } from '../composables/useReplyDraft'
import { useRssFeedItems } from '../features/mail/useRssFeedItems'
import { safeFeedLink } from '../features/mail/rssFeeds'
import { FEED_ROUTE } from '../features/mail/theFeed'
import { mailDate, mailPoints, mailTabs } from '../features/mail/mailView'
import EmailBody from '../components/EmailBody.vue'
import EmptyInboxState from '../components/EmptyInboxState.vue'
import MailReply from '../components/MailReply.vue'
import VirtualList from '../components/VirtualList.vue'

const route = useRoute()
const store = useInboxStore()
// Assistant results temporarily replace Inbox rows in the categorised view.
if (store.activeSearchQuery) void store.clearSearch()
const tab = computed(() => mailTabs.find((item) => item.id === route.params.tab) ?? mailTabs[0])
const {
  filteredEmails,
  isFeed,
  inboxPaused,
  toggleInboxPause,
  showLoadMore,
  isLoadingMore,
  loadMore,
} = useInboxTabs({ readerOnly: () => false, folderQuery: () => tab.value.query })
const { showsRemoteImages } = useEmailDisplay()
const {
  items: posts,
  loading: loadingPosts,
  failed: postsFailed,
  load: retryPosts,
  markDone,
} = useRssFeedItems({
  get savedOnly() {
    return !isFeed.value
  },
})
const selectedKey = ref('')
const pane = ref(null)
const listPane = ref(null)
const list = ref(null)
const fullPost = ref(false)
const menu = ref(null)
const menuButton = ref(null)
// A first guess until VirtualList measures the row: sender, date and subject.
const estimateMailRow = () => 80

const entries = computed(() => {
  const emails = tab.value.id ? filteredEmails.value : store.importantInboxEmails
  const rows = emails
    .filter((email) => !isWithheld(email))
    .map((email) => ({
      key: 'email:' + email.id,
      email,
      date: email.sentAt,
      sender: email.isSent ? 'To ' + (email.to || email.address) : email.sender || email.address,
      title: email.subject || 'No subject',
    }))
  if (isFeed.value) {
    for (const post of posts.value) {
      rows.push({
        key: 'post:' + post.id,
        post,
        date: post.publishedAt,
        sender: post.feedTitle,
        title: post.title,
      })
    }
    rows.sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
  }
  return rows
})
const selected = computed(() => entries.value.find((item) => item.key === selectedKey.value))
const email = computed(() => selected.value?.email)
useBucketCandidate(() => (tab.value.id ? null : emailBucketItem(email.value)))
const post = computed(() => selected.value?.post)
const loaded = computed(() => (tab.value.id ? store.isLabelLoaded : store.isInboxLoaded))
const loading = computed(() => isLoadingMore.value || (isFeed.value && loadingPosts.value))
const showEmptyInbox = computed(
  () =>
    !tab.value.id && !entries.value.length && loaded.value && !loading.value && !showLoadMore.value,
)
const points = computed(() =>
  email.value
    ? mailPoints(store.openEmailSummary, email.value.preview, store.openEmailText)
    : mailPoints(post.value?.summary),
)
const bodyMissing = computed(
  () => email.value && !store.isOpenBodyResolved && !store.isOpenBodyLoading,
)
const inComposer = computed(() =>
  store.drafts.find(
    (draft) =>
      draft.replyToMessageId === email.value?.id &&
      ((store.isComposerActive && store.composerDraftId === draft.id) ||
        store.dockTabs.some((item) => item.snapshot?.draftId === draft.id)),
  ),
)
const conversation = computed(() => ({
  path: '/mail/inbox',
  query: { ...tab.value.query, open: email.value.id, linked: '1' },
}))

function retry() {
  if (tab.value.id) store.loadLabelEmails(tab.value.query.label, { keepsDone: isFeed.value })
  else store.loadEmails()
}

store.closeReader()
const { isReplyOpen, loadingReply, failedReply, isCheckingReply, isSendingReply, openReply } =
  useReplyDraft({}, { includeSaved: true })

// Keep a deliberate selection across live updates. On removal, take the
// next row in the same position. Never mark a new arrival read on its own.
watch(
  [tab, entries],
  ([folder, rows], [previousFolder, previous]) => {
    const changed = folder !== previousFolder
    if (changed) {
      if (list.value?.$el) list.value.$el.scrollTop = 0
      fullPost.value = false
      closeMenu()
    } else if (rows.some((row) => row.key === selectedKey.value)) return
    const index = changed ? 0 : previous.findIndex((row) => row.key === selectedKey.value)
    const requested = route.query.open && rows.find((row) => row.email?.id === route.query.open)
    const next = requested || rows[Math.max(0, index)] || rows.at(-1)
    selectedKey.value = next?.key ?? ''
  },
  { immediate: true },
)

watch(
  selectedKey,
  () => {
    fullPost.value = false
    const message = email.value
    if (message) {
      // Previewing the first message is not the same as choosing to read it.
      store.openEmailId = message.id
      void store.fetchMessageBody(message.id)
      void store.loadDrafts({ silent: true })
    } else store.closeReader()
    if (pane.value) pane.value.scrollTop = 0
  },
  { immediate: true },
)

function focusReader() {
  const target = pane.value || menuButton.value
  if (selectedKey.value) list.value?.scrollToKey(selectedKey.value)
  target?.focus()
}

function choose(item, keyboard) {
  selectedKey.value = item.key
  if (item.email) store.openReader(item.email)
  if (keyboard || window.matchMedia('(max-width: 760px)').matches) {
    nextTick(focusReader)
  }
}

function isMailTarget(target) {
  // The initial preview can have focus on the page or the active Mail link.
  if (target === document || target === document.body) return true
  if (!(target instanceof Element)) return false
  if (isEditableTarget(target) || target.closest('[role="textbox"], [role="menu"]')) {
    return false
  }
  return (
    pane.value?.contains(target) ||
    listPane.value?.contains(target) ||
    target.matches('a[aria-current="page"]')
  )
}

function onKeydown(event) {
  if (
    tab.value.id ||
    !email.value ||
    !['ArrowUp', 'ArrowDown', 'd'].includes(event.key) ||
    event.defaultPrevented ||
    event.isComposing ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey ||
    !isMailTarget(event.target) ||
    isCheckingReply.value ||
    isSendingReply.value ||
    menu.value?.open ||
    store.isComposerActive ||
    store.isCommandPaletteOpen ||
    store.isShortcutsHelpOpen ||
    store.isChatDrawerActive ||
    document.querySelector('dialog[open], [aria-modal="true"], [role="dialog"]:not([inert])')
  ) {
    return
  }

  event.preventDefault()
  if (event.key === 'd') {
    // Holding D must never archive the next preview as well.
    if (!event.repeat && !email.value.isArchived) archive()
    return
  }
  const index = entries.value.indexOf(selected.value)
  const next = entries.value[index + (event.key === 'ArrowDown' ? 1 : -1)]
  if (next) choose(next, true)
}

async function focusSelected(event) {
  if (event.defaultPrevented || isEditableTarget(event)) return
  if (!selectedKey.value) return
  list.value?.scrollToKey(selectedKey.value)
  await nextTick()
  listPane.value?.querySelector('[aria-current]')?.focus()
}

function archive() {
  const current = email.value
  if (!current) return
  store.archiveEmail(current)
  // Feed keeps its archived newsletters in place.
  if (isFeed.value) store.openEmailId = current.id
  nextTick(focusReader)
}

function closeMenu() {
  if (menu.value) menu.value.open = false
}
function dismiss(event) {
  if (!menu.value?.contains(event.target)) closeMenu()
}
function escape() {
  if (!menu.value?.open) return
  closeMenu()
  menuButton.value?.focus()
}
onMounted(() => {
  document.addEventListener('keydown', onKeydown)
  document.addEventListener('click', dismiss)
  document.addEventListener('focusin', dismiss)
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown)
  document.removeEventListener('click', dismiss)
  document.removeEventListener('focusin', dismiss)
  if (store.openEmailId === email.value?.id) store.closeReader()
})
</script>

<template>
  <div class="mail-view" :class="{ 'is-empty': showEmptyInbox }">
    <section class="mail-list" aria-label="Mail">
      <div class="mail-header">
        <nav aria-label="Mail folders">
          <RouterLink
            v-for="item in mailTabs"
            :key="item.id"
            :to="item.path"
            :aria-current="tab.id === item.id ? 'page' : undefined"
            >{{ item.label }}</RouterLink
          >
          <RouterLink to="/mail/inbox">Inbox</RouterLink>
        </nav>
        <details ref="menu" @keydown.esc.prevent="escape">
          <summary ref="menuButton" aria-label="More mail options" title="More mail options">
            <svg
              aria-hidden="true"
              width="20"
              height="20"
              viewBox="0 0 20 20"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
            >
              <path d="M4 10h.1M10 10h.1M16 10h.1" />
            </svg>
          </summary>
          <div class="mail-options" @click="closeMenu">
            <button type="button" @click="store.composeNew()">New email</button>
            <RouterLink to="/mail/inbox">Inbox by category</RouterLink>
            <RouterLink to="/drafts">Drafts</RouterLink>
            <RouterLink :to="FEED_ROUTE">Feed as posts</RouterLink>
            <RouterLink :to="{ ...FEED_ROUTE, query: { ...FEED_ROUTE.query, readLater: '1' } }"
              >Read later</RouterLink
            >
            <button type="button" @click="toggleInboxPause">
              {{ inboxPaused ? 'Resume inbox' : 'Pause inbox' }}
            </button>
          </div>
        </details>
      </div>
      <div v-if="!showEmptyInbox" ref="listPane" class="mail-rows">
        <p v-if="!loaded && !isLoadingMore" role="alert">
          Couldn’t load emails. <button type="button" @click="retry">Try again</button>
        </p>
        <p v-if="isFeed && postsFailed" role="alert">
          Couldn’t load posts. <button type="button" @click="retryPosts">Try again</button>
        </p>
        <p v-if="!entries.length && loading" role="status">Loading mail…</p>
        <p v-else-if="!entries.length && loaded && !(isFeed && postsFailed)" role="status">
          {{ showLoadMore ? 'No matches on this page.' : tab.empty }}
        </p>
        <VirtualList
          v-if="entries.length"
          ref="list"
          class="mail-virtual-list"
          :items="entries"
          :estimate="estimateMailRow"
          role="list"
          :aria-label="tab.label"
        >
          <template #default="{ item }">
            <div role="listitem">
              <button
                class="mail-row"
                type="button"
                :aria-current="item.key === selectedKey ? 'true' : undefined"
                @click="choose(item, $event.detail === 0)"
              >
                <span>{{ item.sender }}</span>
                <time :datetime="item.date">{{ mailDate(item.date) }}</time>
                <strong>{{ item.title }}</strong>
              </button>
            </div>
          </template>
          <template #footer>
            <button v-if="showLoadMore" type="button" :disabled="isLoadingMore" @click="loadMore">
              {{ isLoadingMore ? 'Loading…' : 'Load more' }}
            </button>
          </template>
        </VirtualList>
        <button v-else-if="showLoadMore" type="button" :disabled="isLoadingMore" @click="loadMore">
          {{ isLoadingMore ? 'Loading…' : 'Load more' }}
        </button>
      </div>
    </section>

    <EmptyInboxState v-if="showEmptyInbox" />
    <article
      v-else-if="selected"
      ref="pane"
      tabindex="-1"
      aria-labelledby="mail-heading"
      @keydown.esc="focusSelected"
    >
      <div class="mail-content">
        <p class="byline">
          {{ selected.sender }},
          <time :datetime="selected.date">{{ mailDate(selected.date) }}</time>
        </p>
        <h1 id="mail-heading">{{ selected.title }}</h1>
        <template v-if="!fullPost">
          <section v-if="points.length" :class="{ 'key-points': email }">
            <h2 v-if="email">Key points</h2>
            <ul class="points" aria-label="Key points">
              <li v-for="(point, i) in points" :key="i">{{ point }}</li>
            </ul>
          </section>
          <p
            v-else-if="email && (store.isOpenBodyLoading || store.isOpenSummaryLoading)"
            role="status"
          >
            Loading key points…
          </p>
          <p v-else-if="!bodyMissing">No summary available.</p>
        </template>
        <p v-if="bodyMissing" role="alert">
          Couldn’t load the full email.
          <button type="button" @click="store.fetchMessageBody(email.id)">Try again</button>
        </p>
        <template v-else>
          <button
            v-if="post"
            type="button"
            class="read-full"
            :aria-expanded="fullPost"
            @click="fullPost = !fullPost"
          >
            {{ fullPost ? 'Back to key points' : 'Read the full post' }}
          </button>
          <div v-if="email || fullPost" :key="selected.key" class="mail-body">
            <EmailBody
              v-if="email"
              :html="store.openEmailHtml"
              :text="store.openEmailText"
              :sender="email.sender"
              :from-address="email.isSent ? null : email.address"
              :has-html-body="email.hasHtml"
              :loading="store.isOpenBodyLoading"
              :body-resolved="store.isOpenBodyResolved"
              :show-images="!email.unread && showsRemoteImages(email)"
              @keydown="forwardEmailKeydown"
              @mailto="store.openMailto($event)"
            />
            <EmailBody
              v-else
              :html="post.contentHtml"
              :text="post.summary || ''"
              :sender="post.feedTitle"
            />
          </div>
        </template>
        <template v-if="email">
          <RouterLink :to="conversation" class="conversation">
            {{ email.hasAttachments ? 'Open conversation and attachments' : 'Open conversation' }}
          </RouterLink>
          <p v-if="loadingReply" role="status">Opening reply…</p>
          <p v-else-if="failedReply" role="alert">
            Couldn’t load the draft.
            <button type="button" @click="store.loadDrafts({ force: true })">Try again</button>
          </p>
          <div :class="{ 'mail-actions': !isReplyOpen }">
            <component :is="isReplyOpen ? MailReply : 'div'" :key="selected.key">
              <template v-if="!isReplyOpen && !email.isSent">
                <button
                  v-if="inComposer"
                  type="button"
                  class="primary"
                  @click="store.openDraft(inComposer)"
                >
                  Review reply
                </button>
                <button
                  v-else-if="!loadingReply && !failedReply && !store.isDraftsLoading"
                  type="button"
                  class="primary"
                  @click="openReply(false)"
                >
                  Reply
                </button>
              </template>
              <button
                v-if="!email.isArchived"
                type="button"
                :disabled="isCheckingReply || isSendingReply"
                @click="archive"
              >
                Archive
              </button>
            </component>
          </div>
        </template>
        <div v-else class="mail-actions">
          <a
            v-if="safeFeedLink(post.url)"
            :href="safeFeedLink(post.url)"
            target="_blank"
            rel="noopener noreferrer"
            >Open original</a
          >
          <button v-if="!post.isDone" type="button" @click="markDone(post)">Mark done</button>
        </div>
      </div>
    </article>
  </div>
</template>

<style scoped>
.mail-view {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(328px, 28%) minmax(0, 1fr);
  gap: var(--space-4);
  padding: var(--space-3) var(--space-4);
  width: min(100%, 1552px);
  margin-inline: auto;
  color: var(--text-primary);
  font-size: var(--font-body);
  overflow-wrap: anywhere;
}
.mail-list {
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.mail-view.is-empty {
  display: flex;
  flex-direction: column;
  gap: 0;
}
.mail-view.is-empty .mail-header {
  width: min(100%, max(328px, 28%));
}
.mail-header,
nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
nav {
  gap: clamp(10px, 1vw, 20px);
}
a,
button,
summary,
:deep(.mail-actions button) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: var(--target-size);
  min-height: var(--target-size);
  border: none;
  background: transparent;
  font: inherit;
  font-weight: 600;
  color: inherit;
  cursor: pointer;
  text-decoration: none;
}
:is(a, button, summary):focus-visible,
:deep(.mail-actions button:focus-visible) {
  outline: 2px solid var(--focus-ring);
  outline-offset: -2px;
}
nav a {
  color: var(--text-secondary);
  border-bottom: 2px solid transparent;
  white-space: nowrap;
}
nav a[aria-current],
nav a:hover {
  color: var(--text-primary);
  border-color: currentColor;
}
details {
  position: relative;
}
summary {
  border-radius: var(--radius-pill);
  color: var(--text-secondary);
}
summary::-webkit-details-marker {
  display: none;
}
summary:hover,
details[open] summary,
.mail-options :is(a, button):hover {
  background: var(--light-sage);
}
.mail-options {
  display: grid;
  position: absolute;
  z-index: 1;
  right: 0;
  top: 100%;
  width: 224px;
  max-height: 50vh;
  overflow: auto;
  padding: var(--space-1);
  border-radius: var(--radius-menu);
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  box-shadow: 0 12px 32px color-mix(in srgb, var(--cookie-ink) 12%, transparent);
}
.mail-options :is(a, button) {
  justify-content: start;
  padding: 0 var(--space-2);
  border-radius: var(--radius-control);
}
.mail-rows {
  margin-top: var(--space-2);
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.mail-virtual-list {
  flex: 1;
  min-height: 0;
}
.mail-virtual-list :deep(.virtual-row) {
  padding-bottom: 4px;
}
.mail-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 4px var(--space-1);
  width: 100%;
  padding: var(--space-2);
  font-weight: 400;
  text-align: left;
  border-radius: var(--radius-row);
  font-size: 14px;
  line-height: 1.3;
  color: var(--text-secondary);
}
.mail-row:hover {
  background: var(--light-sage);
}
.mail-row[aria-current] {
  background: var(--sage);
  color: color-mix(in srgb, var(--text-secondary) 86%, var(--text-primary));
}
.mail-row span,
.mail-row strong {
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
}
.mail-row strong {
  grid-column: 1 / -1;
  color: var(--text-primary);
  font-size: var(--font-body);
  font-weight: 600;
  line-height: 1.35;
}
article {
  min-width: 0;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-panel);
  padding: var(--space-4) clamp(32px, 5vw, 64px);
  overflow-y: auto;
  line-height: 1.6;
}
article:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -2px;
}
.mail-content {
  max-width: 640px;
}
.byline,
[role='status'] {
  color: var(--text-secondary);
  font-size: 15px;
  line-height: 1.55;
}
h1 {
  font-size: 32px;
  font-weight: 700;
  letter-spacing: var(--heading-tracking);
  line-height: 1.2;
  margin: var(--space-1) 0 var(--space-3);
}
.key-points {
  padding: var(--space-2) var(--space-3);
  margin-bottom: var(--space-3);
  border-radius: var(--radius-row);
  background: var(--light-sage);
}
.key-points h2 {
  margin-bottom: var(--space-1);
  font-size: var(--font-body);
  line-height: 1.4;
}
.points {
  font-size: 17px;
  line-height: 1.5;
  padding-left: 20px;
}
.points li + li {
  margin-top: var(--space-1);
}
.read-full,
.conversation,
[role='alert'] button {
  color: var(--heading-accent);
  text-decoration: underline;
  text-underline-offset: 4px;
  font-size: 15px;
}
.read-full {
  margin-top: var(--space-2);
}
.conversation {
  display: flex;
  width: fit-content;
}
.mail-body {
  margin-block: var(--space-2);
}
:deep(.mail-actions) {
  display: flex;
  gap: var(--space-1);
  flex-wrap: wrap;
  margin-top: var(--space-3);
  font-size: 14px;
}
:deep(.mail-actions button),
.mail-actions a {
  padding: 0 var(--space-2);
  border-radius: var(--radius-control);
}
:deep(.mail-actions button:hover),
.mail-actions a:hover {
  text-decoration: underline;
  text-underline-offset: 4px;
}
:deep(.mail-actions button.primary) {
  background: var(--cookie-ink);
  color: var(--cookie-paper);
}
:deep(.mail-actions button.primary:focus-visible) {
  outline-offset: 2px;
}
:deep(.mail-actions button:disabled) {
  cursor: default;
  background: var(--bg-input);
  color: var(--text-secondary);
}
@media (max-width: 1000px) {
  .mail-view {
    padding-inline: var(--space-2);
    gap: var(--space-2);
  }
  article {
    padding: var(--space-3);
  }
}
@media (max-width: 760px) {
  .mail-view {
    display: flex;
    flex-direction: column;
    padding: var(--space-2);
    overflow-y: auto;
  }
  .mail-list,
  article {
    flex: none;
  }
  .mail-view.is-empty .mail-header {
    width: 100%;
  }
  .mail-rows {
    flex: none;
    max-height: 32vh;
  }
  .mail-virtual-list {
    max-height: 32vh;
  }
  article {
    padding: var(--space-2);
    overflow-y: visible;
  }
  .key-points {
    padding: var(--space-2);
  }
  nav {
    gap: var(--space-2);
  }
  .mail-row {
    padding: 12px;
  }
  .mail-row strong {
    white-space: normal;
  }
}
</style>
