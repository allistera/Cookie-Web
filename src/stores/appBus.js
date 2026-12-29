import { defineStore } from 'pinia'
import { ref } from 'vue'

// Requests one part of the app makes of a view it does not own (the command
// palette asking Calendar to open its New Event dialog, say). The asking side
// raises a request here; the view watches it and consumes it, so neither
// needs a reference to the other. A setup store: it is in the entry, and this
// form minifies smaller.
export const useAppBusStore = defineStore('appBus', () => {
  // Bumped to open Calendar's New Event dialog. The pending flag survives a
  // route change so a request made from another view opens once Calendar
  // mounts; the draft prefills the dialog.
  const calendarNewEventRequestId = ref(0)
  const calendarNewEventPending = ref(false)
  const calendarNewEventDraft = ref(null)
  // Calendar view action ('today', 'previous', 'next' or 'view:<mode>');
  // CalendarView consumes it.
  const calendarActionRequest = ref(null)
  const automationCreatePending = ref(false)
  // Reading-panel action ('reply', 'reply-all', 'forward' or 'snooze' with a
  // schedule choice). The inbox view's reader owns the reply box, the forward
  // draft and the auto-advance after a snooze, so it consumes the request
  // and clears it (useReplyDraft, in components/ReaderPane.vue).
  const readerActionRequest = ref(null)
  // Bumped by the window dock before it routes to /inbox?open=<id>, so a tab
  // opens its email again even when the route is already that one.
  const emailOpenRequests = ref(0)

  const requestCalendarNewEvent = (draft = null) => {
    calendarNewEventDraft.value = draft
    calendarNewEventPending.value = true
    calendarNewEventRequestId.value++
  }

  const requestCalendarAction = (action) => {
    calendarActionRequest.value = { id: (calendarActionRequest.value?.id ?? 0) + 1, action }
  }

  const requestReaderAction = (action, payload = null) => {
    readerActionRequest.value = { id: (readerActionRequest.value?.id ?? 0) + 1, action, payload }
  }

  // A request made for one account must not be acted on for the next.
  const resetForAccount = () => {
    automationCreatePending.value = false
    calendarNewEventPending.value = false
    calendarNewEventDraft.value = calendarActionRequest.value = readerActionRequest.value = null
  }

  return {
    automationCreatePending,
    calendarNewEventRequestId,
    calendarNewEventPending,
    calendarNewEventDraft,
    calendarActionRequest,
    readerActionRequest,
    emailOpenRequests,
    requestCalendarNewEvent,
    requestCalendarAction,
    requestReaderAction,
    resetForAccount,
  }
})
