import { afterEach, describe, expect, it } from 'vitest'
import {
  draggedEmail,
  dropMinute,
  emailEventFields,
  endEmailDrag,
  isEmailDrag,
  readEmailDrag,
  startEmailDrag,
} from '../emailDrag'
import { newEventCalendarId } from '../../../composables/useCalendars'

const EMAIL_DRAG_TYPE = 'application/x-cookie-email'

function fakeTransfer() {
  const data = new Map()
  return {
    types: [],
    effectAllowed: 'all',
    setData(type, value) {
      data.set(type, value)
      if (!this.types.includes(type)) this.types.push(type)
    },
    getData: (type) => data.get(type) ?? '',
  }
}

afterEach(endEmailDrag)

describe('dropMinute', () => {
  it('snaps down to the quarter hour', () => {
    expect(dropMinute(0, 48)).toBe(0)
    expect(dropMinute(47, 48)).toBe(45)
    expect(dropMinute(48 * 14 + 30, 48)).toBe(14 * 60 + 30)
  })
  it('dropMinute clamps to 23:30', () => {
    expect(dropMinute(48 * 23 + 40, 48)).toBe(23 * 60 + 30)
    expect(dropMinute(48 * 30, 48)).toBe(23 * 60 + 30)
  })
  it('never goes before midnight', () => {
    expect(dropMinute(-5, 48)).toBe(0)
  })
})

describe('emailEventFields', () => {
  const base = { date: '2026-12-23', minute: 870, calendar: 'cal-1', timeZone: 'Europe/London' }
  it('files 30 minutes at the dropped time, linked to the email', () => {
    expect(
      emailEventFields({
        ...base,
        email: { id: 'm 1', subject: '  Q3 plan ' },
        origin: 'https://x.test',
      }),
    ).toEqual({
      title: 'Q3 plan',
      date: '2026-12-23',
      start: '14:30',
      duration: 30,
      location: '',
      description: 'From email: Q3 plan\nhttps://x.test/inbox?open=m%201',
      calendar: 'cal-1',
      repeat: 'none',
      repeatUntil: null,
      repeatDays: null,
      timeZone: 'Europe/London',
    })
  })
  it('cuts a subject longer than the 200 characters a title may hold', () => {
    const subject = 'x'.repeat(250)
    const { title, description } = emailEventFields({
      ...base,
      email: { id: 'm3', subject },
      origin: 'https://x.test',
    })
    expect(title).toBe(`${'x'.repeat(199)}…`)
    expect(description.startsWith(`From email: ${title}\n`)).toBe(true)
  })

  it('emailEventFields names a subjectless email', () => {
    const fields = emailEventFields({
      ...base,
      email: { id: 'm2', subject: '  ' },
      origin: 'https://x.test',
    })
    expect(fields.title).toBe('(no subject)')
  })
})

describe('the drag payload', () => {
  it('round-trips through the data transfer and marks the email being dragged', () => {
    const transfer = fakeTransfer()
    expect(isEmailDrag(transfer)).toBe(false)
    startEmailDrag(transfer, { id: 'm1', subject: 'Hello', from: 'ignored' })
    expect(transfer.types).toEqual([EMAIL_DRAG_TYPE])
    expect(transfer.effectAllowed).toBe('copy')
    expect(isEmailDrag(transfer)).toBe(true)
    expect(readEmailDrag(transfer)).toEqual({ id: 'm1', subject: 'Hello' })
    expect(draggedEmail.value).toEqual({ id: 'm1', subject: 'Hello' })
    endEmailDrag()
    expect(draggedEmail.value).toBeNull()
  })
  it('reads nothing from a payload that is not an email', () => {
    const transfer = fakeTransfer()
    transfer.setData(EMAIL_DRAG_TYPE, 'not json')
    expect(readEmailDrag(transfer)).toBeNull()
    transfer.setData(EMAIL_DRAG_TYPE, '{}')
    expect(readEmailDrag(transfer)).toBeNull()
    expect(isEmailDrag(null)).toBe(false)
  })
})

describe('newEventCalendarId', () => {
  it('keeps the chosen calendar while it is writable, else Personal, else the first', () => {
    expect(newEventCalendarId('b', [{ id: 'a', name: 'Work' }, { id: 'b' }])).toBe('b')
    expect(newEventCalendarId('gone', [{ id: 'a' }, { id: 'p', name: 'Personal' }])).toBe('p')
    expect(newEventCalendarId(null, [{ id: 'a' }])).toBe('a')
    expect(newEventCalendarId(null, [])).toBeUndefined()
  })
})
