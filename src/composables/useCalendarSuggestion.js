import { computed, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import { useInboxStore } from '../stores/inbox'
import { useAppBusStore } from '../stores/appBus'
import { detectCalendarSuggestion, formatCalendarSuggestion } from '../utils/calendarSuggestion'
import { calendarEventsUrl, calendarSession, isCalendarSessionCurrent } from './useCalendars'
import {
  emailCalendarEventRange,
  findEmailCalendarEvent,
  rememberedEmailCalendarEvent,
} from '../features/calendar/emailCalendarEvents'

/**
 * The reader's calendar offers for the open email: the invitation it carries
 * (answered through InvitationCard.vue) and the event detected in its text,
 * with whether that event is already on the calendar.
 */
export function useCalendarSuggestion() {
  const store = useInboxStore()
  const appBus = useAppBusStore()
  const router = useRouter()
  const openEmail = computed(() => store.openEmail)

  const openEmailCalendarSuggestion = computed(() =>
    detectCalendarSuggestion(
      openEmail.value
        ? {
            ...openEmail.value,
            body: store.openEmailText,
            calendarInvite: store.openEmailCalendarInvite,
          }
        : null,
    ),
  )
  const openEmailCalendarSuggestionLabel = computed(() =>
    formatCalendarSuggestion(openEmailCalendarSuggestion.value),
  )
  // A calendar invitation addressed to this mailbox gets its own card with
  // Accept / Maybe / Decline (InvitationCard.vue, loaded when one is open).
  // Answering one also files it on the calendar, so the plain "Add to calendar"
  // offer above is kept only for invitations Cookie cannot answer (sent to
  // another address, say). The payload is the Worker's own; the card parses it.
  const openEmailInvitation = computed(() => store.openEmailCalendarInvitation)
  const showCalendarSuggestion = computed(
    () =>
      Boolean(openEmailCalendarSuggestion.value) &&
      !(
        openEmailInvitation.value?.can_reply === true ||
        openEmailInvitation.value?.status === 'cancelled'
      ),
  )
  const invitationSending = ref('')
  const invitationError = ref('')
  async function respondToOpenInvitation(response) {
    const invitation = openEmailInvitation.value
    if (!invitation || invitationSending.value) return
    const messageId = openEmail.value?.id
    invitationSending.value = response
    invitationError.value = ''
    const result = await store.respondToInvitation(invitation.id, response)
    // The reader may have moved to another email while the reply was sent.
    if (openEmail.value?.id !== messageId) return
    invitationSending.value = ''
    // Null when the account changed under a lazy load: nothing was sent.
    invitationError.value = result?.ok === false ? result.error : ''
  }
  function goToInvitationEvent(event) {
    router.push({ name: 'calendar', query: { date: event.date, event: event.id } })
  }
  watch(
    () => openEmail.value?.id ?? null,
    () => {
      invitationSending.value = ''
      invitationError.value = ''
    },
  )
  // The calendar's events on the suggested day, so the reader can tell an event
  // that was already added (offer to go to it) from one that was not (offer to
  // add it). Fetched each time an email with a suggestion opens, since the
  // calendar can change elsewhere between reads. Adding waits for the check so
  // a quick click cannot duplicate an event the response is about to reveal; a
  // failed or Google-partial load ends the check and leaves the add offer.
  // When Calendar remembers which event it made from this email
  // (features/calendar/emailCalendarEvents.js), the window widens to that event's day so a
  // moved or renamed entry still counts.
  const suggestionDayEvents = ref([])
  const suggestionRemembered = ref(null)
  const suggestionDayChecking = ref(false)
  let suggestionDayRequest = 0
  async function loadSuggestionDayEvents(messageId, date) {
    const seq = ++suggestionDayRequest
    suggestionDayEvents.value = []
    suggestionRemembered.value = null
    suggestionDayChecking.value = Boolean(date)
    if (!date) return
    const remembered = rememberedEmailCalendarEvent(messageId)
    const range = emailCalendarEventRange({ date }, remembered)
    const session = calendarSession()
    try {
      const headers = await store.authHeaders()
      if (seq !== suggestionDayRequest || !isCalendarSessionCurrent(session)) return
      const response = await fetch(calendarEventsUrl(range.from, range.to), { headers })
      if (!response.ok) throw new Error('Calendar unavailable')
      const body = await response.json()
      if (seq !== suggestionDayRequest || !isCalendarSessionCurrent(session)) return
      suggestionDayEvents.value = Array.isArray(body.events) ? body.events : []
      suggestionRemembered.value = remembered
    } catch {
      // Mail reading must not depend on the calendar being reachable.
    } finally {
      if (seq === suggestionDayRequest) suggestionDayChecking.value = false
    }
  }
  watch(
    () => [openEmail.value?.id ?? null, openEmailCalendarSuggestion.value?.date ?? null],
    ([id, date]) => void loadSuggestionDayEvents(id, date),
    { immediate: true },
  )
  onUnmounted(() => {
    suggestionDayRequest += 1
  })
  const openEmailCalendarEvent = computed(() =>
    findEmailCalendarEvent(suggestionDayEvents.value, {
      suggestion: openEmailCalendarSuggestion.value,
      remembered: suggestionRemembered.value,
    }),
  )

  function addOpenEmailToCalendar() {
    if (!openEmailCalendarSuggestion.value) return
    // The message id rides along so Calendar can remember which email the
    // saved event came from (features/calendar/emailCalendarEvents.js).
    appBus.requestCalendarNewEvent({
      ...openEmailCalendarSuggestion.value,
      sourceMessageId: openEmail.value.id,
    })
    router.push({ name: 'calendar' })
  }

  // Same link shape as the next-event chip: CalendarView opens the event's
  // details on that day once its events have loaded.
  function goToOpenEmailCalendarEvent() {
    const event = openEmailCalendarEvent.value
    if (!event) return
    router.push({ name: 'calendar', query: { date: event.date, event: event.id } })
  }

  return {
    openEmailCalendarSuggestionLabel,
    openEmailInvitation,
    showCalendarSuggestion,
    invitationSending,
    invitationError,
    respondToOpenInvitation,
    goToInvitationEvent,
    suggestionDayChecking,
    openEmailCalendarEvent,
    addOpenEmailToCalendar,
    goToOpenEmailCalendarEvent,
  }
}
