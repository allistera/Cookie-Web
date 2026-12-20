// New senders: deciding held mail from the bulk bar and from the reader.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

import { useInboxStore } from '../../stores/inbox'
import { useToastStore } from '../../stores/toasts'
import { useSendersStore } from '../../stores/senders'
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

describe('TraditionalInboxView filtered views', () => {
  let store

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 6, 14, 12))
    setActivePinia(createPinia())
    store = useInboxStore()
    toastStore = useToastStore()
    const starred = makeEmail('starred-1', Date.now() - HOUR)
    starred.starred = true
    const labeled = makeEmail('labeled-1', Date.now() - HOUR)
    labeled.labels = [{ name: 'Home', color: '#ff0000' }]
    store.traditionalEmails = [makeEmail('plain-1', Date.now() - HOUR), starred, labeled]
    store.starredEmails = [starred]
    store.labelEmails = [labeled]
    vi.spyOn(store, 'loadStarredEmails').mockResolvedValue()
    vi.spyOn(store, 'loadLabelEmails').mockResolvedValue()
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  describe('New senders review', () => {
    const held = (id, minutesAgo) => ({
      ...makeEmail(id, Date.now() - minutesAgo * 60 * 1000),
      screeningStatus: 'held',
    })

    async function selectInReview(emails, ids) {
      store.screeningEmails = emails
      store.isScreeningLoaded = true
      await router.replace({ path: '/inbox', query: { filter: 'screening' } })
      const wrapper = mountView()
      const rows = wrapper.findAll('.ni-row')
      for (const id of ids) {
        await rows
          .find((row) => row.text().includes(`Subject ${id}`))
          .find('.ni-checkbox')
          .trigger('click')
      }
      if (ids.length) await bulkBar(wrapper)
      vi.spyOn(store, 'refreshSenderMail').mockResolvedValue()
      vi.spyOn(toastStore, 'notify').mockImplementation(() => {})
      return wrapper
    }

    const pill = (wrapper, name) =>
      wrapper.findAll('.ni-bulk-pill').find((button) => button.text().includes(name))

    it('accepts every selected sender once, skipping the same contact covered by another', async () => {
      const senders = useSendersStore()
      const decided = []
      vi.spyOn(senders, 'update').mockImplementation(async (body) => {
        decided.push(body)
        // Deciding a covers b's address too: the same contact.
        senders.lastRelated =
          body.address === 'sender-a@example.com' ? ['sender-b@example.com'] : []
        return true
      })
      const second = { ...held('a2', 4), address: 'Sender-A@example.com' }
      const wrapper = await selectInReview(
        [held('a', 1), held('b', 2), held('c', 3), second],
        ['a', 'b', 'c', 'a2'],
      )
      const unread = vi.spyOn(store, 'setUnread').mockResolvedValue()

      await pill(wrapper, 'Accept').trigger('click')
      await flushPromises()

      expect(decided).toEqual([
        { action: 'accept', address: 'sender-a@example.com', messageId: 'a' },
        { action: 'accept', address: 'sender-c@example.com', messageId: 'c' },
      ])
      // Approved mail is read, including mail covered by another's decision.
      expect(unread.mock.calls.map(([email, value]) => [email.id, value])).toEqual([
        ['a', false],
        ['b', false],
        ['c', false],
        ['a2', false],
      ])
      expect(store.refreshSenderMail).toHaveBeenCalledTimes(1)
      expect(toastStore.notify).toHaveBeenCalledWith('Accepted 2 senders.')
      expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
    })

    it('marks accepted mail read before the lists reload, leaving a failed sender unread', async () => {
      const senders = useSendersStore()
      vi.spyOn(senders, 'update').mockImplementation(async (body) => {
        senders.lastRelated = []
        if (body.address === 'sender-b@example.com') {
          senders.error = 'Could not change this sender.'
          return false
        }
        return true
      })
      const wrapper = await selectInReview([held('a', 1), held('b', 2)], ['a', 'b'])
      const order = []
      let settle
      vi.spyOn(store, 'setUnread').mockImplementation(
        (email) =>
          new Promise((resolve) => {
            order.push(`read:${email.id}`)
            settle = resolve
          }),
      )
      store.refreshSenderMail.mockImplementation(async () => {
        order.push('refresh')
      })

      await pill(wrapper, 'Accept').trigger('click')
      await flushPromises()
      expect(order).toEqual(['read:a'])

      settle()
      await flushPromises()
      expect(order).toEqual(['read:a', 'refresh'])
    })

    it('blocks the selection and reports any sender that could not be changed', async () => {
      const senders = useSendersStore()
      vi.spyOn(senders, 'update').mockImplementation(async (body) => {
        senders.lastRelated = []
        if (body.address === 'sender-b@example.com') {
          senders.error = 'Could not change this sender.'
          return false
        }
        return true
      })
      const wrapper = await selectInReview([held('a', 1), held('b', 2)], ['a', 'b'])
      const unread = vi.spyOn(store, 'setUnread')

      await pill(wrapper, 'Block').trigger('click')
      await flushPromises()

      expect(senders.update).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'block', address: 'sender-a@example.com' }),
      )
      expect(unread).not.toHaveBeenCalled()
      expect(toastStore.notify).toHaveBeenCalledWith(
        'Blocked 1 sender; 1 sender could not be changed. Could not change this sender.',
        'error',
      )
    })

    it('shows a spinner and disables Accept and Block until every sender is decided', async () => {
      const senders = useSendersStore()
      let finish
      vi.spyOn(senders, 'update').mockImplementation(
        () =>
          new Promise((resolve) => {
            senders.lastRelated = []
            finish = resolve
          }),
      )
      const wrapper = await selectInReview([held('a', 1), held('b', 2)], ['a', 'b'])

      await pill(wrapper, 'Accept').trigger('click')

      const accept = pill(wrapper, 'Accepting')
      expect(accept.find('.ni-bulk-spinner').exists()).toBe(true)
      expect(accept.attributes('aria-busy')).toBe('true')
      expect(accept.attributes('disabled')).toBeDefined()
      expect(pill(wrapper, 'Block').attributes('disabled')).toBeDefined()

      finish(true)
      await flushPromises()
      finish(true)
      await flushPromises()

      expect(senders.update).toHaveBeenCalledTimes(2)
      expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
    })

    it('restores only the selected message without accepting its sender', async () => {
      const senders = useSendersStore()
      vi.spyOn(senders, 'update').mockResolvedValue(true)
      const wrapper = await selectInReview([held('a', 1), held('b', 2)], ['a'])
      await pill(wrapper, 'Restore this message only').trigger('click')
      await flushPromises()
      expect(senders.update).toHaveBeenCalledExactlyOnceWith({
        action: 'restore',
        address: 'sender-a@example.com',
        messageId: 'a',
      })
      expect(store.refreshSenderMail).toHaveBeenCalledTimes(1)
      expect(toastStore.notify).toHaveBeenCalledWith(
        'Message restored without accepting its sender.',
      )
      expect(wrapper.find('.ni-bulk-bar').exists()).toBe(false)
      wrapper.unmount()
    })

    it.each(['Could not confirm the change.', ''])(
      'preserves the selection and offers retry when restoring fails (%s)',
      async (error) => {
        const senders = useSendersStore()
        senders.error = error
        vi.spyOn(senders, 'update').mockResolvedValue(false)
        const wrapper = await selectInReview([held('a', 1)], ['a'])
        await pill(wrapper, 'Restore this message only').trigger('click')
        await flushPromises()
        expect(store.refreshSenderMail).not.toHaveBeenCalled()
        expect(toastStore.notify).toHaveBeenCalledWith(
          error || 'Could not restore this message.',
          'error',
        )
        expect(pill(wrapper, 'Restore this message only').element.disabled).toBe(false)
        expect(wrapper.get('.ni-checkbox').attributes('aria-checked')).toBe('true')
        wrapper.unmount()
      },
    )

    it('offers single-message release only for one selected held message', async () => {
      const wrapper = await selectInReview([held('a', 1), held('b', 2)], ['a', 'b'])
      expect(pill(wrapper, 'Restore this message only')).toBeUndefined()
      wrapper.unmount()
    })

    it('prevents sender decisions during a release and shows progress', async () => {
      let finish
      const senders = useSendersStore()
      vi.spyOn(senders, 'update').mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = resolve
          }),
      )
      const wrapper = await selectInReview([held('a', 1)], ['a'])
      await pill(wrapper, 'Restore this message only').trigger('click')
      expect(pill(wrapper, 'Restoring').attributes('aria-busy')).toBe('true')
      expect(pill(wrapper, 'Accept').element.disabled).toBe(true)
      expect(pill(wrapper, 'Block').element.disabled).toBe(true)
      finish(true)
      await flushPromises()
      expect(senders.update).toHaveBeenCalledTimes(1)
      wrapper.unmount()
    })

    it('offers Accept and Block only in New senders', async () => {
      const wrapper = mountView()
      await wrapper.findAll('.ni-row .ni-checkbox')[0].trigger('click')
      await bulkBar(wrapper)

      expect(pill(wrapper, 'Accept')).toBeUndefined()
      expect(pill(wrapper, 'Block')).toBeUndefined()
    })

    // Opens one held email from New senders in the reader.
    async function openInReview(emails, openId) {
      store.screeningEmails = emails
      store.isScreeningLoaded = true
      await router.replace({ path: '/inbox', query: { filter: 'screening' } })
      const wrapper = mountView()
      await wrapper
        .findAll('.ni-row')
        .find((row) => row.text().includes(`Subject ${openId}`))
        .trigger('click')
      expect(store.openEmailId).toBe(openId)
      vi.spyOn(toastStore, 'notify').mockImplementation(() => {})
      return wrapper
    }

    const readerPill = (wrapper, name) =>
      wrapper
        .findAll('.ni-reader-topbar .ni-reader-pill')
        .find((button) => button.text().includes(name))

    // The decision reloads the lists without the sender's held mail.
    function releaseOnRefresh(emails, remainingIds) {
      vi.spyOn(store, 'refreshSenderMail').mockImplementation(async () => {
        store.openEmailId = null
        store.screeningEmails = emails.filter((email) => remainingIds.includes(email.id))
      })
    }

    function decideFromStore(related = []) {
      const senders = useSendersStore()
      vi.spyOn(senders, 'update').mockImplementation(async () => {
        senders.lastRelated = related
        return true
      })
      return senders
    }

    it('accepts the open sender from the reader and opens the next email awaiting review', async () => {
      const senders = decideFromStore()
      const emails = [held('a', 1), held('b', 2), held('c', 3)]
      const wrapper = await openInReview(emails, 'a')
      releaseOnRefresh(emails, ['b', 'c'])
      // Opening marked it read; flagging it unread again does not survive Accept.
      emails[0].unread = true
      const unread = vi.spyOn(store, 'setUnread').mockResolvedValue()

      await readerPill(wrapper, 'Accept').trigger('click')
      await flushPromises()

      expect(senders.update).toHaveBeenCalledExactlyOnceWith({
        action: 'accept',
        address: 'sender-a@example.com',
        messageId: 'a',
      })
      // The first read update is the approval; opening the next email adds its own.
      expect(unread.mock.calls[0]).toEqual([emails[0], false])
      expect(store.refreshSenderMail).toHaveBeenCalledTimes(1)
      expect(toastStore.notify).toHaveBeenCalledWith('Accepted sender-a@example.com.')
      expect(store.openEmailId).toBe('b')
      wrapper.unmount()
    })

    it('blocks from the reader and opens the new last email when the decided one was last', async () => {
      const senders = decideFromStore()
      const emails = [held('a', 1), held('b', 2), held('c', 3)]
      const wrapper = await openInReview(emails, 'c')
      releaseOnRefresh(emails, ['a', 'b'])
      const unread = vi.spyOn(store, 'setUnread')

      await readerPill(wrapper, 'Block').trigger('click')
      await flushPromises()

      expect(senders.update).toHaveBeenCalledExactlyOnceWith({
        action: 'block',
        address: 'sender-c@example.com',
        messageId: 'c',
      })
      // Only opening the next email touches read state; blocking does not.
      expect(unread.mock.calls.map(([email]) => email.id)).toEqual(['b'])
      expect(toastStore.notify).toHaveBeenCalledWith('Blocked sender-c@example.com.')
      expect(store.openEmailId).toBe('b')
      wrapper.unmount()
    })

    it('leaves the reader closed when nothing else awaits review', async () => {
      decideFromStore()
      const emails = [held('a', 1)]
      const wrapper = await openInReview(emails, 'a')
      releaseOnRefresh(emails, [])

      await readerPill(wrapper, 'Accept').trigger('click')
      await flushPromises()

      expect(store.openEmailId).toBeNull()
      expect(wrapper.find('.ni-reader').exists()).toBe(false)
      wrapper.unmount()
    })

    it('mentions the other senders on the same domain a reader decision covered', async () => {
      decideFromStore(['billing@example.com', 'news@example.com'])
      const emails = [held('a', 1)]
      const wrapper = await openInReview(emails, 'a')
      releaseOnRefresh(emails, [])

      await readerPill(wrapper, 'Accept').trigger('click')
      await flushPromises()

      expect(toastStore.notify).toHaveBeenCalledWith(
        'Accepted sender-a@example.com. Also accepted billing@example.com, news@example.com on the same domain.',
      )
      wrapper.unmount()
    })

    it('keeps the reader where it is when a held email is decided outside New senders', async () => {
      decideFromStore()
      const heldInInbox = held('a', 1)
      store.traditionalEmails = [heldInInbox, ...store.traditionalEmails]
      const wrapper = mountView()
      await wrapper.find('.ni-row').trigger('click')
      expect(store.openEmailId).toBe('a')
      vi.spyOn(toastStore, 'notify').mockImplementation(() => {})
      vi.spyOn(store, 'refreshSenderMail').mockImplementation(async () => {
        store.openEmailId = null
      })

      await readerPill(wrapper, 'Block').trigger('click')
      await flushPromises()

      expect(store.refreshSenderMail).toHaveBeenCalledTimes(1)
      expect(store.openEmailId).toBeNull()
      wrapper.unmount()
    })

    it.each(['Could not change this sender.', ''])(
      'keeps the held email open and reports a failed reader decision (%s)',
      async (error) => {
        const senders = useSendersStore()
        senders.error = error
        vi.spyOn(senders, 'update').mockResolvedValue(false)
        const wrapper = await openInReview([held('a', 1)], 'a')
        vi.spyOn(store, 'refreshSenderMail').mockResolvedValue()

        await readerPill(wrapper, 'Accept').trigger('click')
        await flushPromises()

        expect(store.refreshSenderMail).not.toHaveBeenCalled()
        expect(toastStore.notify).toHaveBeenCalledWith(
          error || 'Could not change this sender.',
          'error',
        )
        expect(store.openEmailId).toBe('a')
        expect(readerPill(wrapper, 'Accept').element.disabled).toBe(false)
        expect(readerPill(wrapper, 'Block').element.disabled).toBe(false)
        wrapper.unmount()
      },
    )

    it('shows progress and disables both reader decisions while one is in flight', async () => {
      let finish
      const senders = useSendersStore()
      vi.spyOn(senders, 'update').mockImplementation(
        () =>
          new Promise((resolve) => {
            senders.lastRelated = []
            finish = resolve
          }),
      )
      const wrapper = await openInReview([held('a', 1)], 'a')
      vi.spyOn(store, 'refreshSenderMail').mockResolvedValue()

      await readerPill(wrapper, 'Accept').trigger('click')

      const accept = readerPill(wrapper, 'Accepting')
      expect(accept.find('.ni-bulk-spinner').exists()).toBe(true)
      expect(accept.attributes('aria-busy')).toBe('true')
      expect(accept.attributes('disabled')).toBeDefined()
      expect(readerPill(wrapper, 'Block').attributes('disabled')).toBeDefined()
      // A second press while in flight is ignored.
      await readerPill(wrapper, 'Block').trigger('click')

      finish(true)
      await flushPromises()

      expect(senders.update).toHaveBeenCalledTimes(1)
      // The stubbed refresh leaves the email held, so the pills come back.
      expect(readerPill(wrapper, 'Accept').element.disabled).toBe(false)
      expect(readerPill(wrapper, 'Block').element.disabled).toBe(false)
      wrapper.unmount()
    })
  })

  it('offers Accept and Block in the reader only for held mail', async () => {
    const ordinaryWrapper = mountView()
    await ordinaryWrapper.findAll('.ni-row')[0].trigger('click')
    expect(ordinaryWrapper.find('.sender-controls').exists()).toBe(false)
    expect(ordinaryWrapper.find('.ni-reader-pill').exists()).toBe(false)

    ordinaryWrapper.unmount()
    store.screeningEmails = [{ ...makeEmail('held-1', Date.now() - HOUR), screeningStatus: 'held' }]
    store.isScreeningLoaded = true
    await router.replace({ path: '/inbox', query: { filter: 'screening' } })
    const screeningWrapper = mountView()
    await screeningWrapper.find('.ni-row').trigger('click')
    expect(screeningWrapper.find('.sender-controls').exists()).toBe(false)
    const pills = screeningWrapper.findAll('.ni-reader-topbar .ni-reader-pill')
    // The label span only: the icon span carries a ligature name.
    expect(pills.map((pill) => pill.find('span:not([class])').text())).toEqual(['Accept', 'Block'])
    expect(pills[0].attributes('title')).toBe('Accept sender')
    expect(pills[1].attributes('title')).toBe('Block sender')
  })
})
