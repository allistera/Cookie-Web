// The list's multi-select and its bulk bar.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'

import * as snoozeActions from '../../stores/snoozeActions'
import { useInboxStore } from '../../stores/inbox'
import { useToastStore } from '../../stores/toasts'
import { scheduleChoices } from '../../utils/schedule'
import {
  router,
  HOUR,
  mountView,
  makeEmail,
  setupInboxViewTests,
  bulkBar,
} from './inboxViewHarness'

// Bound with each test's inbox store: a late action from an earlier test can
// switch the active Pinia, so these are not looked up again mid-test.
let toastStore

setupInboxViewTests()

describe('TraditionalInboxView multi-select', () => {
  let store

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-14T12:00:00Z'))
    setActivePinia(createPinia())
    store = useInboxStore()
    toastStore = useToastStore()
    store.traditionalEmails = [
      makeEmail('today-1', Date.now() - HOUR),
      makeEmail('today-2', Date.now() - 2 * HOUR),
      makeEmail('today-3', Date.now() - 3 * HOUR),
    ]
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function checkbox(wrapper, index) {
    return wrapper.findAll('.ni-row .ni-checkbox')[index]
  }

  // Ticks or unticks a row, then waits for the bulk bar while anything is
  // ticked (it loads the first time).
  async function tick(wrapper, index) {
    await checkbox(wrapper, index).trigger('click')
    if (wrapper.find('.ni-row .ni-checkbox.checked').exists()) await bulkBar(wrapper)
  }

  it('clicking a row checkbox selects it without opening the reader', async () => {
    const wrapper = mountView()

    await tick(wrapper, 0)

    expect(checkbox(wrapper, 0).attributes('aria-checked')).toBe('true')
    expect(checkbox(wrapper, 0).classes()).toContain('checked')
    expect(store.openEmailId).toBe(null)
    expect(wrapper.find('.ni-bulk-bar').text()).toContain('1 selected')
  })

  it('selecting several shows the count and the three bulk pills', async () => {
    const wrapper = mountView()

    await tick(wrapper, 0)
    await tick(wrapper, 1)

    const bar = wrapper.find('.ni-bulk-bar')
    expect(bar.text()).toContain('2 selected')
    const pills = bar.findAll('.ni-bulk-pill').map((p) => p.text())
    expect(pills.some((t) => t.includes('Star'))).toBe(true)
    expect(pills.some((t) => t.includes('Done'))).toBe(true)
    expect(pills.some((t) => t.includes('Reschedule'))).toBe(true)
  })

  it('the bulk Reschedule pill offers richer presets and a custom picker', async () => {
    const wrapper = mountView()
    await tick(wrapper, 0)

    await wrapper
      .findAll('.ni-bulk-pill')
      .find((pill) => pill.text().includes('Reschedule'))
      .trigger('click')

    const choices = wrapper.findAll('.ni-schedule-menu [role="menuitem"]')
    // scheduleChoices drops a preset that names the same day as another
    // (on a Friday "This weekend" is "Tomorrow"), so the expected list is
    // whatever today's presets are, plus the picker.
    expect(choices.map((choice) => choice.text())).toEqual([
      ...scheduleChoices().map(({ label }) => expect.stringContaining(label)),
      expect.stringContaining('Pick date & time'),
    ])
  })

  it('the Done pill archives every selected email and hides the bar', async () => {
    vi.spyOn(useInboxStore(), 'archiveEmail')
    const wrapper = mountView()

    await tick(wrapper, 0)
    await tick(wrapper, 1)
    await wrapper
      .findAll('.ni-bulk-pill')
      .find((p) => p.text().includes('Done'))
      .trigger('click')

    expect(store.archiveEmail).toHaveBeenCalledTimes(2)
    const ids = store.archiveEmail.mock.calls.map(([email]) => email.id)
    expect(ids.sort()).toEqual(['today-1', 'today-2'])
    expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
  })

  it('the Star pill stars every selected email and clears the selection', async () => {
    const wrapper = mountView()

    await tick(wrapper, 0)
    await tick(wrapper, 1)
    await wrapper
      .findAll('.ni-bulk-pill')
      .find((p) => p.text().includes('Star'))
      .trigger('click')

    expect(store.traditionalEmails.find((e) => e.id === 'today-1').starred).toBe(true)
    expect(store.traditionalEmails.find((e) => e.id === 'today-2').starred).toBe(true)
    expect(store.traditionalEmails.find((e) => e.id === 'today-3').starred).toBe(false)
    expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
  })

  it('drops the selection when the inbox tab changes', async () => {
    store.traditionalEmails[2].isPriority = true
    store.inboxTab = 'other'
    const wrapper = mountView()
    await tick(wrapper, 0)
    expect(wrapper.find('.ni-bulk-bar').exists()).toBe(true)

    const tab = (name) =>
      wrapper.findAll('.ni-tab').find((t) => t.find('.ni-tab-name').text() === name)
    await tab('Important').trigger('click')
    await tab('Other').trigger('click')

    expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
    expect(checkbox(wrapper, 0).attributes('aria-checked')).toBe('false')
    wrapper.unmount()
  })

  it('ignores a selection that has left the list when handling shortcuts', async () => {
    const archive = vi.spyOn(store, 'archiveEmail')
    const wrapper = mountView()
    await wrapper.findAll('.ni-row')[2].trigger('click')
    await tick(wrapper, 0)
    // Starring hides the selected row from the inbox.
    store.traditionalEmails.find((e) => e.id === 'today-1').starred = true
    await nextTick()
    expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)

    // Escape goes straight to closing the reader: nothing visible is checked.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    expect(store.openEmailId).toBe(null)

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true }))
    await nextTick()
    expect(archive).not.toHaveBeenCalled()
    expect(toastStore.toasts.some((toast) => toast.message?.includes('marked done'))).toBe(false)
    wrapper.unmount()
  })

  it('Escape in the reply being typed leaves the reader open', async () => {
    const wrapper = mountView({ attachTo: document.body })
    await wrapper.find('.ni-row').trigger('click')
    await wrapper.get('.ni-email-card [title="Reply"]').trigger('click')
    const editor = wrapper.get('.ni-reply-box .composer-editor').element

    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()

    expect(store.openEmailId).not.toBeNull()
    expect(wrapper.find('.ni-reply-box').exists()).toBe(true)
    wrapper.unmount()
  })

  it('Escape clears the selection first and only then closes the reader', async () => {
    const wrapper = mountView()
    await wrapper.findAll('.ni-row')[2].trigger('click')
    await tick(wrapper, 0)
    expect(store.openEmailId).toBe('today-3')

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
    expect(checkbox(wrapper, 0).attributes('aria-checked')).toBe('false')
    expect(store.openEmailId).toBe('today-3')

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(store.openEmailId).toBe(null)

    wrapper.unmount()
  })
})

describe('TraditionalInboxView list and reader action coverage', () => {
  let store
  let wrapper
  const label = { id: 'home', name: 'Home', color: '#123456' }
  const category = { id: 'work', name: 'Work', color: '#654321' }

  beforeEach(() => {
    setActivePinia(createPinia())
    store = useInboxStore()
    toastStore = useToastStore()
    store.traditionalEmails = [
      makeEmail('one', Date.now() - HOUR),
      makeEmail('two', Date.now() - HOUR),
    ]
    vi.spyOn(store, 'loadDrafts').mockResolvedValue()
    vi.spyOn(store, 'fetchMessageBody').mockResolvedValue({
      text: 'Body',
      attachments: [],
      thread: [],
    })
    vi.spyOn(toastStore, 'notify').mockImplementation(() => {})
  })
  afterEach(() => {
    wrapper?.unmount()
    vi.restoreAllMocks()
  })

  const button = (scope, text) => scope.findAll('button').find((item) => item.text().includes(text))
  async function select(count = 2) {
    wrapper = mountView()
    for (const row of wrapper.findAll('.ni-checkbox').slice(0, count)) await row.trigger('click')
    if (count) await bulkBar(wrapper)
  }
  async function key(key, options = {}) {
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }),
    )
    await nextTick()
  }

  it.each(['button', 'shortcut'])(
    'marks only unread selected mail read with %s',
    async (action) => {
      store.traditionalEmails[1].unread = false
      const unread = vi.spyOn(store, 'sendMessagesPatchSerialized').mockResolvedValue({
        updated: 1,
        ids: ['one'],
      })
      await select()
      if (action === 'button')
        await button(wrapper.get('.ni-bulk-bar'), 'Mark Read').trigger('click')
      else await key('I', { shiftKey: true })
      expect(unread).toHaveBeenCalledExactlyOnceWith(['one'], { is_unread: false })
      await flushPromises()
      expect(toastStore.notify).toHaveBeenCalledWith('Marked as read.')
      expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
    },
  )

  it('updates selected stars in one batch and rolls back a rejected batch', async () => {
    const update = vi.spyOn(store, 'sendMessagesPatchSerialized').mockResolvedValue({
      updated: 2,
      ids: ['one', 'two'],
    })
    await select()
    await wrapper.get('.ni-bulk-bar [title="Star"]').trigger('click')
    expect(update).toHaveBeenCalledExactlyOnceWith(['one', 'two'], { is_starred: true })
    expect(store.traditionalEmails.map((email) => email.starred)).toEqual([true, true])
  })

  it('rolls selected stars back when the batch request fails', async () => {
    vi.spyOn(store, 'sendMessagesPatchSerialized').mockRejectedValue(
      new Error('offline queue failed'),
    )
    await select()
    await wrapper.get('.ni-bulk-bar [title="Star"]').trigger('click')
    await flushPromises()
    expect(store.traditionalEmails.map((email) => email.starred)).toEqual([false, false])
    expect(toastStore.notify).toHaveBeenCalledWith('Failed to update starred state.', 'error')
  })

  it('adds bulk-starred emails to the loaded starred list', async () => {
    store.isStarredLoaded = true
    store.starredEmails = []
    vi.spyOn(store, 'sendMessagesPatchSerialized').mockResolvedValue({
      updated: 2,
      ids: ['one', 'two'],
    })
    await select()
    await wrapper.get('.ni-bulk-bar [title="Star"]').trigger('click')
    expect(store.starredEmails.map((email) => email.id).sort()).toEqual(['one', 'two'])
  })

  it('removes bulk-unstared emails from the loaded starred list', async () => {
    store.isStarredLoaded = true
    store.traditionalEmails.forEach((email) => {
      email.starred = true
    })
    store.starredEmails = [...store.traditionalEmails]
    await router.replace({ path: '/inbox', query: { filter: 'starred' } })
    await select()
    await wrapper.get('.ni-bulk-bar [title="Star"]').trigger('click')
    expect(store.starredEmails).toEqual([])
  })

  it('restores selected unread state when the batch read request fails', async () => {
    store.traditionalEmails[1].unread = true
    vi.spyOn(store, 'sendMessagesPatchSerialized').mockRejectedValue(new Error('request failed'))
    await select()
    await button(wrapper.get('.ni-bulk-bar'), 'Mark Read').trigger('click')
    await flushPromises()
    expect(store.traditionalEmails.map((email) => email.unread)).toEqual([true, true])
    expect(toastStore.notify).toHaveBeenCalledWith('Failed to mark messages as read.', 'error')
  })

  it('skips the batch request when no selected emails are unread', async () => {
    store.traditionalEmails.forEach((email) => {
      email.unread = false
    })
    const update = vi.spyOn(store, 'sendMessagesPatchSerialized')
    await select()
    await button(wrapper.get('.ni-bulk-bar'), 'Mark Read').trigger('click')
    expect(update).not.toHaveBeenCalled()
    expect(toastStore.notify).toHaveBeenCalledWith('Marked as read.')
  })

  it.each(['button', 'shortcut'])(
    'deletes selected mail with %s and provides a working undo',
    async (action) => {
      const undo = vi.fn().mockResolvedValue()
      vi.spyOn(store, 'deleteEmail').mockImplementation((_email, _notify, actions) =>
        actions.push(undo),
      )
      await select(action === 'button' ? 1 : 2)
      if (action === 'button') await wrapper.get('[title="Delete (#)"]').trigger('click')
      else await key('#')
      expect(store.deleteEmail).toHaveBeenCalledTimes(action === 'button' ? 1 : 2)
      const [message, , toast] = toastStore.notify.mock.calls.at(-1)
      expect(message).toBe(action === 'button' ? '1 email deleted.' : '2 emails deleted.')
      await toast.run()
      expect(undo).toHaveBeenCalledTimes(action === 'button' ? 1 : 2)
      expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
    },
  )

  it('marks a selection done from the keyboard and runs its undo', async () => {
    const undo = vi.fn().mockResolvedValue()
    vi.spyOn(store, 'archiveEmail').mockImplementation((_email, _notify, actions) =>
      actions.push(undo),
    )
    await select(1)
    await key('e')
    expect(toastStore.notify).toHaveBeenCalledWith(
      '1 email marked done.',
      'info',
      expect.any(Object),
    )
    await toastStore.notify.mock.calls.at(-1)[2].run()
    expect(undo).toHaveBeenCalledTimes(1)
  })

  it('adds a bulk label only to messages that do not already have it', async () => {
    store.labels = [label]
    store.traditionalEmails[0].labels = [{ name: 'Home' }]
    const apply = vi
      .spyOn(store, 'sendMessagesPost')
      .mockResolvedValue({ updated: 1, ids: ['two'] })
    await select()
    await button(wrapper.get('.ni-bulk-bar'), 'Category').trigger('click')
    await button(wrapper.get('.ni-bulk-bar'), 'Label').trigger('click')
    expect(wrapper.findAll('.ni-bulk-bar [role="menu"]')).toHaveLength(1)
    await button(wrapper.get('.ni-bulk-bar [role="menu"]'), 'Home').trigger('click')
    expect(apply).toHaveBeenCalledExactlyOnceWith(['two'], 'add_label', { label_id: label.id })
    expect(toastStore.notify).toHaveBeenCalledWith('Label "Home" applied.')
    expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
  })

  it('opens and closes the bulk label menu with its keyboard shortcut', async () => {
    store.labels = [label]
    await select(1)
    await key('l')
    expect(wrapper.get('.ni-bulk-bar [role="menu"]').text()).toContain('Home')
    await key('l')
    expect(wrapper.find('.ni-bulk-bar [role="menu"]').exists()).toBe(false)
  })

  it.each([
    ['Work', 2, 'Category "Work" applied to 2 emails.'],
    ['No category', 1, 'Category cleared from 1 email.'],
    ['Work', 0, null],
  ])(
    'applies bulk category %s and reports %s successful changes',
    async (name, successes, message) => {
      store.categories = [category]
      const update = vi.spyOn(store, 'sendMessagesPatch').mockResolvedValue({
        updated: successes,
        ids: store.traditionalEmails.slice(0, successes).map((email) => email.id),
      })
      await select()
      await button(wrapper.get('.ni-bulk-bar'), 'Label').trigger('click')
      await button(wrapper.get('.ni-bulk-bar'), 'Category').trigger('click')
      expect(wrapper.findAll('.ni-bulk-bar [role="menu"]')).toHaveLength(1)
      await button(wrapper.get('.ni-bulk-bar [role="menu"]'), name).trigger('click')
      await flushPromises()
      expect(update).toHaveBeenCalledExactlyOnceWith(['one', 'two'], {
        category_id: name === 'Work' ? category.id : null,
      })
      expect(toastStore.notify.mock.calls).toEqual(message ? [[message]] : [])
      expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
    },
  )

  it('updates selected categories locally when the batch was queued offline', async () => {
    store.categories = [category]
    vi.spyOn(store, 'sendMessagesPatch').mockResolvedValue({ queued: true })
    await select()
    await button(wrapper.get('.ni-bulk-bar'), 'Label').trigger('click')
    await button(wrapper.get('.ni-bulk-bar'), 'Category').trigger('click')
    await button(wrapper.get('.ni-bulk-bar [role="menu"]'), 'Work').trigger('click')
    await flushPromises()
    expect(store.traditionalEmails.map((email) => email.category)).toEqual([category, category])
    expect(toastStore.notify).toHaveBeenCalledWith('Category "Work" applied to 2 emails.')
  })

  it.each([0, 1, 2])(
    'reports only the %s successful bulk snoozes and provides undo',
    async (successes) => {
      const undo = vi.fn().mockResolvedValue()
      let attempts = 0
      vi.spyOn(snoozeActions, 'scheduleEmail').mockImplementation(
        async (_store, _email, _date, _label, _notify, actions) => {
          if (attempts++ >= successes) return false
          actions.push(undo)
          return true
        },
      )
      await select()
      await button(wrapper.get('.ni-bulk-bar'), 'Reschedule').trigger('click')
      await button(wrapper.get('.ni-bulk-bar .ni-schedule-menu'), 'Tomorrow').trigger('click')
      await flushPromises()
      expect(snoozeActions.scheduleEmail).toHaveBeenCalledTimes(2)
      if (successes) {
        await toastStore.notify.mock.calls.at(-1)[2].run()
      }
      const toast = expect.any(Object)
      expect(toastStore.notify.mock.calls).toEqual(
        successes
          ? [
              [
                `${successes} ${successes === 1 ? 'email' : 'emails'} scheduled for Tomorrow.`,
                'info',
                toast,
              ],
            ]
          : [],
      )
      expect(undo).toHaveBeenCalledTimes(successes)
      expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
    },
  )

  it.each([
    ['screening', 'Screening', 'loadMoreFolder'],
    ['blocked', 'Blocked', 'loadMoreFolder'],
    ['sent', 'Sent', 'loadMoreSentEmails'],
    ['spam', 'Spam', 'loadMoreSpamEmails'],
    ['snoozed', 'Snoozed', 'loadMoreSnoozedEmails'],
    ['starred', 'Starred', 'loadMoreStarredEmails'],
    ['label', 'Label', 'loadMoreLabelEmails'],
    [null, 'Emails', 'loadMoreEmails'],
  ])(
    'loads more %s mail and disables pagination while refreshing',
    async (filter, suffix, method) => {
      for (const action of [
        'loadFolder',
        'loadSentEmails',
        'loadSpamEmails',
        'loadSnoozedEmails',
        'loadStarredEmails',
        'loadLabelEmails',
      ])
        vi.spyOn(store, action).mockResolvedValue()
      vi.spyOn(store, method).mockResolvedValue()
      store[`hasMore${suffix}`] = true
      if (filter) await router.replace({ path: '/inbox', query: { filter, label: 'Home' } })
      wrapper = mountView()
      await wrapper.get('.ni-load-more').trigger('click')
      expect(store[method].mock.calls).toEqual(method === 'loadMoreFolder' ? [[filter]] : [[]])
      store[filter ? `is${suffix}Refreshing` : 'isRefreshing'] = true
      await nextTick()
      expect(wrapper.get('.ni-load-more').element.disabled).toBe(true)
      expect(wrapper.get('.ni-load-more').text()).toContain('Loading')
    },
  )
})
