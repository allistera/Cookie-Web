<script setup>
import { computed, inject, nextTick, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import { bufferFields, busyWindow, hasBuffers, validBuffers } from '../features/calendar/travelTime'
import { daysBetween, DAY_MINUTES, SNAP_MINUTES, timeStringToMinutes } from '../utils/calendarTime'
import { EVENT_EDITOR } from '../composables/useCalendarEventEditor'
import { lazyComponent } from '../router/chunkReload'
import { useBucketsStore } from '../stores/buckets'

const DocumentMentions = lazyComponent(() => import('./DocumentMentions.vue'))

// The Calendar view's event dialog. Its state and saves are the view's
// (useCalendarEventEditor), provided under EVENT_EDITOR.
const {
  showNewEvent,
  eventForm,
  editingEventId,
  editingEvent,
  occurrenceOnly,
  canChooseScope,
  setEditScope,
  eventFormReadOnly,
  eventSaving,
  eventCreationMode,
  eventAiInput,
  eventAiError,
  editingGoogleEvent,
  googleTarget,
  eventCalendarOptions,
  pinOpenEvent,
  moveEventDate,
  toggleRepeatDay,
  dismissEventDialog,
  showAdvancedEvent,
  createEventFromText,
  saveEvent,
  deleteEvent,
} = inject(EVENT_EDITOR)

const buckets = useBucketsStore()
const router = useRouter()
const creatingNotes = ref(false)

async function startMeetingNotes() {
  if (!editingEvent.value || creatingNotes.value) return
  creatingNotes.value = true
  try {
    const [{ createMeetingNotesDocument }, { useDocumentsStore }] = await Promise.all([
      import('../features/documents/meetingNotes'),
      import('../stores/documents'),
    ])
    const form = eventForm.value
    const base = editingEvent.value
    const snapshot = {
      id: base.id,
      date: base.date,
      allDay: Boolean(form?.allDay ?? base.allDay),
      duration: base.duration,
      title: form?.title ?? base.title,
      start: form?.start ?? base.start,
      end: form?.end ?? base.end,
      endDate: form?.date === base.date ? form?.endDate : undefined,
      location: form?.location ?? base.location,
      description: form?.description ?? base.description,
    }
    const doc = await createMeetingNotesDocument(useDocumentsStore(), snapshot)
    if (doc) {
      dismissEventDialog()
      await router?.push(`/documents/${doc.id}`)
    }
  } finally {
    creatingNotes.value = false
  }
}

const travelSummary = computed(() => {
  const form = eventForm.value
  if (!validBuffers(form)) return 'Use whole minutes from 0 to 720.'
  if (!hasBuffers(form) || !form.start || !form.end || !form.date || !form.endDate) return ''
  const duration =
    daysBetween(form.date, form.endDate) * DAY_MINUTES +
    timeStringToMinutes(form.end) -
    timeStringToMinutes(form.start)
  if (duration < 0 || !Number.isFinite(duration)) return ''
  const { from, to } = busyWindow({ ...form, duration: Math.max(duration, SNAP_MINUTES) })
  const label = (time) => (time.date === form.date ? time.start : `${time.date} ${time.start}`)
  return `Busy ${label(from)} – ${label(to)}`
})

const WEEKDAY_OPTIONS = [
  { code: 'MO', name: 'Monday', label: 'M' },
  { code: 'TU', name: 'Tuesday', label: 'T' },
  { code: 'WE', name: 'Wednesday', label: 'W' },
  { code: 'TH', name: 'Thursday', label: 'T' },
  { code: 'FR', name: 'Friday', label: 'F' },
  { code: 'SA', name: 'Saturday', label: 'S' },
  { code: 'SU', name: 'Sunday', label: 'S' },
]

const eventTitleInput = ref(null)
const eventAiTextarea = ref(null)

// Keeps Tab/Shift+Tab cycling inside the modal dialog.
function onEventDialogKeydown(event) {
  if (event.key !== 'Tab') return
  const focusable = [
    ...event.currentTarget.querySelectorAll('a[href], input, select, textarea, button'),
  ].filter((element) => !element.disabled)
  const first = focusable[0]
  const last = focusable.at(-1)
  if (!first) return
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

watch(
  [showNewEvent, eventCreationMode],
  ([open, mode]) => {
    if (!open) return
    nextTick(() => {
      if (mode === 'ai') eventAiTextarea.value?.focus()
      else eventTitleInput.value?.focus()
    })
  },
  { immediate: true },
)
</script>

<template>
  <Transition name="calendar-modal">
    <div v-if="showNewEvent" class="new-event-overlay" @mousedown.self="dismissEventDialog">
      <section
        class="new-event-dialog"
        role="dialog"
        aria-modal="true"
        :aria-label="editingEventId ? 'Edit event' : 'New event'"
        @keydown="onEventDialogKeydown"
      >
        <template v-if="eventCreationMode === 'ai' && !editingEventId">
          <header class="new-event-dialog-header">
            <div class="new-event-ai-heading">
              <h2>New event</h2>
              <p>Describe the event in your own words.</p>
            </div>
            <button
              type="button"
              class="new-event-close"
              aria-label="Close"
              @click="dismissEventDialog"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m6 6 12 12M18 6 6 18" />
              </svg>
            </button>
          </header>

          <div class="new-event-ai-body">
            <textarea
              ref="eventAiTextarea"
              v-model="eventAiInput"
              class="new-event-ai-input"
              name="event-natural-language"
              aria-label="Describe your event"
              placeholder="Dinner with Sam tomorrow at 7pm for two hours"
              maxlength="1000"
              :disabled="eventSaving"
              @keydown.meta.enter.prevent="createEventFromText"
              @keydown.ctrl.enter.prevent="createEventFromText"
            ></textarea>
            <p class="new-event-ai-hint">Include a date and time. Press ⌘ Enter to create.</p>
            <p v-if="eventAiError" class="new-event-ai-error" role="alert">
              {{ eventAiError }}
            </p>
          </div>

          <footer class="new-event-dialog-actions new-event-ai-actions">
            <button
              type="button"
              class="btn btn-text new-event-advanced"
              @click="showAdvancedEvent"
            >
              Advanced
            </button>
            <div class="new-event-dialog-actions-right">
              <button
                type="button"
                class="btn btn-secondary new-event-cancel"
                @click="dismissEventDialog"
              >
                Cancel
              </button>
              <button
                type="button"
                class="btn btn-primary new-event-create"
                :disabled="!eventAiInput.trim() || eventSaving"
                @click="createEventFromText"
              >
                {{ eventSaving ? 'Creating…' : 'Create Event' }}
              </button>
            </div>
          </footer>
        </template>

        <template v-else>
          <header class="new-event-dialog-header">
            <div class="new-event-dialog-fields">
              <input
                ref="eventTitleInput"
                v-model="eventForm.title"
                type="text"
                class="new-event-title-input"
                placeholder="New event"
                aria-label="Event title"
                :disabled="eventFormReadOnly"
                @keydown.enter.prevent="saveEvent"
              />
              <input
                v-model="eventForm.description"
                type="text"
                class="new-event-description-input"
                placeholder="Tell Cookie what you need — it fills in the rest"
                aria-label="Event description"
                :disabled="eventFormReadOnly"
              />
            </div>
            <button
              v-if="editingEventId"
              type="button"
              class="new-event-close new-event-pin"
              :class="{ pinned: buckets.isCandidatePinned }"
              :aria-pressed="buckets.isCandidatePinned"
              :aria-label="buckets.isCandidatePinned ? 'Unpin from bucket' : 'Pin to bucket'"
              :title="buckets.isCandidatePinned ? 'Unpin from bucket' : 'Pin to bucket'"
              @click="pinOpenEvent"
            >
              <span class="material-symbols-outlined" aria-hidden="true">push_pin</span>
            </button>
            <button
              type="button"
              class="new-event-close"
              aria-label="Close"
              @click="dismissEventDialog"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m6 6 12 12M18 6 6 18" />
              </svg>
            </button>
          </header>

          <div v-if="canChooseScope" class="new-event-location-wrap event-scope">
            <label class="new-event-field">
              <span>Apply changes to</span>
              <select
                aria-label="Edit scope"
                :value="occurrenceOnly ? 'occurrence' : 'series'"
                @change="setEditScope($event.target.value)"
              >
                <option value="occurrence">This occurrence</option>
                <option value="series">Entire series</option>
              </select>
            </label>
            <p>
              {{
                occurrenceOnly
                  ? 'Saving makes this occurrence a separate event.'
                  : 'Changes apply from the series start. Separate events stay as they are.'
              }}
            </p>
          </div>
          <p v-if="eventFormReadOnly" class="new-event-readonly-note">
            {{
              editingGoogleEvent
                ? 'This Google calendar is read-only in Cookie.'
                : 'Synced from an external calendar — read-only.'
            }}
          </p>
          <p v-if="editingGoogleEvent" class="new-event-readonly-note new-event-google-note">
            <span>
              {{
                editingEvent.recurring
                  ? 'One occurrence of a repeating Google Calendar event.'
                  : 'Google Calendar event.'
              }}
            </span>
            <a
              v-if="editingEvent.htmlLink"
              :href="editingEvent.htmlLink"
              target="_blank"
              rel="noopener noreferrer"
            >
              Open in Google Calendar
            </a>
          </p>

          <div class="new-event-datetime">
            <label class="new-event-field new-event-datetime-field">
              <span>Date</span>
              <input
                :value="eventForm.date"
                type="date"
                :disabled="eventFormReadOnly"
                @input="moveEventDate($event.target.value)"
              />
            </label>
            <label class="new-event-field new-event-datetime-field">
              <span>Start</span>
              <input v-model="eventForm.start" type="time" :disabled="eventFormReadOnly" />
            </label>
            <label class="new-event-field new-event-datetime-field">
              <span>End date</span>
              <input
                v-model="eventForm.endDate"
                type="date"
                :min="eventForm.date"
                :disabled="eventFormReadOnly"
              />
            </label>
            <label class="new-event-field new-event-datetime-field">
              <span>End</span>
              <input v-model="eventForm.end" type="time" :disabled="eventFormReadOnly" />
            </label>
          </div>

          <div class="new-event-location-wrap">
            <label class="new-event-field">
              <span>Location</span>
              <input
                v-model="eventForm.location"
                type="text"
                placeholder="Add location"
                :disabled="eventFormReadOnly"
              />
            </label>
            <label class="new-event-field">
              <span>Calendar</span>
              <select
                v-model="eventForm.calendar"
                aria-label="Event calendar"
                :disabled="eventFormReadOnly"
              >
                <option
                  v-for="calendar in eventCalendarOptions"
                  :key="calendar.id"
                  :value="calendar.id"
                >
                  {{ calendar.name }}
                </option>
              </select>
            </label>
          </div>

          <details
            v-if="
              !eventFormReadOnly &&
              !googleTarget &&
              !(eventForm.allDay && eventForm.start === '00:00' && eventForm.end === '23:59')
            "
            class="event-travel"
            :open="hasBuffers(editingEvent)"
          >
            <summary>Travel time <span aria-live="polite">{{ travelSummary }}</span></summary>
            <div class="travel-fields">
              <label v-for="field in bufferFields" :key="field.key" class="new-event-field">
                <span>{{ field.label }}</span>
                <input
                  type="number"
                  min="0"
                  max="720"
                  step="1"
                  placeholder="0"
                  :aria-label="field.label + ' (minutes)'"
                  v-model.number="eventForm[field.key]"
                />
              </label>
            </div>
            <p>Enter minutes to reserve around this appointment. Use 0 to remove a buffer.</p>
          </details>

          <p
            v-if="googleTarget && !eventFormReadOnly && !editingGoogleEvent"
            class="new-event-readonly-note"
          >
            Repeats for Google Calendar events are set in Google Calendar.
          </p>

          <div
            v-if="!eventFormReadOnly && !googleTarget && !occurrenceOnly"
            class="new-event-location-wrap"
          >
            <label class="new-event-field">
              <span>Repeats</span>
              <select v-model="eventForm.repeat" aria-label="Event repeats">
                <option value="none">Does not repeat</option>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
                <option value="yearly">Yearly</option>
              </select>
            </label>
            <label v-if="eventForm.repeat !== 'none'" class="new-event-field">
              <span>Ends</span>
              <input
                v-model="eventForm.repeatUntil"
                type="date"
                aria-label="Repeat ends"
                :min="eventForm.date"
              />
            </label>
          </div>

          <div
            v-if="
              !eventFormReadOnly &&
              !googleTarget &&
              !occurrenceOnly &&
              eventForm.repeat === 'monthly'
            "
            class="new-event-location-wrap"
          >
            <label class="new-event-field">
              <span>On</span>
              <select v-model="eventForm.monthlyPosition" aria-label="Monthly pattern">
                <option value="">Same day of the month</option>
                <option value="1">First</option>
                <option value="2">Second</option>
                <option value="3">Third</option>
                <option value="4">Fourth</option>
                <option value="-1">Last</option>
              </select>
            </label>
            <label v-if="eventForm.monthlyPosition" class="new-event-field">
              <span>Weekday</span>
              <select v-model="eventForm.monthlyWeekday" aria-label="Monthly weekday">
                <option v-for="day in WEEKDAY_OPTIONS" :key="day.code" :value="day.code">
                  {{ day.name }}
                </option>
              </select>
            </label>
          </div>
          <div
            v-if="
              !eventFormReadOnly &&
              !googleTarget &&
              !occurrenceOnly &&
              eventForm.repeat === 'weekly'
            "
            class="new-event-location-wrap"
          >
            <label class="new-event-field">
              <span>Every</span>
              <select v-model.number="eventForm.repeatInterval" aria-label="Repeat interval">
                <option v-for="weeks in 12" :key="weeks" :value="weeks">
                  {{ weeks }} {{ weeks === 1 ? 'week' : 'weeks' }}
                </option>
              </select>
            </label>
          </div>
          <div
            v-if="
              eventForm.repeat === 'weekly' &&
              !googleTarget &&
              !occurrenceOnly &&
              !eventFormReadOnly
            "
            class="new-event-repeat-days"
            role="group"
            aria-label="Repeat on days"
          >
            <button
              v-for="day in WEEKDAY_OPTIONS"
              :key="day.code"
              type="button"
              class="new-event-repeat-day"
              :class="{ 'is-selected': eventForm.repeatDays.includes(day.code) }"
              :aria-pressed="eventForm.repeatDays.includes(day.code)"
              @click="toggleRepeatDay(day.code)"
            >
              {{ day.label }}
            </button>
          </div>

          <DocumentMentions
            v-if="editingEventId && editingEvent"
            type="event"
            :id="String(editingEvent.id)"
          />

          <div v-if="editingEventId && editingEvent" class="new-event-notes-row">
            <button
              type="button"
              class="btn btn-secondary new-event-notes-btn"
              :disabled="creatingNotes || eventSaving"
              @click="startMeetingNotes"
            >
              <span class="material-symbols-outlined" aria-hidden="true">note_add</span>
              {{ creatingNotes ? 'Creating notes…' : 'Create meeting notes' }}
            </button>
          </div>

          <footer v-if="eventFormReadOnly" class="new-event-dialog-actions">
            <div class="new-event-dialog-actions-right">
              <button
                type="button"
                class="btn btn-secondary new-event-cancel"
                @click="dismissEventDialog"
              >
                Close
              </button>
            </div>
          </footer>
          <footer v-else class="new-event-dialog-actions">
            <button
              v-if="editingEventId"
              type="button"
              class="btn btn-text btn-danger new-event-delete"
              :disabled="eventSaving"
              @click="deleteEvent"
            >
              {{
                occurrenceOnly
                  ? 'Delete occurrence'
                  : editingEvent.recurrenceRule
                    ? 'Delete series'
                    : 'Delete'
              }}
            </button>
            <div class="new-event-dialog-actions-right">
              <button
                type="button"
                class="btn btn-secondary new-event-cancel"
                @click="dismissEventDialog"
              >
                Cancel
              </button>
              <button
                type="button"
                class="btn btn-primary new-event-create"
                :disabled="!eventForm.title.trim() || eventSaving"
                @click="saveEvent"
              >
                {{ editingEventId ? 'Save Event' : 'Create Event' }}
              </button>
            </div>
          </footer>
        </template>
      </section>
    </div>
  </Transition>
</template>

<style scoped>
.new-event-notes-row {
  margin: 8px 0 4px;
}

.new-event-notes-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.new-event-notes-btn .material-symbols-outlined {
  font-size: 18px;
}

.new-event-dialog-header,
.new-event-dialog-actions {
  display: flex;
  align-items: center;
}

.new-event-close svg {
  width: 18px;
  height: 18px;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 2;
}

.new-event-overlay {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  padding: 4px;
  background: var(--calendar-overlay);
  display: flex;
  align-items: center;
  justify-content: center;
}

.new-event-location-wrap.event-scope {
  grid-template-columns: 1fr 1fr;
  align-items: center;
}
.event-scope p {
  margin: 0;
  font-size: 13px;
  color: var(--calendar-muted);
}
.new-event-dialog {
  max-height: calc(100dvh - 16px);
  overflow-y: auto;
  width: min(640px, calc(100vw - 32px));
  padding: 28px;
  border-radius: var(--radius-card);
  background: var(--calendar-surface);
  box-shadow: var(--calendar-dialog-shadow);
}

.new-event-dialog-header {
  gap: 16px;
}

.new-event-ai-heading {
  flex: 1;
  min-width: 0;
}

.new-event-ai-heading h2 {
  margin: 0;
  color: var(--calendar-ink);
  font-size: 22px;
  font-weight: 600;
  line-height: 1.15;
}

.new-event-ai-heading p {
  margin: 6px 0 0;
  color: var(--calendar-muted);
  font-size: 14px;
  line-height: 1.45;
}

.new-event-ai-body {
  margin-top: 24px;
}

.new-event-ai-input {
  display: block;
  width: 100%;
  min-height: 164px;
  padding: 16px;
  resize: vertical;
  border: 1px solid var(--calendar-line);
  border-radius: var(--radius-control);
  outline: none;
  background: var(--calendar-input);
  color: var(--calendar-ink);
  font-family: var(--font-stack);
  font-size: 16px;
  line-height: 1.5;
  transition:
    border-color var(--transition-fast),
    box-shadow var(--transition-fast);
}

.new-event-ai-input::placeholder {
  color: var(--calendar-muted);
  opacity: 1;
}

.new-event-ai-input:focus {
  border-color: var(--calendar-emphasis);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.new-event-ai-input:disabled {
  opacity: 0.65;
}

.new-event-ai-hint,
.new-event-ai-error {
  margin: 8px 2px 0;
  font-size: 12px;
  line-height: 1.45;
}

.new-event-ai-hint {
  color: var(--calendar-muted);
}

.new-event-ai-error {
  color: var(--calendar-coral);
}

.new-event-dialog-fields {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.new-event-title-input,
.new-event-description-input {
  width: 100%;
  border: none;
  border-bottom: 1px solid transparent;
  outline: none;
  background: transparent;
  padding: 0;
  font-family: var(--font-stack);
  color: var(--calendar-ink);
  transition: border-color var(--transition-fast);
}

.new-event-title-input {
  font-size: 22px;
  font-weight: 600;
  line-height: 1.15;
}

.new-event-description-input {
  font-size: 14px;
}

.new-event-title-input::placeholder,
.new-event-description-input::placeholder {
  color: var(--calendar-muted);
  opacity: 1;
}

.new-event-title-input:hover,
.new-event-title-input:focus,
.new-event-description-input:hover,
.new-event-description-input:focus {
  border-bottom-color: var(--calendar-line);
}

.new-event-close {
  width: 36px;
  height: 36px;
  margin-left: auto;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--calendar-muted);
  cursor: pointer;
  display: grid;
  place-items: center;
}

.new-event-close:hover,
.new-event-close:focus-visible {
  background: var(--calendar-soft);
  color: var(--calendar-ink);
  outline: none;
}

/* The pin sits beside the close button, which keeps the right edge. */
.new-event-pin + .new-event-close {
  margin-left: 4px;
}

.new-event-pin .material-symbols-outlined {
  font-size: 20px;
}

.new-event-pin.pinned {
  color: var(--text-blue);
}

.new-event-readonly-note {
  margin: 16px 0 0;
  font-size: 13px;
  color: var(--calendar-muted);
}

.new-event-google-note {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
}

.new-event-google-note a {
  color: var(--calendar-ink);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.event-travel {
  margin-top: 16px;
  padding: 12px 0;
  border-block: 1px solid var(--calendar-line);
  font-size: 13px;
}
.event-travel summary {
  cursor: pointer;
  font-weight: 600;
}
.event-travel summary span,
.event-travel p {
  font-size: 12px;
  font-weight: 400;
  color: var(--calendar-muted);
}
.event-travel summary span {
  margin-left: 8px;
  font-variant-numeric: tabular-nums;
}
.event-travel p {
  margin: 8px 0 0;
}
.travel-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(105px, 1fr));
  gap: 12px;
  margin-top: 12px;
}
.travel-fields input {
  min-width: 0;
}
.new-event-datetime {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  margin-top: 24px;
}

.new-event-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.new-event-field span {
  color: var(--calendar-muted);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.new-event-field input,
.new-event-field select {
  height: 34px;
  padding: 0 12px;
  border: 1px solid var(--calendar-line);
  border-radius: var(--radius-control);
  outline: none;
  background: var(--calendar-input);
  color: var(--calendar-ink);
  font-family: var(--font-stack);
  font-size: 13px;
  color-scheme: light;
}

[data-theme='dark'] .new-event-field input,
[data-theme='dark'] .new-event-field select {
  color-scheme: dark;
}

.new-event-field input::placeholder {
  color: var(--calendar-muted);
  opacity: 1;
}

.new-event-field input:focus,
.new-event-field select:focus {
  border-color: var(--calendar-emphasis);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.new-event-datetime-field {
  flex: 1;
  min-width: 0;
}

.new-event-location-wrap {
  display: grid;
  grid-template-columns: 2fr 1fr;
  gap: 12px;
  margin-top: 16px;
}

.new-event-repeat-days {
  display: flex;
  gap: 6px;
  margin-top: 12px;
}

.new-event-repeat-day {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: 1px solid var(--calendar-line);
  border-radius: 999px;
  background: var(--calendar-input);
  color: var(--calendar-ink);
  font-family: var(--font-stack);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.new-event-repeat-day.is-selected {
  border-color: var(--calendar-emphasis);
  background: var(--calendar-emphasis);
  color: var(--calendar-on-emphasis);
}

.new-event-dialog-actions {
  margin-top: 24px;
  justify-content: flex-start;
  gap: 12px;
}

.new-event-dialog-actions-right {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-left: auto;
}

.calendar-modal-enter-active,
.calendar-modal-leave-active {
  transition: opacity 180ms ease;
}

.calendar-modal-enter-active .new-event-dialog,
.calendar-modal-leave-active .new-event-dialog {
  transition: transform 180ms ease;
}

.calendar-modal-enter-from,
.calendar-modal-leave-to {
  opacity: 0;
}

.calendar-modal-enter-from .new-event-dialog,
.calendar-modal-leave-to .new-event-dialog {
  transform: translateY(-8px) scale(0.985);
}

@media (max-width: 760px) {
  .new-event-overlay {
    padding: 16px;
  }

  .new-event-dialog {
    width: 100%;
    padding: 20px;
  }

  .new-event-dialog-header {
    gap: 14px;
  }

  .new-event-dialog-actions {
    margin-top: 28px;
    align-items: stretch;
    flex-direction: column-reverse;
    gap: 10px;
  }

  .new-event-dialog-actions-right {
    flex-direction: column-reverse;
    align-items: stretch;
    width: 100%;
    margin-left: 0;
  }

  .new-event-cancel,
  .new-event-create,
  .new-event-advanced,
  .new-event-delete {
    width: 100%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .calendar-modal-enter-active,
  .calendar-modal-leave-active,
  .calendar-modal-enter-active .new-event-dialog,
  .calendar-modal-leave-active .new-event-dialog {
    transition-duration: 0s;
  }
}
</style>
