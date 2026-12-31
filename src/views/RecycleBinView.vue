<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import { useInboxStore } from '../stores/inbox'
import { useProjectsStore } from '../stores/projects'
import { useRecycleBinStore } from '../stores/recycleBin'
import { useToastStore } from '../stores/toasts'

const TABS = [
  { key: 'all', label: 'All' },
  { key: 'email', label: 'Mail', icon: 'mail' },
  { key: 'document', label: 'Docs', icon: 'description' },
  { key: 'file', label: 'Files', icon: 'attach_file' },
  { key: 'task', label: 'Tasks', icon: 'task_alt' },
  { key: 'project', label: 'Projects', icon: 'folder' },
  { key: 'event', label: 'Events', icon: 'calendar_month' },
]

const ICON_BY_TYPE = Object.fromEntries(TABS.filter((t) => t.icon).map((t) => [t.key, t.icon]))
const LABEL_BY_TYPE = Object.fromEntries(TABS.map((t) => [t.key, t.label]))
const DATE_FMT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })

const store = useRecycleBinStore()
const inboxStore = useInboxStore()
const toasts = useToastStore()
const router = useRouter()

const filterText = ref('')
const confirmEmptyDialog = ref(null)

const visibleItems = computed(() => {
  const needle = filterText.value.trim().toLocaleLowerCase()
  if (!needle) return store.items
  return store.items.filter(
    (item) =>
      item.title.toLocaleLowerCase().includes(needle) ||
      item.subtitle.toLocaleLowerCase().includes(needle),
  )
})

const activeCount = computed(() => store.counts[store.filter] ?? 0)
const emptyLabel = computed(() =>
  store.filter === 'all' ? 'Empty bin' : `Empty ${LABEL_BY_TYPE[store.filter]}`,
)

function iconFor(type) {
  return ICON_BY_TYPE[type] ?? 'delete'
}

function isBusy(item) {
  return Boolean(store.busyIds[`${item.type}:${item.id}`])
}

function formatMeta(item) {
  const deleted = new Date(item.deletedAt)
  const expires = new Date(item.expiresAt)
  const deletedText = Number.isNaN(deleted.getTime()) ? '' : `Deleted ${DATE_FMT.format(deleted)}`
  const msLeft = expires.getTime() - Date.now()
  const daysLeft = Number.isFinite(msLeft) ? Math.max(0, Math.ceil(msLeft / 86_400_000)) : null
  const expiryText =
    daysLeft === null
      ? ''
      : daysLeft === 0
        ? 'Expires today'
        : daysLeft === 1
          ? '1 day left'
          : `${daysLeft} days left`
  return [item.subtitle, deletedText, expiryText].filter(Boolean).join(' · ')
}

function selectTab(key) {
  if (key === store.filter) return
  void store.load(key)
}

async function restoreItem(item) {
  const restored = await store.restore(item)
  if (!restored) {
    toasts.notify(store.error || 'Could not restore this item.', 'error')
    return
  }
  if (restored.type === 'email') void inboxStore.refreshInbox()
  if (restored.type === 'project') void useProjectsStore().loadProjects({ force: true })
  const message = restored.fallback
    ? `Restored "${restored.title}". ${restored.fallback}`
    : `Restored "${restored.title}".`
  toasts.notify(message, 'info', {
    label: 'Open',
    undo: false,
    run: () => router.push(restored.destination),
  })
}

async function deleteItemPermanently(item) {
  if (!window.confirm(`Permanently delete "${item.title}"? This cannot be undone.`)) return
  const ok = await store.deletePermanently(item)
  if (!ok) {
    toasts.notify(store.error || 'Could not delete this item permanently.', 'error')
    return
  }
  toasts.notify(`Permanently deleted "${item.title}".`, 'info')
}

function openEmptyDialog() {
  confirmEmptyDialog.value?.showModal()
}

function closeEmptyDialog() {
  if (confirmEmptyDialog.value?.open) confirmEmptyDialog.value.close()
}

async function confirmEmpty() {
  closeEmptyDialog()
  const deleted = await store.empty(store.filter)
  if (deleted === null) {
    toasts.notify(store.error || 'Could not empty the recycle bin.', 'error')
    return
  }
  toasts.notify(
    deleted === 1 ? 'Permanently deleted 1 item.' : `Permanently deleted ${deleted} items.`,
    'info',
  )
}

watch(
  () => inboxStore.composeOwnerSub,
  (sub) => {
    store.reset()
    if (sub) void store.load('all')
  },
)

onMounted(() => {
  if (inboxStore.composeOwnerSub) void store.load('all')
})
</script>

<template>
  <div class="recycle-bin-view page">
    <header class="recycle-bin-header">
      <div class="recycle-bin-title-row">
        <h1 class="page-title">Recycle Bin</h1>
        <button
          type="button"
          class="btn btn-secondary recycle-bin-empty-btn"
          :disabled="store.loading || store.emptying || activeCount === 0"
          @click="openEmptyDialog"
        >
          <span class="material-symbols-outlined" aria-hidden="true">delete</span>
          <span>{{ emptyLabel }}</span>
        </button>
      </div>
      <p class="page-subtitle">
        Deleted emails, documents, files, tasks, projects and events stay here for
        {{ store.retentionDays }} days before permanent removal.
      </p>
    </header>

    <div class="recycle-bin-controls">
      <div class="segmented" role="tablist" aria-label="Filter deleted items by type">
        <button
          v-for="tab in TABS"
          :key="tab.key"
          type="button"
          role="tab"
          class="recycle-bin-tab"
          :class="{ active: store.filter === tab.key }"
          :aria-selected="store.filter === tab.key"
          @click="selectTab(tab.key)"
        >
          <span>{{ tab.label }}</span>
          <span v-if="store.counts[tab.key]" class="recycle-bin-tab-count">
            {{ store.counts[tab.key] }}
          </span>
        </button>
      </div>
      <input
        v-model="filterText"
        type="search"
        class="recycle-bin-search"
        placeholder="Filter deleted items…"
        aria-label="Filter deleted items"
      />
    </div>

    <div v-if="store.loading" class="loading-state">
      <div class="spinner"></div>
    </div>

    <div v-else-if="store.error && !store.items.length" class="empty-state">
      <p>{{ store.error }}</p>
      <button type="button" class="btn btn-secondary" @click="store.load()">Retry</button>
    </div>

    <div v-else-if="!visibleItems.length" class="empty-state">
      <p v-if="filterText.trim()">No deleted items match &ldquo;{{ filterText.trim() }}&rdquo;.</p>
      <p v-else-if="store.filter === 'all'">Recycle bin is empty.</p>
      <p v-else>
        No deleted {{ LABEL_BY_TYPE[store.filter].toLocaleLowerCase() }} in the recycle bin.
      </p>
    </div>

    <ul v-else class="recycle-bin-list">
      <li v-for="item in visibleItems" :key="`${item.type}-${item.id}`" class="recycle-bin-row">
        <span class="material-symbols-outlined recycle-bin-icon" aria-hidden="true">
          {{ iconFor(item.type) }}
        </span>
        <div class="recycle-bin-body">
          <div class="recycle-bin-title">{{ item.title }}</div>
          <div class="recycle-bin-meta">{{ formatMeta(item) }}</div>
        </div>
        <div class="recycle-bin-actions">
          <button
            type="button"
            class="btn btn-secondary recycle-bin-restore"
            :disabled="isBusy(item) || store.emptying"
            @click="restoreItem(item)"
          >
            Restore
          </button>
          <button
            type="button"
            class="btn btn-text recycle-bin-delete"
            :aria-label="`Delete ${item.title} permanently`"
            :disabled="isBusy(item) || store.emptying"
            @click="deleteItemPermanently(item)"
          >
            Delete permanently
          </button>
        </div>
      </li>
    </ul>

    <dialog
      ref="confirmEmptyDialog"
      class="recycle-bin-dialog"
      aria-label="Empty recycle bin"
      @cancel.prevent="closeEmptyDialog"
      @click.stop
      @keydown.stop
    >
      <h2>{{ emptyLabel }}?</h2>
      <p>
        Permanently delete
        {{ activeCount === 1 ? '1 item' : `${activeCount} items` }}
        {{
          store.filter === 'all' ? 'from the recycle bin' : `from ${LABEL_BY_TYPE[store.filter]}`
        }}? This cannot be undone.
      </p>
      <div class="recycle-bin-dialog-actions">
        <button type="button" class="btn btn-secondary" @click="closeEmptyDialog">Cancel</button>
        <button type="button" class="btn btn-danger" @click="confirmEmpty">
          Delete permanently
        </button>
      </div>
    </dialog>
  </div>
</template>

<style scoped>
.recycle-bin-view {
  height: 100%;
  overflow-y: auto;
}

.recycle-bin-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.recycle-bin-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin: 20px 0;
}

.recycle-bin-controls .segmented {
  max-width: 100%;
  flex-wrap: wrap;
}

.recycle-bin-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.recycle-bin-tab-count {
  font-size: 11px;
  color: var(--text-secondary);
}

.recycle-bin-search {
  margin-left: auto;
  min-width: 220px;
  padding: 7px 11px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-control);
  background: var(--bg-input);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
}

.recycle-bin-list {
  list-style: none;
  margin: 0;
  padding: 0;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  overflow: hidden;
}

.recycle-bin-row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 12px 16px;
}

.recycle-bin-row + .recycle-bin-row {
  border-top: 1px solid var(--border-color);
}

.recycle-bin-icon {
  color: var(--text-blue);
  flex-shrink: 0;
}

.recycle-bin-body {
  flex: 1;
  min-width: 0;
}

.recycle-bin-title {
  font-size: 14px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.recycle-bin-meta {
  margin-top: 3px;
  font-size: 12px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.recycle-bin-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.recycle-bin-delete {
  color: var(--danger);
}

.recycle-bin-dialog {
  width: min(440px, calc(100vw - 32px));
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  padding: 20px;
  background: var(--bg-card);
  color: var(--text-primary);
}

.recycle-bin-dialog::backdrop {
  background: var(--backdrop);
}

.recycle-bin-dialog h2 {
  margin: 0 0 8px;
  font-size: 18px;
}

.recycle-bin-dialog p {
  margin: 0 0 18px;
  color: var(--text-secondary);
  font-size: 14px;
}

.recycle-bin-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
