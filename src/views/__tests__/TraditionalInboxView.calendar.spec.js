// The reader's calendar offers: an event detected in the email, and an
// invitation it carries.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

import { useInboxStore } from '../../stores/inbox'
import { useAppBusStore } from '../../stores/appBus'
import { calendarEventsUrl } from '../../composables/useCalendars'
import { rememberEmailCalendarEvent } from '../../features/calendar/emailCalendarEvents'
import {
  routerPush,
  HOUR,
  DAY,
  mountView,
  makeEmail,
  setupInboxViewTests,
} from './inboxViewHarness'

// Bound with each test's inbox store: a late action from an earlier test can
// switch the active Pinia, so these are not looked up again mid-test.
let appBus

setupInboxViewTests()

describe('TraditionalInboxView day accordion', () => {
  let store

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    appBus = useAppBusStore()
    store.traditionalEmails = [
      makeEmail('today-1', Date.now() - HOUR),
      makeEmail('yesterday-1', Date.now() - DAY),
      makeEmail('earlier-1', Date.now() - 10 * DAY),
    ]
  })

  it('offers to add a detected email event to the calendar', async () => {
    const eventEmail = makeEmail('event-offer', Date.now() - HOUR)
    eventEmail.sender = 'Campus Tours'
    eventEmail.subject = 'Confirmation: 2099-08-12 guided tour at 10:00 AM'
    eventEmail.snippet = 'Meet at the Visitor Center.'
    store.traditionalEmails.unshift(eventEmail)
    const wrapper = mountView()

    await wrapper
      .findAll('.ni-row')
      .find((row) => row.text().includes('guided tour'))
      .trigger('click')

    expect(wrapper.get('.ni-calendar-suggestion').text()).toContain('Event detected')
    expect(wrapper.get('.ni-calendar-suggestion').text()).toContain('Add to calendar')
    // Adding waits for the day's calendar check so a quick click cannot
    // duplicate an event the response is about to reveal.
    expect(wrapper.get('.ni-calendar-suggestion-action').element.disabled).toBe(true)
    await flushPromises()
    expect(wrapper.get('.ni-calendar-suggestion-action').element.disabled).toBe(false)
    await wrapper.get('.ni-calendar-suggestion-action').trigger('click')

    expect(appBus.calendarNewEventDraft).toMatchObject({
      title: '2099-08-12 guided tour at 10:00 AM',
      date: '2099-08-12',
      start: '10:00',
      end: '11:00',
      sourceMessageId: 'event-offer',
    })
    expect(routerPush).toHaveBeenCalledWith({ name: 'calendar' })
  })

  it('recognises the event Calendar created from the email even after it was renamed and moved', async () => {
    const eventEmail = makeEmail('event-linked', Date.now() - HOUR)
    eventEmail.sender = 'Campus Tours'
    eventEmail.subject = 'Confirmation: 2099-08-12 guided tour at 10:00 AM'
    eventEmail.snippet = 'Meet at the Visitor Center.'
    store.traditionalEmails.unshift(eventEmail)
    rememberEmailCalendarEvent('event-linked', { id: 'tour-9', date: '2099-08-14' })
    // The window widens from the suggested day to the day the event moved to.
    const rangeUrl = calendarEventsUrl('2099-08-12', '2099-08-14')
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url) => ({
        ok: true,
        json: async () =>
          url === rangeUrl
            ? {
                events: [
                  {
                    id: 'tour-9',
                    calendar: 'personal',
                    title: 'Campus visit with Sam',
                    date: '2099-08-14',
                    start: '09:30',
                    duration: 90,
                  },
                ],
              }
            : {},
      })),
    )
    const wrapper = mountView()

    await wrapper
      .findAll('.ni-row')
      .find((row) => row.text().includes('guided tour'))
      .trigger('click')
    await flushPromises()

    expect(fetch.mock.calls.filter(([url]) => url === rangeUrl)).toHaveLength(1)
    const suggestion = wrapper.get('.ni-calendar-suggestion')
    expect(suggestion.text()).toContain('Already on your calendar')
    await suggestion.get('.ni-calendar-suggestion-action').trigger('click')
    expect(routerPush).toHaveBeenCalledWith({
      name: 'calendar',
      query: { date: '2099-08-14', event: 'tour-9' },
    })
  })

  it('offers to go to the event once it is already on the calendar', async () => {
    const eventEmail = makeEmail('event-added', Date.now() - HOUR)
    eventEmail.sender = 'Campus Tours'
    eventEmail.subject = 'Confirmation: 2099-08-12 guided tour at 10:00 AM'
    eventEmail.snippet = 'Meet at the Visitor Center.'
    store.traditionalEmails.unshift(eventEmail)
    const dayUrl = calendarEventsUrl('2099-08-12', '2099-08-12')
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url) => ({
        ok: true,
        json: async () =>
          url === dayUrl
            ? {
                events: [
                  {
                    id: 'tour-1',
                    calendar: 'personal',
                    title: '2099-08-12 Guided Tour at 10:00 am',
                    date: '2099-08-12',
                    start: '10:00:00',
                    duration: 60,
                  },
                ],
              }
            : {},
      })),
    )
    const wrapper = mountView()

    await wrapper
      .findAll('.ni-row')
      .find((row) => row.text().includes('guided tour'))
      .trigger('click')
    await flushPromises()

    const suggestion = wrapper.get('.ni-calendar-suggestion')
    expect(suggestion.classes()).toContain('ni-calendar-suggestion-added')
    expect(suggestion.text()).toContain('Already on your calendar')
    expect(suggestion.text()).not.toContain('Add to calendar')
    await suggestion.get('.ni-calendar-suggestion-action').trigger('click')

    expect(appBus.calendarNewEventDraft).toBeNull()
    expect(routerPush).toHaveBeenCalledWith({
      name: 'calendar',
      query: { date: '2099-08-12', event: 'tour-1' },
    })
  })

  it('re-checks the calendar each time an email for that day opens', async () => {
    // The calendar can change in another tab between reads, so a reopened
    // email must not reuse the day's events from the previous open.
    const eventEmail = makeEmail('event-reopen', Date.now() - HOUR)
    eventEmail.subject = 'Confirmation: 2099-08-12 guided tour at 10:00 AM'
    store.traditionalEmails.unshift(eventEmail)
    const dayUrl = calendarEventsUrl('2099-08-12', '2099-08-12')
    const wrapper = mountView()
    const openRow = () =>
      wrapper
        .findAll('.ni-row')
        .find((row) => row.text().includes('guided tour'))
        .trigger('click')

    await openRow()
    await flushPromises()
    expect(fetch.mock.calls.filter(([url]) => url === dayUrl)).toHaveLength(1)
    expect(wrapper.get('.ni-calendar-suggestion').text()).toContain('Add to calendar')

    store.closeReader()
    await flushPromises()
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          events: [
            {
              id: 'tour-1',
              title: '2099-08-12 guided tour at 10:00 AM',
              date: '2099-08-12',
              start: '10:00',
            },
          ],
        }),
      }),
    )
    await openRow()
    await flushPromises()
    expect(fetch.mock.calls.filter(([url]) => url === dayUrl)).toHaveLength(1)
    expect(wrapper.get('.ni-calendar-suggestion').text()).toContain('Already on your calendar')
  })

  it('still offers to add the event when the calendar holds a different one at that time', async () => {
    const eventEmail = makeEmail('event-clash', Date.now() - HOUR)
    eventEmail.sender = 'Campus Tours'
    eventEmail.subject = 'Confirmation: 2099-08-12 guided tour at 10:00 AM'
    eventEmail.snippet = 'Meet at the Visitor Center.'
    store.traditionalEmails.unshift(eventEmail)
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          events: [{ id: 'dentist', title: 'Dentist', date: '2099-08-12', start: '10:00' }],
        }),
      }),
    )
    const wrapper = mountView()

    await wrapper
      .findAll('.ni-row')
      .find((row) => row.text().includes('guided tour'))
      .trigger('click')
    await flushPromises()

    const suggestion = wrapper.get('.ni-calendar-suggestion')
    expect(suggestion.classes()).not.toContain('ni-calendar-suggestion-added')
    expect(suggestion.text()).toContain('Event detected')
    expect(suggestion.text()).toContain('Add to calendar')
  })

  it('detects calendar details after the full message body loads on demand', async () => {
    const eventEmail = makeEmail('event-body', Date.now() - HOUR)
    eventEmail.sender = 'Campus Tours'
    eventEmail.subject = 'Guided tour confirmation'
    eventEmail.snippet = 'Your booking is confirmed.'
    eventEmail.body = undefined
    store.traditionalEmails.unshift(eventEmail)
    const wrapper = mountView()

    await wrapper
      .findAll('.ni-row')
      .find((row) => row.text().includes('Guided tour'))
      .trigger('click')
    expect(wrapper.find('.ni-calendar-suggestion').exists()).toBe(false)

    store.messageBodies.set('event-body', {
      html: null,
      text: 'Meet at the Visitor Center for the August 12th 2099 tour at 10:00 AM.',
    })
    await wrapper.vm.$nextTick()

    expect(wrapper.get('.ni-calendar-suggestion').text()).toContain('Event detected')
  })

  it('uses a cached structured invite and keeps its 30-minute end time', async () => {
    // Tomorrow, not a fixed date: the suggestion is suppressed once the
    // invite has ended, so a hardcoded date turned into a time bomb.
    const tomorrow = new Date()
    tomorrow.setDate(tomorrow.getDate() + 1)
    const inviteStart = new Date(
      tomorrow.getFullYear(),
      tomorrow.getMonth(),
      tomorrow.getDate(),
      15,
      0,
    )
    const inviteEnd = new Date(
      tomorrow.getFullYear(),
      tomorrow.getMonth(),
      tomorrow.getDate(),
      15,
      30,
    )
    const pad2 = (n) => String(n).padStart(2, '0')
    const inviteDate = `${inviteStart.getFullYear()}-${pad2(inviteStart.getMonth() + 1)}-${pad2(inviteStart.getDate())}`
    const eventEmail = makeEmail('event-invite', Date.now() - HOUR)
    eventEmail.subject = 'Booking confirmation'
    eventEmail.body = 'Your booking is confirmed.'
    store.traditionalEmails.unshift(eventEmail)
    const wrapper = mountView()

    await wrapper
      .findAll('.ni-row')
      .find((row) => row.text().includes('Booking confirmation'))
      .trigger('click')

    // Let the open-reader fetch settle before supplying the cached API result.
    await new Promise((resolve) => setTimeout(resolve, 0))
    store.messageBodies.set('event-invite', {
      html: null,
      text: 'Your booking is confirmed.',
      calendarInvite: {
        title: 'Whitburn Recycling Centre',
        description: 'Booking 1292383',
        location: 'Whitburn Recycling Centre',
        start_at: inviteStart.toISOString(),
        end_at: inviteEnd.toISOString(),
      },
    })
    await wrapper.vm.$nextTick()

    expect(wrapper.get('.ni-calendar-suggestion').text()).toContain('Event detected')
    await flushPromises()
    await wrapper.get('.ni-calendar-suggestion-action').trigger('click')
    expect(appBus.calendarNewEventDraft).toMatchObject({
      title: 'Whitburn Recycling Centre',
      description: 'Booking 1292383',
      location: 'Whitburn Recycling Centre',
      date: inviteDate,
      start: '15:00',
      end: '15:30',
    })
  })

  describe('a calendar invitation in the reader', () => {
    const tomorrow = new Date(Date.now() + DAY)
    const start = new Date(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), 15, 0)
    const end = new Date(start.getTime() + HOUR)
    const calendarInvite = {
      title: 'Team sync',
      description: '',
      location: 'Room 4',
      start_at: start.toISOString(),
      end_at: end.toISOString(),
    }
    const calendarInvitation = (overrides = {}) => ({
      id: 'invitation-1',
      status: 'active',
      current: true,
      title: 'Team sync',
      location: 'Room 4',
      start_at: start.toISOString(),
      end_at: end.toISOString(),
      all_day: false,
      recurring: false,
      occurrence: false,
      organizer: { name: 'Olive Organiser', address: 'olive@example.com' },
      attendee: 'me@cookie.test',
      sender: 'me@cookie.test',
      can_reply: true,
      reply_blocked: null,
      response: null,
      responded_at: null,
      event: null,
      ...overrides,
    })

    async function openInvitation(invitation) {
      const email = makeEmail('invitation-mail', Date.now() - HOUR)
      email.subject = 'Invitation: Team sync'
      email.body = 'You have been invited.'
      store.traditionalEmails.unshift(email)
      const wrapper = mountView()
      await wrapper
        .findAll('.ni-row')
        .find((row) => row.text().includes('Invitation: Team sync'))
        .trigger('click')
      // Let the open-reader fetch settle before supplying the cached API result.
      await new Promise((resolve) => setTimeout(resolve, 0))
      store.messageBodies.set('invitation-mail', {
        html: null,
        text: 'You have been invited.',
        calendarInvite,
        calendarInvitation: invitation,
      })
      // The card is its own chunk, loaded when an invitation is first open.
      await vi.waitFor(() => wrapper.get('[data-testid="invitation-card"]'))
      return wrapper
    }

    it('offers Accept, Maybe and Decline in place of the plain event offer', async () => {
      const wrapper = await openInvitation(calendarInvitation())

      const card = wrapper.get('[data-testid="invitation-card"]')
      expect(card.text()).toContain('Olive Organiser invited you')
      expect(card.findAll('.invitation-card-response')).toHaveLength(3)
      expect(wrapper.find('.ni-calendar-suggestion').exists()).toBe(false)
    })

    it('sends the answer once and shows the answer that was recorded', async () => {
      const wrapper = await openInvitation(calendarInvitation())
      let finish
      const respond = vi.spyOn(store, 'respondToInvitation').mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = () => {
              store.messageBodies.set('invitation-mail', {
                ...store.messageBodies.get('invitation-mail'),
                calendarInvitation: calendarInvitation({
                  response: 'accepted',
                  responded_at: new Date().toISOString(),
                  event: { id: 'event-1', date: '2026-12-01' },
                }),
              })
              resolve({ ok: true, error: '' })
            }
          }),
      )
      const buttons = () => wrapper.findAll('.invitation-card-response')

      await buttons()[0].trigger('click')
      // A second press while the first is in flight sends nothing more.
      await buttons()[2].trigger('click')
      expect(respond).toHaveBeenCalledExactlyOnceWith('invitation-1', 'accepted')
      expect(buttons().every((button) => button.element.disabled)).toBe(true)

      finish()
      await flushPromises()

      expect(buttons()[0].attributes('aria-pressed')).toBe('true')
      expect(wrapper.get('[data-testid="invitation-answer"]').text()).toContain('You accepted.')
      expect(buttons().every((button) => !button.element.disabled)).toBe(true)

      await wrapper.get('.invitation-card-event').trigger('click')
      expect(routerPush).toHaveBeenCalledWith({
        name: 'calendar',
        query: { date: '2026-12-01', event: 'event-1' },
      })
    })

    it('shows why a reply could not be sent and lets it be tried again', async () => {
      const wrapper = await openInvitation(calendarInvitation())
      const respond = vi
        .spyOn(store, 'respondToInvitation')
        .mockResolvedValueOnce({
          ok: false,
          error: 'The reply is still being sent. Try again shortly.',
        })
        .mockResolvedValueOnce({ ok: true, error: '' })

      await wrapper.findAll('.invitation-card-response')[1].trigger('click')
      await flushPromises()
      expect(wrapper.get('[role="alert"]').text()).toBe(
        'The reply is still being sent. Try again shortly.',
      )

      await wrapper.findAll('.invitation-card-response')[1].trigger('click')
      await flushPromises()
      expect(respond).toHaveBeenCalledTimes(2)
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    })

    it('explains an invitation sent to another address and keeps the plain event offer', async () => {
      const wrapper = await openInvitation(
        calendarInvitation({
          can_reply: false,
          reply_blocked: 'alias',
          attendee: 'alex@personal.example',
        }),
      )

      expect(wrapper.get('[data-testid="invitation-blocked"]').text()).toContain(
        'This invitation was sent to alex@personal.example.',
      )
      expect(wrapper.findAll('.invitation-card-response')).toHaveLength(0)
      expect(wrapper.get('.ni-calendar-suggestion').text()).toContain('Event detected')
    })

    it('shows a cancelled invitation without any offer to add it', async () => {
      const wrapper = await openInvitation(
        calendarInvitation({ status: 'cancelled', can_reply: false, reply_blocked: 'cancelled' }),
      )

      expect(wrapper.get('[data-testid="invitation-card"]').text()).toContain(
        'Olive Organiser cancelled this event',
      )
      expect(wrapper.find('.ni-calendar-suggestion').exists()).toBe(false)
    })
  })
})
