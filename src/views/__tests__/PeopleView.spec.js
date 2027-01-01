import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import PeopleView from '../PeopleView.vue'
import { useInboxStore } from '../../stores/inbox'
import { usePeopleStore } from '../../stores/people'
import { useToastStore } from '../../stores/toasts'

function makeRouter(initialPath = '/people') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/people', name: 'people', component: PeopleView },
      { path: '/people/:address', name: 'person-detail', component: PeopleView },
      { path: '/inbox', name: 'traditional-inbox', component: { template: '<div />' } },
      { path: '/calendar', name: 'calendar', component: { template: '<div />' } },
      { path: '/tasks', name: 'tasks', component: { template: '<div />' } },
      { path: '/settings/:section?', name: 'settings', component: { template: '<div />' } },
    ],
  })
  router.push(initialPath)
  return router
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.restoreAllMocks()
})

describe('PeopleView', () => {
  it('separates people from companies and keeps search within the selected filter', async () => {
    const router = makeRouter()
    await router.isReady()
    const store = usePeopleStore()
    vi.spyOn(store, 'loadDirectory').mockImplementation(async () => {
      store.listLoaded = true
      store.people = [
        {
          address: 'alex@northwind.test',
          name: 'Alex Morgan',
          company: 'Northwind',
          role: 'Designer',
        },
        { address: 'support+uk@northwind.test', name: 'Northwind Help', waitingOnReplyCount: 1 },
        { address: 'noreply@example.test' },
      ]
    })
    const wrapper = mount(PeopleView, { global: { plugins: [router] } })
    await flushPromises()
    const filter = (text) =>
      wrapper
        .findAll('[aria-label="Filter people"] button')
        .find((button) => button.text() === text)
    const results = () => wrapper.findAll('.directory-email').map((row) => row.text())
    const search = wrapper.get('[aria-label="Search people"]')
    await filter('People · 1').trigger('click')
    expect(results()).toEqual(['alex@northwind.test'])
    await search.setValue('NORTHWIND')
    expect(results()).toEqual(['alex@northwind.test'])
    await filter('Companies · 2').trigger('click')
    expect(filter('Companies · 2').attributes('aria-pressed')).toBe('true')
    expect(results()).toEqual(['support+uk@northwind.test'])
    await search.setValue('designer')
    expect(wrapper.text()).toContain('No companies match your search.')
    await search.setValue('')
    expect(results()).toEqual(['support+uk@northwind.test', 'noreply@example.test'])
    await filter('Waiting · 1').trigger('click')
    expect(results()).toEqual(['support+uk@northwind.test'])
    await filter('All · 3').trigger('click')
    expect(results()).toHaveLength(3)
  })

  it('renders directory with keep-in-touch suggestions, due reminders, and upcoming dates', async () => {
    const router = makeRouter('/people')
    await router.isReady()

    const store = usePeopleStore()
    vi.spyOn(store, 'loadDirectory').mockImplementation(async () => {
      store.today = '2026-12-28'
      store.listLoaded = true
      store.people = [
        {
          address: 'alex@example.com',
          name: 'Alex Morgan',
          company: 'Northwind',
          role: 'Design Lead',
          totalCount: 14,
          daysSinceContact: 140,
          waitingOnYouCount: 0,
          waitingOnThemCount: 0,
          waitingOnReplyCount: 0,
          openCommitmentsCount: 0,
          keepInTouch: { days: null, nextAt: null, due: false, suggested: true },
          nextDate: { id: 'd1', label: 'Birthday', daysUntil: 8, nextOccurrence: '2027-01-05' },
        },
        {
          address: 'sam@example.com',
          name: 'Sam Patel',
          company: 'Studio',
          role: 'Founder',
          totalCount: 9,
          daysSinceContact: 2,
          waitingOnYouCount: 1,
          waitingOnThemCount: 0,
          waitingOnReplyCount: 1,
          openCommitmentsCount: 1,
          keepInTouch: { days: 30, nextAt: '2026-12-25', due: true, overdue: true },
          nextDate: null,
        },
      ]
      store.suggestions = [
        {
          address: 'alex@example.com',
          name: 'Alex Morgan',
          company: 'Northwind',
          totalCount: 14,
          daysSinceContact: 140,
        },
      ]
      store.dueReminders = [
        {
          address: 'sam@example.com',
          name: 'Sam Patel',
          daysSinceContact: 2,
          keepInTouch: { days: 30, nextAt: '2026-12-25', due: true, overdue: true },
        },
      ]
      store.upcomingDates = [
        {
          id: 'd1',
          address: 'alex@example.com',
          personName: 'Alex Morgan',
          label: 'Birthday',
          kind: 'birthday',
          daysUntil: 8,
          nextOccurrence: '2027-01-05',
        },
      ]
    })
    const updateKit = vi.spyOn(store, 'updateKeepInTouch').mockResolvedValue({
      days: 90,
      nextAt: '2027-03-28',
      due: false,
      suggested: false,
    })

    const wrapper = mount(PeopleView, { global: { plugins: [router] } })
    await flushPromises()

    expect(wrapper.text()).toContain('Keep in touch suggestions')
    expect(wrapper.text()).toContain('Time to check in')
    expect(wrapper.text()).toContain('Upcoming dates')
    expect(wrapper.text()).toContain('Alex Morgan')
    expect(wrapper.text()).toContain('1 needs your reply')

    const acceptBtn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('Remind every 3 months'))
    await acceptBtn.trigger('click')
    expect(updateKit).toHaveBeenCalledWith('alex@example.com', { action: 'set', days: 90 })
  })

  it('renders person detail with conversations waiting first, files, events, commitments, dates, and keep-in-touch', async () => {
    const router = makeRouter('/people/alex%40example.com')
    await router.isReady()

    const store = usePeopleStore()
    const inbox = useInboxStore()
    vi.spyOn(inbox, 'downloadAttachment').mockResolvedValue(true)

    vi.spyOn(store, 'loadPerson').mockImplementation(async () => {
      store.today = '2026-12-28'
      store.detail = {
        today: '2026-12-28',
        person: {
          address: 'alex@example.com',
          name: 'Alex Morgan',
          company: 'Northwind',
          role: 'Director',
          linkedinUrl: 'https://linkedin.com/in/alex',
          notes: 'Great collaborator',
          screening: { key: null, decision: null },
          stats: {
            sentCount: 6,
            receivedCount: 8,
            totalCount: 14,
            daysSinceContact: 120,
          },
          keepInTouch: {
            days: null,
            nextAt: null,
            dismissedAt: null,
            due: false,
            overdue: false,
            dueToday: false,
            suggested: true,
          },
        },
        conversations: [
          {
            threadId: 't1',
            messageId: 'm1',
            subject: 'Contract review',
            snippet: 'Could you review section 3?',
            lastMessageAt: '2026-12-27T10:00:00.000Z',
            messageCount: 3,
            lastDirection: 'received',
            waitingState: 'waiting_on_you',
            isUnread: true,
            isStarred: false,
            isArchived: false,
            hasAttachments: true,
            latestMessage: { id: 'm1', subject: 'Contract review' },
          },
        ],
        files: [
          {
            id: 'f1',
            filename: 'contract-v2.pdf',
            contentType: 'application/pdf',
            sizeBytes: 24000,
            downloadable: true,
            embedded: false,
            direction: 'received',
            messageId: 'm1',
            subject: 'Contract review',
            date: '2026-12-27T10:00:00.000Z',
          },
        ],
        events: {
          upcoming: [
            {
              id: 'e1',
              title: '1:1 with Alex Morgan',
              date: '2027-01-05',
              start: '10:00',
              duration: 30,
              allDay: false,
              location: 'Zoom',
              calendarName: 'Work',
              response: 'accepted',
            },
          ],
          past: [
            {
              id: 'e2',
              title: 'Design review',
              date: '2026-11-12',
              start: '14:00',
              duration: 60,
              allDay: false,
              location: null,
              calendarName: 'Work',
              response: null,
            },
          ],
        },
        commitments: [
          {
            id: 'c1',
            status: 'open',
            quote: 'I will share the final timeline',
            dueOn: '2026-12-30',
            direction: 'from_you',
            taskId: null,
            message: { id: 'm1', subject: 'Contract review', is_sent: true },
          },
          {
            id: 'c2',
            status: 'open',
            quote: 'Alex will send the signed agreement',
            dueOn: '2026-12-20',
            direction: 'from_them',
            taskId: null,
            message: { id: 'm1', subject: 'Contract review', is_sent: false },
          },
        ],
        dates: [
          {
            id: 'd1',
            address: 'alex@example.com',
            label: 'Birthday',
            kind: 'birthday',
            month: 3,
            day: 14,
            year: 1990,
            repeatsYearly: true,
            nextOccurrence: '2027-03-14',
            daysUntil: 76,
            upcomingYears: 37,
          },
        ],
      }
    })

    const addDate = vi.spyOn(store, 'addDate').mockResolvedValue({
      id: 'd2',
      address: 'alex@example.com',
      label: 'Work anniversary',
      kind: 'anniversary',
      month: 6,
      day: 1,
      year: 2021,
      repeatsYearly: true,
      nextOccurrence: '2027-06-01',
      daysUntil: 155,
      upcomingYears: 6,
    })

    const wrapper = mount(PeopleView, { global: { plugins: [router] } })
    await flushPromises()

    expect(wrapper.text()).toContain('Alex Morgan')
    expect(wrapper.text()).toContain('Keep in touch with Alex Morgan?')
    expect(wrapper.text()).toContain('Needs your reply')
    expect(wrapper.text()).toContain('Contract review')
    expect(wrapper.text()).toContain('You promised')
    expect(wrapper.text()).toContain('Waiting on Alex Morgan')
    expect(wrapper.text()).toContain('contract-v2.pdf')
    expect(wrapper.text()).toContain('1:1 with Alex Morgan')
    expect(wrapper.text()).toContain('Design review')
    expect(wrapper.text()).toContain('Turning 37')

    // Download file triggers inbox.downloadAttachment
    const downloadBtn = wrapper.findAll('button').find((b) => b.text() === 'Download')
    await downloadBtn.trigger('click')
    expect(inbox.downloadAttachment).toHaveBeenCalledWith({
      id: 'f1',
      downloadable: true,
      filename: 'contract-v2.pdf',
    })

    // Add a new date through PersonDatesSection
    const addDateBtn = wrapper.findAll('button').find((b) => b.text().includes('Add date'))
    await addDateBtn.trigger('click')
    await wrapper.get('.date-form input[placeholder*="Birthday"]').setValue('Work anniversary')
    await wrapper.get('.date-form').trigger('submit.prevent')
    expect(addDate).toHaveBeenCalled()
  })

  it('marks a due-today commitment late after local midnight without reloading', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 30, 23, 59, 59))
    try {
      const router = makeRouter('/people/alex%40example.com')
      await router.isReady()

      const store = usePeopleStore()
      const loadPerson = vi.spyOn(store, 'loadPerson').mockImplementation(async () => {
        store.today = '2026-12-30'
        store.detail = {
          today: '2026-12-30',
          person: {
            address: 'alex@example.com',
            name: 'Alex Morgan',
            company: '',
            role: '',
            notes: '',
            screening: { key: null, decision: null },
            stats: { totalCount: 1, sentCount: 0, receivedCount: 1, daysSinceContact: 1 },
            keepInTouch: { days: null, nextAt: null, due: false, suggested: false },
          },
          conversations: [],
          files: [],
          commitments: [
            {
              id: 'c1',
              status: 'open',
              quote: 'I will share the final timeline',
              dueOn: '2026-12-30',
              direction: 'from_you',
              taskId: null,
              message: { id: 'm1', subject: 'Contract review', is_sent: true },
            },
          ],
          dates: [],
          events: { upcoming: [], past: [] },
        }
      })

      const wrapper = mount(PeopleView, { global: { plugins: [router] } })
      await flushPromises()
      expect(wrapper.get('.commitment-due').classes()).not.toContain('late')

      await vi.advanceTimersByTimeAsync(1000)
      expect(wrapper.get('.commitment-due').classes()).toContain('late')
      expect(loadPerson).toHaveBeenCalledTimes(1)
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  describe('a profile edit that fails to save', () => {
    const profile = (address) => ({
      address,
      name: address,
      company: '',
      role: '',
      notes: '',
      screening: { key: null, decision: null },
      stats: { totalCount: 0, sentCount: 0, receivedCount: 0, daysSinceContact: 1 },
      keepInTouch: { days: null, nextAt: null, due: false, suggested: false },
    })
    async function editThenSwitch() {
      const router = makeRouter('/people/a@x.test')
      await router.isReady()
      const store = usePeopleStore()
      const inbox = useInboxStore()
      vi.spyOn(inbox, 'authHeaders').mockResolvedValue({})
      let failing = true
      const saved = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url, options = {}) => {
          if (options.method === 'PATCH') {
            if (failing) return Response.json({ error: 'down' }, { status: 500 })
            const body = JSON.parse(options.body)
            saved.push(body)
            return Response.json({ contact: body })
          }
          if (!String(url).includes('people/detail')) return Response.json({ events: [] })
          const address = new URL(url, 'https://x.test').searchParams.get('address')
          return Response.json({
            person: profile(address),
            conversations: [],
            files: [],
            commitments: [],
            dates: [],
            events: { upcoming: [], past: [] },
          })
        }),
      )
      const wrapper = mount(PeopleView, { global: { plugins: [router] } })
      await flushPromises()
      await wrapper.get('textarea').setValue('Met in Leeds')
      await router.push('/people/b@x.test')
      await flushPromises()
      return {
        wrapper,
        router,
        store,
        saved,
        recover: () => {
          failing = false
        },
      }
    }

    it('is still there on returning to that person, and is not put on the other one', async () => {
      const { wrapper, router, store } = await editThenSwitch()
      expect(store.detail.person.address).toBe('b@x.test')
      expect(wrapper.get('textarea').element.value).toBe('')
      await router.push('/people/a@x.test')
      await flushPromises()
      expect(wrapper.get('textarea').element.value).toBe('Met in Leeds')
      expect(store.profileSaveState).toBe('error')
      wrapper.unmount()
    })

    it('can be saved again from the message', async () => {
      const { wrapper, saved, recover, store } = await editThenSwitch()
      const toasts = useToastStore()
      const toast = toasts.toasts.find(({ action }) => action?.label === 'Retry')
      expect(toast.message).toContain('a@x.test')
      recover()
      await toasts.runToastAction(toast.id)
      expect(saved).toEqual([
        expect.objectContaining({ address: 'a@x.test', notes: 'Met in Leeds' }),
      ])
      expect(store.profileDrafts).toEqual({})
      wrapper.unmount()
    })
  })
})
