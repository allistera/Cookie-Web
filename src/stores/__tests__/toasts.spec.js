import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useToastStore } from '../toasts'
import { useAppBusStore } from '../appBus'

describe('toast store', () => {
  let store

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useToastStore()
  })

  it('shows a toast and auto-dismisses it', () => {
    vi.useFakeTimers()

    store.notify('Reply sent.')
    expect(store.toasts).toHaveLength(1)
    expect(store.toasts[0]).toMatchObject({ message: 'Reply sent.', kind: 'info' })

    vi.advanceTimersByTime(4000)
    expect(store.toasts).toHaveLength(0)
    vi.useRealTimers()
  })

  it('dismisses a toast manually', () => {
    vi.useFakeTimers()

    store.notify('Failed to send email.', 'error')
    store.dismissToast(store.toasts[0].id)
    expect(store.toasts).toHaveLength(0)
    vi.useRealTimers()
  })

  it('runs a toast action and dismisses the toast', async () => {
    const run = vi.fn()
    const id = store.notify('Deleted.', 'info', { label: 'Undo', run })

    await store.runToastAction(id)

    expect(run).toHaveBeenCalledTimes(1)
    expect(store.toasts).toHaveLength(0)
  })
})

describe('app bus store', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('numbers each request so a repeat is still seen', () => {
    const bus = useAppBusStore()
    bus.requestCalendarAction('today')
    bus.requestCalendarAction('today')
    bus.requestReaderAction('reply')
    expect(bus.calendarActionRequest).toEqual({ id: 2, action: 'today' })
    expect(bus.readerActionRequest).toEqual({ id: 1, action: 'reply', payload: null })
  })

  it('keeps a New Event request pending until Calendar takes it, and drops it for another account', () => {
    const bus = useAppBusStore()
    bus.requestCalendarNewEvent({ title: 'Tour' })
    expect(bus).toMatchObject({
      calendarNewEventRequestId: 1,
      calendarNewEventPending: true,
      calendarNewEventDraft: { title: 'Tour' },
    })
    bus.requestReaderAction('forward')
    bus.requestCalendarAction('next')
    bus.resetForAccount()
    expect(bus).toMatchObject({
      calendarNewEventRequestId: 1,
      calendarNewEventPending: false,
      calendarNewEventDraft: null,
      calendarActionRequest: null,
      readerActionRequest: null,
    })
  })
})
