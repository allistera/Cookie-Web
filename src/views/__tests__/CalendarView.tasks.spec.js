import { flushPromises } from '@vue/test-utils'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetConnectivityForTests } from '../../lib/connectivity'
import { setOfflineOwner } from '../../lib/offlineCache'
import { OUTBOX_STORE, createOfflineDb, setOfflineDb } from '../../lib/offlineDb'
import { enqueueOutbox, flushOutbox } from '../../lib/outbox'
import { localToday } from '../../lib/localDate'
import { browserTimeZone } from '../../composables/useCalendars'
import { useToastStore } from '../../stores/toasts'
import { TASK_PATCH, useTaskItemsStore } from '../../stores/taskItems'
import { createMemoryHistory, createRouter } from 'vue-router'
import {
  SEED_TASKS,
  SOMEDAY_TASKS,
  TASKS_ENDPOINT,
  EVENTS_ENDPOINT,
  mockCalendarApi,
  mockRect,
  mockDayLane,
  stubTaskStores,
  mountCalendar,
  setupCalendarViewTests,
} from './calendarViewFixtures'

// Tasks on the calendar (dated and Someday) and the day lane they share.
setupCalendarViewTests()

describe('CalendarView tasks', () => {
  it('shows dated tasks on their day and lets the Tasks toggle hide them', async () => {
    const wrapper = await mountCalendar()

    const allDayTask = wrapper.get('.all-day-event.task-event')
    expect(allDayTask.text()).toContain('Renew car insurance')
    const timedTask = wrapper.get('.day-event.task-event')
    expect(timedTask.text()).toContain('Call the bank')
    expect(timedTask.attributes('style')).toContain('left:')
    // Ninety of the day's 1440 minutes.
    expect(Number.parseFloat(timedTask.element.style.width)).toBeCloseTo((90 / 1440) * 100, 3)

    const tasksToggle = wrapper
      .findAll('.calendar-list-item')
      .find((button) => button.text() === 'Tasks')
    await tasksToggle.trigger('click')
    expect(tasksToggle.attributes('aria-pressed')).toBe('false')
    expect(wrapper.find('.task-event').exists()).toBe(false)
    expect(wrapper.text()).toContain('Standup')

    await tasksToggle.trigger('click')
    expect(wrapper.find('.task-event').exists()).toBe(true)
  })

  it('keeps a completed task on its day, ticked and struck through', async () => {
    mockCalendarApi({
      tasks: [
        ...SEED_TASKS,
        {
          ...SEED_TASKS[0],
          id: 'task-done',
          content: 'Pay the bill',
          completedAt: '2026-07-24T08:00:00.000Z',
        },
      ],
    })
    const wrapper = await mountCalendar()

    const chips = wrapper.findAll('.all-day-event.task-event')
    const open = chips.find((chip) => chip.text().includes('Renew car insurance'))
    const done = chips.find((chip) => chip.text().includes('Pay the bill'))
    expect(open.classes()).not.toContain('task-done')
    expect(open.get('.task-event-icon').text()).toBe('check_box_outline_blank')
    expect(done.classes()).toContain('task-done')
    expect(done.get('.task-event-icon').text()).toBe('check_box')
  })

  it('leaves a task struck through on its day when the panel completes it', async () => {
    const wrapper = await mountCalendar()
    expect(wrapper.get('.all-day-event.task-event').classes()).not.toContain('task-done')

    vi.spyOn(useTaskItemsStore(), 'authHeaders').mockResolvedValue({})
    await useTaskItemsStore().request('PATCH', { body: { id: 'task-1', completed: true } })
    await flushPromises()

    const chip = wrapper.get('.all-day-event.task-event')
    expect(chip.text()).toContain('Renew car insurance')
    expect(chip.classes()).toContain('task-done')
  })

  const taskDetailStub = {
    name: 'TaskDetailPanel',
    props: ['taskId'],
    emits: ['open', 'close'],
    template: '<div class="task-detail-panel-stub" :data-task-id="taskId" />',
  }

  it('ticks a task off from its Day view checkbox without opening the panel', async () => {
    stubTaskStores()
    const wrapper = await mountCalendar({ global: { stubs: { TaskDetailPanel: taskDetailStub } } })

    // Both an all-day task and a timed one carry the checkbox.
    for (const [chipClass, title] of [
      ['.all-day-event', 'Renew car insurance'],
      ['.day-event', 'Call the bank'],
    ]) {
      const tick = wrapper.get(`${chipClass}.task-event [aria-label="Complete ${title}"]`)
      expect(tick.attributes('aria-checked')).toBe('false')
      await tick.trigger('click')
      await flushPromises()

      const chip = wrapper.get(`${chipClass}.task-event`)
      expect(chip.classes()).toContain('task-done')
      expect(chip.get('[role="checkbox"]').attributes('aria-checked')).toBe('true')
    }
    expect(wrapper.findComponent({ name: 'TaskDetailPanel' }).exists()).toBe(false)

    // The text still opens the panel, and a second click unticks the task.
    await wrapper.get('.all-day-event.task-event').trigger('click')
    await flushPromises()
    expect(wrapper.findComponent(taskDetailStub).props('taskId')).toBe('task-1')
    await wrapper.get('.all-day-event.task-event [role="checkbox"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('.all-day-event.task-event').classes()).not.toContain('task-done')
  })

  it('unticks a Day view task again when completing it fails', async () => {
    const wrapper = await mountCalendar()
    const respond = fetch.getMockImplementation()
    fetch.mockImplementation(async (url, options = {}) =>
      options.method === 'PATCH' ? { ok: false, status: 500 } : respond(url, options),
    )

    await wrapper.get('.all-day-event.task-event [role="checkbox"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('.all-day-event.task-event').classes()).not.toContain('task-done')
    expect(useToastStore().notify).toHaveBeenCalledWith('Failed to update the task.', 'error')
  })

  it('lays the day out left to right, with each event a column labelled with its times', async () => {
    const wrapper = await mountCalendar()

    const labels = wrapper.findAll('.day-hour-label').map((label) => label.text())
    expect(labels).toHaveLength(25)
    expect(labels.slice(0, 2)).toEqual(['12 AM', '1 AM'])
    expect(labels.slice(11, 14)).toEqual(['11 AM', '12 PM', '1 PM'])
    expect(labels.slice(-2)).toEqual(['11 PM', '12 AM'])

    // 9:00 to 9:30 AM: nine hours into the day's 24, half an hour wide, and
    // the lane's full height as nothing overlaps it.
    const standup = wrapper
      .findAll('.day-event')
      .find((event) => event.get('strong').text() === 'Standup')
    expect(Number.parseFloat(standup.element.style.left)).toBeCloseTo((9 / 24) * 100, 3)
    expect(Number.parseFloat(standup.element.style.width)).toBeCloseTo((0.5 / 24) * 100, 3)
    expect(standup.element.style.top).toBe('0%')
    expect(standup.element.style.height).toBe('100%')
    expect(standup.get('.day-event-time').text()).toBe('9:00 AM – 9:30 AM')
  })

  it('stacks overlapping day events in rows instead of covering one with another', async () => {
    const wrapper = await mountCalendar()
    const byTitle = (title) =>
      wrapper.findAll('.day-event').find((event) => event.get('strong').text() === title).element
        .style

    // The 3:00 to 4:30 PM task overlaps the 4:00 PM review.
    const task = byTitle('Call the bank')
    const review = byTitle('Recurring review')
    expect([task.top, task.height]).toEqual(['0%', '50%'])
    expect([review.top, review.height]).toEqual(['50%', '50%'])
  })

  it('shows the next-day portion of an overnight estimate in timed lanes', async () => {
    mockCalendarApi({ tasks: [{ ...SEED_TASKS[1], dueTime: '10:00', durationMinutes: 1440 }] })
    const wrapper = await mountCalendar()
    await wrapper.get('[aria-label="Next period"]').trigger('click')
    await flushPromises()
    const task = wrapper.get('.day-event.task-event')
    expect(task.text()).toContain('Call the bank')
    // Midnight to 10 AM, all of it on the day strip.
    expect(task.element.style.left).toBe('0%')
    expect(Number.parseFloat(task.element.style.width)).toBeCloseTo((10 / 24) * 100, 3)
    expect(wrapper.find('.all-day-event.task-event').exists()).toBe(false)
  })

  it('draws an event past midnight on each day it covers and opens the whole event', async () => {
    mockCalendarApi({
      extraEvents: [
        {
          id: 'late-show',
          title: 'Late show',
          date: '2026-07-24',
          start: '22:00',
          duration: 180,
          calendar: 'personal',
        },
      ],
    })
    const wrapper = await mountCalendar({ attachTo: document.body })
    const chip = () =>
      wrapper
        .findAll('.day-event:not(.drag-preview)')
        .find((item) => item.text().includes('Late show'))
    expect(Number.parseFloat(chip().element.style.width)).toBeCloseTo((2 / 24) * 100, 3)

    await wrapper.get('[aria-label="Next period"]').trigger('click')
    await flushPromises()
    const rest = chip()
    expect(rest.element.style.left).toBe('0%')
    expect(Number.parseFloat(rest.element.style.width)).toBeCloseTo((1 / 24) * 100, 3)
    expect(rest.get('.day-event-time').text()).toBe('10:00 PM – 1:00 AM')

    // The remainder is not where the event starts, so it cannot be dragged.
    mockDayLane(wrapper.get('.day-event-lane').element)
    await rest.trigger('mousedown', { clientX: 120, button: 0 })
    await rest.trigger('mousemove', { clientX: 320, button: 0 })
    expect(wrapper.find('.day-event.move-preview').exists()).toBe(false)
    await rest.trigger('mouseup', { clientX: 320, button: 0 })
    // Opening it opens the event itself, from its first day.
    await rest.trigger('click')
    await vi.waitFor(() => {
      expect(wrapper.find('input[type="date"]').exists()).toBe(true)
    })
    expect(wrapper.get('input[type="date"]').element.value).toBe('2026-07-24')
    expect(wrapper.findAll('input[type="time"]')[0].element.value).toBe('22:00')
    await wrapper.get('.new-event-cancel').trigger('click')

    await wrapper.get('.calendar-view-tabs button:nth-child(2)').trigger('click')
    await vi.waitFor(() => {
      expect(
        wrapper.findAll('.week-event').filter((item) => item.text().includes('Late show')),
      ).toHaveLength(2)
    })
    await wrapper.get('.calendar-view-tabs button:nth-child(3)').trigger('click')
    await vi.waitFor(() => {
      expect(wrapper.find('.month-grid').exists()).toBe(true)
    })
    const days = wrapper.findAll('.month-day').filter((day) => day.text().includes('Late show'))
    expect(days.map((day) => day.get('.month-date').text())).toEqual(['24', '25'])
    wrapper.unmount()
  })

  it('covers the events window with task requests within the API limit', async () => {
    await mountCalendar()
    const urls = fetch.mock.calls.map(([url]) => String(url))
    const eventsUrl = urls.find((url) => url.startsWith(`${EVENTS_ENDPOINT}?`))
    const eventParams = new URLSearchParams(eventsUrl.split('?')[1])
    // The Someday row asks for its own single date, apart from these windows.
    const windows = urls
      .filter((url) => url.startsWith(`${TASKS_ENDPOINT}?`) && !url.includes('9999-12-31'))
      .map((url) => new URLSearchParams(url.split('?')[1]))
    expect(windows.length).toBeGreaterThan(1)
    expect(windows[0].get('from')).toBe(eventParams.get('from'))
    expect(windows.at(-1).get('to')).toBe(eventParams.get('to'))
    windows.forEach((params) => {
      expect(params.get('view')).toBe('calendar')
      // Done tasks stay on their day, so the windows ask for them.
      expect(params.get('completed')).toBe('1')
      expect(Date.parse(params.get('to')) - Date.parse(params.get('from'))).toBeLessThanOrEqual(
        100 * 86400000,
      )
    })
    // The Someday row keeps to open tasks: a done one leaves it on reload.
    const someday = urls.find((url) => url.includes('9999-12-31'))
    expect(new URLSearchParams(someday.split('?')[1]).get('completed')).toBeNull()
    windows.slice(1).forEach((params, index) => {
      expect(Date.parse(params.get('from')) - Date.parse(windows[index].get('to'))).toBe(86400000)
    })
  })

  it('keeps timed tasks out of conflict detection', async () => {
    const wrapper = await mountCalendar()
    // Call the bank (15:00) overlaps nothing; the seed conflict is the
    // 11:00 design review vs the 11:30 client call, both events.
    const banner = wrapper.find('.calendar-insight-card')
    expect(banner.exists()).toBe(true)
    expect(banner.text()).not.toContain('Call the bank')
    expect(banner.text()).toContain('Design review')
  })

  it('opens a task in its panel on the calendar when clicked, not the event dialog', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/calendar', component: { template: '<div />' } },
        { path: '/tasks', name: 'tasks', component: { template: '<div />' } },
        { path: '/settings/:section?', name: 'settings', component: { template: '<div />' } },
      ],
    })
    await router.push('/calendar')
    const loadDetail = stubTaskStores()
    const wrapper = await mountCalendar({
      global: { plugins: [router], stubs: { TaskDetailPanel: taskDetailStub } },
    })

    await wrapper.get('.all-day-event.task-event').trigger('click')
    await flushPromises()

    const panel = wrapper.findComponent(taskDetailStub)
    expect(panel.props('taskId')).toBe('task-1')
    // The calendar never loaded the Tasks list, so the task is read for it.
    expect(loadDetail).toHaveBeenCalledWith('task-1')
    expect(router.currentRoute.value.fullPath).toBe('/calendar')
    expect(wrapper.find('.new-event-dialog').exists()).toBe(false)

    // Stepping to another task from the panel swaps it; closing leaves the
    // calendar as it was.
    await panel.vm.$emit('open', 'task-2')
    expect(wrapper.findComponent(taskDetailStub).props('taskId')).toBe('task-2')
    await wrapper.findComponent(taskDetailStub).vm.$emit('close')
    expect(wrapper.findComponent(taskDetailStub).exists()).toBe(false)
    expect(router.currentRoute.value.fullPath).toBe('/calendar')
  })

  it('reads tasks back onto the calendar after the Tasks store saves a change', async () => {
    const wrapper = await mountCalendar()
    const reads = () =>
      fetch.mock.calls.filter(([url]) => String(url).startsWith(`${TASKS_ENDPOINT}?view=calendar`))
        .length
    const before = reads()

    vi.spyOn(useTaskItemsStore(), 'authHeaders').mockResolvedValue({})
    await useTaskItemsStore().request('PATCH', { body: { id: 'task-1', content: 'Renamed' } })
    await flushPromises()

    expect(reads()).toBeGreaterThan(before)
    expect(wrapper.get('.all-day-event.task-event').text()).toContain('Renamed')
  })

  it("names how long the breaks between the day's events are", async () => {
    const wrapper = await mountCalendar()

    // Standup ends at 9:30 AM and Coffee starts at 2:30 PM. Coffee, the task
    // and the review after it run into each other, and the time before the
    // first event and after the last is not between anything.
    const gaps = wrapper.findAll('.day-gap')
    expect(gaps.map((gap) => gap.text())).toEqual(['5hrs'])
    expect(Number.parseFloat(gaps[0].element.style.left)).toBeCloseTo((9.5 / 24) * 100, 3)
    expect(Number.parseFloat(gaps[0].element.style.width)).toBeCloseTo((5 / 24) * 100, 3)
  })

  it('leaves a break of under an hour unlabelled', async () => {
    mockCalendarApi({
      tasks: [
        { ...SEED_TASKS[1], id: 'task-early', dueTime: '10:00', durationMinutes: 30 },
        { ...SEED_TASKS[1], id: 'task-late', dueTime: '12:15', durationMinutes: 135 },
      ],
    })
    const wrapper = await mountCalendar()

    // 9:30 to 10:00 is too short to name; 10:30 to 12:15 is not. The later
    // task runs straight into Coffee, which ends an hour before the review.
    expect(wrapper.findAll('.day-gap').map((gap) => gap.text())).toEqual(['1hr 45m', '1hr'])
  })

  it('lines Someday tasks along the foot of every view, under the Tasks toggle', async () => {
    mockCalendarApi({ tasks: [...SEED_TASKS, ...SOMEDAY_TASKS] })
    const wrapper = await mountCalendar()
    const titles = () => wrapper.findAll('.someday-title').map((title) => title.text())

    expect(wrapper.get('.someday-strip').text()).toContain('Someday:')
    expect(titles()).toEqual(['Learn to juggle', 'Sort the garage'])
    // They sit in the row only, never on a day.
    expect(wrapper.findAll('.task-event').map((task) => task.text())).not.toContain(
      'Learn to juggle',
    )

    for (const tab of [2, 3]) {
      await wrapper.get(`.calendar-view-tabs button:nth-child(${tab})`).trigger('click')
      expect(titles()).toEqual(['Learn to juggle', 'Sort the garage'])
    }

    const tasksToggle = wrapper
      .findAll('.calendar-list-item')
      .find((button) => button.text() === 'Tasks')
    await tasksToggle.trigger('click')
    expect(wrapper.find('.someday-strip').exists()).toBe(false)
    await tasksToggle.trigger('click')
    expect(titles()).toEqual(['Learn to juggle', 'Sort the garage'])
  })

  it('completes a Someday task from its tick, and reopens it when unticked', async () => {
    mockCalendarApi({ tasks: [...SEED_TASKS, ...SOMEDAY_TASKS] })
    const wrapper = await mountCalendar()
    const writes = () =>
      fetch.mock.calls
        .filter(([url, options]) => url === TASKS_ENDPOINT && options?.method === 'PATCH')
        .map(([, options]) => JSON.parse(options.body))

    const tick = wrapper.get('[aria-label="Complete Learn to juggle"]')
    expect(tick.attributes('aria-checked')).toBe('false')
    await tick.trigger('click')
    await flushPromises()

    expect(writes()).toEqual([{ id: 'task-someday-1', completed: true }])
    // It stays in the row, ticked, so the tick can be taken back.
    expect(tick.attributes('aria-checked')).toBe('true')
    expect(wrapper.findAll('.someday-task')[0].classes()).toContain('done')

    await tick.trigger('click')
    await flushPromises()
    expect(writes().at(-1)).toEqual({ id: 'task-someday-1', completed: false })
    expect(tick.attributes('aria-checked')).toBe('false')
  })

  it('unticks a Someday task again when completing it fails', async () => {
    mockCalendarApi({ tasks: [...SEED_TASKS, ...SOMEDAY_TASKS] })
    const wrapper = await mountCalendar()
    const respond = fetch.getMockImplementation()
    fetch.mockImplementation(async (url, options = {}) =>
      options.method === 'PATCH' ? { ok: false, status: 500 } : respond(url, options),
    )

    const tick = wrapper.get('[aria-label="Complete Learn to juggle"]')
    await tick.trigger('click')
    await flushPromises()

    expect(tick.attributes('aria-checked')).toBe('false')
    expect(useToastStore().notify).toHaveBeenCalledWith('Failed to update the task.', 'error')
  })

  it('leaves the Someday row out when no task is put off to Someday', async () => {
    const wrapper = await mountCalendar()

    expect(wrapper.find('.someday-strip').exists()).toBe(false)
  })

  it('offers no way to add a task from the Someday row', async () => {
    mockCalendarApi({ tasks: [...SEED_TASKS, ...SOMEDAY_TASKS] })
    const wrapper = await mountCalendar()

    const strip = wrapper.get('.someday-strip')
    expect(strip.find('input').exists()).toBe(false)
    expect(strip.findAll('button')).toHaveLength(SOMEDAY_TASKS.length * 2)
  })

  it('opens a Someday task in its panel on the calendar when its title is clicked', async () => {
    mockCalendarApi({ tasks: [...SEED_TASKS, ...SOMEDAY_TASKS] })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/calendar', component: { template: '<div />' } },
        { path: '/tasks', name: 'tasks', component: { template: '<div />' } },
        { path: '/settings/:section?', name: 'settings', component: { template: '<div />' } },
      ],
    })
    await router.push('/calendar')
    stubTaskStores()
    const wrapper = await mountCalendar({
      global: { plugins: [router], stubs: { TaskDetailPanel: taskDetailStub } },
    })

    await wrapper.findAll('.someday-title')[1].trigger('click')
    await flushPromises()

    expect(wrapper.findComponent(taskDetailStub).props('taskId')).toBe('task-someday-2')
    expect(router.currentRoute.value.fullPath).toBe('/calendar')
  })

  // Drags carry a dataTransfer the way browsers build one; jsdom's events do
  // not, so these hand one in.
  const dataTransfer = () => ({ effectAllowed: '', dropEffect: '', setData: vi.fn() })
  const taskWrites = () =>
    fetch.mock.calls
      .filter(([url, options]) => url === TASKS_ENDPOINT && options?.method === 'PATCH')
      .map(([, options]) => JSON.parse(options.body))

  it('gives a Someday task the day and time it is dropped on, running for its estimate', async () => {
    mockCalendarApi({ tasks: [...SEED_TASKS, ...SOMEDAY_TASKS] })
    const wrapper = await mountCalendar({ attachTo: document.body })
    const lane = wrapper.get('.day-event-lane')
    mockDayLane(lane.element)
    const transfer = dataTransfer()

    const title = wrapper
      .findAll('.someday-title')
      .find((button) => button.text() === 'Learn to juggle')
    expect(title.attributes('draggable')).toBe('true')
    await title.trigger('dragstart', { dataTransfer: transfer })
    expect(transfer.effectAllowed).toBe('move')

    // The lane runs 100px an hour with 8 AM at clientX 0: clientX 200 is
    // 10 AM. The preview is as long as the task's 90-minute estimate.
    await lane.trigger('dragover', { clientX: 200, clientY: 10, dataTransfer: transfer })
    expect(transfer.dropEffect).toBe('move')
    const preview = wrapper.get('.day-event.drag-preview').element.style
    expect(Number.parseFloat(preview.left)).toBeCloseTo((10 / 24) * 100, 3)
    expect(Number.parseFloat(preview.width)).toBeCloseTo((1.5 / 24) * 100, 3)

    // Passing over an event chip inside the lane keeps the preview.
    await lane.trigger('dragleave', { clientX: 210, clientY: 10 })
    expect(wrapper.find('.day-event.drag-preview').exists()).toBe(true)
    await lane.trigger('dragleave', { clientX: -805, clientY: 10 })
    expect(wrapper.find('.day-event.drag-preview').exists()).toBe(false)

    await lane.trigger('dragover', { clientX: 200, clientY: 10, dataTransfer: transfer })
    await lane.trigger('drop', { clientX: 200, clientY: 10, dataTransfer: transfer })
    await flushPromises()

    expect(taskWrites()).toEqual([
      {
        id: 'task-someday-1',
        dueDate: '2026-07-24',
        dueTime: '10:00',
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    ])
    expect(wrapper.findAll('.someday-title').map((button) => button.text())).toEqual([
      'Sort the garage',
    ])
    const placed = wrapper
      .findAll('.day-event.task-event')
      .find((event) => event.get('strong').text() === 'Learn to juggle')
    expect(placed.get('.day-event-time').text()).toBe('10:00 AM – 11:30 AM')
    expect(wrapper.find('.day-event.drag-preview').exists()).toBe(false)
    wrapper.unmount()
  })

  it("schedules a dropped Someday task on the week column's day, half an hour long by default", async () => {
    mockCalendarApi({ tasks: [...SEED_TASKS, ...SOMEDAY_TASKS] })
    const wrapper = await mountCalendar({ attachTo: document.body })
    await wrapper.get('.calendar-view-tabs button:nth-child(2)').trigger('click')
    await flushPromises()
    const grid = wrapper.get('.week-grid')
    mockRect(grid.element)
    const transfer = dataTransfer()

    const title = wrapper
      .findAll('.someday-title')
      .find((button) => button.text() === 'Sort the garage')
    await title.trigger('dragstart', { dataTransfer: transfer })
    // The grid's 1100px hold seven columns, so clientX 400 is in the third
    // (Wednesday 22 July); 72px per hour from 8 AM puts clientY 144 at 10 AM.
    await grid.trigger('dragover', { clientX: 400, clientY: 144, dataTransfer: transfer })
    const preview = wrapper.get('.week-event.drag-preview').element.style
    expect(preview.top).toBe('144px')
    expect(preview.height).toBe('36px')
    // jsdom folds the column's share of the width into a percentage.
    expect(preview.left).toMatch(/^calc\(28\.57\d*% \+ 8px\)$/)

    await grid.trigger('drop', { clientX: 400, clientY: 144, dataTransfer: transfer })
    await flushPromises()

    expect(taskWrites()[0]).toMatchObject({
      id: 'task-someday-2',
      dueDate: '2026-07-22',
      dueTime: '10:00',
    })
    const placed = wrapper
      .findAll('.week-event.task-event')
      .find((event) => event.get('strong').text() === 'Sort the garage')
    expect(placed.element.style.top).toBe('144px')
    // Half an hour is 36px; week chips never draw shorter than 38px.
    expect(placed.element.style.height).toBe('38px')
    expect(wrapper.findAll('.someday-title').map((button) => button.text())).toEqual([
      'Learn to juggle',
    ])
    wrapper.unmount()
  })

  it('puts a dropped Someday task back in its place in the row when the save fails', async () => {
    mockCalendarApi({ tasks: [...SEED_TASKS, ...SOMEDAY_TASKS] })
    const wrapper = await mountCalendar({ attachTo: document.body })
    const respond = fetch.getMockImplementation()
    fetch.mockImplementation(async (url, options = {}) =>
      options.method === 'PATCH' ? { ok: false, status: 500 } : respond(url, options),
    )
    const lane = wrapper.get('.day-event-lane')
    mockDayLane(lane.element)
    const transfer = dataTransfer()

    await wrapper.findAll('.someday-title')[0].trigger('dragstart', { dataTransfer: transfer })
    await lane.trigger('dragover', { clientX: 200, clientY: 10, dataTransfer: transfer })
    await lane.trigger('drop', { clientX: 200, clientY: 10, dataTransfer: transfer })
    await flushPromises()

    expect(wrapper.findAll('.someday-title').map((button) => button.text())).toEqual([
      'Learn to juggle',
      'Sort the garage',
    ])
    expect(wrapper.findAll('.task-event').map((task) => task.text())).not.toContain(
      'Learn to juggle',
    )
    expect(useToastStore().notify).toHaveBeenCalledWith('Failed to schedule the task.', 'error')
    wrapper.unmount()
  })

  it('ignores drops on the calendar that did not start from the Someday row', async () => {
    mockCalendarApi({ tasks: [...SEED_TASKS, ...SOMEDAY_TASKS] })
    const wrapper = await mountCalendar({ attachTo: document.body })
    const lane = wrapper.get('.day-event-lane')
    mockDayLane(lane.element)
    const transfer = dataTransfer()

    await lane.trigger('dragover', { clientX: 200, clientY: 10, dataTransfer: transfer })
    expect(wrapper.find('.day-event.drag-preview').exists()).toBe(false)
    await lane.trigger('drop', { clientX: 200, clientY: 10, dataTransfer: transfer })
    await flushPromises()
    expect(taskWrites()).toEqual([])
    wrapper.unmount()
  })
})

// Task edits made on the calendar take the Tasks store's path, so while the
// tasks Worker is unreachable they wait in the outbox like the Tasks app's
// own, with the calendar showing them as made.
describe('CalendarView tasks offline', () => {
  let db
  const offline = () => Promise.reject(new TypeError('Failed to fetch'))
  const outboxPayloads = async () => (await db.getAll(OUTBOX_STORE)).map((entry) => entry.payload)
  const taskWrites = () =>
    fetch.mock.calls
      .filter(([url, options]) => url === TASKS_ENDPOINT && options?.method === 'PATCH')
      .map(([, options]) => JSON.parse(options.body))
  const taskReads = () =>
    fetch.mock.calls.filter(
      ([url, options]) => String(url).startsWith(`${TASKS_ENDPOINT}?`) && !options?.method,
    ).length
  // The tasks Worker unreachable for writes; reads and the calendar Worker
  // still answer.
  function offlineTaskWrites() {
    const respond = fetch.getMockImplementation()
    fetch.mockImplementation((url, options = {}) =>
      url === TASKS_ENDPOINT && options.method === 'PATCH' ? offline() : respond(url, options),
    )
    return () => fetch.mockImplementation(respond)
  }
  const dayChip = (wrapper, title) =>
    wrapper
      .findAll('.day-event:not(.drag-preview)')
      .find((chip) => chip.get('strong').text() === title)

  // Each read of the tasks lays the edits kept for later over what it gets,
  // and IndexedDB answers in its own time: wait for the chips.
  async function mountWithTasks(options) {
    const wrapper = await mountCalendar(options)
    await vi.waitFor(() => expect(wrapper.find('.task-event').exists()).toBe(true))
    await flushPromises()
    return wrapper
  }

  // Lets a read finish laying the kept edits over what it got.
  async function settleReads() {
    for (let turn = 0; turn < 5; turn++) {
      await flushPromises()
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }

  const REPEATING = {
    id: 'task-r',
    projectId: 'project-1',
    parentId: null,
    content: 'Water the plants',
    dueDate: '2026-07-24',
    dueTime: null,
    timeZone: null,
    priority: null,
    recurrence: 'every week',
  }
  const allDayTask = (wrapper, title) =>
    wrapper.findAll('.all-day-event.task-event').find((chip) => chip.text().includes(title))
  const serverTask = async (id) =>
    (await (await fetch(`${TASKS_ENDPOINT}?view=detail&id=${id}`)).json()).item
  const repeatingTick = () => ({
    id: 'task-r',
    completed: true,
    today: localToday(),
    expectedDueDate: '2026-07-24',
  })

  beforeEach(() => {
    db = createOfflineDb({ indexedDB: new IDBFactory() })
    setOfflineDb(db)
    setOfflineOwner('auth0|alice')
    resetConnectivityForTests()
  })

  afterEach(() => {
    setOfflineDb(null)
    setOfflineOwner(null)
  })

  it('keeps a Someday task dropped on a day there and sends it on reconnect', async () => {
    mockCalendarApi({ tasks: [...SEED_TASKS, ...SOMEDAY_TASKS] })
    const wrapper = await mountWithTasks({ attachTo: document.body })
    await vi.waitFor(() => expect(wrapper.find('.someday-title').exists()).toBe(true))
    const lane = wrapper.get('.day-event-lane')
    mockDayLane(lane.element)
    const transfer = { effectAllowed: '', dropEffect: '', setData: vi.fn() }
    const online = offlineTaskWrites()

    const title = wrapper
      .findAll('.someday-title')
      .find((button) => button.text() === 'Learn to juggle')
    await title.trigger('dragstart', { dataTransfer: transfer })
    await lane.trigger('dragover', { clientX: 200, clientY: 10, dataTransfer: transfer })
    await lane.trigger('drop', { clientX: 200, clientY: 10, dataTransfer: transfer })
    await flushPromises()

    const scheduled = {
      id: 'task-someday-1',
      dueDate: '2026-07-24',
      dueTime: '10:00',
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }
    // The same as online: on its day at the time it was dropped, out of the
    // row, and nothing said about a failure.
    expect(wrapper.findAll('.someday-title').map((button) => button.text())).toEqual([
      'Sort the garage',
    ])
    expect(dayChip(wrapper, 'Learn to juggle').get('.day-event-time').text()).toBe(
      '10:00 AM – 11:30 AM',
    )
    // The outbox is written as IndexedDB gets round to it.
    await vi.waitFor(async () => expect(await outboxPayloads()).toEqual([scheduled]))
    await flushPromises()
    expect(useToastStore().notify).not.toHaveBeenCalled()

    // A read in the meantime (an edit in the task panel, say) still finds
    // the task where it was dropped: the kept edit is laid over it.
    const readsMeanwhile = taskReads()
    useTaskItemsStore().invalidateHistory()
    await vi.waitFor(() => expect(taskReads()).toBeGreaterThan(readsMeanwhile))
    await settleReads()
    expect(wrapper.findAll('.someday-title').map((button) => button.text())).toEqual([
      'Sort the garage',
    ])
    expect(dayChip(wrapper, 'Learn to juggle').get('.day-event-time').text()).toBe(
      '10:00 AM – 11:30 AM',
    )

    online()
    const readsBefore = taskReads()
    expect(await flushOutbox()).toMatchObject({ replayed: 1, remaining: 0 })
    await flushPromises()

    expect(taskWrites().at(-1)).toEqual(scheduled)
    expect(await outboxPayloads()).toEqual([])
    // Sent, the calendar reads the task back from the server.
    expect(taskReads()).toBeGreaterThan(readsBefore)
    expect(dayChip(wrapper, 'Learn to juggle').get('.day-event-time').text()).toBe(
      '10:00 AM – 11:30 AM',
    )
    wrapper.unmount()
  })

  it('keeps a timed task moved along the day lane at its new time until it is sent', async () => {
    const wrapper = await mountWithTasks({ attachTo: document.body })
    mockDayLane(wrapper.get('.day-event-lane').element)
    const online = offlineTaskWrites()

    await dayChip(wrapper, 'Call the bank').trigger('mousedown', { clientX: 800, button: 0 })
    await dayChip(wrapper, 'Call the bank').trigger('mousemove', { clientX: 650, button: 0 })
    await dayChip(wrapper, 'Call the bank').trigger('mouseup', { clientX: 650, button: 0 })
    await flushPromises()

    const moved = { id: 'task-2', dueTime: '13:30', timeZone: browserTimeZone() }
    expect(dayChip(wrapper, 'Call the bank').get('.day-event-time').text()).toBe(
      '1:30 PM – 3:00 PM',
    )
    // The outbox is written as IndexedDB gets round to it.
    await vi.waitFor(async () => expect(await outboxPayloads()).toEqual([moved]))
    await flushPromises()
    expect(useToastStore().notify).not.toHaveBeenCalled()

    const readsMeanwhile = taskReads()
    useTaskItemsStore().invalidateHistory()
    await vi.waitFor(() => expect(taskReads()).toBeGreaterThan(readsMeanwhile))
    await settleReads()
    expect(dayChip(wrapper, 'Call the bank').get('.day-event-time').text()).toBe(
      '1:30 PM – 3:00 PM',
    )

    online()
    await flushOutbox()
    await flushPromises()
    expect(taskWrites().at(-1)).toEqual(moved)
    expect(await outboxPayloads()).toEqual([])
    expect(dayChip(wrapper, 'Call the bank').get('.day-event-time').text()).toBe(
      '1:30 PM – 3:00 PM',
    )
    wrapper.unmount()
  })

  it('keeps a task ticked off offline ticked, without reading it back', async () => {
    const wrapper = await mountWithTasks()
    offlineTaskWrites()
    const readsBefore = taskReads()

    await wrapper.get('.all-day-event.task-event [role="checkbox"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('.all-day-event.task-event').classes()).toContain('task-done')
    // The outbox is written as IndexedDB gets round to it.
    await vi.waitFor(async () =>
      expect(await outboxPayloads()).toEqual([{ id: 'task-1', completed: true }]),
    )
    await flushPromises()
    expect(taskReads()).toBe(readsBefore)
    wrapper.unmount()
  })

  it('shows a Someday task dropped on a day before a reload there after it', async () => {
    mockCalendarApi({ tasks: [...SEED_TASKS, ...SOMEDAY_TASKS] })
    const scheduled = { id: 'task-someday-1', dueDate: '2026-07-24', dueTime: '10:00' }
    await enqueueOutbox({ kind: TASK_PATCH, key: scheduled.id, payload: scheduled })
    // The Someday row answers last, so the day's read has nothing to carry.
    const respond = fetch.getMockImplementation()
    fetch.mockImplementation(async (url, options) => {
      if (String(url).includes('from=9999-12-31')) {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      return respond(url, options)
    })

    const wrapper = await mountWithTasks()
    await vi.waitFor(() => expect(dayChip(wrapper, 'Learn to juggle')).toBeDefined())
    await settleReads()

    expect(dayChip(wrapper, 'Learn to juggle').get('.day-event-time').text()).toBe(
      '10:00 AM – 11:30 AM',
    )
    expect(wrapper.findAll('.someday-title').map((button) => button.text())).toEqual([
      'Sort the garage',
    ])
    wrapper.unmount()
  })

  it('ticks a repeating task off as the Tasks app does, naming the occurrence', async () => {
    mockCalendarApi({ tasks: [...SEED_TASKS, REPEATING] })
    const wrapper = await mountWithTasks()

    await allDayTask(wrapper, 'Water the plants').get('[role="checkbox"]').trigger('click')

    await vi.waitFor(() => expect(taskWrites()).toEqual([repeatingTick()]))
    // Read back, it has moved on to next week, off this day.
    await vi.waitFor(() => expect(allDayTask(wrapper, 'Water the plants')).toBeUndefined())
    expect(await serverTask('task-r')).toMatchObject({ dueDate: '2026-07-31', completedAt: null })
    wrapper.unmount()
  })

  it('does not tick a repeating task twice when the reply to its tick is lost', async () => {
    mockCalendarApi({ tasks: [...SEED_TASKS, REPEATING] })
    const wrapper = await mountWithTasks()
    const respond = fetch.getMockImplementation()
    // The tick reaches the server, which moves the task on, but its reply
    // never comes back.
    fetch.mockImplementation(async (url, options = {}) => {
      if (url !== TASKS_ENDPOINT || options.method !== 'PATCH') return respond(url, options)
      await respond(url, options)
      throw new TypeError('Failed to fetch')
    })

    await allDayTask(wrapper, 'Water the plants').get('[role="checkbox"]').trigger('click')
    await vi.waitFor(async () => expect(await outboxPayloads()).toEqual([repeatingTick()]))
    await flushPromises()
    expect(allDayTask(wrapper, 'Water the plants').classes()).toContain('task-done')

    fetch.mockImplementation(respond)
    const readsBefore = taskReads()
    // Sent again, the server says that occurrence is gone; the store finds
    // it was moved on, and lets the tick go rather than send it again.
    expect(await flushOutbox()).toMatchObject({ replayed: 1, remaining: 0 })
    await flushPromises()

    expect(await outboxPayloads()).toEqual([])
    expect(useToastStore().notify).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(allDayTask(wrapper, 'Water the plants')).toBeUndefined())
    expect(taskReads()).toBeGreaterThan(readsBefore)
    expect(await serverTask('task-r')).toMatchObject({ dueDate: '2026-07-31' })
    wrapper.unmount()
  })

  it('does not tick a repeating task again after another device ticked it meanwhile', async () => {
    mockCalendarApi({ tasks: [...SEED_TASKS, REPEATING] })
    const wrapper = await mountWithTasks()
    const online = offlineTaskWrites()

    await allDayTask(wrapper, 'Water the plants').get('[role="checkbox"]').trigger('click')
    await vi.waitFor(async () => expect(await outboxPayloads()).toEqual([repeatingTick()]))
    await flushPromises()

    online()
    // Another device ticks the same occurrence off before this one is back.
    await fetch(TASKS_ENDPOINT, { method: 'PATCH', body: JSON.stringify(repeatingTick()) })
    const writesBefore = taskWrites().length
    expect(await flushOutbox()).toMatchObject({ replayed: 1, remaining: 0 })
    await flushPromises()

    // The kept tick went once and was refused; nothing else was written.
    expect(taskWrites()).toHaveLength(writesBefore + 1)
    expect(await outboxPayloads()).toEqual([])
    await vi.waitFor(() => expect(allDayTask(wrapper, 'Water the plants')).toBeUndefined())
    expect(await serverTask('task-r')).toMatchObject({ dueDate: '2026-07-31' })
    wrapper.unmount()
  })

  // Rescheduled in the task panel while the tasks Worker was unreachable:
  // from the 23rd onto today, the 24th, where the calendar shows it.
  const MOVED = { ...REPEATING, dueDate: '2026-07-23' }
  const reschedule = { id: 'task-r', dueDate: '2026-07-24' }

  it('ticks off a repeating task rescheduled offline once the new date is saved', async () => {
    mockCalendarApi({ tasks: [...SEED_TASKS, MOVED] })
    await enqueueOutbox({ kind: TASK_PATCH, key: 'task-r', payload: reschedule })
    const wrapper = await mountWithTasks()
    await vi.waitFor(() => expect(allDayTask(wrapper, 'Water the plants')).toBeDefined())
    const online = offlineTaskWrites()

    await allDayTask(wrapper, 'Water the plants').get('[role="checkbox"]').trigger('click')
    // Two entries: the Worker refuses a new date and a completion in one
    // request, so the tick waits behind the date, naming the new day.
    await vi.waitFor(async () =>
      expect(await outboxPayloads()).toEqual([reschedule, repeatingTick()]),
    )
    await flushPromises()
    expect(useToastStore().notify).not.toHaveBeenCalled()

    online()
    const writesBefore = taskWrites().length
    expect(await flushOutbox()).toMatchObject({ replayed: 2, remaining: 0 })
    await flushPromises()

    expect(taskWrites().slice(writesBefore)).toEqual([reschedule, repeatingTick()])
    expect(await outboxPayloads()).toEqual([])
    expect(useToastStore().notify).not.toHaveBeenCalled()
    // One occurrence on from the new date, not from the old one.
    expect(await serverTask('task-r')).toMatchObject({ dueDate: '2026-07-31', completedAt: null })
    await vi.waitFor(() => expect(allDayTask(wrapper, 'Water the plants')).toBeUndefined())
    wrapper.unmount()
  })

  it('sends a queued new date before a tick made once back online', async () => {
    mockCalendarApi({ tasks: [...SEED_TASKS, MOVED] })
    await enqueueOutbox({ kind: TASK_PATCH, key: 'task-r', payload: reschedule })
    const wrapper = await mountWithTasks()
    await vi.waitFor(() => expect(allDayTask(wrapper, 'Water the plants')).toBeDefined())

    await allDayTask(wrapper, 'Water the plants').get('[role="checkbox"]').trigger('click')

    await vi.waitFor(() => expect(taskWrites()).toEqual([reschedule, repeatingTick()]))
    await flushPromises()
    expect(await outboxPayloads()).toEqual([])
    expect(useToastStore().notify).not.toHaveBeenCalled()
    expect(await serverTask('task-r')).toMatchObject({ dueDate: '2026-07-31', completedAt: null })
    await vi.waitFor(() => expect(allDayTask(wrapper, 'Water the plants')).toBeUndefined())
    wrapper.unmount()
  })

  it('shows a task carried by two kept edits once', async () => {
    mockCalendarApi({ tasks: [...SEED_TASKS, MOVED] })
    await enqueueOutbox({ kind: TASK_PATCH, key: 'task-r', payload: reschedule })
    await enqueueOutbox({
      kind: TASK_PATCH,
      key: 'task-r~1',
      group: 'task-r',
      payload: repeatingTick(),
    })
    const wrapper = await mountWithTasks()
    await vi.waitFor(() => expect(allDayTask(wrapper, 'Water the plants')).toBeDefined())

    // Another device moves it out of what the calendar reads; the kept
    // edits still put it on the 24th, carried from the earlier read.
    await fetch(TASKS_ENDPOINT, {
      method: 'PATCH',
      body: JSON.stringify({ id: 'task-r', dueDate: '2027-01-01' }),
    })
    const readsBefore = taskReads()
    useTaskItemsStore().invalidateHistory()
    await vi.waitFor(() => expect(taskReads()).toBeGreaterThan(readsBefore))
    await settleReads()

    expect(
      wrapper
        .findAll('.all-day-event.task-event')
        .filter((chip) => chip.text().includes('Water the plants')),
    ).toHaveLength(1)
    wrapper.unmount()
  })

  it('reads the tasks again when an edit kept for later is refused', async () => {
    const wrapper = await mountWithTasks({ attachTo: document.body })
    mockDayLane(wrapper.get('.day-event-lane').element)
    offlineTaskWrites()

    await dayChip(wrapper, 'Call the bank').trigger('mousedown', { clientX: 800, button: 0 })
    await dayChip(wrapper, 'Call the bank').trigger('mousemove', { clientX: 650, button: 0 })
    await dayChip(wrapper, 'Call the bank').trigger('mouseup', { clientX: 650, button: 0 })
    await vi.waitFor(async () => expect(await outboxPayloads()).toHaveLength(1))
    await flushPromises()

    // Meanwhile the task was deleted on another device.
    const respond = fetch.getMockImplementation()
    fetch.mockImplementation(async (url, options = {}) => {
      if (url === TASKS_ENDPOINT && options.method === 'PATCH') {
        return { ok: false, status: 404, json: async () => ({ error: 'Task not found' }) }
      }
      if (String(url).includes('view=detail&id=task-2')) {
        return { ok: false, status: 404, json: async () => ({ error: 'Task not found' }) }
      }
      const response = await respond(url, options)
      if (!String(url).startsWith(`${TASKS_ENDPOINT}?`)) return response
      const { items } = await response.json()
      return { ok: true, json: async () => ({ items: items.filter(({ id }) => id !== 'task-2') }) }
    })
    const readsBefore = taskReads()
    // The task itself is gone, so the edit kept for it is let go.
    expect(await flushOutbox()).toMatchObject({ replayed: 1, remaining: 0 })
    expect(await outboxPayloads()).toEqual([])

    await vi.waitFor(() => expect(taskReads()).toBeGreaterThan(readsBefore))
    await settleReads()
    expect(dayChip(wrapper, 'Call the bank')).toBeUndefined()
    wrapper.unmount()
  })

  it('reads the tasks again when the panel edits a task the calendar is saving', async () => {
    const wrapper = await mountWithTasks()
    const respond = fetch.getMockImplementation()
    let release
    fetch.mockImplementation((url, options = {}) =>
      url === TASKS_ENDPOINT && options.method === 'PATCH' && options.body.includes('completed')
        ? new Promise((resolve) => {
            release = () => resolve(respond(url, options))
          })
        : respond(url, options),
    )

    await wrapper.get('.all-day-event.task-event [role="checkbox"]').trigger('click')
    await vi.waitFor(() => expect(release).toBeDefined())
    const readsBefore = taskReads()
    await useTaskItemsStore().request('PATCH', {
      body: { id: 'task-1', content: 'Renew the car insurance' },
    })
    await vi.waitFor(() => expect(taskReads()).toBeGreaterThan(readsBefore))

    release()
    await flushPromises()
    wrapper.unmount()
  })
})
