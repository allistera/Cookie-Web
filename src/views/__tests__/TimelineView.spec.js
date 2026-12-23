import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import TimelineView from '../TimelineView.vue'
import { useInboxStore } from '../../stores/inbox'
import { useProjectsStore } from '../../stores/projects'
import { CALENDAR_API_URL, SEARCH_API_URL } from '../../lib/apiWorkers'

// Wednesday 23 December 2026, 15:00 local.
const NOW = new Date(2026, 11, 23, 15, 0)
const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).toISOString()
const ITEMS = [
  {
    id: 'task:a1',
    kind: 'task_completed',
    at: at(23, 12),
    title: 'Review proposal',
    person: null,
    project: { id: 'p1', name: 'Website' },
    ai: false,
    ref: 't1',
  },
  {
    id: 'mail:m1',
    kind: 'mail_received',
    at: at(23, 9),
    title: 'Proposal',
    person: { name: 'James Ward', address: 'james@example.com' },
    project: null,
    ai: false,
    ref: 'm1',
  },
  {
    id: 'document:d1',
    kind: 'document_edited',
    at: at(22, 10, 30),
    title: 'Project Requirements',
    person: null,
    project: null,
    ai: true,
    ref: 'd1',
  },
]
const EVENTS = [
  {
    id: 'e1',
    title: 'Project meeting',
    date: '2026-12-23',
    start: '11:00',
    duration: 30,
    allDay: false,
  },
  {
    id: 'e2',
    title: 'Later meeting',
    date: '2026-12-23',
    start: '16:00',
    duration: 30,
    allDay: false,
  },
]

let router
let wrapper
let timelineAnswer
let calendarAnswer
const timelineCalls = () =>
  fetch.mock.calls
    .map(([url]) => String(url))
    .filter((url) => url.startsWith(`${SEARCH_API_URL}/timeline`))
    .map((url) => new URL(url))
const calendarCalls = () =>
  fetch.mock.calls
    .map(([url]) => String(url))
    .filter((url) => url.startsWith(`${CALENDAR_API_URL}/calendar-events`))

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.setSystemTime(NOW)
  setActivePinia(createPinia())
  vi.spyOn(useInboxStore(), 'authHeaders').mockResolvedValue({})
  const projects = useProjectsStore()
  projects.projects = [{ id: 'p1', name: 'Website', parentId: null }]
  vi.spyOn(projects, 'loadProjects').mockResolvedValue(true)
  timelineAnswer = () => ({ items: ITEMS, truncated: false })
  calendarAnswer = () => ({ events: EVENTS, truncated: false })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url) => {
      const text = String(url)
      const answer = text.startsWith(`${SEARCH_API_URL}/timeline`)
        ? timelineAnswer(new URL(text))
        : calendarAnswer(text)
      if (answer instanceof Error) return { ok: false, status: 500, json: async () => ({}) }
      return { ok: true, status: 200, json: async () => answer }
    }),
  )
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/timeline', name: 'timeline', component: TimelineView },
      { path: '/inbox', component: { template: '<div />' } },
      { path: '/tasks', component: { template: '<div />' } },
      { path: '/documents/:id', component: { template: '<div />' } },
      { path: '/calendar', name: 'calendar', component: { template: '<div />' } },
    ],
  })
  await router.push('/timeline')
})

afterEach(() => {
  wrapper?.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function render() {
  wrapper = mount(TimelineView, { global: { plugins: [router] } })
  await flushPromises()
  return wrapper
}
const days = () =>
  wrapper.findAll('.timeline-day').map((day) => ({
    label: day.get('h2').text(),
    rows: day.findAll('.timeline-row').map((row) => {
      const project = row.find('.timeline-project')
      const line = row.get('.timeline-line').text()
      return project.exists() ? `${line} | ${project.text()}` : line
    }),
  }))

describe('TimelineView', () => {
  it("shows this week's activity by day, with ended meetings", async () => {
    await render()
    const [request] = timelineCalls()
    expect(Object.fromEntries(request.searchParams)).toMatchObject({
      from: '2026-12-21',
      to: '2026-12-28',
    })
    expect(calendarCalls()).toHaveLength(1)
    expect(days()).toEqual([
      {
        label: 'Today',
        rows: [
          'Completed Review proposal | Website',
          'Meeting Project meeting',
          'Received Proposal from James Ward',
        ],
      },
      { label: 'Yesterday', rows: ['Edited Project Requirements with AI'] },
    ])
  })

  it('opens a row where it lives', async () => {
    await render()
    await wrapper.findAll('.timeline-row').at(2).trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/inbox?open=m1&linked=1')
  })

  it('narrows to the kinds left on', async () => {
    await render()
    await wrapper.get('button[aria-pressed][data-kind="mail"]').trigger('click')
    await flushPromises()
    expect(timelineCalls().at(-1).searchParams.get('types')).toBe(
      'task_created,task_completed,task_reopened,task_deleted,document_created,document_edited',
    )
    await wrapper.get('button[data-kind="meetings"]').trigger('click')
    await flushPromises()
    const calendarBefore = calendarCalls().length
    await wrapper.get('button[data-kind="tasks"]').trigger('click')
    await flushPromises()
    expect(calendarCalls()).toHaveLength(calendarBefore)
  })

  it('filters by person on mail only, and says so', async () => {
    await render()
    const input = wrapper.get('input[aria-label="Person"]')
    await input.setValue('James@Example.com')
    await input.trigger('change')
    await flushPromises()
    expect(timelineCalls().at(-1).searchParams.get('person')).toBe('james@example.com')
    expect(wrapper.text()).toContain('Showing mail only: a person filter matches mail.')
    expect(wrapper.text()).not.toContain('Project meeting')
  })

  it('applies a person only once it is entered', async () => {
    await render()
    // Typing only: setValue would also fire change, which applies it.
    const input = wrapper.get('input[aria-label="Person"]')
    input.element.value = 'ja'
    await input.trigger('input')
    expect(wrapper.text()).not.toContain('Showing mail only')
    await wrapper.get('button.timeline-earlier').trigger('click')
    await flushPromises()
    expect(timelineCalls().at(-1).searchParams.get('person')).toBeNull()
    expect(calendarCalls()).toHaveLength(2)
  })

  it('filters by project on tasks only, and says so', async () => {
    await render()
    await wrapper.get('select[aria-label="Project"]').setValue('p1')
    await flushPromises()
    expect(timelineCalls().at(-1).searchParams.get('project')).toBe('p1')
    expect(wrapper.text()).toContain('Showing tasks only: a project filter matches tasks.')
  })

  it('keeps person and project apart, since together they match nothing', async () => {
    await render()
    await wrapper.get('select[aria-label="Project"]').setValue('p1')
    await flushPromises()
    const input = wrapper.get('input[aria-label="Person"]')
    await input.setValue('james@example.com')
    await input.trigger('change')
    await flushPromises()
    const params = timelineCalls().at(-1).searchParams
    expect(params.get('person')).toBe('james@example.com')
    expect(params.get('project')).toBeNull()
    expect(wrapper.get('select[aria-label="Project"]').element.value).toBe('')
    await wrapper.get('select[aria-label="Project"]').setValue('p1')
    await flushPromises()
    expect(timelineCalls().at(-1).searchParams.get('person')).toBeNull()
    expect(wrapper.get('input[aria-label="Person"]').element.value).toBe('')
  })

  it('says meetings may be missing when the calendar fails or is cut short', async () => {
    calendarAnswer = () => ({ events: EVENTS, truncated: true })
    await render()
    expect(wrapper.text()).toContain('Some meetings may be missing.')
  })

  it('offers to try again when only meetings are on and the calendar fails', async () => {
    calendarAnswer = () => new Error('down')
    await render()
    for (const kind of ['mail', 'tasks', 'documents'])
      await wrapper.get(`button[data-kind="${kind}"]`).trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('Nothing happened in Cookie this week.')
    expect(wrapper.get('[role="alert"]').text()).toContain("Couldn't load your timeline.")
  })

  it('keeps loading earlier weeks while the end of the list stays in view', async () => {
    const observed = []
    let callback
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(fn) {
          callback = fn
        }
        observe(node) {
          observed.push(node)
        }
        unobserve() {}
        disconnect() {}
      },
    )
    await render()
    const before = observed.length
    callback([{ isIntersecting: true }])
    await flushPromises()
    // Re-observing makes the observer report the still-visible end again.
    expect(observed.length).toBeGreaterThan(before)
  })

  it('stops loading on its own after four empty weeks in a row', async () => {
    timelineAnswer = (url) =>
      url.searchParams.get('from') === '2026-12-21'
        ? { items: ITEMS, truncated: false }
        : { items: [], truncated: false }
    calendarAnswer = () => ({ events: [], truncated: false })
    let callback
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(fn) {
          callback = fn
        }
        observe() {
          // The end of the list stays in view: report it on every observe.
          queueMicrotask(() => callback([{ isIntersecting: true }]))
        }
        unobserve() {}
        disconnect() {}
      },
    )
    await render()
    for (let i = 0; i < 10; i++) await flushPromises()
    // This week, then four empty weeks before it, then no more on its own.
    expect(timelineCalls()).toHaveLength(5)
    await wrapper.get('button.timeline-earlier').trigger('click')
    await flushPromises()
    expect(timelineCalls()).toHaveLength(6)
  })

  it('does not call a week empty when its meetings could not be read', async () => {
    timelineAnswer = () => ({ items: [], truncated: false })
    calendarAnswer = () => new Error('down')
    await render()
    expect(wrapper.text()).toContain('Some meetings may be missing.')
    expect(wrapper.text()).not.toContain('Nothing happened in Cookie this week.')
  })

  it('jumps to the week of a chosen date', async () => {
    await render()
    await wrapper.get('input[type="date"]').setValue('2026-12-02')
    await flushPromises()
    expect(Object.fromEntries(timelineCalls().at(-1).searchParams)).toMatchObject({
      from: '2026-11-30',
      to: '2026-12-07',
    })
  })

  it('loads the week before on Show earlier', async () => {
    await render()
    await wrapper.get('button.timeline-earlier').trigger('click')
    await flushPromises()
    expect(Object.fromEntries(timelineCalls().at(-1).searchParams)).toMatchObject({
      from: '2026-12-14',
      to: '2026-12-21',
    })
  })

  it('says when a week was cut short', async () => {
    timelineAnswer = () => ({ items: ITEMS, truncated: true })
    await render()
    expect(wrapper.text()).toContain("Some activity in this week isn't shown.")
  })

  it('says when nothing happened', async () => {
    timelineAnswer = () => ({ items: [], truncated: false })
    calendarAnswer = () => ({ events: [], truncated: false })
    await render()
    expect(wrapper.text()).toContain('Nothing happened in Cookie this week.')
  })

  it('offers to try again when the timeline cannot load, and still shows meetings without the calendar', async () => {
    timelineAnswer = () => new Error('down')
    await render()
    expect(wrapper.get('[role="alert"]').text()).toContain("Couldn't load your timeline.")
    timelineAnswer = () => ({ items: ITEMS, truncated: false })
    calendarAnswer = () => new Error('down')
    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Review proposal')
  })
})
