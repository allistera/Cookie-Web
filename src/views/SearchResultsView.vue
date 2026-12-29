<script setup>
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { useSearchStore, DEFAULT_SEARCH_LIMIT } from '../stores/search'
import { useInboxStore, mapEmailRow } from '../stores/inbox'
import { allMail } from '../features/mail/mailView'
import { useSavedViewsStore } from '../stores/savedViews'
import { useToastStore } from '../stores/toasts'
import { fileRoute, fileOrigin } from '../features/documents/fileSearch'
import { eventRoute, eventWhen } from '../features/calendar/eventSearch'
import { isSomeday } from '../features/tasks/taskSomeday'
import {
  SAVED_VIEW_FOLDERS,
  pinnedSearchName,
  savedViewDraftFromQuery,
  savedViewMatchesRoute,
  savedViewMatchesSearch,
  savedViewNextPageQuery,
  savedViewPageState,
  savedViewPreviousPageQuery,
  savedViewRoute,
  savedViewScope,
  savedViewScopeLabel,
} from '../features/mail/savedViews'
import EmailRow from '../components/EmailRow.vue'
import { lazyComponent } from '../router/chunkReload'

// The reading panel belongs to the inbox view, so that view is mounted here
// without its list (reader-only) once an email is first opened.
const MailReader = lazyComponent(() => import('./TraditionalInboxView.vue'))

const route = useRoute()
const router = useRouter()
const store = useSearchStore()
const inboxStore = useInboxStore()
const savedViews = useSavedViewsStore()
const toasts = useToastStore()

const SCOPES = [
  { key: 'all', label: 'All' },
  { key: 'mail', label: 'Mail' },
  { key: 'documents', label: 'Docs' },
  { key: 'tasks', label: 'Tasks' },
  { key: 'events', label: 'Events' },
  { key: 'files', label: 'Files' },
]

const currentQuery = computed(() => {
  const value = Array.isArray(route.query.q) ? route.query.q[0] : route.query.q
  return String(value ?? '').trim()
})
const currentScope = computed(() =>
  SCOPES.some((s) => s.key === route.query.scope) ? route.query.scope : 'all',
)
const currentMode = computed(() => (route.query.mode === 'keyword' ? 'keyword' : undefined))
const activeSavedView = computed(() =>
  savedViews.views.find((view) => savedViewMatchesRoute(view, route)),
)
const activeSavedScope = computed(() =>
  activeSavedView.value ? savedViewScope(activeSavedView.value) : null,
)
const matchingPinnedView = computed(
  () =>
    activeSavedView.value ??
    savedViews.views.find((view) =>
      savedViewMatchesSearch(view, currentQuery.value, currentScope.value),
    ),
)
const verifiedPagination = computed(
  () => Boolean(activeSavedView.value) && activeSavedScope.value === 'mail',
)
const savedPage = computed(() => savedViewPageState(route.query))
const currentPage = computed(() => {
  if (verifiedPagination.value) return savedPage.value.trail.length
  const page = Number(route.query.page)
  return Number.isInteger(page) && page > 0 ? page : 0
})
const currentOffset = computed(() =>
  verifiedPagination.value ? savedPage.value.offset : currentPage.value * DEFAULT_SEARCH_LIMIT,
)
const canGoPrevious = computed(() =>
  verifiedPagination.value ? savedPage.value.trail.length > 0 : currentPage.value > 0,
)
const activeFolder = computed(() =>
  SAVED_VIEW_FOLDERS.find((option) => option.value === activeSavedView.value?.folder),
)
const activeScopeLabel = computed(() =>
  activeSavedScope.value ? savedViewScopeLabel(activeSavedScope.value) : '',
)

// The route is the source of truth (shareable, back-button friendly): any
// change to q/scope/mode/page re-fetches. clear() on unmount cancels
// whatever is in flight so a slow response can't land after the view is gone.
watch(
  [
    currentQuery,
    currentScope,
    currentMode,
    currentOffset,
    verifiedPagination,
    () => savedViews.ownerSub,
  ],
  () => {
    if (!currentQuery.value || !savedViews.ownerSub) {
      store.clear()
      return
    }
    store.search(currentQuery.value, {
      scope: currentScope.value,
      mode: currentMode.value,
      limit: DEFAULT_SEARCH_LIMIT,
      offset: currentOffset.value,
      verifiedPagination: verifiedPagination.value,
    })
  },
  { immediate: true },
)

// A mail result opens in the reading panel over this page, which keeps its
// results, scroll position and address. The reader is the inbox store's, so
// one left open on another page is closed on arrival, and the one opened
// here is closed on leaving: neither should cover a list it did not come from.
const readerMounted = ref(false)
inboxStore.closeReader()
watch(
  () => inboxStore.openEmailId,
  (id) => {
    if (id) readerMounted.value = true
  },
)

onBeforeUnmount(() => {
  store.clear()
  inboxStore.closeReader()
})

function switchScope(scope) {
  if (scope === currentScope.value) return
  router.replace({
    name: 'search',
    query: {
      ...route.query,
      scope,
      page: undefined,
      view: undefined,
      cursor: undefined,
      trail: undefined,
    },
  })
}

function goToPage(page) {
  if (page < 0 || page === currentPage.value || (page > currentPage.value && !store.hasMore)) return
  router.replace({ name: 'search', query: { ...route.query, page: page || undefined } })
}

function goToNextPage() {
  if (!verifiedPagination.value) return goToPage(currentPage.value + 1)
  const query = savedViewNextPageQuery(route.query, store.nextOffset)
  if (query) router.push({ name: 'search', query })
}

function goToPreviousPage() {
  if (!verifiedPagination.value) return goToPage(currentPage.value - 1)
  const query = savedViewPreviousPageQuery(route.query)
  if (query) router.push({ name: 'search', query })
}

// Both open the shared saved-view form (SavedViewEditor in App.vue).
function openSaveDialog() {
  savedViews.openEditor({
    draft: { ...savedViewDraftFromQuery(currentQuery.value), scope: 'mail' },
  })
}

function editActiveView() {
  if (activeSavedView.value) savedViews.openEditor({ view: activeSavedView.value })
}

async function togglePinSearch() {
  if (!currentQuery.value || savedViews.saving) return
  if (!savedViews.loaded) {
    await savedViews.load()
    if (!savedViews.loaded) {
      toasts.notify(savedViews.error || 'Could not load saved views. Try again.', 'error')
      return
    }
  }
  const existing = matchingPinnedView.value
  if (existing) {
    const removed = await savedViews.deleteView(existing.id)
    if (!removed) {
      toasts.notify(savedViews.error || 'Could not unpin the search. Please try again.', 'error')
      return
    }
    if (route.query.view === existing.id) {
      await router.replace({
        name: 'search',
        query: { ...route.query, view: undefined, cursor: undefined, trail: undefined },
      })
    }
    toasts.notify(`Unpinned "${existing.name}" from the sidebar.`, 'info', {
      label: 'Undo',
      run: async () => {
        const restored = await savedViews.restoreView(removed.view, removed.index)
        if (!restored) {
          toasts.notify(savedViews.error || 'Could not restore the pinned search.', 'error')
        }
      },
    })
    return
  }

  const fields =
    currentScope.value === 'mail'
      ? (() => {
          const draft = savedViewDraftFromQuery(currentQuery.value)
          return {
            name: pinnedSearchName(draft.query, 'mail', savedViews.views),
            query: draft.query,
            folder: draft.folder,
          }
        })()
      : {
          name: pinnedSearchName(currentQuery.value, currentScope.value, savedViews.views),
          query: currentQuery.value,
          scope: currentScope.value,
        }

  const created = await savedViews.createView(fields)
  if (!created) {
    toasts.notify(savedViews.error || 'Could not pin this search. Please try again.', 'error')
    return
  }
  await router.replace(savedViewRoute(created))
  toasts.notify(`Pinned "${created.name}" to the sidebar.`, 'info')
}

function askAssistant() {
  if (!currentQuery.value) return
  inboxStore.askAssistant(currentQuery.value)
}

// Mail rows arrive in the same raw shape mapEmailRow already normalizes for
// the inbox list, so EmailRow (the inbox's own row component) renders them
// unchanged. Reactive, so the row shows what the store changes on it: read
// once opened, starred from the row or from the reader.
function toEmailRow(row) {
  return reactive(mapEmailRow(row))
}

function rowSender(email) {
  return email.isSent ? `To: ${email.to ?? email.address}` : email.sender
}

// Opens the row's own email as a linked message: a result can be sent, done
// or older than the loaded inbox, so it is not added to the inbox list.
function openEmailResult(email) {
  inboxStore.openReader(email, { linked: true })
}

function openDocumentResult(row) {
  router.push(`/documents/${row.id}`)
}

// The detail panel resolves a task out of the loaded list, so the route must
// carry the task's own project (null means the Inbox) alongside the task id.
function openTaskResult(row) {
  router.push({ path: '/tasks', query: { project: row.projectId ?? 'inbox', task: row.id } })
}

const mappedResults = computed(() =>
  store.results.map((row) => {
    if (row.type !== 'email') return { row }
    const email = toEmailRow(row)
    return { row, email, sender: rowSender(email) }
  }),
)

function toggleStarRow(email) {
  inboxStore.toggleStar(email)
}

function toggleUnreadRow(email) {
  inboxStore.setUnread(email, !email.unread)
}

const DUE_FMT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
})

function formatDue(dueDate) {
  if (isSomeday(dueDate)) return 'Someday'
  const date = new Date(`${dueDate}T00:00:00`)
  return Number.isNaN(date.getTime()) ? '' : `Due ${DUE_FMT.format(date)}`
}

const UPDATED_FMT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})

function formatUpdated(epochMs) {
  const date = new Date(epochMs)
  // Intl.DateTimeFormat throws on an invalid date, unlike toLocaleString.
  return Number.isNaN(date.getTime()) ? '' : UPDATED_FMT.format(date)
}

const errorMessage = computed(() => {
  if (store.error === 'unavailable') return 'Search is temporarily unavailable.'
  if (store.error === 'query') return store.queryError
  if (store.error === 'invalid') return 'Enter a longer search term.'
  if (store.error === 'failed') return 'Search failed. Please try again.'
  return ''
})
</script>

<template>
  <div class="search-results-view page">
    <header class="search-results-header">
      <div class="search-results-title-row">
        <h1 class="page-title">
          {{
            activeSavedView?.name ||
            (currentScope === 'mail' && currentQuery === allMail.query.q
              ? 'All mail'
              : 'Search results')
          }}
        </h1>
        <div class="search-results-actions">
          <RouterLink
            v-if="currentScope !== 'mail' || currentQuery !== allMail.query.q"
            :to="allMail"
            class="all-mail-link"
            >All mail</RouterLink
          >
          <template v-if="currentQuery">
            <button
              type="button"
              class="btn btn-secondary search-pin-btn"
              :class="{ pinned: Boolean(matchingPinnedView) }"
              :aria-pressed="Boolean(matchingPinnedView)"
              :disabled="savedViews.saving"
              :title="matchingPinnedView ? 'Unpin from sidebar' : 'Pin search to sidebar'"
              @click="togglePinSearch"
            >
              <span
                class="material-symbols-outlined"
                :class="{ 'fill-icon': Boolean(matchingPinnedView) }"
                aria-hidden="true"
              >
                push_pin
              </span>
              <span>{{ matchingPinnedView ? 'Pinned' : 'Pin search' }}</span>
            </button>
            <button
              v-if="currentScope === 'mail' && !activeSavedView"
              type="button"
              class="btn btn-secondary search-save-view"
              @click="openSaveDialog"
            >
              Save as view
            </button>
            <button
              v-if="activeSavedView"
              type="button"
              class="btn btn-secondary search-save-view"
              @click="editActiveView"
            >
              Edit view
            </button>
          </template>
        </div>
      </div>
      <p
        v-if="activeSavedView && activeSavedScope === 'mail'"
        class="page-subtitle search-results-subtitle"
      >
        Saved mail view · {{ activeFolder?.label }} · Keyword search
      </p>
      <p v-else-if="activeSavedView" class="page-subtitle search-results-subtitle">
        Pinned search · {{ activeScopeLabel }}
      </p>
      <p v-if="currentQuery" class="page-subtitle search-results-subtitle">
        Showing results for <strong>&ldquo;{{ currentQuery }}&rdquo;</strong>
      </p>
      <p
        v-if="activeSavedView && activeSavedScope === 'mail'"
        class="page-subtitle search-results-subtitle"
      >
        Views can overlap. Saving or deleting a view does not move messages.
      </p>
      <p
        v-if="!store.loading && !store.error && currentQuery"
        class="page-subtitle search-results-subtitle"
      >
        About {{ store.estimatedTotalHits }} matching
        {{ currentScope === 'mail' ? 'emails' : 'items' }}
        (search estimate).
      </p>
    </header>

    <div class="search-results-tabs">
      <div class="segmented" role="tablist" aria-label="Search in">
        <button
          v-for="scope in SCOPES"
          :key="scope.key"
          type="button"
          role="tab"
          class="search-results-tab"
          :class="{ active: currentScope === scope.key }"
          :aria-selected="currentScope === scope.key"
          @click="switchScope(scope.key)"
        >
          {{ scope.label }}
        </button>
      </div>
      <button
        v-if="currentQuery"
        type="button"
        class="btn btn-secondary search-results-ask"
        @click="askAssistant"
      >
        <span class="material-symbols-outlined text-purple" aria-hidden="true">chat_bubble</span>
        <span>Ask the assistant about: &ldquo;{{ currentQuery }}&rdquo;</span>
      </button>
    </div>

    <div v-if="store.loading" class="search-results-loading loading-state">
      <div class="spinner"></div>
    </div>

    <div v-else-if="errorMessage" class="search-results-empty empty-state">
      <p>{{ errorMessage }}</p>
    </div>

    <div v-else-if="!currentQuery" class="search-results-empty empty-state">
      <p>Type a search above to get started.</p>
    </div>

    <div v-else-if="!store.results.length" class="search-results-empty empty-state">
      <p v-if="store.scanLimitReached">No live messages found within the verified scan limit.</p>
      <p v-else>No results for &ldquo;{{ currentQuery }}&rdquo;.</p>
    </div>

    <ul v-else class="search-results-list">
      <li
        v-for="{ row, email, sender } in mappedResults"
        :key="`${row.type}-${row.id}`"
        class="search-results-item"
      >
        <EmailRow
          v-if="row.type === 'email'"
          :email="email"
          :sender="sender"
          :has-ai-summary="email.hasAiSummary"
          :show-done="false"
          :selectable="false"
          :open="email.id === inboxStore.openEmailId"
          @open="openEmailResult(email)"
          @toggle-star="toggleStarRow"
          @toggle-unread="toggleUnreadRow"
        />
        <button
          v-else-if="row.type === 'file'"
          type="button"
          class="search-result-file"
          @click.stop="router.push(fileRoute(row))"
        >
          <span class="material-symbols-outlined" aria-hidden="true">{{
            row.messageId ? 'attach_file' : 'description'
          }}</span>
          <span class="search-result-file-body">
            <span class="search-result-file-title">{{ row.title }}</span>
            <span class="search-result-file-origin">{{ fileOrigin(row) }}</span>
            <span v-if="row.snippet" class="search-result-file-snippet">{{ row.snippet }}</span>
          </span>
        </button>
        <button
          v-else-if="row.type === 'event'"
          type="button"
          class="search-result-event"
          @click="router.push(eventRoute(row))"
        >
          <span class="material-symbols-outlined" aria-hidden="true">calendar_month</span>
          <span class="search-result-event-body">
            <span class="search-result-event-title">{{ row.title || 'Untitled event' }}</span>
            <span class="search-result-event-meta">
              <span class="search-result-event-when">{{ eventWhen(row) }}</span>
              <span v-if="row.location" class="search-result-event-location">{{
                row.location
              }}</span>
            </span>
          </span>
        </button>
        <button
          v-else-if="row.type === 'task'"
          type="button"
          class="search-result-task"
          @click="openTaskResult(row)"
        >
          <span class="material-symbols-outlined search-result-task-icon" aria-hidden="true">
            task_alt
          </span>
          <span class="search-result-task-body">
            <span class="search-result-task-title">{{ row.content }}</span>
            <span v-if="row.description || row.dueDate" class="search-result-task-meta">
              <span v-if="row.dueDate" class="search-result-task-due">
                {{ formatDue(row.dueDate) }}
              </span>
              <span v-if="row.description" class="search-result-task-description">
                {{ row.description }}
              </span>
            </span>
          </span>
        </button>
        <button v-else type="button" class="search-result-doc" @click="openDocumentResult(row)">
          <span class="material-symbols-outlined search-result-doc-icon" aria-hidden="true">
            description
          </span>
          <span class="search-result-doc-body">
            <span class="search-result-doc-title">
              {{ row.title || 'Untitled' }}
              <span
                v-if="row.starred"
                class="material-symbols-outlined search-result-doc-star"
                aria-hidden="true"
                >star</span
              >
            </span>
            <span class="search-result-doc-meta">
              <span v-for="tag in row.tags" :key="tag" class="search-result-doc-tag">
                #{{ tag }}
              </span>
              <span class="search-result-doc-date"
                >Updated {{ formatUpdated(row.updated_at) }}</span
              >
            </span>
          </span>
        </button>
      </li>
    </ul>

    <div
      v-if="(store.results.length || canGoPrevious) && (canGoPrevious || store.hasMore)"
      class="search-results-pagination"
    >
      <button
        type="button"
        class="btn btn-secondary"
        :disabled="!canGoPrevious"
        @click="goToPreviousPage"
      >
        Previous
      </button>
      <span>Page {{ currentPage + 1 }}</span>
      <button
        type="button"
        class="btn btn-secondary"
        :disabled="!store.hasMore"
        @click="goToNextPage"
      >
        Next
      </button>
    </div>

    <p v-if="store.scanLimitReached" class="search-results-scan-warning" role="alert">
      Search scan limit reached after 1,000 indexed hits. Later mail may exist; this is not a
      confirmed end of results.
    </p>

    <MailReader v-if="readerMounted" reader-only />
  </div>
</template>

<style scoped>
.all-mail-link {
  display: inline-flex;
  align-items: center;
  min-height: var(--target-size);
  color: var(--text-primary);
  font-size: var(--font-body);
  font-weight: 600;
  text-underline-offset: 4px;
}
.all-mail-link:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

.search-results-view {
  height: 100%;
  overflow-y: auto;
}

.search-results-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.search-results-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.search-pin-btn.pinned {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--text-blue);
}

.search-results-tabs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin: 20px 0;
}

.search-results-tabs .segmented {
  max-width: 100%;
  flex-wrap: wrap;
}

.search-results-ask {
  margin-left: auto;
}

.search-results-list {
  list-style: none;
  margin: 0;
  padding: 0;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  overflow: hidden;
}

.search-results-item + .search-results-item {
  border-top: 1px solid var(--border-color);
}

.search-result-doc {
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  padding: 12px 16px;
  background: none;
  border: none;
  text-align: left;
  cursor: pointer;
  color: var(--text-primary);
  font: inherit;
}

.search-result-doc:hover {
  background-color: var(--bg-hover);
}

.search-result-doc-icon {
  color: var(--text-blue);
}

.search-result-doc-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.search-result-doc-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  font-weight: 500;
}

.search-result-doc-star {
  font-size: 16px;
  color: var(--ni-star);
}

.search-result-doc-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 12px;
  color: var(--text-secondary);
}

.search-result-doc-tag {
  color: var(--text-blue);
}

.search-result-file-origin {
  color: var(--text-blue);
  font-size: 12px;
}

.search-result-file-snippet {
  font-size: 13px;
  line-height: 1.45;
  color: var(--text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.search-result-file-body {
  overflow-wrap: anywhere;
}

.search-result-file,
.search-result-event,
.search-result-task {
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  padding: 12px 16px;
  background: none;
  border: none;
  text-align: left;
  cursor: pointer;
  color: var(--text-primary);
  font: inherit;
}

.search-result-file:hover,
.search-result-event:hover,
.search-result-task:hover {
  background-color: var(--bg-hover);
}

.search-result-file .material-symbols-outlined,
.search-result-event .material-symbols-outlined,
.search-result-task-icon {
  color: var(--text-blue);
}

.search-result-file-body,
.search-result-event-body,
.search-result-task-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.search-result-file-title,
.search-result-event-title,
.search-result-task-title {
  font-size: 14px;
  font-weight: 500;
}

.search-result-event-meta,
.search-result-task-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 12px;
  color: var(--text-secondary);
  min-width: 0;
}

.search-result-event-when,
.search-result-task-due {
  color: var(--text-blue);
  flex-shrink: 0;
}

/* Descriptions can run long (and multiline); the row shows one line. */
.search-result-event-location,
.search-result-task-description {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.search-results-pagination {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 16px;
  margin-top: 20px;
  font-size: 13px;
  color: var(--text-secondary);
}

.search-results-scan-warning {
  margin-top: 16px;
  color: var(--ni-star);
  font-size: 13px;
}
</style>
