<script>
import { onBeforeUnmount, onMounted, ref } from 'vue'

// One clock for every row, so the Email Expiry marker's day count moves on
// while the list stays open. It runs only while a row is mounted.
const now = ref(Date.now())
let rows = 0
let timer
function useExpiryClock() {
  onMounted(() => {
    if (rows++) return
    now.value = Date.now()
    timer = setInterval(() => (now.value = Date.now()), 3_600_000)
  })
  onBeforeUnmount(() => {
    rows -= 1
    if (!rows) clearInterval(timer)
  })
}
</script>

<script setup>
// One inbox list row, extracted from TraditionalInboxView so Vue can skip
// re-rendering untouched rows: rendered inline, any one email changing
// (star, read toggle, selection, a realtime refresh) re-diffed every loaded
// row — noticeable after a few Load More pages. As a component boundary, a
// row re-renders only when its own props change or a field of its own email
// mutates. The parent must bind stable handler references (not inline
// arrows, which get a new identity per parent render and would defeat the
// props-equality skip); the row emits its email as the payload instead.
import { useInboxStore } from '../stores/inbox'
import { endEmailDrag, startEmailDrag } from '../features/calendar/emailDrag'
import { useCalendarRail } from '../composables/useCalendarRail'

defineProps({
  email: { type: Object, required: true },
  sender: { type: String, required: true },
  readReceiptTitle: { type: String, default: '' },
  checked: { type: Boolean, default: false },
  open: { type: Boolean, default: false },
  highlighted: { type: Boolean, default: false },
  hasAiSummary: { type: Boolean, default: false },
  showDone: { type: Boolean, default: true },
  selectable: { type: Boolean, default: true },
})

defineEmits(['open', 'toggle-select', 'toggle-star', 'done', 'toggle-unread'])

const FOLLOW_UP_FMT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})

// Email Expiry's marker. A day count inline: emailExpiry.js would bring its
// API calls into the inbox chunk for one line of arithmetic. Starred and kept
// mail is never deleted (Keep also clears the date on the row).
const kept = useInboxStore().keptMessageIds
// Rows drag onto the calendar sidebar only while it is open; otherwise a
// press-and-drag selects the row's text as before.
const { isOpen: calendarRailOpen } = useCalendarRail()
useExpiryClock()
function expiryTitle({ id, expiresAt, starred }) {
  const left = Date.parse(expiresAt) - now.value
  if (starred || kept.has(id) || Number.isNaN(left)) return ''
  return left > 864e5
    ? `Will be deleted in ${Math.ceil(left / 864e5)} days`
    : 'Will be deleted today'
}

function followUpTitle(followUpAt) {
  const date = new Date(followUpAt)
  return Number.isNaN(date.getTime()) ? 'Follow up' : `Follow up ${FOLLOW_UP_FMT.format(date)}`
}
</script>

<template>
  <!-- The row is the only way to open a message, so it is a real keyboard
       target: focusable, named for assistive tech, and opened by Enter. Space
       ticks it instead, as it does for the highlighted row (see onKeydown in
       TraditionalInboxView.vue), so the key means one thing however the row
       came to be the current one. -->
  <div
    class="ni-row"
    :class="{ unread: email.unread, selected: open, checked, highlighted }"
    role="button"
    tabindex="0"
    :aria-label="`${sender}: ${email.subject}`"
    :draggable="calendarRailOpen"
    @dragstart="startEmailDrag($event.dataTransfer, email)"
    @dragend="endEmailDrag"
    @click="$emit('open', email)"
    @keydown.enter.self.prevent="$emit('open', email)"
    @keydown.space.self.prevent="selectable && $emit('toggle-select', email)"
  >
    <div class="ni-lead">
      <span
        v-if="selectable"
        class="ni-checkbox"
        :class="{ checked }"
        role="checkbox"
        tabindex="0"
        :aria-checked="checked ? 'true' : 'false'"
        :aria-label="`Select ${email.subject}`"
        @click.stop="$emit('toggle-select', email)"
        @keydown.enter.stop.prevent="$emit('toggle-select', email)"
        @keydown.space.stop.prevent="$emit('toggle-select', email)"
      ></span>
      <span class="ni-dot" v-if="email.unread"></span>
    </div>
    <div class="ni-sender">{{ sender }}</div>
    <div class="ni-subject">
      <span
        v-if="hasAiSummary"
        class="material-symbols-outlined ni-ai-generated-icon"
        aria-hidden="true"
        >auto_awesome</span
      >
      <!-- Subject in bold, then a sentence or two of preview beneath it. -->
      <span class="ni-subject-lines">
        <span class="ni-subject-text">{{ email.subject }}</span>
        <span v-if="email.preview" class="ni-preview">{{ email.preview }}</span>
      </span>
    </div>
    <div class="ni-row-labels">
      <span
        v-for="label in email.labels"
        :key="label.name"
        class="ni-label-pill ni-label-pill-sm"
        :style="{ color: label.color, backgroundColor: label.color + '1f' }"
      >
        {{ label.name }}
      </span>
    </div>
    <div class="ni-date">
      <span
        v-if="email.followUpAt"
        class="ni-follow-up-status"
        :title="followUpTitle(email.followUpAt)"
      >
        <span class="material-symbols-outlined" aria-hidden="true">notifications_active</span>
        Follow up
      </span>
      <span
        v-if="email.isSent"
        class="ni-read-status"
        :class="{ opened: email.readAt }"
        :title="readReceiptTitle"
      >
        <span class="material-symbols-outlined" aria-hidden="true">{{
          email.readAt ? 'done_all' : 'check'
        }}</span>
        {{ email.readAt ? 'Opened' : 'Sent' }}
      </span>
      <span
        v-if="expiryTitle(email)"
        class="material-symbols-outlined ni-row-expiry-icon"
        role="img"
        :title="expiryTitle(email)"
        :aria-label="expiryTitle(email)"
        >schedule</span
      >
      <span
        v-if="email.hasAttachments"
        class="material-symbols-outlined ni-row-attachment-icon"
        role="img"
        title="Has attachments"
        aria-label="Has attachments"
        >attach_file</span
      >
      <span>{{ email.date }}</span>
    </div>
    <div class="ni-actions" @click.stop>
      <button
        class="ni-action-btn"
        :class="{ starred: email.starred }"
        title="Star"
        :aria-label="`Star ${email.subject}`"
        @click="$emit('toggle-star', email)"
      >
        <span class="material-symbols-outlined">{{ email.starred ? 'star' : 'star_border' }}</span>
      </button>
      <button
        v-if="showDone"
        class="ni-action-btn"
        title="Done"
        :aria-label="`Mark ${email.subject} done`"
        @click="$emit('done', email)"
      >
        <span class="material-symbols-outlined">check_box</span>
      </button>
      <button
        class="ni-action-btn"
        :title="email.unread ? 'Mark as read' : 'Mark as unread'"
        :aria-label="
          email.unread ? `Mark ${email.subject} as read` : `Mark ${email.subject} as unread`
        "
        @click="$emit('toggle-unread', email)"
      >
        <span class="material-symbols-outlined">{{
          email.unread ? 'mark_email_read' : 'mark_email_unread'
        }}</span>
      </button>
    </div>
  </div>
</template>
