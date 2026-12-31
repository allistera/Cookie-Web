<script setup>
import { computed, inject, nextTick, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useInboxStore } from '../stores/inbox'
import { useToastStore } from '../stores/toasts'
import {
  CALENDARS_ENDPOINT,
  GOOGLE_CALENDAR_ENDPOINT,
  browserTimeZone,
  calendarSession,
  isCalendarSessionCurrent,
  useCalendars,
} from '../composables/useCalendars'
import { NAVIGATE_TO, navigateTo as leaveTo } from '../lib/externalNavigation'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import {
  clearGoogleAuthorization,
  pendingGoogleAuthorization,
  rememberGoogleAuthorization,
} from '../features/calendar/googleCalendarAuth'
import {
  formatWorkingHoursSummary,
  parseWorkingHours,
  WORKING_DAY_OPTIONS,
} from '../features/calendar/workingHours'
import CalendarFeeds from './CalendarFeeds.vue'

const store = useInboxStore()
const toasts = useToastStore()
// Optional in standalone component tests; used to read and clear the
// ?google= outcome Google's redirect brings back.
const router = useRouter()
const navigateTo = inject(NAVIGATE_TO, leaveTo)
const {
  calendars,
  defaultCalendarId,
  workingHours,
  localCalendars,
  subscribedCalendars,
  writableCalendars,
  loadCalendars: fetchCalendars,
  setDefaultCalendar,
  setWorkingHours,
  syncCalendar,
} = useCalendars(
  (init) => store.authHeaders(init),
  (message, kind) => toasts.notify(message, kind),
)

// The colours a new calendar cycles through, and the swatches offered when
// editing one.
const CALENDAR_PALETTE = [
  { color: '#3b82f6', name: 'Blue' },
  { color: '#e5484d', name: 'Red' },
  { color: '#f2a900', name: 'Amber' },
  { color: '#8b5cf6', name: 'Violet' },
  { color: '#06b6d4', name: 'Cyan' },
  { color: '#f97316', name: 'Orange' },
  { color: '#84cc16', name: 'Lime' },
  { color: '#ec4899', name: 'Pink' },
]

const isLoading = ref(true)
const defaultSaving = ref(false)
const defaultError = ref('')
const workingDays = ref([...workingHours.value.days])
const workingStart = ref(workingHours.value.start)
const workingEnd = ref(workingHours.value.end)
const workingSaving = ref(false)
const workingError = ref('')
const workingSummary = computed(() => formatWorkingHoursSummary(workingHours.value))

watch(
  workingHours,
  (next) => {
    workingDays.value = [...next.days]
    workingStart.value = next.start
    workingEnd.value = next.end
  },
  { deep: true },
)
const createMode = ref(null)
const newCalendarName = ref('')
const newCalendarSubscriptionUrl = ref('')
const newCalendarInput = ref(null)
const editingCalendarId = ref(null)
const editingCalendarName = ref('')
const editingCalendarColor = ref('')
const editingCalendarInput = ref(null)
const confirmingDeleteId = ref(null)
const operationError = ref('')
const errorCalendarId = ref(null)
const syncingCalendarId = ref(null)
const submittingCalendar = ref(false)

const calendarGroups = computed(() => [
  {
    id: 'your-calendars-heading',
    mode: 'calendar',
    title: 'Your calendars',
    description: 'Calendars you can add and move events to.',
    action: 'Add calendar',
    empty: 'No calendars yet.',
    calendars: localCalendars.value,
  },
  {
    id: 'subscriptions-heading',
    mode: 'subscription',
    title: 'Subscriptions',
    description: 'Read-only calendars that stay in sync from a shared link.',
    action: 'Add subscription',
    empty: 'No calendar subscriptions yet.',
    calendars: subscribedCalendars.value,
  },
])

async function loadCalendars() {
  isLoading.value = true
  // Force: this is the calendar management surface, so it should always show
  // the current server state (e.g. a subscription synced elsewhere) rather
  // than whatever another view happened to load earlier in the session.
  await fetchCalendars({ force: true })
  isLoading.value = false
}

function clearError() {
  operationError.value = ''
  errorCalendarId.value = null
}

// --- Default calendar ------------------------------------------------------
//
// Where a new event starts out. The Worker keeps the choice with the person's
// other preferences and only reports it while the calendar still accepts
// events, so an empty selection here means "pick automatically" (Personal,
// else the first calendar that accepts events).

async function chooseDefaultCalendar(event) {
  const id = String(event.target.value ?? '') || null
  if (id === defaultCalendarId.value) return
  const previous = defaultCalendarId.value
  defaultSaving.value = true
  defaultError.value = ''
  try {
    if (!(await setDefaultCalendar(id))) throw new Error('PATCH calendars rejected the default')
  } catch (error) {
    console.error('Failed to save the default calendar:', error)
    defaultError.value = 'The default calendar could not be saved.'
    // Put the control back on what is actually saved.
    event.target.value = previous ?? ''
  } finally {
    defaultSaving.value = false
  }
}

// --- Working hours ---------------------------------------------------------

async function saveWorkingHours(days, start, end) {
  const next = parseWorkingHours({ days, start, end })
  if (!next) {
    workingError.value =
      days.length === 0 ? 'Choose at least one working day.' : 'End time must be after start time.'
    return
  }
  const previous = {
    days: [...workingHours.value.days],
    start: workingHours.value.start,
    end: workingHours.value.end,
  }
  workingSaving.value = true
  workingError.value = ''
  try {
    if (!(await setWorkingHours(next))) throw new Error('PATCH calendars rejected workingHours')
  } catch (error) {
    console.error('Failed to save working hours:', error)
    workingError.value = 'Working hours could not be saved.'
    workingDays.value = previous.days
    workingStart.value = previous.start
    workingEnd.value = previous.end
  } finally {
    workingSaving.value = false
  }
}

function toggleWorkingDay(day) {
  if (workingSaving.value || isLoading.value) return
  const active = workingDays.value.includes(day)
  if (active && workingDays.value.length === 1) return
  const nextDays = active
    ? workingDays.value.filter((item) => item !== day)
    : [...workingDays.value, day].sort((a, b) => a - b)
  workingDays.value = nextDays
  void saveWorkingHours(nextDays, workingStart.value, workingEnd.value)
}

function changeWorkingTime() {
  if (workingSaving.value || isLoading.value) return
  void saveWorkingHours(workingDays.value, workingStart.value, workingEnd.value)
}

function openCreate(mode) {
  editingCalendarId.value = null
  confirmingDeleteId.value = null
  createMode.value = mode
  newCalendarName.value = ''
  newCalendarSubscriptionUrl.value = ''
  clearError()
  nextTick(() => {
    const input = Array.isArray(newCalendarInput.value)
      ? newCalendarInput.value[0]
      : newCalendarInput.value
    input?.focus()
  })
}

function closeCreate() {
  createMode.value = null
  clearError()
}

async function createCalendar() {
  if (submittingCalendar.value) return
  const session = calendarSession()
  const name = newCalendarName.value.trim()
  const subscriptionUrl = newCalendarSubscriptionUrl.value.trim()
  if (!name || (createMode.value === 'subscription' && !subscriptionUrl)) return

  submittingCalendar.value = true
  try {
    const headers = await store.authHeaders({ 'Content-Type': 'application/json' })
    if (!isCalendarSessionCurrent(session)) return
    let created
    try {
      created = await jsonRequest(CALENDARS_ENDPOINT, {
        ...UNTRACKED,
        method: 'POST',
        headers,
        body: {
          name,
          color: CALENDAR_PALETTE[calendars.value.length % CALENDAR_PALETTE.length].color,
          ...(createMode.value === 'subscription' && {
            subscriptionUrl,
            timeZone: browserTimeZone(),
          }),
        },
      })
    } catch (error) {
      if (!isCalendarSessionCurrent(session)) return
      if (error.status === 409) {
        operationError.value = 'A calendar with that name already exists.'
        errorCalendarId.value = null
        return
      }
      if (error.status === 400 && subscriptionUrl) {
        // The Worker accepts HTTPS and webcal feeds from allowed providers.
        operationError.value =
          'That link was not accepted. Use a public https:// or webcal:// calendar feed from a supported provider.'
        errorCalendarId.value = null
        return
      }
      throw error
    }
    if (!isCalendarSessionCurrent(session)) return
    const { calendar } = created
    calendars.value.push(calendar)
    closeCreate()
    if (calendar.subscriptionError) {
      toasts.notify(`Sync failed: ${calendar.subscriptionError}`, 'error')
    }
  } catch (error) {
    if (!isCalendarSessionCurrent(session)) return
    console.error('Failed to create calendar:', error)
    toasts.notify('Failed to create calendar.', 'error')
  } finally {
    if (isCalendarSessionCurrent(session)) submittingCalendar.value = false
  }
}

function startRenameCalendar(calendar) {
  createMode.value = null
  editingCalendarId.value = calendar.id
  editingCalendarName.value = calendar.name
  editingCalendarColor.value = String(calendar.color ?? '').toLowerCase()
  confirmingDeleteId.value = null
  clearError()
  nextTick(() => {
    const input = Array.isArray(editingCalendarInput.value)
      ? editingCalendarInput.value[0]
      : editingCalendarInput.value
    input?.focus()
  })
}

function cancelRenameCalendar() {
  editingCalendarId.value = null
  confirmingDeleteId.value = null
  clearError()
}

// Saves the name and colour being edited.
async function saveCalendar() {
  if (submittingCalendar.value) return
  const session = calendarSession()
  const id = editingCalendarId.value
  const name = editingCalendarName.value.trim()
  const color = editingCalendarColor.value
  if (!id || !name) return

  submittingCalendar.value = true
  try {
    const headers = await store.authHeaders({ 'Content-Type': 'application/json' })
    if (!isCalendarSessionCurrent(session)) return
    let saved
    try {
      saved = await jsonRequest(CALENDARS_ENDPOINT, {
        ...UNTRACKED,
        method: 'PATCH',
        headers,
        body: { id, name, color },
      })
    } catch (error) {
      if (error.status !== 409 || !isCalendarSessionCurrent(session)) throw error
      operationError.value = 'A calendar with that name already exists.'
      errorCalendarId.value = id
      return
    }
    if (!isCalendarSessionCurrent(session)) return
    const { calendar } = saved
    const index = calendars.value.findIndex((item) => item.id === id)
    // Merged, not replaced: the Worker answers with id, name and colour only,
    // and a subscription row also carries its link and sync state.
    if (index !== -1) calendars.value[index] = { ...calendars.value[index], ...calendar }
    cancelRenameCalendar()
  } catch (error) {
    if (!isCalendarSessionCurrent(session)) return
    console.error('Failed to save calendar:', error)
    toasts.notify('Failed to save calendar.', 'error')
  } finally {
    if (isCalendarSessionCurrent(session)) submittingCalendar.value = false
  }
}

async function syncCalendarNow(calendar) {
  const session = calendarSession()
  syncingCalendarId.value = calendar.id
  clearError()
  try {
    const { ok, errorMessage } = await syncCalendar(calendar.id)
    if (!isCalendarSessionCurrent(session)) return
    if (!ok) {
      operationError.value = `Sync failed: ${errorMessage || 'unknown error'}`
      errorCalendarId.value = calendar.id
      toasts.notify(operationError.value, 'error')
    }
  } catch (error) {
    if (!isCalendarSessionCurrent(session)) return
    console.error('Failed to sync calendar:', error)
    toasts.notify('Failed to sync calendar.', 'error')
  } finally {
    if (isCalendarSessionCurrent(session)) syncingCalendarId.value = null
  }
}

function requestDeleteCalendar(id) {
  confirmingDeleteId.value = id
}

async function confirmDeleteCalendar() {
  if (submittingCalendar.value) return
  const session = calendarSession()
  const id = confirmingDeleteId.value
  if (!id) return

  submittingCalendar.value = true
  try {
    const headers = await store.authHeaders({ 'Content-Type': 'application/json' })
    if (!isCalendarSessionCurrent(session)) return
    try {
      await jsonRequest(CALENDARS_ENDPOINT, {
        ...UNTRACKED,
        method: 'DELETE',
        headers,
        body: { id },
        responseType: 'none',
      })
    } catch (error) {
      if (!error.status) throw error
      if (!isCalendarSessionCurrent(session)) return
      operationError.value = error.body?.error || 'Failed to delete calendar.'
      errorCalendarId.value = id
      confirmingDeleteId.value = null
      toasts.notify(operationError.value, 'error')
      return
    }
    if (!isCalendarSessionCurrent(session)) return
    calendars.value = calendars.value.filter((calendar) => calendar.id !== id)
    if (defaultCalendarId.value === id) defaultCalendarId.value = null
    cancelRenameCalendar()
  } catch (error) {
    if (!isCalendarSessionCurrent(session)) return
    console.error('Failed to delete calendar:', error)
    toasts.notify('Failed to delete calendar.', 'error')
  } finally {
    if (isCalendarSessionCurrent(session)) submittingCalendar.value = false
  }
}

// --- Google Calendar -------------------------------------------------------
//
// The Worker owns the OAuth flow and the tokens; this component only shows
// the connection, starts a sign-in (a full-page trip to Google's consent
// screen, returning to this route with ?google=connected or ?google=error),
// and saves which of the account's calendars Cookie shows.

const google = ref(null)
const googleLoading = ref(true)
const googleBusy = ref(false)
const googleError = ref('')
const confirmingDisconnect = ref(false)
// Bumped after a failed selection or colour save so every checkbox and swatch
// re-renders from state instead of keeping what the click just gave it.
const googleListKey = ref(0)
// The Google calendar whose colour swatches are open, if any.
const googleColorCalendarId = ref(null)

function normalizeGoogle(body) {
  return {
    configured: body?.configured === true,
    connected: body?.connected === true,
    email: body?.email ? String(body.email) : null,
    needsReauth: body?.needsReauth === true,
    calendars: Array.isArray(body?.calendars) ? body.calendars : [],
    calendarsError: body?.calendarsError ? String(body.calendarsError) : '',
  }
}

async function loadGoogle() {
  const session = calendarSession()
  googleLoading.value = true
  try {
    const headers = await store.authHeaders()
    if (!isCalendarSessionCurrent(session)) return
    const body = await jsonRequest(GOOGLE_CALENDAR_ENDPOINT, { ...UNTRACKED, headers })
    if (!isCalendarSessionCurrent(session)) return
    google.value = normalizeGoogle(body)
  } catch (error) {
    console.error('Failed to load the Google Calendar connection:', error)
    if (isCalendarSessionCurrent(session)) {
      googleError.value = 'Google Calendar status could not be loaded.'
    }
  } finally {
    if (isCalendarSessionCurrent(session)) googleLoading.value = false
  }
}

async function connectGoogle() {
  const session = calendarSession()
  googleBusy.value = true
  googleError.value = ''
  try {
    const headers = await store.authHeaders({ 'Content-Type': 'application/json' })
    if (!isCalendarSessionCurrent(session)) return
    const { url, verifier } = await jsonRequest(GOOGLE_CALENDAR_ENDPOINT, {
      ...UNTRACKED,
      method: 'POST',
      headers,
      body: { action: 'authorize', returnTo: `${window.location.origin}/settings/calendar` },
    })
    if (!isCalendarSessionCurrent(session)) return
    if (!url) throw new Error('No authorization URL')
    // Failure to retain the proof must stop navigation, not create an
    // unbound connection attempt (e.g. storage disabled in this browser).
    rememberGoogleAuthorization(verifier)
    // Stays busy: the page is on its way to Google.
    navigateTo(String(url))
  } catch (error) {
    if (!isCalendarSessionCurrent(session)) return
    console.error('Failed to start Google sign-in:', error)
    googleError.value = 'Google sign-in could not be started.'
    googleBusy.value = false
  }
}

async function toggleGoogleCalendar(calendar, selected) {
  const session = calendarSession()
  const current = google.value
  if (!current) return
  const calendarIds = current.calendars
    .filter((item) => (item.id === calendar.id ? selected : item.selected))
    .map((item) => item.id)
  googleBusy.value = true
  googleError.value = ''
  try {
    const headers = await store.authHeaders({ 'Content-Type': 'application/json' })
    if (!isCalendarSessionCurrent(session)) return
    const body = await jsonRequest(GOOGLE_CALENDAR_ENDPOINT, {
      ...UNTRACKED,
      method: 'PATCH',
      headers,
      body: { calendarIds },
    })
    if (!isCalendarSessionCurrent(session)) return
    google.value = { ...current, calendars: normalizeGoogle(body).calendars }
    // The sidebar's shared list now includes (or drops) the calendar.
    await refreshSharedCalendars(session)
  } catch (error) {
    if (!isCalendarSessionCurrent(session)) return
    console.error('Failed to save the Google calendar selection:', error)
    googleError.value = 'The calendar selection could not be saved.'
    googleListKey.value += 1
  } finally {
    if (isCalendarSessionCurrent(session)) googleBusy.value = false
  }
}

// The colour a selected Google calendar has in Cookie. Saved as soon as one
// is picked; null goes back to the colour the calendar has in Google, which
// is never changed from here.
async function saveGoogleColor(calendar, color) {
  const session = calendarSession()
  if (!google.value || googleBusy.value) return
  const picked = color === null ? null : String(color).toLowerCase()
  if (picked === String(calendar.color).toLowerCase()) return
  // Picking the colour Google has is the same as going back to it.
  const next = picked === String(calendar.googleColor ?? '').toLowerCase() ? null : picked
  googleBusy.value = true
  googleError.value = ''
  try {
    const headers = await store.authHeaders({ 'Content-Type': 'application/json' })
    if (!isCalendarSessionCurrent(session)) return
    const body = await jsonRequest(GOOGLE_CALENDAR_ENDPOINT, {
      ...UNTRACKED,
      method: 'PATCH',
      headers,
      body: { calendarId: calendar.id, color: next },
    })
    if (!isCalendarSessionCurrent(session)) return
    const saved = { color: body.calendar.color, googleColor: body.calendar.googleColor }
    google.value = {
      ...google.value,
      calendars: google.value.calendars.map((item) =>
        item.id === calendar.id ? { ...item, ...saved } : item,
      ),
    }
    // The shared list the Calendar sidebar and events take their colours
    // from. Reloaded rather than patched, so a load already under way cannot
    // put the old colour back when it lands.
    await refreshSharedCalendars(session)
  } catch (error) {
    if (!isCalendarSessionCurrent(session)) return
    console.error('Failed to save the Google calendar colour:', error)
    googleError.value = 'The colour could not be saved.'
    googleListKey.value += 1
  } finally {
    if (isCalendarSessionCurrent(session)) googleBusy.value = false
  }
}

function toggleGoogleColorPicker(calendar) {
  googleColorCalendarId.value = googleColorCalendarId.value === calendar.id ? null : calendar.id
}

async function disconnectGoogle() {
  if (!confirmingDisconnect.value) {
    confirmingDisconnect.value = true
    return
  }
  const session = calendarSession()
  googleBusy.value = true
  googleError.value = ''
  try {
    const headers = await store.authHeaders({ 'Content-Type': 'application/json' })
    if (!isCalendarSessionCurrent(session)) return
    await jsonRequest(GOOGLE_CALENDAR_ENDPOINT, {
      ...UNTRACKED,
      method: 'DELETE',
      headers,
      responseType: 'none',
    })
    if (!isCalendarSessionCurrent(session)) return
    google.value = normalizeGoogle({ configured: true, connected: false })
    confirmingDisconnect.value = false
    await refreshSharedCalendars(session)
  } catch (error) {
    if (!isCalendarSessionCurrent(session)) return
    console.error('Failed to disconnect Google Calendar:', error)
    googleError.value = 'Google Calendar could not be disconnected.'
  } finally {
    if (isCalendarSessionCurrent(session)) googleBusy.value = false
  }
}

// The selection is saved by now; what can still fail is the shared calendar
// list the Calendar sidebar reads, which loadCalendars reports as false
// (and its own toast) rather than throwing. Say so here, since the ticks
// above look saved and the sidebar would not match until the next load.
async function refreshSharedCalendars(session = calendarSession()) {
  if (!(await fetchCalendars({ force: true })) && isCalendarSessionCurrent(session)) {
    googleError.value =
      'Saved, but the calendar list could not be refreshed. Reload to see the change in Calendar.'
  }
}

function cancelDisconnect() {
  confirmingDisconnect.value = false
}

function googleCalendarHint(calendar) {
  return [calendar.primary ? 'Primary' : null, calendar.readOnly ? 'Read-only' : 'Editable']
    .filter(Boolean)
    .join(' · ')
}

// Remove the fresh callback handle from the address bar before authenticating
// the completion, and retain it in this tab if Auth0 needs another login.
async function consumeGoogleReturn() {
  const session = calendarSession()
  const fragment = new URLSearchParams((router?.currentRoute.value.hash || '').replace(/^#/, ''))
  const completion = fragment.get('google_completion')
  let pending
  try {
    pending = pendingGoogleAuthorization(completion ?? undefined)
  } catch {
    pending = null
  }
  if (completion) {
    await router.replace({ hash: '' })
  }
  if (completion || pending) {
    if (!pending) {
      googleError.value = 'Start Google sign-in again in this browser.'
      return
    }
    googleBusy.value = true
    try {
      const headers = await store.authHeaders({ 'Content-Type': 'application/json' })
      if (!isCalendarSessionCurrent(session)) return
      // A terminal response consumes or rejects this flow. A network/auth
      // failure keeps it available for a reload until the transaction expires.
      const response = await jsonRequest(GOOGLE_CALENDAR_ENDPOINT, {
        ...UNTRACKED,
        method: 'POST',
        headers,
        body: { action: 'complete', completion: pending.completion, verifier: pending.verifier },
        responseType: 'response',
      }).catch((error) => {
        if (error.status >= 400 && error.status < 500) clearGoogleAuthorization()
        throw error
      })
      clearGoogleAuthorization()
      const body = await response.json().catch(() => ({}))
      if (!isCalendarSessionCurrent(session)) return
      // A connection with no calendar chosen comes back with all of them
      // switched on by the Worker. A reconnected account keeps its choice.
      toasts.notify(
        body?.selectedAll === true
          ? 'Google Calendar connected. Every calendar on the account is showing; untick any you do not want.'
          : 'Google Calendar connected. Choose which calendars to show.',
        'info',
      )
    } catch {
      if (isCalendarSessionCurrent(session)) {
        googleError.value = 'Google Calendar could not be connected. Retry or start sign-in again.'
      }
    } finally {
      if (isCalendarSessionCurrent(session)) googleBusy.value = false
    }
    return
  }
  const query = router?.currentRoute.value.query
  const outcome = query?.google
  if (!outcome) return
  clearGoogleAuthorization()
  if (outcome === 'connected') {
    toasts.notify('Google Calendar connected. Choose which calendars to show.', 'info')
  } else {
    toasts.notify(
      query.reason === 'denied'
        ? 'Google sign-in was cancelled.'
        : 'Google Calendar could not be connected. Try again.',
      'error',
    )
  }
  const rest = { ...query }
  delete rest.google
  delete rest.reason
  router.replace({ query: rest })
}

onMounted(async () => {
  await consumeGoogleReturn()
  loadCalendars()
  loadGoogle()
})
</script>

<template>
  <div class="calendar-settings-manager">
    <p class="settings-section-hint">
      Create calendars for your events, or subscribe to an external calendar using its URL.
    </p>

    <section class="calendar-settings-group" aria-labelledby="default-calendar-heading">
      <div class="calendar-settings-group-header">
        <div>
          <h3 id="default-calendar-heading" class="settings-section-title">Default calendar</h3>
          <p>New events are created in this calendar unless you pick another one.</p>
        </div>
        <select
          class="settings-select calendar-settings-default"
          aria-label="Default calendar"
          :value="defaultCalendarId ?? ''"
          :disabled="isLoading || defaultSaving"
          @change="chooseDefaultCalendar"
        >
          <option value="">Choose automatically</option>
          <option v-for="calendar in writableCalendars" :key="calendar.id" :value="calendar.id">
            {{ calendar.name }}
          </option>
        </select>
      </div>
      <p v-if="defaultError" class="calendar-settings-error" role="alert">{{ defaultError }}</p>
    </section>

    <section class="calendar-settings-group" aria-labelledby="working-hours-heading">
      <div class="calendar-settings-group-header">
        <div>
          <h3 id="working-hours-heading" class="settings-section-title">Working hours</h3>
          <p>
            Used by Daily Capacity, Share availability, Plan and Evening edition ({{
              workingSummary
            }}).
          </p>
        </div>
      </div>
      <div class="calendar-settings-working-hours">
        <div class="working-days-group" role="group" aria-label="Working days">
          <button
            v-for="day in WORKING_DAY_OPTIONS"
            :key="day.value"
            type="button"
            class="working-day-toggle"
            :class="{ active: workingDays.includes(day.value) }"
            :aria-label="day.full"
            :aria-pressed="workingDays.includes(day.value)"
            :disabled="
              isLoading ||
              workingSaving ||
              (workingDays.length === 1 && workingDays.includes(day.value))
            "
            @click="toggleWorkingDay(day.value)"
          >
            {{ day.short }}
          </button>
        </div>
        <div class="working-hours-times">
          <label>
            <span>Start</span>
            <input
              v-model="workingStart"
              type="time"
              step="900"
              class="settings-select"
              :disabled="isLoading || workingSaving"
              @change="changeWorkingTime"
            />
          </label>
          <label>
            <span>End</span>
            <input
              v-model="workingEnd"
              type="time"
              step="900"
              class="settings-select"
              :disabled="isLoading || workingSaving"
              @change="changeWorkingTime"
            />
          </label>
        </div>
      </div>
      <p v-if="workingError" class="calendar-settings-error" role="alert">{{ workingError }}</p>
    </section>

    <section
      v-for="group in calendarGroups"
      :key="group.mode"
      class="calendar-settings-group"
      :aria-labelledby="group.id"
    >
      <div class="calendar-settings-group-header">
        <div>
          <h3 :id="group.id" class="settings-section-title">{{ group.title }}</h3>
          <p>{{ group.description }}</p>
        </div>
        <button type="button" class="btn btn-secondary" @click="openCreate(group.mode)">
          <span class="material-symbols-outlined" aria-hidden="true">add</span>
          {{ group.action }}
        </button>
      </div>

      <p v-if="isLoading && group.mode === 'calendar'" class="calendar-settings-empty">
        Loading calendars…
      </p>
      <div v-else-if="!isLoading" class="calendar-settings-list">
        <p v-if="group.calendars.length === 0" class="calendar-settings-empty">
          {{ group.empty }}
        </p>
        <div v-for="calendar in group.calendars" :key="calendar.id" class="calendar-settings-row">
          <form
            v-if="editingCalendarId === calendar.id"
            class="calendar-settings-edit"
            @submit.prevent="saveCalendar"
          >
            <span
              class="calendar-settings-color"
              :style="{ backgroundColor: editingCalendarColor }"
            />
            <input
              ref="editingCalendarInput"
              v-model="editingCalendarName"
              class="label-input"
              maxlength="50"
              :aria-label="`Rename ${calendar.name}`"
              @keydown.escape="cancelRenameCalendar"
            />
            <button
              type="submit"
              class="ni-action-btn"
              title="Save"
              :aria-label="`Save ${calendar.name}`"
              :disabled="!editingCalendarName.trim()"
            >
              <span class="material-symbols-outlined" aria-hidden="true">check</span>
            </button>
            <button
              type="button"
              class="ni-action-btn"
              title="Cancel"
              :aria-label="`Cancel renaming ${calendar.name}`"
              @click="cancelRenameCalendar"
            >
              <span class="material-symbols-outlined" aria-hidden="true">close</span>
            </button>
            <button
              type="button"
              class="ni-action-btn calendar-settings-delete"
              :class="{ confirming: confirmingDeleteId === calendar.id }"
              :aria-label="
                confirmingDeleteId === calendar.id
                  ? `Confirm delete ${calendar.name}`
                  : `Delete ${calendar.name}`
              "
              @click="
                confirmingDeleteId === calendar.id
                  ? confirmDeleteCalendar()
                  : requestDeleteCalendar(calendar.id)
              "
            >
              <span class="material-symbols-outlined" aria-hidden="true">delete</span>
            </button>
            <fieldset class="calendar-settings-swatches">
              <legend class="visually-hidden">Colour of {{ calendar.name }}</legend>
              <label
                v-for="swatch in CALENDAR_PALETTE"
                :key="swatch.color"
                class="calendar-settings-swatch"
                :style="{ '--swatch-color': swatch.color }"
                :title="swatch.name"
              >
                <input
                  v-model="editingCalendarColor"
                  type="radio"
                  name="calendar-color"
                  :value="swatch.color"
                  :aria-label="swatch.name"
                />
              </label>
              <input
                v-model="editingCalendarColor"
                type="color"
                class="calendar-settings-custom-color"
                title="Custom colour"
                :aria-label="`Custom colour for ${calendar.name}`"
              />
            </fieldset>
          </form>
          <template v-else>
            <span class="calendar-settings-color" :style="{ backgroundColor: calendar.color }" />
            <div class="calendar-settings-copy">
              <strong>{{ calendar.name }}</strong>
              <small :title="calendar.subscriptionUrl || undefined">
                {{ calendar.subscriptionUrl || 'Calendar' }}
              </small>
              <small v-if="calendar.subscriptionError" class="calendar-settings-error">
                Sync failed: {{ calendar.subscriptionError }}
              </small>
            </div>
            <button
              v-if="calendar.subscriptionUrl"
              type="button"
              class="ni-action-btn"
              :class="{ syncing: syncingCalendarId === calendar.id }"
              :aria-label="`Sync ${calendar.name}`"
              title="Sync now"
              :disabled="syncingCalendarId === calendar.id"
              @click="syncCalendarNow(calendar)"
            >
              <span class="material-symbols-outlined" aria-hidden="true">sync</span>
            </button>
            <button
              type="button"
              class="ni-action-btn"
              :aria-label="`Edit ${calendar.name}`"
              @click="startRenameCalendar(calendar)"
            >
              <span class="material-symbols-outlined" aria-hidden="true">edit</span>
            </button>
          </template>
          <p
            v-if="operationError && errorCalendarId === calendar.id"
            class="calendar-settings-error"
            role="alert"
          >
            {{ operationError }}
          </p>
        </div>
      </div>

      <form
        v-if="createMode === group.mode"
        class="calendar-settings-create"
        @submit.prevent="createCalendar"
      >
        <label>
          <span>Name</span>
          <input
            ref="newCalendarInput"
            v-model="newCalendarName"
            class="label-input"
            maxlength="50"
            aria-label="New calendar name"
            :placeholder="group.mode === 'subscription' ? 'e.g. Team events' : 'e.g. Travel'"
            @keydown.escape="closeCreate"
          />
        </label>
        <label v-if="group.mode === 'subscription'">
          <span>Calendar URL</span>
          <input
            v-model="newCalendarSubscriptionUrl"
            type="url"
            class="label-input"
            aria-label="Calendar subscription URL"
            placeholder="https:// or webcal:// calendar link"
            @keydown.escape="closeCreate"
          />
        </label>
        <p v-if="operationError && !errorCalendarId" class="calendar-settings-error" role="alert">
          {{ operationError }}
        </p>
        <div class="calendar-settings-create-actions">
          <button type="button" class="btn btn-secondary" @click="closeCreate">Cancel</button>
          <button
            type="submit"
            class="btn btn-primary"
            :disabled="
              submittingCalendar ||
              !newCalendarName.trim() ||
              (group.mode === 'subscription' && !newCalendarSubscriptionUrl.trim())
            "
          >
            {{ group.action }}
          </button>
        </div>
      </form>
    </section>

    <CalendarFeeds v-if="!isLoading" :calendars="localCalendars" />

    <section class="calendar-settings-group" aria-labelledby="google-calendar-heading">
      <div class="calendar-settings-group-header">
        <div>
          <h3 id="google-calendar-heading" class="settings-section-title">Google Calendar</h3>
          <p>Sign in with Google to see, edit and create events from your Google calendars.</p>
        </div>
        <button
          v-if="google?.configured && !google.connected"
          type="button"
          class="btn btn-primary"
          :disabled="googleBusy"
          @click="connectGoogle"
        >
          {{ googleBusy ? 'Opening Google…' : 'Connect Google Calendar' }}
        </button>
        <div v-else-if="google?.connected" class="calendar-settings-google-actions">
          <button
            v-if="confirmingDisconnect"
            type="button"
            class="btn btn-secondary"
            :disabled="googleBusy"
            @click="cancelDisconnect"
          >
            Keep
          </button>
          <button
            type="button"
            class="btn btn-secondary"
            :class="{ 'calendar-settings-disconnect-confirm': confirmingDisconnect }"
            :disabled="googleBusy"
            @click="disconnectGoogle"
          >
            {{ confirmingDisconnect ? 'Confirm disconnect' : 'Disconnect' }}
          </button>
        </div>
      </div>

      <p v-if="googleLoading" class="calendar-settings-empty">Checking Google Calendar…</p>
      <template v-else-if="google">
        <p v-if="!google.configured" class="calendar-settings-empty">
          Google Calendar is not set up on this Cookie deployment.
        </p>
        <p v-else-if="!google.connected" class="calendar-settings-empty">
          No Google account connected.
        </p>
        <div v-else :key="googleListKey" class="calendar-settings-list">
          <div class="calendar-settings-row calendar-settings-google-account">
            <span class="material-symbols-outlined" aria-hidden="true">person</span>
            <div class="calendar-settings-copy">
              <strong>{{ google.email || 'Google account' }}</strong>
              <small>
                {{
                  google.needsReauth
                    ? 'Access has expired. Reconnect to keep showing these calendars.'
                    : 'Tick the calendars to show in Cookie. Their events can be edited and created here.'
                }}
              </small>
            </div>
            <button
              v-if="google.needsReauth"
              type="button"
              class="btn btn-secondary"
              :disabled="googleBusy"
              @click="connectGoogle"
            >
              Reconnect
            </button>
          </div>
          <p v-if="google.calendarsError" class="calendar-settings-error" role="alert">
            {{ google.calendarsError }}
          </p>
          <div
            v-for="(calendar, index) in google.calendars"
            :key="calendar.id"
            class="calendar-settings-row calendar-settings-google-row"
          >
            <span class="calendar-settings-color" :style="{ backgroundColor: calendar.color }" />
            <label class="calendar-settings-copy" :for="`google-calendar-${index}`">
              <strong>{{ calendar.name }}</strong>
              <small>{{ googleCalendarHint(calendar) }}</small>
            </label>
            <button
              v-if="calendar.selected"
              type="button"
              class="ni-action-btn"
              title="Change colour"
              :aria-label="`Change colour of ${calendar.name}`"
              :aria-expanded="googleColorCalendarId === calendar.id"
              @click="toggleGoogleColorPicker(calendar)"
            >
              <span class="material-symbols-outlined" aria-hidden="true">palette</span>
            </button>
            <input
              :id="`google-calendar-${index}`"
              type="checkbox"
              :checked="calendar.selected"
              :disabled="googleBusy || google.needsReauth"
              :aria-label="`Show ${calendar.name} in Cookie`"
              @change="toggleGoogleCalendar(calendar, $event.target.checked)"
            />
            <fieldset
              v-if="calendar.selected && googleColorCalendarId === calendar.id"
              class="calendar-settings-swatches"
              :disabled="googleBusy"
            >
              <legend class="visually-hidden">Colour of {{ calendar.name }}</legend>
              <label
                v-for="swatch in CALENDAR_PALETTE"
                :key="swatch.color"
                class="calendar-settings-swatch"
                :style="{ '--swatch-color': swatch.color }"
                :title="swatch.name"
              >
                <input
                  type="radio"
                  :name="`google-calendar-color-${index}`"
                  :value="swatch.color"
                  :checked="calendar.color === swatch.color"
                  :aria-label="swatch.name"
                  @change="saveGoogleColor(calendar, swatch.color)"
                />
              </label>
              <input
                type="color"
                class="calendar-settings-custom-color"
                title="Custom colour"
                :value="calendar.color"
                :aria-label="`Custom colour for ${calendar.name}`"
                @change="saveGoogleColor(calendar, $event.target.value)"
              />
              <button
                v-if="calendar.googleColor && calendar.color !== calendar.googleColor"
                type="button"
                class="btn btn-secondary calendar-settings-google-color-reset"
                @click="saveGoogleColor(calendar, null)"
              >
                Use Google's colour
              </button>
            </fieldset>
          </div>
          <p v-if="google.calendars.length === 0" class="calendar-settings-empty">
            No calendars on this Google account.
          </p>
        </div>
      </template>
      <p v-if="googleError" class="calendar-settings-error" role="alert">{{ googleError }}</p>
    </section>
  </div>
</template>
