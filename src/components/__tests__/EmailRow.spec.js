import { enableAutoUnmount, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, reactive } from 'vue'

import EmailRow from '../EmailRow.vue'
import { useInboxStore } from '../../stores/inbox'
import { draggedEmail } from '../../features/calendar/emailDrag'
import { useCalendarRail } from '../../composables/useCalendarRail'

const EMAIL_DRAG_TYPE = 'application/x-cookie-email'

const email = {
  id: 'm1',
  subject: 'Quarterly numbers',
  unread: true,
  starred: false,
  labels: [],
  sentAt: '2026-09-21T10:00:00Z',
}

function mountRow(props = {}) {
  return mount(EmailRow, { props: { email, sender: 'Ada Lovelace', ...props } })
}

// Rows share one clock that runs while any row is mounted.
enableAutoUnmount(afterEach)

describe('EmailRow', () => {
  beforeEach(() => setActivePinia(createPinia()))

  // The row is the only way to read an email, so it must be reachable and
  // activatable from the keyboard like the checkbox inside it already is.
  it('exposes the row as a focusable button named after the message', () => {
    const row = mountRow().get('.ni-row')
    expect(row.attributes('role')).toBe('button')
    expect(row.attributes('tabindex')).toBe('0')
    expect(row.attributes('aria-label')).toContain('Ada Lovelace')
    expect(row.attributes('aria-label')).toContain('Quarterly numbers')
  })

  it('is not draggable while the calendar sidebar is closed, so its text can be selected', async () => {
    useCalendarRail().setOpen(false)
    const row = mountRow().get('.ni-row')
    expect(row.attributes('draggable')).toBe('false')
    useCalendarRail().setOpen(true)
    await nextTick()
    expect(row.attributes('draggable')).toBe('true')
    useCalendarRail().setOpen(false)
  })

  it('can be dragged, carrying the email for the calendar sidebar', async () => {
    const data = new Map()
    const dataTransfer = {
      types: [],
      setData: (type, value) => {
        data.set(type, value)
        dataTransfer.types.push(type)
      },
      getData: (type) => data.get(type),
    }
    useCalendarRail().setOpen(true)
    const row = mountRow().get('.ni-row')
    expect(row.attributes('draggable')).toBe('true')
    await row.trigger('dragstart', { dataTransfer })
    expect(JSON.parse(data.get(EMAIL_DRAG_TYPE))).toEqual({
      id: 'm1',
      subject: 'Quarterly numbers',
    })
    expect(draggedEmail.value).toEqual({ id: 'm1', subject: 'Quarterly numbers' })
    await row.trigger('dragend')
    expect(draggedEmail.value).toBeNull()
  })

  it('shows the preview under the subject, and no empty line without one', () => {
    const withPreview = mountRow({
      email: { ...email, preview: 'Revenue is up 4%. Sign off by Friday.' },
    })
    const lines = withPreview.get('.ni-subject-lines')
    expect(lines.get('.ni-subject-text').text()).toBe('Quarterly numbers')
    expect(lines.get('.ni-preview').text()).toBe('Revenue is up 4%. Sign off by Friday.')
    expect(lines.element.lastElementChild.classList.contains('ni-preview')).toBe(true)

    expect(mountRow().find('.ni-preview').exists()).toBe(false)
  })

  it('marks the row the arrow keys are on', () => {
    expect(mountRow().get('.ni-row').classes()).not.toContain('highlighted')
    expect(mountRow({ highlighted: true }).get('.ni-row').classes()).toContain('highlighted')
  })

  // The action buttons are icon-only, so without a label a screen reader
  // reads the icon ligature ("star_border") - and in a list of rows it has to
  // say which message the action belongs to.
  it('names the row actions after the message', () => {
    const wrapper = mountRow({ showDone: true })

    expect(wrapper.get('[aria-label="Star Quarterly numbers"]').attributes('title')).toBe('Star')
    expect(wrapper.get('[aria-label="Mark Quarterly numbers done"]').exists()).toBe(true)
    expect(wrapper.get('[aria-label="Mark Quarterly numbers as read"]').exists()).toBe(true)
  })

  it('opens on Enter and ticks on Space', async () => {
    const wrapper = mountRow()
    await wrapper.get('.ni-row').trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('open')).toEqual([[email]])
    await wrapper.get('.ni-row').trigger('keydown', { key: ' ' })
    expect(wrapper.emitted('open')).toHaveLength(1)
    expect(wrapper.emitted('toggle-select')).toEqual([[email]])
  })

  describe('auto-delete marker', () => {
    const NOW = Date.parse('2026-12-20T12:00:00Z')
    const at = (hours) => new Date(NOW + hours * 3_600_000).toISOString()
    const marker = (wrapper) => wrapper.find('.ni-row-expiry-icon')
    // The shared clock is read at module load and re-read when the first row
    // mounts, so a row's first render can carry the real time. Wait for that
    // re-render, or the day counts depend on when the suite runs.
    const mountSettled = async (props) => {
      const wrapper = mountRow(props)
      await nextTick()
      return wrapper
    }

    beforeEach(() =>
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW }),
    )
    afterEach(() => vi.useRealTimers())

    it.each([
      [60, 'Will be deleted in 3 days'],
      [25, 'Will be deleted in 2 days'],
      [24, 'Will be deleted today'],
      [-1, 'Will be deleted today'],
    ])('with %s hours left says "%s"', async (hours, text) => {
      const icon = marker(await mountSettled({ email: { ...email, expiresAt: at(hours) } }))
      expect(icon.text()).toBe('schedule')
      expect(icon.attributes('title')).toBe(text)
      expect(icon.attributes('aria-label')).toBe(text)
    })

    it.each([
      ['without a date', {}],
      ['without a date from an older Worker', { expiresAt: undefined }],
      ['with an unreadable date', { expiresAt: 'soon' }],
      ['when starred', { expiresAt: at(60), starred: true }],
    ])('is not shown %s', async (_name, values) => {
      expect(marker(await mountSettled({ email: { ...email, ...values } })).exists()).toBe(false)
    })

    it('counts down while the list stays open', async () => {
      const wrapper = await mountSettled({ email: { ...email, expiresAt: at(60) } })
      const icon = () => marker(mountRow({ email: { ...email, expiresAt: at(60) } }))
      expect(marker(wrapper).attributes('title')).toBe('Will be deleted in 3 days')
      await vi.advanceTimersByTimeAsync(13 * 3_600_000)
      expect(marker(wrapper).attributes('title')).toBe('Will be deleted in 2 days')
      expect(icon().attributes('title')).toBe('Will be deleted in 2 days')
    })

    it('has a valid accessible name', () => {
      const wrapper = mountRow({ email: { ...email, expiresAt: at(60), hasAttachments: true } })
      expect(marker(wrapper).attributes('role')).toBe('img')
      expect(wrapper.get('.ni-row-attachment-icon').attributes('role')).toBe('img')
    })

    // A list refresh already under way can bring the old date back.
    it('stays away for an email kept this session, whatever the row says', async () => {
      const wrapper = mountRow({ email: { ...email, expiresAt: at(60) } })
      useInboxStore().keptMessageIds.add('m1')
      await nextTick()
      expect(marker(wrapper).exists()).toBe(false)
      expect(
        mountRow({ email: { ...email, id: 'm2', expiresAt: at(60) } })
          .find('.ni-row-expiry-icon')
          .exists(),
      ).toBe(true)
    })

    // Keep clears the date on the row (see keepMessage).
    it('goes when the date is cleared', async () => {
      const row = reactive({ ...email, expiresAt: at(60) })
      const wrapper = mountRow({ email: row })
      expect(marker(wrapper).exists()).toBe(true)
      row.expiresAt = null
      await nextTick()
      expect(marker(wrapper).exists()).toBe(false)
    })
  })

  it('does not open when Enter is used on the select checkbox', async () => {
    const wrapper = mountRow()
    await wrapper.get('.ni-checkbox').trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('toggle-select')).toHaveLength(1)
    expect(wrapper.emitted('open')).toBeUndefined()
  })
})
