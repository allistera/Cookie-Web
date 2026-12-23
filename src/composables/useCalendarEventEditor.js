import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'

import { bufferValues, hasBuffers, validBuffers } from '../features/calendar/travelTime'
import { eventBucketItem } from '../lib/bucketItems'
import { useAppBusStore } from '../stores/appBus'
import { useCalendarStore } from '../stores/calendar'
import { useToastStore } from '../stores/toasts'
import { dateKey } from '../utils/calendarDates'
import {
  DAY_MINUTES,
  SNAP_MINUTES,
  daysBetween,
  minutesToTimeString,
  shiftDateKey,
  timeStringToMinutes,
} from '../utils/calendarTime'
import { useBucketCandidate, useBucketPin } from './useBucketCandidate'
import {
  browserTimeZone,
  calendarSession,
  isCalendarSessionCurrent,
  isGoogleCalendarId,
} from './useCalendars'

// What CalendarEventDialog injects from the view.
export const EVENT_EDITOR = Symbol('calendar event editor')

const REPEAT_FREQUENCIES = ['none', 'daily', 'weekly', 'monthly', 'yearly']

function parseRepeatFrequency(recurrenceRule) {
  if (!recurrenceRule) return 'none'
  const freq = recurrenceRule.split(';')[0].toLowerCase()
  return REPEAT_FREQUENCIES.includes(freq) ? freq : 'none'
}

function parseRepeatUntil(recurrenceRule) {
  const match = recurrenceRule?.match(/UNTIL=(\d{4}-\d{2}-\d{2})/)
  return match ? match[1] : ''
}

function parseRepeatDays(recurrenceRule) {
  const match = recurrenceRule?.match(/BYDAY=([A-Z,]+)/)
  return match ? match[1].split(',') : []
}

// The Calendar view's event dialog: a new event (typed for the AI, or the
// Advanced form), an existing one to edit or delete, a deep link
// (?date=&event=) to open, and the command palette's New event request.
// The requests themselves are the calendar store's.
//
// `view` carries what the dialog needs of the view: `router` (optional),
// `selectedDate`, `viewMode`, `visibleCalendars`, `calendarReady`, the
// calendar lists of useCalendars (`calendars`, `writableCalendars`),
// `defaultCalendarId()`, `linkedEventDate()`, `loadEvents()`,
// `openTask(id)` and `isUnmounted()`.
export function useCalendarEventEditor(view) {
  const { router, selectedDate, viewMode, visibleCalendars, calendarReady } = view
  const { calendars, writableCalendars, defaultCalendarId, linkedEventDate, isUnmounted } = view
  const calendar = useCalendarStore()
  const appBus = useAppBusStore()
  const toasts = useToastStore()
  const stale = (session) => isUnmounted() || !isCalendarSessionCurrent(session)

  const showNewEvent = ref(false)
  const eventForm = ref(null)
  const editingEventId = ref(null)
  // The event the dialog was opened on, for what the form cannot carry:
  // where it comes from (Google or Cookie), its Google link, whether it
  // repeats.
  const editingEvent = ref(null)
  const occurrenceOnly = ref(false)
  const canChooseScope = computed(() => {
    const event = editingEvent.value
    return Boolean(
      event?.recurrenceRule &&
      event.seriesDate &&
      event.id === `${event.seriesId}:${event.date}` &&
      event.source !== 'google' &&
      !eventFormReadOnly.value,
    )
  })
  function setEditScope(scope) {
    occurrenceOnly.value = scope === 'occurrence'
    moveEventDate(occurrenceOnly.value ? editingEvent.value.date : editingEvent.value.seriesDate)
  }
  function targetEventId() {
    return occurrenceOnly.value ? editingEvent.value.id : editingEventId.value
  }
  const eventFormReadOnly = ref(false)
  const eventSaving = ref(false)
  const eventCreationMode = ref('ai')
  const eventAiInput = ref('')
  const eventAiError = ref('')

  // An existing event open in the dialog is what 'b' pins to the bucket. The
  // dialog keeps focus in its fields, where a plain 'b' types, so its header
  // also carries a pin button.
  const openEventItem = computed(() =>
    showNewEvent.value && editingEventId.value ? eventBucketItem(editingEvent.value) : null,
  )
  useBucketCandidate(openEventItem)
  const pinToBucket = useBucketPin()
  function pinOpenEvent() {
    if (openEventItem.value) pinToBucket(openEventItem.value)
  }

  const editingGoogleEvent = computed(() => editingEvent.value?.source === 'google')
  // A Google calendar as the destination: repeat rules are not sent to
  // Google from here (they are set in Google Calendar), so the form hides
  // them.
  const googleTarget = computed(() => isGoogleCalendarId(eventForm.value?.calendar))
  // An event stays with its source: a Cookie event moves between Cookie
  // calendars, a Google event between the account's writable Google
  // calendars. A new event may go to either.
  const eventCalendarOptions = computed(() => {
    if (eventFormReadOnly.value) return calendars.value
    if (!editingEventId.value) return writableCalendars.value
    return writableCalendars.value.filter(
      (option) => (option.source === 'google') === editingGoogleEvent.value,
    )
  })

  // The email a Mail "Add to calendar" draft came from, kept until its
  // dialog closes so the saved event can be linked back to it.
  let newEventSourceMessageId = null

  // Neither opener may replace the dialog while a save/delete is in flight:
  // the request closes the dialog when it finishes, which would discard the
  // new one.
  function openNewEvent(prefill) {
    if (eventSaving.value) return
    editingEventId.value = null
    editingEvent.value = null
    occurrenceOnly.value = false
    eventFormReadOnly.value = false
    newEventSourceMessageId = prefill?.sourceMessageId ?? null
    eventCreationMode.value = prefill ? 'advanced' : 'ai'
    eventAiInput.value = ''
    eventAiError.value = ''
    const prefillDate = prefill?.date
    const date =
      prefillDate instanceof Date
        ? dateKey(prefillDate)
        : prefillDate || dateKey(selectedDate.value)
    const start = prefill?.start ?? (prefill ? minutesToTimeString(prefill.startMinutes) : '14:00')
    const end = prefill?.end ?? (prefill ? minutesToTimeString(prefill.endMinutes) : '14:30')
    eventForm.value = {
      ...bufferValues(prefill),
      title: prefill?.title || '',
      description: prefill?.description || '',
      location: prefill?.location || '',
      date,
      start,
      // A suggested 23:00 to 01:00 ends the next day.
      endDate: end < start ? shiftDateKey(date, 1) : date,
      end,
      calendar: defaultCalendarId(),
      repeat: 'none',
      repeatUntil: '',
      repeatDays: [],
      repeatInterval: 1,
      monthlyPosition: '',
      monthlyWeekday: 'FR',
    }
    showNewEvent.value = true
  }

  // Moving the start date moves the end date with it, so the event keeps its
  // length.
  function moveEventDate(date) {
    const form = eventForm.value
    const days = daysBetween(form.date, date)
    if (Number.isFinite(days) && form.endDate) form.endDate = shiftDateKey(form.endDate, days)
    form.date = date
  }

  function toggleRepeatDay(code) {
    const days = eventForm.value.repeatDays
    eventForm.value.repeatDays = days.includes(code)
      ? days.filter((day) => day !== code)
      : [...days, code]
  }

  function editEvent(item) {
    if (eventSaving.value) return
    // A day's piece of an event past midnight opens the whole event.
    const event = item.segmentOf ?? item
    // A task has its own panel rather than the event dialog.
    if (event.kind === 'task') {
      view.openTask(event.taskId)
      return
    }
    editingEventId.value = event.seriesId ?? event.id
    editingEvent.value = event
    eventCreationMode.value = 'advanced'
    eventAiInput.value = ''
    eventAiError.value = ''
    // Subscribed-calendar events are entirely sync-managed, and a Google
    // calendar the account can only read refuses writes — the dialog opens
    // read-only rather than letting the user hit a 403 on save/delete.
    eventFormReadOnly.value = !writableCalendars.value.some(
      (option) => option.id === event.calendar,
    )
    occurrenceOnly.value = canChooseScope.value
    const date = occurrenceOnly.value ? event.date : (event.seriesDate ?? event.date)
    const monthly = event.recurrenceRule?.match(/BYDAY=(-1|[1-4])([A-Z]{2})/)
    const duration = Math.max(Number(event.duration) || 0, 0)
    // An all-day event shows 00:00 to 23:59 on its last day; saving those
    // times keeps it all-day.
    const endMinutes = event.allDay
      ? Math.max(Math.ceil(duration / DAY_MINUTES), 1) * DAY_MINUTES - 1
      : timeStringToMinutes(event.start) + duration
    eventForm.value = {
      ...bufferValues(event),
      title: event.title,
      description: event.description || '',
      location: event.location || '',
      date,
      start: event.start,
      endDate: shiftDateKey(date, Math.floor(endMinutes / DAY_MINUTES)),
      end: minutesToTimeString(endMinutes % DAY_MINUTES),
      allDay: Boolean(event.allDay),
      calendar: event.calendar,
      repeat: parseRepeatFrequency(event.recurrenceRule),
      repeatUntil: parseRepeatUntil(event.recurrenceRule),
      repeatDays: parseRepeatDays(event.recurrenceRule),
      repeatInterval: Number(event.recurrenceRule?.match(/INTERVAL=(\d+)/)?.[1] ?? 1),
      monthlyPosition: monthly?.[1] ?? '',
      monthlyWeekday: monthly?.[2] ?? 'FR',
    }
    showNewEvent.value = true
  }

  // Wait for both events and calendar permissions before opening a deep
  // link.
  let openedEventLink = null
  // Protect a submitted dialog until it closes, including after failure. Set
  // this at the operation boundary: batched route watchers can run after the
  // request has already failed and cleared eventSaving.
  let linkedEventWaitingForDialog = false
  function openLinkedEvent() {
    if (!showNewEvent.value) linkedEventWaitingForDialog = false
    const query = router?.currentRoute.value.query
    const date = linkedEventDate()
    if (
      !calendarReady.value ||
      !date ||
      !query?.event ||
      Array.isArray(query.event) ||
      linkedEventWaitingForDialog ||
      eventSaving.value
    )
      return
    const key = `${query.date}/${query.event}`
    if (openedEventLink === key) return
    const event = calendar.events.find(
      (item) => item.id === query.event && item.date === query.date,
    )
    if (!event) return
    viewMode.value = 'day'
    visibleCalendars.value.add(event.calendar)
    editEvent(event)
    openedEventLink = key
  }
  watch([() => calendar.events, calendarReady, eventSaving, showNewEvent], openLinkedEvent)
  watch(
    () => [router?.currentRoute.value.query.date, router?.currentRoute.value.query.event],
    () => {
      openedEventLink = null
      if (!eventSaving.value && !linkedEventWaitingForDialog) closeNewEvent()
      const date = linkedEventDate()
      if (date) selectedDate.value = date
      openLinkedEvent()
    },
  )

  function clearLinkedEventQuery() {
    const query = router?.currentRoute.value.query
    if (query?.event && openedEventLink === `${query.date}/${query.event}`) {
      const rest = { ...query }
      delete rest.event
      router.replace({ query: rest })
    }
  }

  // User-initiated dismissal (Escape, overlay, Close/Cancel). Blocked while a
  // save/delete is in flight, as AddTaskDialog does: those requests resolve
  // against the dialog's state and close it themselves when they finish.
  function dismissEventDialog() {
    if (eventSaving.value) return
    closeNewEvent()
    // Closing an event opened from a link takes `event` out of the URL, so
    // the same link (a bucket row, the Mail next-event chip) opens it again
    // rather than being a navigation to where the page already is. A newer
    // link held back by a failed save keeps its URL: this close opens it.
    clearLinkedEventQuery()
  }

  function closeNewEvent() {
    showNewEvent.value = false
    eventForm.value = null
    editingEventId.value = null
    editingEvent.value = null
    occurrenceOnly.value = false
    newEventSourceMessageId = null
    eventAiInput.value = ''
    eventAiError.value = ''
  }

  function showAdvancedEvent() {
    eventCreationMode.value = 'advanced'
  }

  async function createEventFromText() {
    if (eventSaving.value) return
    const text = eventAiInput.value.trim()
    if (!text) return
    const target = eventForm.value.calendar || defaultCalendarId()
    if (!target) {
      toasts.notify('Create a calendar before adding events.', 'error')
      return
    }

    const session = calendarSession()
    linkedEventWaitingForDialog = true
    eventSaving.value = true
    eventAiError.value = ''
    try {
      await calendar.createEventFromText(text, target)
      if (stale(session)) return
      await view.loadEvents()
      if (stale(session)) return
      closeNewEvent()
    } catch (error) {
      if (stale(session)) return
      console.error('Failed to create calendar event from text:', error)
      eventAiError.value =
        error.status === 429
          ? 'You have made too many AI requests. Please wait a moment and try again.'
          : 'Cookie could not create that event. Try adding a clear date and time, or use Advanced.'
    } finally {
      if (!stale(session)) eventSaving.value = false
    }
  }

  async function saveEvent() {
    if (eventSaving.value) return
    const title = eventForm.value.title.trim()
    if (!title) return
    const { date, endDate, start, end, allDay } = eventForm.value
    const { location, description, repeat, repeatUntil, repeatDays } = eventForm.value
    const startMinutes = start ? timeStringToMinutes(start) : NaN
    const endMinutes = end
      ? daysBetween(date, endDate) * DAY_MINUTES + timeStringToMinutes(end)
      : NaN
    if (!Number.isFinite(startMinutes) || !Number.isFinite(endMinutes)) {
      toasts.notify('Choose a valid start and end time.', 'error')
      return
    }
    if (endMinutes < startMinutes) {
      toasts.notify('Choose an end after the start.', 'error')
      return
    }
    const keepsAllDay = Boolean(allDay && start === '00:00' && end === '23:59')
    const duration = keepsAllDay
      ? endMinutes + 1
      : Math.max(endMinutes - startMinutes, SNAP_MINUTES)
    const trimmedLocation = location.trim() || null
    const trimmedDescription = description.trim() || null
    const target = eventForm.value.calendar || defaultCalendarId()
    if (!target) {
      toasts.notify('Create a calendar before adding events.', 'error')
      return
    }

    // A Google-bound event takes no repeat rule from here; the browser's zone
    // tells Google what wall-clock time the date and start mean.
    const effectiveRepeat = occurrenceOnly.value || isGoogleCalendarId(target) ? 'none' : repeat
    const fields = {
      title,
      date,
      start,
      duration,
      location: trimmedLocation,
      description: trimmedDescription,
      calendar: target,
      repeat: effectiveRepeat,
      repeatUntil: effectiveRepeat === 'none' ? null : repeatUntil || null,
      repeatDays: effectiveRepeat === 'weekly' && repeatDays.length ? repeatDays : null,
      timeZone: browserTimeZone(),
    }
    const { repeatInterval, monthlyPosition, monthlyWeekday } = eventForm.value
    if (effectiveRepeat === 'weekly' && repeatInterval > 1) fields.repeatInterval = repeatInterval
    if (effectiveRepeat === 'monthly' && monthlyPosition)
      fields.repeatMonthly = monthlyPosition + monthlyWeekday
    if (keepsAllDay) fields.allDay = true
    else if (!isGoogleCalendarId(target)) {
      if (!validBuffers(eventForm.value)) {
        toasts.notify('Enter whole minutes from 0 to 720 for preparation and travel.', 'error')
        return
      }
      if (hasBuffers(eventForm.value) || hasBuffers(editingEvent.value)) {
        Object.assign(fields, bufferValues(eventForm.value))
      }
    }

    // Captured before the first await so the request always targets the
    // event the dialog was opened on.
    const editingId = targetEventId()
    const session = calendarSession()
    linkedEventWaitingForDialog = true
    eventSaving.value = true
    try {
      if (editingId) {
        const outcome = await calendar.updateEvent(editingId, fields)
        if (stale(session)) return
        if (outcome === 'applied') {
          closeNewEvent()
          clearLinkedEventQuery()
          return
        }
      } else {
        await calendar.createEvent(fields, { sourceMessageId: newEventSourceMessageId })
        if (stale(session)) return
      }
      // Recurring series are expanded into occurrences server-side, so a
      // full reload is the simplest way to keep every occurrence in sync.
      await view.loadEvents()
      if (stale(session)) return
      closeNewEvent()
      if (editingId) clearLinkedEventQuery()
    } catch (error) {
      if (stale(session)) return
      console.error('Failed to save calendar event:', error)
      toasts.notify('Failed to save event.', 'error')
    } finally {
      if (!stale(session)) eventSaving.value = false
    }
  }

  async function deleteEvent() {
    if (!editingEventId.value || eventSaving.value) return
    const id = targetEventId()
    const session = calendarSession()
    linkedEventWaitingForDialog = true
    eventSaving.value = true
    try {
      await calendar.deleteEvent(id)
      if (stale(session)) return
      await view.loadEvents()
      if (stale(session)) return
      closeNewEvent()
      clearLinkedEventQuery()
    } catch (error) {
      if (stale(session)) return
      console.error('Failed to delete calendar event:', error)
      toasts.notify('Failed to delete event.', 'error')
    } finally {
      if (!stale(session)) eventSaving.value = false
    }
  }

  // The dialog is aria-modal, so focus returns to whatever opened it once it
  // closes. The watcher runs before the DOM update, while the opener still
  // holds focus.
  let eventDialogOpener = null
  watch(showNewEvent, (open) => {
    if (open) {
      eventDialogOpener = document.activeElement
      return
    }
    const opener = eventDialogOpener
    eventDialogOpener = null
    nextTick(() => {
      if (opener?.isConnected) opener.focus?.()
      // A palette "Create Event" request that waited on this dialog opens
      // now.
      consumeNewEventRequest()
    })
  })

  // The command palette's "Create Event" command (opened with '/') bumps
  // this counter instead of calling into the view directly.
  watch(
    () => appBus.calendarNewEventRequestId,
    () => consumeNewEventRequest(),
  )

  // A request that arrived during a save/delete stays pending until the save
  // finishes and its dialog is closed. A failed save keeps the dialog (and
  // the user's edits) open, so the request waits for the close watcher
  // above.
  watch(eventSaving, (saving) => {
    if (!saving && !showNewEvent.value) consumeNewEventRequest()
  })

  // A request raised before this view mounted (the palette on another route)
  // is still pending, so the mount path opens it once calendars have loaded.
  function consumeNewEventRequest() {
    if (!appBus.calendarNewEventPending || eventSaving.value) return
    const draft = appBus.calendarNewEventDraft
    appBus.calendarNewEventPending = false
    appBus.calendarNewEventDraft = null
    openNewEvent(draft)
  }

  function onKeydown(event) {
    if (event.key === 'Escape' && showNewEvent.value) dismissEventDialog()
  }
  onMounted(() => document.addEventListener('keydown', onKeydown))
  onUnmounted(() => document.removeEventListener('keydown', onKeydown))

  return {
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
    openNewEvent,
    moveEventDate,
    toggleRepeatDay,
    editEvent,
    dismissEventDialog,
    closeNewEvent,
    showAdvancedEvent,
    createEventFromText,
    saveEvent,
    deleteEvent,
    consumeNewEventRequest,
  }
}
