<script setup>
import { onMounted, ref } from 'vue'
import { useInboxStore } from '../stores/inbox'
import { useToastStore } from '../stores/toasts'

const store = useInboxStore()
const toasts = useToastStore()
const cancellingIds = ref(new Set())

const SCHEDULED_FMT = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})

onMounted(() => {
  store.loadScheduledSends()
})

function formatScheduledFor(scheduledFor) {
  const date = new Date(scheduledFor)
  return Number.isNaN(date.getTime()) ? '' : SCHEDULED_FMT.format(date)
}

function statusLabel(item) {
  return (
    {
      failed: 'Failed to send',
      uncertain: 'Delivery needs confirmation',
      sending: 'Sending…',
      sent: 'Sent',
    }[item.status] ?? formatScheduledFor(item.scheduledFor)
  )
}

// Cancelling reopens the draft in the composer (see store.cancelScheduledSend),
// so a failure here just needs to tell the user — nothing to roll back
// locally, the row is still in the list either way.
async function cancel(scheduledSend) {
  if (cancellingIds.value.has(scheduledSend.id)) return
  cancellingIds.value = new Set(cancellingIds.value).add(scheduledSend.id)
  try {
    await store.cancelScheduledSend(scheduledSend)
  } catch (error) {
    console.error('Failed to cancel scheduled send:', error)
    toasts.notify('Failed to cancel scheduled send.', 'error')
  } finally {
    const next = new Set(cancellingIds.value)
    next.delete(scheduledSend.id)
    cancellingIds.value = next
  }
}
</script>

<template>
  <div class="scheduled-sends-view">
    <div class="scheduled-sends-page page page-wide">
      <header class="page-header">
        <div class="ni-title">
          <span class="material-symbols-outlined ni-title-icon" aria-hidden="true">upcoming</span>
          <h1 class="page-title">Scheduled</h1>
        </div>
        <p class="page-subtitle">
          Mail queued to send later. Cancel any time before it goes out to edit or discard it.
        </p>
      </header>

      <!-- Loading, then error, then empty: the empty message must never stand
           in for a request that is still running or that failed. -->
      <div
        v-if="store.isScheduledSendsLoading && !store.isScheduledSendsLoaded"
        class="scheduled-sends-loading loading-state"
        role="status"
        aria-label="Loading scheduled mail"
      >
        <div class="spinner"></div>
      </div>

      <div v-else-if="store.scheduledSendsError" class="scheduled-sends-error" role="alert">
        <p>{{ store.scheduledSendsError }}</p>
        <button type="button" class="btn btn-secondary" @click="store.loadScheduledSends()">
          Try again
        </button>
      </div>

      <div v-else-if="!store.scheduledSends.length" class="scheduled-sends-empty empty-state">
        Nothing is scheduled to send later.
      </div>

      <ul v-else class="scheduled-sends-list">
        <li v-for="item in store.scheduledSends" :key="item.id" class="scheduled-sends-row">
          <div class="scheduled-sends-info">
            <span class="scheduled-sends-subject">{{ item.subject || '(no subject)' }}</span>
            <span class="scheduled-sends-to">To: {{ item.toAddresses }}</span>
          </div>
          <span
            class="scheduled-sends-time"
            :class="{ 'is-failed': item.status === 'failed' || item.status === 'uncertain' }"
          >
            {{ statusLabel(item) }}
          </span>
          <button
            type="button"
            class="btn btn-secondary scheduled-sends-cancel"
            :disabled="
              cancellingIds.has(item.id) || Boolean(item.status && item.status !== 'pending')
            "
            @click="cancel(item)"
          >
            Cancel
          </button>
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
/* .main-content clips what overflows it, so the view scrolls itself. The
   scroller spans the panel, keeping the scrollbar at the panel's edge. */
.scheduled-sends-view {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.scheduled-sends-error {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
  padding: 24px 0;
  color: var(--text-secondary);
}

.scheduled-sends-error p {
  margin: 0;
}

.scheduled-sends-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.scheduled-sends-row {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 12px 16px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  background: var(--bg-card);
}

.scheduled-sends-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}

.scheduled-sends-subject {
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scheduled-sends-to {
  font-size: 13px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scheduled-sends-time {
  flex: 0 0 auto;
  font-size: 13px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.scheduled-sends-time.is-failed {
  color: var(--danger);
  font-weight: 600;
}

.scheduled-sends-cancel {
  flex: 0 0 auto;
}
</style>
