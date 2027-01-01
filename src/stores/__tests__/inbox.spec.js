import { scheduleEmail, smartSnoozeEmail } from '../snoozeActions'
import { IDBFactory } from 'fake-indexeddb'
import { createOfflineDb, setOfflineDb } from '../../lib/offlineDb'
import { readOfflineCache, writeOfflineCache } from '../../lib/offlineCache'
import { setActivePinia, createPinia } from 'pinia'
import { isProxy } from 'vue'
import { describe, beforeEach, afterEach, it, expect, vi } from 'vitest'
import { markRead } from '../bulkRead'
import { useInboxStore, mapEmailRow } from '../inbox'
import { mergeInboxPage } from '../inboxPage'
import { draftCommitmentReply } from '../commitmentReply'
import { setAuth0Client } from '../../auth0-client'
import { localToday } from '../../lib/localDate'
import {
  AI_API_URL,
  EMAILS_API_URL,
  SEARCH_API_URL,
  LABELS_API_URL,
  MESSAGES_API_URL,
  NOTIFICATIONS_API_URL,
  RECEIPTS_API_URL,
  SEND_API_URL,
  TASKS_API_URL,
} from '../../lib/apiWorkers'
import { useToastStore } from '../toasts'

beforeEach(() => {
  setActivePinia(createPinia())
  setAuth0Client({ getAccessTokenSilently: vi.fn().mockResolvedValue('test-access-token') })
})

afterEach(async () => {
  // Composer opening starts optional settings imports without awaiting them.
  // Settle those requests against this test's fixtures before restoring fetch.
  await vi.dynamicImportSettled()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Inbox Store', () => {
  describe('Message body cache', () => {
    const bodyResponse = (extra = {}) => ({
      ok: true,
      status: 200,
      json: async () => ({
        id: 'm1',
        body_html: '<p>hi</p>',
        body_text: 'hi',
        thread_id: 'thread-1',
        thread: [],
        attachments: [],
        ...extra,
      }),
    })

    it('stores fetched bodies as raw objects so a long thread is not deep-proxied', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(bodyResponse()))
      const store = useInboxStore()

      await store.fetchMessageBody('m1')

      expect(isProxy(store.messageBodies.get('m1'))).toBe(false)
      store.openEmailId = 'm1'
      expect(store.openEmailHtml).toBe('<p>hi</p>')
    })

    it('keeps getters reactive when a deferred calendar invite lands', async () => {
      const invite = { summary: 'Site visit', start: '2026-09-22T09:00:00Z' }
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url) =>
          String(url).includes('/calendar-invite')
            ? { ok: true, status: 200, json: async () => ({ calendar_invite: invite }) }
            : bodyResponse({ calendar_invite_pending: true }),
        ),
      )
      const store = useInboxStore()
      store.openEmailId = 'm1'

      await store.fetchMessageBody('m1')
      await vi.waitFor(() => expect(store.openEmailCalendarInvite).toEqual(invite))
      expect(isProxy(store.messageBodies.get('m1'))).toBe(false)
    })

    it('keeps the invitation a message carries and asks for it again on each open', async () => {
      const invitation = { id: 'invitation-1', response: null }
      const answered = { id: 'invitation-1', response: 'accepted' }
      const invites = [invitation, answered]
      const fetchMock = vi.fn(async (url) =>
        String(url).includes('/calendar-invite')
          ? {
              ok: true,
              status: 200,
              json: async () => ({ calendar_invite: null, calendar_invitation: invites.shift() }),
            }
          : bodyResponse({ calendar_invite_pending: true }),
      )
      vi.stubGlobal('fetch', fetchMock)
      const store = useInboxStore()
      store.openEmailId = 'm1'

      await store.fetchMessageBody('m1')
      await vi.waitFor(() => expect(store.openEmailCalendarInvitation).toEqual(invitation))

      // Answered on another device, or revised by the organiser, since: the
      // cached body is reused, the invitation is not.
      await store.fetchMessageBody('m1')
      await vi.waitFor(() => expect(store.openEmailCalendarInvitation).toEqual(answered))
      expect(
        fetchMock.mock.calls.filter(([url]) => !String(url).includes('/calendar-invite')),
      ).toHaveLength(1)
    })

    it('does not ask again for a message that turned out to carry no invitation', async () => {
      const fetchMock = vi.fn(async (url) =>
        String(url).includes('/calendar-invite')
          ? {
              ok: true,
              status: 200,
              json: async () => ({ calendar_invite: null, calendar_invitation: null }),
            }
          : bodyResponse({ calendar_invite_pending: true }),
      )
      vi.stubGlobal('fetch', fetchMock)
      const store = useInboxStore()
      store.openEmailId = 'm1'

      await store.fetchMessageBody('m1')
      await vi.waitFor(() =>
        expect(store.messageBodies.get('m1').calendarInvitePending).toBe(false),
      )
      await store.fetchMessageBody('m1')

      expect(store.openEmailCalendarInvitation).toBeNull()
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })
  })

  describe('Best-effort loaders expose loading and error state', () => {
    it('loadScheduledSends reports loading while in flight and an error on failure', async () => {
      let resolveFetch
      const fetchMock = vi.fn(() => new Promise((resolve) => (resolveFetch = resolve)))
      vi.stubGlobal('fetch', fetchMock)
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const store = useInboxStore()

      const load = store.loadScheduledSends()
      expect(store.isScheduledSendsLoading).toBe(true)
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
      resolveFetch({ ok: false, status: 500 })
      await load

      expect(store.isScheduledSendsLoading).toBe(false)
      expect(store.scheduledSendsError).toBeTruthy()
      expect(store.isScheduledSendsLoaded).toBe(false)

      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({ ok: true, json: async () => ({ scheduledSends: [] }) }),
      )
      await store.loadScheduledSends()
      expect(store.scheduledSendsError).toBeNull()
      expect(store.isScheduledSendsLoaded).toBe(true)
    })

    it('loadTasks reports loading while in flight and an error on failure', async () => {
      let resolveFetch
      const fetchMock = vi.fn(() => new Promise((resolve) => (resolveFetch = resolve)))
      vi.stubGlobal('fetch', fetchMock)
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const store = useInboxStore()

      const load = store.loadTasks()
      expect(store.isTasksLoading).toBe(true)
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
      resolveFetch({ ok: false, status: 500 })
      await load

      expect(store.isTasksLoading).toBe(false)
      expect(store.tasksError).toBeTruthy()

      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({ ok: true, json: async () => ({ tasks: [] }) }),
      )
      await store.loadTasks({ force: true })
      expect(store.tasksError).toBeNull()
    })
  })

  describe('Thread muting', () => {
    it.each([true, false])(
      'updates every cached message in the same thread to muted=%s',
      async (muted) => {
        const store = useInboxStore()
        store.messageBodies.set('first', { threadId: 'thread-1', threadMuted: !muted })
        store.messageBodies.set('reply', { threadId: 'thread-1', threadMuted: !muted })
        store.messageBodies.set('other', { threadId: 'thread-2', threadMuted: !muted })
        const fetchMock = vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ thread: { id: 'thread-1', is_muted: muted } }),
        })
        vi.stubGlobal('fetch', fetchMock)

        await store.setThreadMuted('reply', muted)

        expect(fetchMock).toHaveBeenCalledWith(
          `${MESSAGES_API_URL}/messages`,
          expect.objectContaining({
            method: 'POST',
            body: JSON.stringify({ id: 'reply', action: muted ? 'mute_thread' : 'unmute_thread' }),
          }),
        )
        expect(store.messageBodies.get('first').threadMuted).toBe(muted)
        expect(store.messageBodies.get('reply').threadMuted).toBe(muted)
        expect(store.messageBodies.get('other').threadMuted).toBe(!muted)
        expect(store.mutingThreadIds.size).toBe(0)
      },
    )

    it('keeps the existing mute status and reports a failed save', async () => {
      const store = useInboxStore()
      store.messageBodies.set('first', { threadId: 'thread-1', threadMuted: false })
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const notify = vi.spyOn(useToastStore(), 'notify')
      await store.setThreadMuted('first', true)
      expect(store.messageBodies.get('first').threadMuted).toBe(false)
      expect(store.mutingThreadIds.size).toBe(0)
      expect(notify).toHaveBeenCalledWith(expect.stringContaining('Could not change'), 'error')
    })

    it('ignores repeat toggles while the thread is being saved', async () => {
      const store = useInboxStore()
      store.messageBodies.set('first', { threadId: 'thread-1', threadMuted: false })
      store.mutingThreadIds.add('thread-1')
      const fetchMock = vi.fn()
      vi.stubGlobal('fetch', fetchMock)
      await store.setThreadMuted('first', true)
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('loads persisted mute status when a message is opened in a fresh session', async () => {
      const store = useInboxStore()
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ thread_id: 'thread-1', thread_muted: true, body_text: 'Reply' }),
        }),
      )
      await store.fetchMessageBody('fresh')
      expect(store.messageBodies.get('fresh')).toMatchObject({
        threadId: 'thread-1',
        threadMuted: true,
      })
    })
  })

  describe('Draft autosave', () => {
    const DRAFT_ID = 'draft-1'

    function armComposer(store) {
      store.isComposerActive = true
      store.composerTo = 'someone@example.com'
      store.composerSubject = 'Hello'
      store.composerTextArea = 'Checking in.'
    }

    function stubDraftFetch({ status = 201, id = DRAFT_ID } = {}) {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: status < 400,
        status,
        json: async () => ({ draft: { id, updatedAt: '2026-09-03T10:00:00Z' } }),
      })
      vi.stubGlobal('fetch', fetchMock)
      return fetchMock
    }

    it('creates the row on the first save and updates the same one after', async () => {
      const fetchMock = stubDraftFetch()
      const store = useInboxStore()
      armComposer(store)

      await store.saveComposerDraft()
      expect(fetchMock.mock.calls[0][1].method).toBe('POST')
      expect(store.composerDraftId).toBe(DRAFT_ID)

      await store.saveComposerDraft()
      const [url, options] = fetchMock.mock.calls[1]
      expect(options.method).toBe('PATCH')
      expect(url).toContain(`/drafts/${DRAFT_ID}`)
    })

    it('sends attachment ids rather than attachment objects', async () => {
      const fetchMock = stubDraftFetch()
      const store = useInboxStore()
      armComposer(store)
      store.composerAttachments = [{ id: 'att-1', filename: 'plan.pdf', source: 'upload' }]

      await store.saveComposerDraft()

      expect(JSON.parse(fetchMock.mock.calls[0][1].body).attachmentIds).toEqual(['att-1'])
    })

    it('starts a fresh row when the draft was deleted elsewhere', async () => {
      // Another tab (or the Drafts view) removed it; resurrecting a dead id
      // would silently drop everything typed since.
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({}) })
        .mockResolvedValueOnce({
          ok: true,
          status: 201,
          json: async () => ({ draft: { id: 'draft-2' } }),
        })
      vi.stubGlobal('fetch', fetchMock)
      const store = useInboxStore()
      armComposer(store)
      store.composerDraftId = DRAFT_ID

      await store.saveComposerDraft()

      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(fetchMock.mock.calls[1][1].method).toBe('POST')
      expect(store.composerDraftId).toBe('draft-2')
    })

    it('keeps the draft through the undo window and deletes it only once sent', async () => {
      vi.useFakeTimers()
      const fetchMock = vi
        .fn()
        .mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: 'msg-1' }) })
      vi.stubGlobal('fetch', fetchMock)
      const store = useInboxStore()
      armComposer(store)
      store.composerDraftId = DRAFT_ID

      store.sendEmail()
      // Still recoverable: nothing has gone out yet.
      expect(fetchMock).not.toHaveBeenCalled()
      expect(store.pendingSend.draftId).toBe(DRAFT_ID)

      store.undoPendingSend()
      expect(store.composerDraftId).toBe(DRAFT_ID)
      expect(fetchMock).not.toHaveBeenCalled()

      store.sendEmail()
      await vi.advanceTimersByTimeAsync(5000)
      await vi.waitFor(() => {
        const deleted = fetchMock.mock.calls.find(([, options]) => options?.method === 'DELETE')
        expect(deleted?.[0]).toContain(`/drafts/${DRAFT_ID}`)
      })
      vi.useRealTimers()
    })

    it('keeps the draft when the send fails', async () => {
      vi.useFakeTimers()
      const fetchMock = vi.fn().mockRejectedValue(new Error('network down'))
      vi.stubGlobal('fetch', fetchMock)
      const store = useInboxStore()
      armComposer(store)
      store.composerDraftId = DRAFT_ID

      store.sendEmail()
      await vi.advanceTimersByTimeAsync(5000)

      expect(store.composerDraftId).toBe(DRAFT_ID)
      expect(fetchMock.mock.calls.some(([, options]) => options?.method === 'DELETE')).toBe(false)
      vi.useRealTimers()
    })

    it('does not attach a slow upload to the next message the user starts', async () => {
      // Devin review: closing one message and starting another during an
      // upload let the old file land on the new message.
      const store = useInboxStore()
      store.isComposerActive = true
      store.userId = 'user-1'
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 204,
        json: async () => ({ contacts: [] }),
      })
      vi.stubGlobal('fetch', fetchMock)
      vi.spyOn(store, 'uploadAttachmentFiles').mockImplementation(async () => {
        // The composer is closed and reopened while the upload is in flight.
        store.closeComposer({ save: false })
        store.openComposer()
        return [{ id: 'att-late', filename: 'slow.pdf', source: 'upload' }]
      })

      await store.attachComposerFiles([{ name: 'slow.pdf', size: 10 }])

      expect(store.composerAttachments).toEqual([])
      // Orphaned bytes are reclaimed rather than left for the sweep. The
      // discard is deliberately not awaited by the caller, so wait for it.
      await vi.waitFor(() => {
        const deleted = fetchMock.mock.calls.find(([, options]) => options?.method === 'DELETE')
        expect(deleted?.[0]).toContain('att-late')
      })
    })

    it('does not let a save that was in flight claim a later session', async () => {
      const store = useInboxStore()
      armComposer(store)
      vi.spyOn(store, 'persistDraft').mockImplementation(async () => {
        // A send takes the draft while this save is still in flight.
        store.consumeComposerDraft()
        return 'draft-from-old-session'
      })

      await store.saveComposerDraft()

      expect(store.composerDraftId).toBeNull()
    })

    it('serializes overlapping saves so one composer cannot create two rows', async () => {
      const store = useInboxStore()
      armComposer(store)
      let creates = 0
      vi.spyOn(store, 'persistDraft').mockImplementation(async (draftId) => {
        if (!draftId) creates += 1
        return DRAFT_ID
      })

      // The debounce firing and a flush-on-close, overlapping.
      await Promise.all([store.saveComposerDraft(), store.saveComposerDraft()])

      expect(creates).toBe(1)
      expect(store.composerDraftId).toBe(DRAFT_ID)
    })

    it('flushes the draft it is replacing before opening another', async () => {
      const store = useInboxStore()
      armComposer(store)
      store.composerDraftId = DRAFT_ID
      const saved = []
      vi.spyOn(store, 'persistDraft').mockImplementation(async (draftId, draft) => {
        saved.push({ draftId, text: draft.text })
        return draftId ?? 'draft-2'
      })

      await store.openDraft({ id: 'draft-2', to: 'x@y.com', subject: 'Other', text: 'Other body' })

      // The outgoing draft's last edits reached the server, against its own row.
      expect(saved).toEqual([{ draftId: DRAFT_ID, text: 'Checking in.' }])
      expect(store.composerDraftId).toBe('draft-2')
      expect(store.composerTextArea).toBe('Other body')
    })

    it('reopens a saved draft into the composer and keeps writing to that row', () => {
      const store = useInboxStore()

      store.openDraft({
        id: DRAFT_ID,
        to: 'a@b.com',
        subject: 'Half written',
        text: 'Body',
        html: '<p>Body</p>',
        attachments: [{ id: 'att-1', filename: 'plan.pdf' }],
      })

      expect(store.isComposerActive).toBe(true)
      expect(store.composerTo).toBe('a@b.com')
      expect(store.composerAttachments).toHaveLength(1)
      expect(store.composerDraftId).toBe(DRAFT_ID)
    })

    it('lists a draft as soon as its first save lands, so the sidebar folder can appear', async () => {
      stubDraftFetch()
      const store = useInboxStore()
      expect(store.draftCount).toBe(0)
      armComposer(store)

      await store.saveComposerDraft()
      expect(store.draftCount).toBe(1)
      expect(store.drafts[0]).toMatchObject({
        id: DRAFT_ID,
        to: 'someone@example.com',
        subject: 'Hello',
        text: 'Checking in.',
        updatedAt: '2026-09-03T10:00:00Z',
      })

      // Later saves rewrite the same entry rather than adding another.
      store.composerSubject = 'Hello again'
      await store.saveComposerDraft()
      expect(store.draftCount).toBe(1)
      expect(store.drafts[0].subject).toBe('Hello again')
    })

    it('drops a draft from the list once a save empties it', async () => {
      // The worker answers an emptying PATCH with 204: the row is gone.
      stubDraftFetch({ status: 204 })
      const store = useInboxStore()
      store.drafts = [{ id: DRAFT_ID, subject: 'Hello' }]
      store.isComposerActive = true
      store.composerDraftId = DRAFT_ID

      await store.saveComposerDraft()

      expect(store.composerDraftId).toBeNull()
      expect(store.draftCount).toBe(0)
    })

    it('forgets a draft that was deleted elsewhere before starting its fresh row', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({}) })
        .mockResolvedValueOnce({
          ok: true,
          status: 201,
          json: async () => ({ draft: { id: 'draft-2', updatedAt: '2026-09-03T10:01:00Z' } }),
        })
      vi.stubGlobal('fetch', fetchMock)
      const store = useInboxStore()
      store.drafts = [{ id: DRAFT_ID, subject: 'Hello' }]
      armComposer(store)
      store.composerDraftId = DRAFT_ID

      await store.saveComposerDraft()

      expect(store.drafts.map((draft) => draft.id)).toEqual(['draft-2'])
    })

    it('discarding a draft removes it from the list', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 204 }))
      const store = useInboxStore()
      store.drafts = [{ id: DRAFT_ID }, { id: 'draft-2' }]

      await store.discardDraft(DRAFT_ID)

      expect(store.drafts.map((draft) => draft.id)).toEqual(['draft-2'])
      expect(store.draftCount).toBe(1)
    })

    it('loads drafts quietly for the sidebar and only toasts when asked to', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const store = useInboxStore()
      const notify = vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})

      await store.loadDrafts({ silent: true })
      expect(notify).not.toHaveBeenCalled()

      await store.loadDrafts()
      expect(notify).toHaveBeenCalledWith('Could not load your drafts.', 'error')
    })

    it('shares one in-flight drafts request and skips a refetch inside the freshness window', async () => {
      // The reader requests drafts on every open and the Realtime refresh on
      // every ping; without a freshness window that is a full collection
      // fetch per email read.
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ drafts: [{ id: 'd1' }] }),
      })
      vi.stubGlobal('fetch', fetchMock)
      const store = useInboxStore()

      await Promise.all([store.loadDrafts({ silent: true }), store.loadDrafts({ silent: true })])
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(store.drafts.map((draft) => draft.id)).toEqual(['d1'])

      await store.loadDrafts({ silent: true })
      expect(fetchMock).toHaveBeenCalledTimes(1)

      await store.loadDrafts({ force: true })
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('refetches drafts once the freshness window has passed', async () => {
      vi.useFakeTimers()
      try {
        const fetchMock = vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: async () => ({ drafts: [] }),
        })
        vi.stubGlobal('fetch', fetchMock)
        const store = useInboxStore()

        await store.loadDrafts({ silent: true })
        vi.setSystemTime(Date.now() + 31_000)
        await store.loadDrafts({ silent: true })

        expect(fetchMock).toHaveBeenCalledTimes(2)
      } finally {
        vi.useRealTimers()
      }
    })

    it('replays saves that landed while the drafts list was loading', async () => {
      // Sign-in bootstraps the list while the user has already started
      // typing; the GET's snapshot predates the autosave that followed it.
      let resolveList
      const listResponse = new Promise((resolve) => {
        resolveList = resolve
      })
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url, options = {}) => {
          if (options.method === 'POST') {
            return {
              ok: true,
              status: 201,
              json: async () => ({ draft: { id: DRAFT_ID, updatedAt: '2026-09-03T10:00:00Z' } }),
            }
          }
          await listResponse
          return { ok: true, status: 200, json: async () => ({ drafts: [{ id: 'older' }] }) }
        }),
      )
      const store = useInboxStore()
      const load = store.loadDrafts({ silent: true })
      armComposer(store)
      await store.saveComposerDraft()
      expect(store.draftCount).toBe(1)

      resolveList()
      await load

      expect(store.drafts.map((draft) => draft.id)).toEqual([DRAFT_ID, 'older'])
    })

    it('puts a draft back when deleting it fails', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const store = useInboxStore()
      const notify = vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})
      store.drafts = [{ id: 'first' }, { id: DRAFT_ID }, { id: 'third' }]

      const discard = store.discardDraft(DRAFT_ID)
      expect(store.draftCount).toBe(2)
      await discard

      expect(store.drafts.map((draft) => draft.id)).toEqual(['first', DRAFT_ID, 'third'])
      expect(notify).toHaveBeenCalledWith('Could not delete the draft.', 'error')
    })

    it('hands a row created after the send began to that send', async () => {
      vi.useFakeTimers()
      const fetchMock = vi
        .fn()
        .mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: 'msg-1' }) })
      vi.stubGlobal('fetch', fetchMock)
      const store = useInboxStore()
      armComposer(store)
      let finishSave
      const saved = new Promise((resolve) => {
        finishSave = () => resolve(DRAFT_ID)
      })
      vi.spyOn(store, 'persistDraft').mockImplementation(() => saved)
      const save = store.saveComposerDraft()

      // Send clicked while that first POST is still in flight: no id yet.
      const send = store.sendEmail()
      expect(store.pendingSend.draftId).toBeNull()

      finishSave()
      await save
      await send
      expect(store.pendingSend.draftId).toBe(DRAFT_ID)
      expect(store.composerDraftId).toBeNull()

      await vi.advanceTimersByTimeAsync(5000)
      const deleted = fetchMock.mock.calls.find(([, options]) => options?.method === 'DELETE')
      expect(deleted[0]).toContain(`/drafts/${DRAFT_ID}`)
      vi.useRealTimers()
    })

    it('returns a late row to the composer when the send is undone first', async () => {
      const store = useInboxStore()
      armComposer(store)
      let finishSave
      const saved = new Promise((resolve) => {
        finishSave = () => resolve(DRAFT_ID)
      })
      vi.spyOn(store, 'persistDraft').mockImplementation(() => saved)
      const save = store.saveComposerDraft()
      const send = store.sendEmail()
      store.undoPendingSend()
      expect(store.composerDraftId).toBeNull()

      finishSave()
      await save
      await send

      expect(store.isComposerActive).toBe(true)
      expect(store.composerDraftId).toBe(DRAFT_ID)
    })

    it('waits for an in-flight first save before scheduling a send', async () => {
      const calls = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url, options = {}) => {
          calls.push([url, options.method ?? 'GET'])
          return {
            ok: true,
            status: 200,
            json: async () => ({ scheduledSend: { id: 'sched-1' } }),
          }
        }),
      )
      const store = useInboxStore()
      vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})
      armComposer(store)
      let finishSave
      const saved = new Promise((resolve) => {
        finishSave = () => resolve(DRAFT_ID)
      })
      vi.spyOn(store, 'persistDraft').mockImplementation(() => saved)
      const save = store.saveComposerDraft()
      // Let the queued autosave start before handing off its in-flight row.
      await vi.waitFor(() => expect(store.persistDraft).toHaveBeenCalled())
      const later = store.sendEmailLater('2026-09-04T09:00:00Z', 'tomorrow')
      try {
        await Promise.resolve()
        expect(calls).toEqual([])
      } finally {
        // A failed assertion must not leave the shared autosave queue blocked.
        finishSave()
        await save
        await later
      }

      expect(calls.map(([, method]) => method)).toEqual(['POST', 'DELETE'])
      expect(calls[1][0]).toContain(`/drafts/${DRAFT_ID}`)
    })

    it('does not autosave a composer that has already closed', async () => {
      const fetchMock = stubDraftFetch()
      const store = useInboxStore()
      armComposer(store)
      store.isComposerActive = false

      await store.saveComposerDraft()

      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('saves what was written when closing behind a save still in flight', async () => {
      const store = useInboxStore()
      vi.spyOn(store, 'loadContacts').mockResolvedValue()
      armComposer(store)
      const saved = []
      let finishFirst
      vi.spyOn(store, 'persistDraft').mockImplementation((draftId, draft) => {
        saved.push({ draftId, text: draft.text, subject: draft.subject })
        if (saved.length === 1) {
          return new Promise((resolve) => {
            finishFirst = () => resolve(DRAFT_ID)
          })
        }
        return Promise.resolve(draftId ?? 'unexpected-new-row')
      })

      const first = store.saveComposerDraft()
      await vi.waitFor(() => expect(saved).toHaveLength(1))
      store.composerTextArea = 'Checking in, with the last words typed.'
      store.closeComposer()
      // Something else opens before the queued close save runs.
      store.openComposer()
      finishFirst()
      await first
      await vi.waitFor(() => expect(saved).toHaveLength(2))

      // The close save wrote the closed message's last edits to its own row,
      // and gave that row to nothing on screen now.
      expect(saved[1]).toEqual({
        draftId: DRAFT_ID,
        text: 'Checking in, with the last words typed.',
        subject: 'Hello',
      })
      expect(store.composerDraftId).toBeNull()
    })

    it('drops a close save queued before the account changed', async () => {
      const store = useInboxStore()
      store.composeOwnerSub = 'user-a'
      armComposer(store)
      const persist = vi.spyOn(store, 'persistDraft').mockResolvedValue(DRAFT_ID)
      let finishFirst
      persist.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishFirst = () => resolve(DRAFT_ID)
          }),
      )

      const first = store.saveComposerDraft()
      await vi.waitFor(() => expect(persist).toHaveBeenCalledTimes(1))
      store.closeComposer()
      store.setComposeOwner('user-b')
      finishFirst()
      await first
      await Promise.resolve()

      expect(persist).toHaveBeenCalledTimes(1)
    })
  })

  it('loads emails from the API and maps them for the inbox list', async () => {
    const sentAt = new Date()
    sentAt.setHours(10, 4, 0, 0)
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          emails: [
            {
              id: 'abc-123',
              from_name: 'City Construction',
              from_address: 'updates@cityconstruction.com',
              subject: 'Revised Floor Plan',
              snippet: 'Hi Allister, following up...',
              sent_at: sentAt.toISOString(),
              is_unread: true,
              is_starred: false,
              has_ai_summary: true,
              follow_up_at: '2026-08-20T09:00:00.000Z',
            },
          ],
        }),
      }),
    )

    const store = useInboxStore()
    await store.loadEmails()

    expect(fetch).toHaveBeenCalledWith(`${EMAILS_API_URL}/emails?limit=50`, {
      headers: { Authorization: 'Bearer test-access-token' },
      signal: expect.any(AbortSignal),
    })
    expect(store.traditionalEmails).toEqual([
      {
        id: 'abc-123',
        sender: 'City Construction',
        address: 'updates@cityconstruction.com',
        isSent: false,
        isSpam: false,
        isPriority: false,
        isArchived: false,
        screeningStatus: 'allowed',
        to: null,
        recipients: { to: [], cc: [] },
        subject: 'Revised Floor Plan',
        snippet: 'Hi Allister, following up...',
        preview: 'Hi Allister, following up...',
        body: undefined,
        sentAt: sentAt.toISOString(),
        date: '10:04 am',
        unread: true,
        starred: false,
        scheduledFor: null,
        smartSnooze: null,
        followUpAt: '2026-08-20T09:00:00.000Z',
        expiresAt: null,
        readAt: null,
        readCount: 0,
        hasHtml: false,
        hasAiSummary: true,
        hasAttachments: false,
        labels: [],
        category: null,
      },
    ])
    expect(store.unreadInboxCount).toBe(1)
    expect(store.isInboxLoaded).toBe(true)
    expect(store.isRefreshing).toBe(false)
  })

  it('loads lightweight inbox state without populating the mailbox list', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ unreadCount: 9, userId: 'user-1' }),
    })
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()

    await store.loadInboxState()
    await store.loadInboxState()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(`${EMAILS_API_URL}/emails/state`, {
      headers: { Authorization: 'Bearer test-access-token' },
      signal: expect.any(AbortSignal),
    })
    expect(store.unreadInboxCount).toBe(9)
    expect(store.userId).toBe('user-1')
    expect(store.traditionalEmails).toEqual([])
    expect(store.isInboxStateLoaded).toBe(true)
    expect(store.isInboxLoaded).toBe(false)
  })

  it('shows the Scheduled folder from the bootstrap count until the queue is loaded', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ unreadCount: 0, scheduledCount: 2, userId: 'user-1' }),
    })
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()

    await store.loadInboxState()
    expect(store.scheduledSendCount).toBe(2)
    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain(`${SEND_API_URL}/send/scheduled`)

    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ scheduledSends: [{ id: 'sched-1' }] }),
    })
    await store.loadScheduledSends()
    expect(store.scheduledSendCount).toBe(1)
  })

  it('takes the Scheduled count from the first inbox page too', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ emails: [], nextCursor: null, unreadCount: 0, scheduledCount: 3 }),
      }),
    )
    const store = useInboxStore()

    await store.loadEmails()

    expect(store.scheduledSendCount).toBe(3)
  })

  it('loads labels and categories once, refetching only when forced', async () => {
    const fetchMock = vi.fn(async (url) => ({
      ok: true,
      json: async () =>
        String(url).split('?')[0].endsWith('/categories')
          ? { categories: [{ id: 'c1' }] }
          : { labels: [{ id: 'l1' }] },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()

    await store.loadLabels()
    await store.loadLabels()
    await store.loadCategories()
    await store.loadCategories()
    expect(fetchMock).toHaveBeenCalledTimes(2)

    await store.loadLabels({ force: true })
    await store.loadCategories({ force: true })
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(store.labels).toEqual([{ id: 'l1' }])
    expect(store.categories).toEqual([{ id: 'c1' }])
  })

  // The shell loads both palettes at boot and Settings asks again as it
  // mounts, before the first answers are back.
  it.each([
    ['labels', 'loadLabels', '/labels'],
    ['categories', 'loadCategories', '/categories'],
  ])('shares one %s request between concurrent loads', async (key, load, path) => {
    const answers = []
    const fetchMock = vi.fn(() => new Promise((resolve) => answers.push(resolve)))
    vi.stubGlobal('fetch', fetchMock)
    const respond = (rows) => answers.shift()({ ok: true, json: async () => ({ [key]: rows }) })
    const store = useInboxStore()

    const first = store[load]()
    const second = store[load]()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    expect(String(fetchMock.mock.calls[0][0]).split('?')[0].endsWith(path)).toBe(true)

    // A forced reload wants data newer than the request already on its way,
    // so it waits for that one and then asks again.
    const forced = store[load]({ force: true })
    await Promise.resolve()
    expect(fetchMock).toHaveBeenCalledOnce()

    respond([{ id: 'stale' }])
    await Promise.all([first, second])
    expect(store[key]).toEqual([{ id: 'stale' }])
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    respond([{ id: 'fresh' }])
    await forced
    expect(store[key]).toEqual([{ id: 'fresh' }])
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['labels', 'loadLabels'],
    ['categories', 'loadCategories'],
  ])('does not join a %s request sent for the previous account', async (key, load) => {
    const answers = []
    const fetchMock = vi.fn(() => new Promise((resolve) => answers.push(resolve)))
    vi.stubGlobal('fetch', fetchMock)
    const respond = (rows) => answers.shift()({ ok: true, json: async () => ({ [key]: rows }) })
    const store = useInboxStore()
    store.setComposeOwner('alice')

    const alice = store[load]()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    store.setComposeOwner('bob')
    const bob = store[load]()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))

    respond([{ id: 'alice-private' }])
    respond([{ id: 'bob-own' }])
    await Promise.all([alice, bob])
    expect(store[key]).toEqual([{ id: 'bob-own' }])
  })

  it('uses the server unread count and cursor when provided', async () => {
    const row = (id) => ({
      id,
      from_name: 'Sender',
      from_address: 's@example.com',
      subject: `Subject ${id}`,
      snippet: '',
      body_text: '',
      sent_at: new Date().toISOString(),
      is_unread: false,
      is_starred: false,
    })
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            emails: [row('a')],
            nextCursor: '2026-07-01T00:00:00Z|11111111-1111-1111-1111-111111111111',
            unreadCount: 42,
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ emails: [row('b')], nextCursor: null, unreadCount: 42 }),
        }),
    )

    const store = useInboxStore()
    await store.loadEmails()
    expect(store.unreadInboxCount).toBe(42)
    expect(store.hasMoreEmails).toBe(true)

    await store.loadMoreEmails()
    expect(fetch).toHaveBeenLastCalledWith(
      `${EMAILS_API_URL}/emails?limit=50&before=2026-07-01T00%3A00%3A00Z%7C11111111-1111-1111-1111-111111111111`,
      { headers: { Authorization: 'Bearer test-access-token' }, signal: expect.any(AbortSignal) },
    )
    expect(store.traditionalEmails.map((e) => e.id)).toEqual(['a', 'b'])
    expect(store.hasMoreEmails).toBe(false)

    // No cursor left: loadMoreEmails is a no-op.
    await store.loadMoreEmails()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('loadMoreEmails skips rows a refresh already put in the list', async () => {
    const row = (id) => ({
      id,
      from_name: 'Sender',
      from_address: 's@example.com',
      subject: `Subject ${id}`,
      snippet: '',
      body_text: '',
      sent_at: new Date().toISOString(),
      is_unread: false,
      is_starred: false,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ emails: [row('b'), row('c')], nextCursor: null }),
      }),
    )
    const store = useInboxStore()
    store.traditionalEmails = [mapEmailRow(row('a')), mapEmailRow(row('b'))]
    store.emailsCursor = 'cursor-1'

    await store.loadMoreEmails()

    expect(store.traditionalEmails.map((e) => e.id)).toEqual(['a', 'b', 'c'])
  })

  it('refreshSenderMail does not leave a stranded page load refreshing', async () => {
    const fetchMock = vi.fn(() => new Promise(() => {}))
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()
    vi.spyOn(store, 'refreshInbox').mockResolvedValue()
    store.isInboxLoaded = true
    store.traditionalEmails = [{ id: 'a' }]
    store.emailsCursor = 'cursor-1'

    store.loadMoreEmails()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    await store.refreshSenderMail()

    expect(store.isRefreshing).toBe(false)
    // The next scroll can page again instead of returning early forever.
    store.loadMoreEmails()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
  })

  it('refreshSenderMail reruns a first inbox load it stranded', async () => {
    const row = {
      id: 'a',
      from_name: 'Sender',
      from_address: 's@example.com',
      subject: 'Subject a',
      snippet: '',
      body_text: '',
      sent_at: new Date().toISOString(),
      is_unread: false,
      is_starred: false,
    }
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValue({ ok: true, json: async () => ({ emails: [row], nextCursor: null }) })
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()
    vi.spyOn(store, 'refreshInbox').mockResolvedValue()

    store.loadEmails()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    await store.refreshSenderMail()

    expect(store.isInboxLoaded).toBe(true)
    expect(store.isRefreshing).toBe(false)
    expect(store.traditionalEmails.map((e) => e.id)).toEqual(['a'])
  })

  it('mergeInboxPage reuses existing row objects and keeps extra pages', () => {
    const existingA = { id: 'a', starred: true, unread: false, subject: 'old a' }
    const existingB = { id: 'b', starred: false, unread: true, subject: 'old b' }
    const incoming = [
      { id: 'z', starred: false, unread: true, subject: 'new z' },
      { id: 'a', starred: false, unread: true, subject: 'new a' },
    ]
    const pendingStarIds = new Set(['a'])
    const pendingUnreadIds = new Set(['a'])

    const merged = mergeInboxPage(
      [existingA, existingB],
      incoming,
      pendingStarIds,
      pendingUnreadIds,
    )

    expect(merged.map((email) => email.id)).toEqual(['z', 'a', 'b'])
    expect(merged[1]).toBe(existingA)
    expect(existingA.subject).toBe('new a')
    expect(existingA.starred).toBe(true)
    expect(existingA.unread).toBe(false)
    expect(merged[2]).toBe(existingB)
  })

  it('mergeInboxPage drops rows the refreshed page no longer lists', () => {
    const rows = ['a', 'b', 'c', 'd'].map((id) => ({ id, starred: false, unread: false }))
    // b was marked Done elsewhere; d lies past the refreshed page.
    const merged = mergeInboxPage(rows, [
      { id: 'a', starred: false, unread: false },
      { id: 'c', starred: false, unread: false },
    ])
    expect(merged.map((email) => email.id)).toEqual(['a', 'c', 'd'])

    // A page with no cursor is the whole inbox, so nothing held survives it.
    const complete = mergeInboxPage(
      rows,
      [{ id: 'a', starred: false, unread: false }],
      null,
      null,
      {
        complete: true,
      },
    )
    expect(complete.map((email) => email.id)).toEqual(['a'])
  })

  it('mergeInboxPage keeps the open row a partial page skips, but not a complete one', () => {
    const rows = ['old', 'a', 'b'].map((id) => ({ id, starred: false, unread: false }))
    const page = [{ id: 'a', starred: false, unread: false }]
    expect(mergeInboxPage(rows, page, null, null, { keepId: 'old' }).map((e) => e.id)).toEqual([
      'a',
      'old',
      'b',
    ])
    expect(
      mergeInboxPage(rows, page, null, null, { keepId: 'old', complete: true }).map((e) => e.id),
    ).toEqual(['a'])
  })

  it('keeps linked mail read across a stale first page and rolls back a failed write', async () => {
    const store = useInboxStore()
    const sent = { id: 'm1', sent_at: new Date().toISOString(), is_unread: true }
    const patch = Promise.withResolvers()
    const page = Promise.withResolvers()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(store, 'fetchMessageBody').mockResolvedValue(null)
    vi.spyOn(store, 'ensureThreadSummary').mockResolvedValue(null)
    vi.spyOn(store, 'fetchEmailPage').mockReturnValue(page.promise)
    const write = vi.spyOn(store, 'updateMessage').mockReturnValue(patch.promise)

    store.openReader(mapEmailRow(sent), { linked: true })
    const load = store.loadEmails()
    page.resolve({ emails: [sent], unreadCount: 6 })
    await load
    expect(store.openEmail.unread).toBe(false)
    expect(store.traditionalEmails[0].unread).toBe(false)
    expect(store.unreadInboxCount).toBe(5)
    expect(write).toHaveBeenCalledTimes(1)

    patch.reject(new Error('Read failed'))
    await vi.waitFor(() => expect(store.openEmail.unread).toBe(true))
    expect(store.unreadInboxCount).toBe(6)
  })

  it('keeps a later mark-unread when clearing search reloads the linked message', async () => {
    const store = useInboxStore()
    const row = { id: 'm1', sent_at: new Date().toISOString(), is_unread: true }
    vi.spyOn(store, 'fetchMessageBody').mockResolvedValue(null)
    vi.spyOn(store, 'ensureThreadSummary').mockResolvedValue(null)
    vi.spyOn(store, 'updateMessage').mockResolvedValue({})
    vi.spyOn(store, 'fetchEmailPage').mockResolvedValue({ emails: [row], unreadCount: 6 })

    store.openReader(mapEmailRow(row), { linked: true })
    await store.loadEmails()
    await store.setUnread(store.openEmail, true)
    store.activeSearchQuery = 'refund'
    await store.clearSearch()

    expect(store.openEmail.unread).toBe(true)
    expect(store.unreadInboxCount).toBe(6)
  })

  it('keeps a read that finished after the inbox request started but before its response', async () => {
    const store = useInboxStore()
    const row = { id: 'm1', sent_at: new Date().toISOString(), is_unread: true }
    const page = Promise.withResolvers()
    vi.spyOn(store, 'fetchEmailPage').mockReturnValue(page.promise)
    vi.spyOn(store, 'updateMessage').mockResolvedValue({})
    const load = store.loadEmails()
    await store.setUnread(mapEmailRow(row), false)
    page.resolve({ emails: [row], unreadCount: 6 })
    await load
    expect(store.traditionalEmails[0].unread).toBe(false)
    expect(store.unreadInboxCount).toBe(5)
  })

  it('respects a read change from elsewhere when reloading a linked message', async () => {
    const store = useInboxStore()
    const row = { id: 'm1', sent_at: new Date().toISOString(), is_unread: true }
    vi.spyOn(store, 'fetchMessageBody').mockResolvedValue(null)
    vi.spyOn(store, 'ensureThreadSummary').mockResolvedValue(null)
    vi.spyOn(store, 'updateMessage').mockResolvedValue({})
    vi.spyOn(store, 'fetchEmailPage').mockResolvedValue({ emails: [row], unreadCount: 6 })

    store.openReader(mapEmailRow(row), { linked: true })
    await store.setUnread(store.openEmail, false)
    await store.loadEmails()
    expect(store.openEmail.unread).toBe(true)
    expect(store.unreadInboxCount).toBe(6)
  })

  it('does not increase the unread badge when a failed read only joined through Load More', async () => {
    const store = useInboxStore()
    const row = { id: 'older', sent_at: new Date().toISOString(), is_unread: true }
    const patch = Promise.withResolvers()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(store, 'updateMessage').mockReturnValue(patch.promise)
    vi.spyOn(store, 'fetchEmailPage').mockResolvedValue({ emails: [row] })
    store.unreadInboxCount = 6
    store.emailsCursor = 'more'
    const read = store.setUnread(mapEmailRow(row), false)
    await store.loadMoreEmails()
    expect(store.unreadInboxCount).toBe(6)
    patch.reject(new Error('Read failed'))
    await read
    expect(store.traditionalEmails[0].unread).toBe(true)
    expect(store.unreadInboxCount).toBe(6)
  })

  it('refreshInboxEmails keeps an older email opened from search open', async () => {
    const listRow = (id) => ({
      id,
      from_name: 'Sender',
      from_address: 's@example.com',
      subject: `Subject ${id}`,
      snippet: '',
      body_text: '',
      sent_at: new Date().toISOString(),
      is_unread: false,
      is_starred: false,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          emails: [listRow('new'), listRow('a')],
          nextCursor: 'more',
          unreadCount: 0,
          message: {},
        }),
      }),
    )
    const store = useInboxStore()
    store.traditionalEmails = [
      { id: 'a', unread: false, labels: [] },
      { id: 'b', unread: false, labels: [] },
    ]
    store.isInboxLoaded = true
    store.openEmailFromSearch(listRow('older'))

    await store.refreshInboxEmails()

    expect(store.traditionalEmails.map((email) => email.id)).toEqual(['new', 'a', 'older', 'b'])
    expect(store.openEmail?.id).toBe('older')
  })

  it('refreshInboxEmails removes a row archived elsewhere', async () => {
    const listRow = (id) => ({
      id,
      from_name: 'Sender',
      from_address: 's@example.com',
      subject: `Subject ${id}`,
      snippet: '',
      body_text: '',
      sent_at: new Date().toISOString(),
      is_unread: false,
      is_starred: false,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ emails: [listRow('a')], nextCursor: null, unreadCount: 0 }),
      }),
    )
    const store = useInboxStore()
    store.traditionalEmails = [
      { id: 'a', unread: false, labels: [] },
      { id: 'b', unread: false, labels: [] },
    ]
    store.emailsCursor = 'stale-cursor'
    store.hasMoreEmails = true
    store.isInboxLoaded = true

    await store.refreshInboxEmails()

    expect(store.traditionalEmails.map((email) => email.id)).toEqual(['a'])
    expect(store.emailsCursor).toBeNull()
    expect(store.hasMoreEmails).toBe(false)
  })

  it('mergeInboxPage keeps label, recipient and category references when a refresh returns identical data', () => {
    // Every Realtime ping re-merges the page. mapEmailRow builds fresh
    // composite objects each time, so blindly assigning them would mark every
    // row changed and re-render the whole visible list for no real change.
    const labels = [{ id: 'l1', name: 'Home' }]
    const recipients = { to: [{ name: null, address: 'a@example.com' }], cc: [] }
    const existing = { id: 'a', starred: false, unread: false, labels, recipients, category: 'c1' }
    const incoming = [
      {
        id: 'a',
        starred: false,
        unread: false,
        labels: [{ id: 'l1', name: 'Home' }],
        recipients: { to: [{ name: null, address: 'a@example.com' }], cc: [] },
        category: 'c1',
      },
    ]

    mergeInboxPage([existing], incoming)

    expect(existing.labels).toBe(labels)
    expect(existing.recipients).toBe(recipients)
    expect(existing.category).toBe('c1')
  })

  it('mergeInboxPage replaces labels and recipients that actually changed', () => {
    const existing = {
      id: 'a',
      starred: false,
      unread: false,
      labels: [{ id: 'l1', name: 'Home' }],
      recipients: { to: [], cc: [] },
      category: 'c1',
    }
    const nextLabels = [{ id: 'l2', name: 'Work' }]
    const nextRecipients = { to: [{ name: null, address: 'b@example.com' }], cc: [] }
    mergeInboxPage(
      [existing],
      [
        {
          id: 'a',
          starred: false,
          unread: false,
          labels: nextLabels,
          recipients: nextRecipients,
          category: null,
        },
      ],
    )

    expect(existing.labels).toBe(nextLabels)
    expect(existing.recipients).toBe(nextRecipients)
    expect(existing.category).toBeNull()
  })

  it('does not let a refresh put back an email marked Done before the PATCH landed', async () => {
    const listRow = (id) => ({
      id,
      from_name: 'Sender',
      from_address: 's@example.com',
      subject: `Subject ${id}`,
      snippet: '',
      body_text: '',
      sent_at: new Date().toISOString(),
      is_unread: true,
      is_starred: false,
    })
    let resolveArchive
    let page = [listRow('a'), listRow('b')]
    const fetchMock = vi.fn((url, options = {}) => {
      if (options.method === 'PATCH') {
        return new Promise((resolve) => {
          resolveArchive = resolve
        })
      }
      return { ok: true, json: async () => ({ emails: page, unreadCount: 2, userId: 'user-1' }) }
    })
    vi.stubGlobal('fetch', fetchMock)

    const store = useInboxStore()
    store.traditionalEmails = [
      { id: 'a', sender: 'Sender', subject: 'Subject a', unread: true, labels: [] },
      { id: 'b', sender: 'Sender', subject: 'Subject b', unread: true, labels: [] },
    ]
    store.isInboxLoaded = true
    const emailA = store.traditionalEmails[0]

    store.archiveEmail(emailA, false)
    expect(store.traditionalEmails.map((email) => email.id)).toEqual(['b'])

    // A refresh whose page was composed before the archive landed still
    // lists the row; it must not come back.
    await store.refreshInbox()
    expect(store.traditionalEmails.map((email) => email.id)).toEqual(['b'])

    // Nor may a full reload started while the PATCH is still in flight.
    await store.loadEmails()
    expect(store.traditionalEmails.map((email) => email.id)).toEqual(['b'])

    resolveArchive({ ok: true, json: async () => ({ message: {} }) })
    await new Promise((resolve) => setTimeout(resolve, 0))

    // Once the server has confirmed the archive, its later pages are
    // authoritative again: an email un-archived elsewhere may return.
    page = [listRow('a'), listRow('b')]
    await store.refreshInbox()
    expect(store.traditionalEmails.map((email) => email.id)).toEqual(['a', 'b'])
  })

  it('does not let a refresh put back an email deleted before the PATCH landed', async () => {
    const listRow = (id) => ({
      id,
      from_name: 'Sender',
      from_address: 's@example.com',
      subject: `Subject ${id}`,
      snippet: '',
      body_text: '',
      sent_at: new Date().toISOString(),
      is_unread: false,
      is_starred: false,
    })
    let resolveDelete
    const fetchMock = vi.fn((url, options = {}) => {
      if (options.method === 'PATCH') {
        return new Promise((resolve) => {
          resolveDelete = resolve
        })
      }
      return {
        ok: true,
        json: async () => ({ emails: [listRow('d1'), listRow('d2')], unreadCount: 0 }),
      }
    })
    vi.stubGlobal('fetch', fetchMock)

    const store = useInboxStore()
    store.traditionalEmails = [
      { id: 'd1', sender: 'Sender', subject: 'Subject d1', unread: false, labels: [] },
      { id: 'd2', sender: 'Sender', subject: 'Subject d2', unread: false, labels: [] },
    ]
    store.isInboxLoaded = true

    store.deleteEmail(store.traditionalEmails[0], false)
    await store.refreshInbox()
    expect(store.traditionalEmails.map((email) => email.id)).toEqual(['d2'])

    resolveDelete({ ok: true, json: async () => ({ message: {} }) })
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

  it('lets an undone delete reappear in later inbox pages', async () => {
    const listRow = {
      id: 'd3',
      from_name: 'Sender',
      from_address: 's@example.com',
      subject: 'Subject d3',
      snippet: '',
      body_text: '',
      sent_at: new Date().toISOString(),
      is_unread: false,
      is_starred: false,
    }
    vi.stubGlobal(
      'fetch',
      vi.fn((url, options = {}) =>
        options.method === 'PATCH'
          ? { ok: true, json: async () => ({ message: {} }) }
          : { ok: true, json: async () => ({ emails: [listRow], unreadCount: 0 }) },
      ),
    )
    const store = useInboxStore()
    store.traditionalEmails = [
      { id: 'd3', sender: 'Sender', subject: 'Subject d3', unread: false, labels: [] },
    ]
    store.isInboxLoaded = true

    const undo = store.deleteEmail(store.traditionalEmails[0], false)
    expect(store.traditionalEmails).toHaveLength(0)
    await undo()
    await store.loadEmails()

    expect(store.traditionalEmails.map((email) => email.id)).toEqual(['d3'])
  })

  describe('undo after the list was replaced', () => {
    const row = (id) => ({ id, sender: 'Sender', subject: id, unread: false, labels: [] })
    let store

    beforeEach(() => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({ ok: true, json: async () => ({ message: {} }) })),
      )
      store = useInboxStore()
      store.traditionalEmails = ['a', 'b', 'c'].map(row)
      store.isInboxLoaded = true
    })
    const ids = (list) => list.map((email) => email.id)

    it.each([
      ['Done', () => store.archiveEmail(store.traditionalEmails[1], false)],
      ['a delete', () => store.deleteEmail(store.traditionalEmails[1], false)],
      ['a spam report', () => store.setSpam(store.traditionalEmails[1], true, false)],
    ])('puts the email back in the inbox on screen after %s', async (_name, act) => {
      const undo = act()
      store.traditionalEmails = ['a', 'c'].map(row)
      await undo()
      expect(ids(store.traditionalEmails)).toEqual(['a', 'b', 'c'])
    })

    it('does not put the email among search results that replaced the inbox', async () => {
      const undo = store.archiveEmail(store.traditionalEmails[1], false)
      store.activeSearchQuery = 'other'
      store.traditionalEmails = [row('x')]
      await undo()
      expect(ids(store.traditionalEmails)).toEqual(['x'])
    })

    it('does not put the email in a different label', async () => {
      store.labelFolderName = 'Work'
      store.labelEmails = [row('b')]
      const undo = store.deleteEmail(store.labelEmails[0], false)
      store.labelFolderName = 'Home'
      store.labelEmails = [row('y')]
      await undo()
      expect(ids(store.labelEmails)).toEqual(['y'])
    })
  })

  it('lets an undone Done reappear in later inbox pages', async () => {
    const listRow = (id) => ({
      id,
      from_name: 'Sender',
      from_address: 's@example.com',
      subject: `Subject ${id}`,
      snippet: '',
      body_text: '',
      sent_at: new Date().toISOString(),
      is_unread: true,
      is_starred: false,
    })
    const fetchMock = vi.fn((url, options = {}) => {
      if (options.method === 'PATCH') return { ok: true, json: async () => ({ message: {} }) }
      return {
        ok: true,
        json: async () => ({ emails: [listRow('a')], unreadCount: 1, userId: 'user-1' }),
      }
    })
    vi.stubGlobal('fetch', fetchMock)

    const store = useInboxStore()
    store.traditionalEmails = [
      { id: 'a', sender: 'Sender', subject: 'Subject a', unread: true, labels: [] },
    ]
    store.isInboxLoaded = true

    const undo = store.archiveEmail(store.traditionalEmails[0], false)
    expect(store.traditionalEmails).toHaveLength(0)
    await undo()
    expect(store.traditionalEmails.map((email) => email.id)).toEqual(['a'])

    await store.loadEmails()
    expect(store.traditionalEmails.map((email) => email.id)).toEqual(['a'])
  })

  it('refreshInbox merges the first page without dropping extra rows or in-flight stars', async () => {
    const listRow = (id, extra = {}) => ({
      id,
      from_name: 'Sender',
      from_address: 's@example.com',
      subject: `Subject ${id}`,
      snippet: '',
      body_text: '',
      sent_at: new Date().toISOString(),
      is_unread: true,
      is_starred: false,
      ...extra,
    })
    let resolveStar
    const fetchMock = vi.fn((url, options = {}) => {
      if (options.method === 'PATCH') {
        return new Promise((resolve) => {
          resolveStar = resolve
        })
      }
      return {
        ok: true,
        json: async () => ({
          emails: [listRow('z'), listRow('a', { is_starred: false, is_unread: true })],
          nextCursor: 'cursor-new',
          unreadCount: 4,
          userId: 'user-1',
        }),
      }
    })
    vi.stubGlobal('fetch', fetchMock)

    const store = useInboxStore()
    const originalA = {
      id: 'a',
      sender: 'Sender',
      subject: 'Subject a',
      starred: false,
      unread: true,
      labels: [],
    }
    const extraB = {
      id: 'b',
      sender: 'Sender',
      subject: 'Subject b',
      starred: false,
      unread: true,
      labels: [],
    }
    const extraC = {
      id: 'c',
      sender: 'Sender',
      subject: 'Subject c',
      starred: false,
      unread: true,
      labels: [],
    }
    store.traditionalEmails = [originalA, extraB, extraC]
    const storedA = store.traditionalEmails[0]
    store.isInboxLoaded = true
    store.emailsCursor = 'cursor-old'
    store.hasMoreEmails = true

    store.toggleStar(storedA)
    expect(storedA.starred).toBe(true)

    await store.refreshInbox()

    expect(
      fetchMock.mock.calls.some(([_url, options]) => !options?.method || options.method === 'GET'),
    ).toBe(true)
    expect(store.traditionalEmails.map((email) => email.id)).toEqual(['z', 'a', 'b', 'c'])
    expect(store.traditionalEmails.find((email) => email.id === 'a')).toBe(storedA)
    expect(storedA.starred).toBe(true)
    expect(store.emailsCursor).toBe('cursor-old')
    expect(store.hasMoreEmails).toBe(true)
    expect(store.unreadInboxCount).toBe(4)
    expect(store.userId).toBe('user-1')

    resolveStar({ ok: true, json: async () => ({ message: {} }) })
    await vi.waitFor(() => expect(storedA.starred).toBe(true))
  })

  it('refreshInbox is a no-op while search results are showing', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()
    store.isInboxLoaded = true
    store.activeSearchQuery = 'renovation'

    await store.refreshInbox()

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('loads sent emails into the outbox list with recipient display fields', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          emails: [
            {
              id: 'sent-1',
              from_name: 'Allister',
              from_address: 'me@allisterantosik.com',
              recipients: {
                to: [{ name: null, address: 'info@citytileandstone.com' }],
                cc: [{ name: 'Site Lead', address: 'lead@citytileandstone.com' }],
                bcc: [{ name: null, address: 'hidden@example.com' }],
              },
              subject: 'Re: Kitchen Renovation - Tile Selection Due',
              snippet: 'I confirm the selection of the White Subway Tiles...',
              body_text: 'I confirm the selection of the White Subway Tiles.',
              sent_at: new Date().toISOString(),
              is_unread: false,
              is_starred: false,
              is_sent: true,
            },
          ],
          nextCursor: null,
        }),
      }),
    )

    const store = useInboxStore()
    await store.loadSentEmails()

    expect(fetch).toHaveBeenCalledWith(`${EMAILS_API_URL}/emails?folder=sent&limit=50`, {
      headers: { Authorization: 'Bearer test-access-token' },
      signal: expect.any(AbortSignal),
    })
    expect(store.sentEmails).toHaveLength(1)
    expect(store.sentEmails[0].to).toBe('info@citytileandstone.com')
    // The reader's reply-all needs the full To/Cc lists; Bcc stays private.
    expect(store.sentEmails[0].recipients).toEqual({
      to: [{ name: null, address: 'info@citytileandstone.com' }],
      cc: [{ name: 'Site Lead', address: 'lead@citytileandstone.com' }],
    })
    expect(store.sentEmails[0].isSent).toBe(true)
    expect(store.hasMoreSent).toBe(false)
    expect(store.isSentLoaded).toBe(true)
  })

  it('pages the sent list with the keyset cursor', async () => {
    const row = (id) => ({
      id,
      from_name: 'Allister',
      from_address: 'me@allisterantosik.com',
      recipients: { to: [{ name: null, address: 'x@example.com' }], cc: [], bcc: [] },
      subject: `Sent ${id}`,
      snippet: '',
      body_text: '',
      sent_at: new Date().toISOString(),
      is_unread: false,
      is_starred: false,
      is_sent: true,
    })
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            emails: [row('a')],
            nextCursor: '2026-07-01T00:00:00Z|11111111-1111-1111-1111-111111111111',
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ emails: [row('b')], nextCursor: null }),
        }),
    )

    const store = useInboxStore()
    await store.loadSentEmails()
    expect(store.hasMoreSent).toBe(true)

    await store.loadMoreSentEmails()
    expect(fetch).toHaveBeenLastCalledWith(
      `${EMAILS_API_URL}/emails?folder=sent&limit=50&before=2026-07-01T00%3A00%3A00Z%7C11111111-1111-1111-1111-111111111111`,
      { headers: { Authorization: 'Bearer test-access-token' }, signal: expect.any(AbortSignal) },
    )
    expect(store.sentEmails.map((e) => e.id)).toEqual(['a', 'b'])
    expect(store.hasMoreSent).toBe(false)

    // No cursor left: loadMoreSentEmails is a no-op.
    await store.loadMoreSentEmails()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('drops a stale next page when the folder reloads mid-append', async () => {
    const row = (id) => ({
      id,
      from_name: 'Sender',
      from_address: 's@example.com',
      subject: id,
      snippet: '',
      body_text: '',
      sent_at: new Date().toISOString(),
      is_unread: false,
      is_starred: false,
    })
    const page = (ids, nextCursor = null) => ({
      ok: true,
      json: async () => ({ emails: ids.map(row), nextCursor }),
    })
    let finishStalePage
    let finishReload
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(page(['a'], '2026-07-01T00:00:00Z|a'))
        .mockReturnValueOnce(new Promise((resolve) => (finishStalePage = resolve)))
        .mockReturnValueOnce(new Promise((resolve) => (finishReload = resolve))),
    )

    const store = useInboxStore()
    await store.loadStarredEmails()
    const append = store.loadMoreStarredEmails()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    const reload = store.loadStarredEmails()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))

    finishStalePage(page(['b']))
    await append
    // The reload still owns the refreshing flag.
    expect(store.isStarredRefreshing).toBe(true)
    expect(store.starredEmails.map((email) => email.id)).toEqual(['a'])

    finishReload(page(['new', 'a']))
    await reload
    expect(store.starredEmails.map((email) => email.id)).toEqual(['new', 'a'])
    expect(store.isStarredRefreshing).toBe(false)
  })

  it('hydrates best-effort read status after loading sent mail', async () => {
    const openedAt = '2026-07-24T10:30:00.000Z'
    const row = {
      id: '11111111-1111-4111-8111-111111111111',
      from_name: 'Allister',
      from_address: 'me@example.com',
      recipients: { to: [{ name: null, address: 'reader@example.com' }] },
      subject: 'Status update',
      snippet: 'Hello',
      body_text: 'Hello',
      sent_at: '2026-07-24T10:00:00.000Z',
      is_unread: false,
      is_starred: false,
      is_sent: true,
    }
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            emails: [row],
            nextCursor: null,
            readReceiptsAvailable: true,
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            receipts: [{ message_id: row.id, first_opened_at: openedAt, open_count: 2 }],
          }),
        }),
    )

    const store = useInboxStore()
    await store.loadSentEmails()

    expect(fetch).toHaveBeenLastCalledWith(
      `${RECEIPTS_API_URL}/read-receipts?messageIds=${row.id}`,
      {
        headers: { Authorization: 'Bearer test-access-token' },
        signal: expect.any(AbortSignal),
      },
    )
    expect(store.sentEmails[0]).toMatchObject({ readAt: openedAt, readCount: 2 })
  })

  it('loads spam from its isolated server-backed folder', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          emails: [
            {
              id: 'spam-1',
              from_name: 'Spammer',
              from_address: 'spam@example.com',
              subject: 'Guaranteed prize',
              snippet: 'Act now',
              body_text: 'Act now',
              sent_at: new Date().toISOString(),
              is_unread: true,
              is_starred: false,
            },
          ],
          nextCursor: null,
        }),
      }),
    )

    const store = useInboxStore()
    await store.loadSpamEmails()

    expect(fetch).toHaveBeenCalledWith(`${EMAILS_API_URL}/emails?folder=spam&limit=50`, {
      headers: { Authorization: 'Bearer test-access-token' },
      signal: expect.any(AbortSignal),
    })
    expect(store.spamEmails.map((email) => email.id)).toEqual(['spam-1'])
  })

  it('loads starred emails as a server-backed folder', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          emails: [
            {
              id: 'star-1',
              from_name: 'Sender',
              from_address: 's@example.com',
              subject: 'Starred',
              snippet: '',
              body_text: '',
              sent_at: new Date().toISOString(),
              is_unread: false,
              is_starred: true,
            },
          ],
          nextCursor: null,
        }),
      }),
    )

    const store = useInboxStore()
    await store.loadStarredEmails()

    expect(fetch).toHaveBeenCalledWith(`${EMAILS_API_URL}/emails?folder=starred&limit=50`, {
      headers: { Authorization: 'Bearer test-access-token' },
      signal: expect.any(AbortSignal),
    })
    expect(store.starredEmails.map((email) => email.id)).toEqual(['star-1'])
    expect(store.isStarredLoaded).toBe(true)
  })

  it('loads a named label folder with the label query param', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          emails: [
            {
              id: 'lab-1',
              from_name: 'Sender',
              from_address: 's@example.com',
              subject: 'Home',
              snippet: '',
              body_text: '',
              sent_at: new Date().toISOString(),
              is_unread: false,
              is_starred: false,
              labels: [{ name: 'Home', color: '#ff0000' }],
            },
          ],
          nextCursor: null,
        }),
      }),
    )

    const store = useInboxStore()
    await store.loadLabelEmails('Home')

    expect(fetch).toHaveBeenCalledWith(
      `${EMAILS_API_URL}/emails?folder=label&label=Home&limit=50`,
      {
        headers: { Authorization: 'Bearer test-access-token' },
        signal: expect.any(AbortSignal),
      },
    )
    expect(store.labelEmails.map((email) => email.id)).toEqual(['lab-1'])
    expect(store.labelFolderName).toBe('Home')
    expect(store.isLabelLoaded).toBe(true)
  })

  describe('Done pager', () => {
    // Local-noon timestamps keep calendar-day math timezone-independent.
    const doneRow = (id, daysAgo) => ({
      id,
      from_name: 'Finished Sender',
      from_address: 'finished@example.com',
      subject: `Done ${id}`,
      snippet: '',
      body_text: '',
      sent_at: new Date(2026, 6, 10 - daysAgo, 12, 0, 0).toISOString(),
      is_unread: false,
      is_starred: false,
      is_sent: false,
    })
    const pageResponse = (emails, nextCursor) => ({
      ok: true,
      json: async () => ({ emails, nextCursor }),
    })

    it('loads the last page whole when no further page exists', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(pageResponse([doneRow('done-a', 0), doneRow('done-b', 1)], null)),
      )
      const store = useInboxStore()
      await store.loadDonePage()

      expect(fetch).toHaveBeenCalledWith(`${EMAILS_API_URL}/emails?folder=done&limit=100`, {
        headers: { Authorization: 'Bearer test-access-token' },
        signal: expect.any(AbortSignal),
      })
      expect(store.doneEmails.map((email) => email.id)).toEqual(['done-a', 'done-b'])
      expect(store.isDoneLoaded).toBe(true)
      expect(store.doneHasNext).toBe(false)
      expect(store.donePageIndex).toBe(0)
    })

    it('holds back the trailing day when more pages exist, and pages Older/Newer', async () => {
      // Page 1: two emails on day 0, one on day 1 — day 1 may continue on the
      // server's next page, so it moves to page 2 wholesale.
      const first = [doneRow('a1', 0), doneRow('a2', 0), doneRow('b1', 1)]
      const second = [doneRow('b1', 1), doneRow('b2', 1)]
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValueOnce(pageResponse(first, 'server-cursor|ignored'))
          .mockResolvedValueOnce(pageResponse(second, null))
          .mockResolvedValueOnce(pageResponse(first, 'server-cursor|ignored')),
      )
      const store = useInboxStore()
      await store.loadDonePage()

      expect(store.doneEmails.map((email) => email.id)).toEqual(['a1', 'a2'])
      expect(store.doneHasNext).toBe(true)

      await store.nextDonePage()
      // The next page starts where the trimmed page ended: after a2.
      const expectedCursor = encodeURIComponent(`${first[1].sent_at}|a2`)
      expect(fetch).toHaveBeenLastCalledWith(
        `${EMAILS_API_URL}/emails?folder=done&limit=100&before=${expectedCursor}`,
        { headers: { Authorization: 'Bearer test-access-token' }, signal: expect.any(AbortSignal) },
      )
      expect(store.donePageIndex).toBe(1)
      expect(store.doneEmails.map((email) => email.id)).toEqual(['b1', 'b2'])
      expect(store.doneHasNext).toBe(false)

      await store.prevDonePage()
      expect(fetch).toHaveBeenLastCalledWith(`${EMAILS_API_URL}/emails?folder=done&limit=100`, {
        headers: { Authorization: 'Bearer test-access-token' },
        signal: expect.any(AbortSignal),
      })
      expect(store.donePageIndex).toBe(0)
      expect(store.doneEmails.map((email) => email.id)).toEqual(['a1', 'a2'])
    })

    it('shows a single oversized day untrimmed rather than an empty page', async () => {
      const sameDay = [doneRow('c1', 0), doneRow('c2', 0), doneRow('c3', 0)]
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(pageResponse(sameDay, 'server-cursor|ignored')),
      )
      const store = useInboxStore()
      await store.loadDonePage()

      expect(store.doneEmails.map((email) => email.id)).toEqual(['c1', 'c2', 'c3'])
      expect(store.doneHasNext).toBe(true)
    })
  })

  it('generates a reviewable AI draft without sending it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ draft: { subject: 'Hello 😊', text: 'Generated body 🎉' } }),
      }),
    )
    const store = useInboxStore()
    store.composerTo = 'person@example.com'
    store.composerAiInstruction = 'Confirm Tuesday works.'

    await store.requestAiDraft()

    expect(fetch).toHaveBeenCalledWith(`${AI_API_URL}/compose`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-access-token',
      },
      body: JSON.stringify({
        instruction: 'Confirm Tuesday works.',
        to: 'person@example.com',
        subject: '',
        existingText: '',
      }),
      signal: expect.any(AbortSignal),
    })
    expect(store.aiDraftPreview).toBe('Generated body \\o/')
    expect(store.composerSubject).toBe('Hello :)')
    expect(store.composerTextArea).toBe('')

    store.insertAiDraft()
    expect(store.composerTextArea).toBe('Generated body \\o/')
  })

  it('excludes the personal signature from the AI compose request', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ draft: { subject: '', text: 'Generated body' } }),
      }),
    )
    const store = useInboxStore()
    store.signatureHtml = '<p>Best, <strong>Allister</strong></p>'
    store.composerTo = 'person@example.com'
    // A fresh draft prefills blank lines above the signature; the user has typed
    // one line of their own on top.
    store.composerTextArea = 'Thanks for the update.\n\n\nBest, Allister'
    store.composerAiInstruction = 'Confirm Tuesday works.'

    await store.requestAiDraft()

    expect(fetch).toHaveBeenCalledWith(`${AI_API_URL}/compose`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-access-token',
      },
      body: JSON.stringify({
        instruction: 'Confirm Tuesday works.',
        to: 'person@example.com',
        subject: '',
        existingText: 'Thanks for the update.',
      }),
      signal: expect.any(AbortSignal),
    })
  })

  it('prepares an escaped commitment follow-up in the right thread without sending', async () => {
    const store = useInboxStore()
    vi.spyOn(store, 'loadContacts').mockResolvedValue()
    const send = vi.spyOn(store, 'sendEmail')
    await draftCommitmentReply(store, {
      quote: "I'll send the <img> tomorrow.",
      message: { id: 'source', subject: 'Re: Artwork', from_address: 'james@example.com' },
    })
    expect(store.composerTo).toBe('james@example.com')
    expect(store.composerSubject).toBe('Re: Artwork')
    expect(store.composerHtml).toContain('&lt;img&gt;')
    expect(store.composerReplyToMessageId).toBe('source')
    expect(send).not.toHaveBeenCalled()
  })

  it('addresses an update to the original recipients and makes no progress claims', async () => {
    const store = useInboxStore()
    vi.spyOn(store, 'loadContacts').mockResolvedValue()
    await draftCommitmentReply(store, {
      quote: "I'll send the proposal on Friday.",
      message: {
        id: 'sent',
        subject: 'Proposal',
        is_sent: true,
        from_address: 'me@example.com',
        recipients: { to: [{ address: 'mia@example.com' }], cc: [{ address: 'cc@example.com' }] },
      },
    })
    expect(store.composerTo).toBe('mia@example.com')
    expect(store.composerCc).toBe('')
    expect(store.composerSubject).toBe('Re: Proposal')
    expect(store.composerReplyToMessageId).toBe('sent')
    expect(store.composerTextArea).toBe('')
  })

  it('turns an email task into an editable, threaded follow-up draft', async () => {
    const fetchMock = vi.fn(async (url) => {
      if (url === `${MESSAGES_API_URL}/messages/contacts`) {
        return { ok: true, json: async () => ({ contacts: [] }) }
      }
      if (url === `${AI_API_URL}/compose`) {
        return {
          ok: true,
          json: async () => ({ draft: { subject: 'Ignored', text: 'Tuesday works for me.' } }),
        }
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()
    store.signatureHtml = '<p>Best, <strong>Allister</strong></p>'

    await expect(
      store.draftFollowUp({
        id: 'task-1',
        content: 'Confirm delivery',
        description: 'Ask whether Tuesday still works.',
        message_id: '11111111-1111-1111-1111-111111111111',
        reply_to: 'contractor@example.com',
        message_subject: 'Delivery date',
      }),
    ).resolves.toBe(true)

    expect(store.isComposerActive).toBe(true)
    expect(store.composerTo).toBe('contractor@example.com')
    expect(store.composerSubject).toBe('Re: Delivery date')
    expect(store.composerReplyToMessageId).toBe('11111111-1111-1111-1111-111111111111')
    expect(store.composerTextArea).toContain('Tuesday works for me.')
    expect(store.composerTextArea).toContain('Best, Allister')
    expect(store.isAiDraftActive).toBe(false)
    const composeCall = fetchMock.mock.calls.find(([url]) => url === `${AI_API_URL}/compose`)
    expect(JSON.parse(composeCall[1].body)).toMatchObject({
      to: 'contractor@example.com',
      subject: 'Re: Delivery date',
      replyToMessageId: '11111111-1111-1111-1111-111111111111',
    })
  })

  it('starts a follow-up draft clean rather than inside the open draft', async () => {
    const compose = vi.fn(async () => ({
      ok: true,
      json: async () => ({ draft: { subject: '', text: 'Tuesday works for me.' } }),
    }))
    vi.stubGlobal(
      'fetch',
      vi.fn((url, options) =>
        String(url).startsWith(AI_API_URL)
          ? compose(url, options)
          : { ok: true, json: async () => ({ contacts: [] }) },
      ),
    )
    const store = useInboxStore()
    const persist = vi.spyOn(store, 'persistDraft').mockResolvedValue('draft-old')
    store.isComposerActive = true
    store.composerTo = 'someone-else@example.com'
    store.composerTextArea = 'Confidential notes for someone else.'
    store.composerHtml = '<p>Confidential notes for someone else.</p>'
    store.composerAttachments = [{ id: 'att-secret', filename: 'secret.pdf', source: 'upload' }]
    store.composerDraftId = 'draft-old'
    store.composerFollowUpAt = '2026-09-30T09:00:00Z'

    await store.draftFollowUp({
      id: 'task-1',
      content: 'Confirm delivery',
      message_id: '11111111-1111-1111-1111-111111111111',
      reply_to: 'contractor@example.com',
      message_subject: 'Delivery date',
    })

    // The open draft was saved to its own row, not carried over.
    await vi.waitFor(() =>
      expect(persist).toHaveBeenCalledWith(
        'draft-old',
        expect.objectContaining({ text: 'Confidential notes for someone else.' }),
      ),
    )
    expect(JSON.parse(compose.mock.calls[0][1].body).existingText).toBe('')
    expect(store.composerTo).toBe('contractor@example.com')
    expect(store.composerTextArea).toBe('Tuesday works for me.')
    expect(store.composerTextArea).not.toContain('Confidential')
    expect(store.composerAttachments).toEqual([])
    expect(store.composerDraftId).toBeNull()
    expect(store.composerFollowUpAt).toBeNull()
  })

  it('does not apply an AI draft that lands after the composer moved on', async () => {
    let respond
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise((resolve) => {
            respond = () =>
              resolve({
                ok: true,
                json: async () => ({ draft: { subject: 'AI subject', text: 'AI body' } }),
              })
          }),
      ),
    )
    const store = useInboxStore()
    vi.spyOn(store, 'loadContacts').mockResolvedValue()
    vi.spyOn(store, 'persistDraft').mockResolvedValue(null)
    store.isComposerActive = true
    store.composerAiInstruction = 'Write a reply.'

    const request = store.requestAiDraft()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
    store.closeComposer()
    store.openComposer()
    store.composerSubject = 'New message'
    store.composerAiInstruction = 'Something else.'
    respond()

    await expect(request).resolves.toBe(false)
    expect(store.aiDraftPreview).toBe('')
    expect(store.composerSubject).toBe('New message')
    expect(store.isAiDraftLoading).toBe(false)
  })

  it('toggleMessageLabel POSTs the right action and syncs the email labels', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ labels: [{ name: 'Work', color: '#3b82f6', kind: 'user' }] }),
    })
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()
    const email = { id: 'msg-1', labels: [] }
    const label = { id: 'lbl-1', name: 'Work', color: '#3b82f6' }

    // Not yet applied → add_label.
    await store.toggleMessageLabel(email, label)
    expect(fetchMock).toHaveBeenCalledWith(`${MESSAGES_API_URL}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-access-token',
      },
      body: JSON.stringify({ id: 'msg-1', action: 'add_label', label_id: 'lbl-1' }),
      signal: expect.any(AbortSignal),
    })
    expect(email.labels).toEqual([{ name: 'Work', color: '#3b82f6', kind: 'user' }])

    // Now applied → the next toggle removes it.
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ labels: [] }) })
    await store.toggleMessageLabel(email, label)
    expect(fetchMock).toHaveBeenLastCalledWith(
      `${MESSAGES_API_URL}/messages`,
      expect.objectContaining({
        body: JSON.stringify({ id: 'msg-1', action: 'remove_label', label_id: 'lbl-1' }),
      }),
    )
    expect(email.labels).toEqual([])
  })

  it('summarizes an email thread and caches the result for its current version', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          summary: 'The contractor confirmed the Tuesday delivery.',
          threadId: 'thread-1',
          latestMessageId: '11111111-1111-1111-1111-111111111111',
        }),
      }),
    )
    const store = useInboxStore()
    const email = { id: '11111111-1111-1111-1111-111111111111', unread: false }
    store.traditionalEmails = [email]
    store.openEmailId = email.id
    store.messageBodies.set(email.id, {
      threadId: 'thread-1',
      threadLatestMessageId: email.id,
    })

    await store.summarizeEmail(email)

    expect(fetch).toHaveBeenCalledWith(`${AI_API_URL}/summarize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-access-token',
      },
      body: JSON.stringify({ id: email.id }),
      signal: expect.any(AbortSignal),
    })
    expect(store.openEmailSummary).toBe('The contractor confirmed the Tuesday delivery.')
    expect(store.threadSummaries.get('thread-1')).toBe(
      'The contractor confirmed the Tuesday delivery.',
    )
    expect(email.hasAiSummary).toBe(true)
    expect(store.isOpenSummaryLoading).toBe(false)
  })

  it('explains an oversized thread once and skips subsequent requests for that version', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 413 })
    vi.stubGlobal('fetch', fetchMock)
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    const store = useInboxStore()
    const email = { id: 'message-1' }
    const reply = { id: 'message-2' }
    const body = {
      threadId: 'thread-1',
      threadLatestMessageId: reply.id,
      thread: [email, reply],
    }
    store.openEmailId = email.id
    store.messageBodies.set(email.id, body)
    store.messageBodies.set(reply.id, body)

    await expect(store.ensureThreadSummary(email)).resolves.toBeNull()
    await expect(store.ensureThreadSummary(email)).resolves.toBeNull()
    await expect(store.summarizeEmail(reply)).resolves.toBeNull()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(useToastStore().toasts).toEqual([
      expect.objectContaining({ message: 'This email thread is too large to summarize.' }),
    ])
    expect(store.isOpenSummaryLoading).toBe(false)
    expect(store.openEmailSummary).toBeNull()
    expect(errorLog).not.toHaveBeenCalled()
  })

  it('allows summarization again when an oversized thread gets a new latest message', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 413 })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          summary: 'Delivery is now Friday.',
          threadId: 'thread-1',
          latestMessageId: 'message-3',
        }),
      })
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()
    const email = { id: 'message-1' }
    store.openEmailId = email.id
    store.messageBodies.set(email.id, {
      threadId: 'thread-1',
      threadLatestMessageId: 'message-2',
    })

    await store.summarizeEmail(email)
    store.messageBodies.set(email.id, {
      threadId: 'thread-1',
      threadLatestMessageId: 'message-3',
    })
    await expect(store.summarizeEmail(email)).resolves.toBe('Delivery is now Friday.')

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(store.openEmailSummary).toBe('Delivery is now Friday.')
  })

  it('keeps temporary summary failures retryable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 502 }))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const store = useInboxStore()
    const email = { id: 'message-1' }
    store.messageBodies.set(email.id, {
      threadId: 'thread-1',
      threadLatestMessageId: 'message-2',
    })

    await store.summarizeEmail(email)
    await store.summarizeEmail(email)

    expect(fetch).toHaveBeenCalledTimes(2)
    expect(store.summaryRejectedVersions.size).toBe(0)
    expect(useToastStore().toasts[0].message).toBe('AI summarization failed. Please try again.')
  })

  it('does not mark a changed thread as oversized when an old request finishes', async () => {
    let finish
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise((resolve) => (finish = resolve))),
    )
    const store = useInboxStore()
    const email = { id: 'message-1' }
    store.messageBodies.set(email.id, {
      threadId: 'thread-1',
      threadLatestMessageId: 'message-2',
    })
    const request = store.summarizeEmail(email)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
    store.messageBodies.set(email.id, {
      threadId: 'thread-1',
      threadLatestMessageId: 'message-3',
    })
    finish({ ok: false, status: 413 })
    await request

    expect(store.summaryRejectedVersions.size).toBe(0)
    expect(useToastStore().toasts).toHaveLength(0)
  })

  it('ignores an oversized summary response after the signed-in account changes', async () => {
    let finish
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise((resolve) => (finish = resolve))),
    )
    const store = useInboxStore()
    const email = { id: 'message-1' }
    store.messageBodies.set(email.id, {
      threadId: 'thread-1',
      threadLatestMessageId: 'message-2',
    })
    const request = store.summarizeEmail(email)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
    store.setComposeOwner('another-account')
    finish({ ok: false, status: 413 })
    await request

    expect(store.summaryRejectedVersions.size).toBe(0)
    expect(useToastStore().toasts).toHaveLength(0)
  })

  // Cleared in place: each EmailRow holds this Set from its setup.
  it('forgets emails kept this session when the signed-in account changes', () => {
    const store = useInboxStore()
    const kept = store.keptMessageIds
    kept.add('message-1')

    store.setComposeOwner('another-account')

    expect(store.keptMessageIds.size).toBe(0)
    expect(store.keptMessageIds).toBe(kept)
  })

  it('clears rejected thread versions when the signed-in account changes', () => {
    const store = useInboxStore()
    store.summaryRejectedVersions.set('thread-1', 'message-2')

    store.setComposeOwner('another-account')

    expect(store.summaryRejectedVersions.size).toBe(0)
  })

  it('summarizes a thread opened while another one is still summarizing', async () => {
    const pending = new Map()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (url, options) =>
          new Promise((resolve) => pending.set(JSON.parse(options.body).id, resolve)),
      ),
    )
    const store = useInboxStore()
    const first = { id: '11111111-1111-1111-1111-111111111111', unread: false }
    const second = { id: '22222222-2222-2222-2222-222222222222', unread: false }
    store.traditionalEmails = [first, second]
    store.messageBodies.set(first.id, { threadId: 'thread-1', threadLatestMessageId: first.id })
    store.messageBodies.set(second.id, { threadId: 'thread-2', threadLatestMessageId: second.id })
    const answer = (threadId, latestMessageId) => ({
      ok: true,
      json: async () => ({ summary: `About ${threadId}.`, threadId, latestMessageId }),
    })

    store.openEmailId = first.id
    const firstSummary = store.summarizeEmail(first)
    await vi.waitFor(() => expect(pending.has(first.id)).toBe(true))
    store.openEmailId = second.id
    const secondSummary = store.summarizeEmail(second)
    await vi.waitFor(() => expect(pending.has(second.id)).toBe(true))
    expect(store.isOpenSummaryLoading).toBe(true)

    pending.get(first.id)(answer('thread-1', first.id))
    expect(await firstSummary).toBe('About thread-1.')
    // The other request finishing leaves the open thread's spinner alone.
    expect(store.isOpenSummaryLoading).toBe(true)

    pending.get(second.id)(answer('thread-2', second.id))
    expect(await secondSummary).toBe('About thread-2.')
    expect(store.openEmailSummary).toBe('About thread-2.')
    expect(store.isOpenSummaryLoading).toBe(false)
  })

  it('refetches and regenerates an open thread when its latest message changes', async () => {
    const email = { id: '11111111-1111-1111-1111-111111111111', unread: false }
    const oldBody = {
      threadId: 'thread-1',
      threadLatestMessageId: email.id,
      thread: [{ id: email.id }],
    }
    const newLatestId = '22222222-2222-2222-2222-222222222222'
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: email.id,
          thread_id: 'thread-1',
          thread_latest_message_id: newLatestId,
          thread_summary: null,
          thread: [{ id: email.id }, { id: newLatestId }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          summary: 'The contractor added a Friday delivery update.',
          threadId: 'thread-1',
          latestMessageId: newLatestId,
        }),
      })
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()
    store.traditionalEmails = [email]
    store.openEmailId = email.id
    store.messageBodies.set(email.id, oldBody)
    store.threadSummaries.set('thread-1', 'The contractor confirmed Tuesday.')

    await store.refreshOpenThread()

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      `${MESSAGES_API_URL}/messages?id=${email.id}&calendar=deferred`,
      {
        headers: { Authorization: 'Bearer test-access-token' },
        signal: expect.any(AbortSignal),
      },
    )
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `${AI_API_URL}/summarize`,
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ id: email.id }) }),
    )
    expect(store.messageBodies.get(email.id).threadLatestMessageId).toBe(newLatestId)
    expect(store.threadSummaries.get('thread-1')).toBe(
      'The contractor added a Friday delivery update.',
    )
  })

  it('refreshOpenThread keeps the rendered body on screen until the refetch lands', async () => {
    // A realtime ping (including the echo of this tab's own mark-as-read)
    // refreshes the open thread. The reader must not drop to its spinner and
    // repaint the same body: the cached body stays until the new one arrives.
    let resolveFetch
    const pending = new Promise((resolve) => {
      resolveFetch = resolve
    })
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(pending))
    const store = useInboxStore()
    store.traditionalEmails = [{ id: 'msg-1', hasHtml: true }]
    store.openEmailId = 'msg-1'
    store.messageBodies.set('msg-1', {
      html: '<p>old</p>',
      text: 'old',
      thread: [],
      attachments: [],
    })

    const refresh = store.refreshOpenThread()
    await Promise.resolve()
    await Promise.resolve()

    expect(store.isOpenBodyLoading).toBe(false)
    expect(store.isOpenBodyResolved).toBe(true)
    expect(store.openEmailHtml).toBe('<p>old</p>')

    resolveFetch({ ok: true, json: async () => ({ body_html: '<p>new</p>', body_text: 'new' }) })
    await refresh

    expect(store.isOpenBodyLoading).toBe(false)
    expect(store.openEmailHtml).toBe('<p>new</p>')
  })

  it('refetches and retries once when mail arrives during summary generation', async () => {
    const email = { id: '11111111-1111-1111-1111-111111111111', unread: false }
    const newLatestId = '22222222-2222-2222-2222-222222222222'
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 409 })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: email.id,
          thread_id: 'thread-1',
          thread_latest_message_id: newLatestId,
          thread_summary: null,
          thread: [{ id: email.id }, { id: newLatestId }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          summary: 'The latest reply moves delivery to Friday.',
          threadId: 'thread-1',
          latestMessageId: newLatestId,
        }),
      })
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()
    store.traditionalEmails = [email]
    store.openEmailId = email.id
    store.messageBodies.set(email.id, {
      threadId: 'thread-1',
      threadLatestMessageId: email.id,
    })

    await store.summarizeEmail(email)

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(store.messageBodies.get(email.id).threadLatestMessageId).toBe(newLatestId)
    expect(store.openEmailSummary).toBe('The latest reply moves delivery to Friday.')
    expect(useToastStore().toasts).toHaveLength(0)
  })

  it('refreshes the sent list after sending mail once it has been loaded', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ emails: [], nextCursor: null }) })
    vi.stubGlobal('fetch', fetchMock)

    const store = useInboxStore()
    await store.loadSentEmails()
    fetchMock.mockClear()
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'msg-1' }) })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ emails: [], nextCursor: null }),
      })

    await store.sendMail({ to: 'someone@example.com', subject: 'S', text: 'T' })
    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        `${EMAILS_API_URL}/emails?folder=sent&limit=50`,
        expect.anything(),
      ),
    )
  })

  it('loadContacts fetches once and populates contacts for auto-suggest', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ contacts: [{ address: 'ann@example.com', name: 'Ann' }] }),
    })
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()

    await store.loadContacts()
    expect(store.contacts).toEqual([{ address: 'ann@example.com', name: 'Ann' }])
    expect(store.contactsLoaded).toBe(true)

    await store.loadContacts() // already loaded: no second request
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe(`${MESSAGES_API_URL}/messages/contacts`)
  })

  it('loads the account signature and prefills a fresh draft with it', async () => {
    localStorage.clear()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => ({
        ok: true,
        json: async () =>
          String(url).includes('/compose-preferences')
            ? { revision: 1, signatureHtml: '<p>Best, <strong>Allister</strong></p>', snippets: [] }
            : { contacts: [] },
      })),
    )
    const store = useInboxStore()
    store.setComposeOwner('auth0|a')
    await store.loadComposePreferences()

    expect(store.signatureHtml).toBe('<p>Best, <strong>Allister</strong></p>')
    expect(localStorage.getItem('cookie-signature-html')).toBeNull()

    store.openComposer()
    expect(store.composerHtml).toContain('<p>Best, <strong>Allister</strong></p>')
    expect(store.composerTextArea).toContain('Best, Allister')
  })

  describe('Synced composer preferences', () => {
    const empty = { revision: 0, signatureHtml: '', snippets: [] }
    const response = (value, status = 200) => ({
      ok: status < 400,
      status,
      json: async () => value,
    })

    it('saves with the fetched revision and reloads in a fresh store', async () => {
      let saved = empty
      const sentRevisions = []
      const fetchMock = vi.fn(async (_url, options) => {
        if (options?.method === 'PUT') {
          const body = JSON.parse(options.body)
          sentRevisions.push(body.revision)
          saved = { ...body, revision: body.revision + 1 }
        }
        return response(saved)
      })
      vi.stubGlobal('fetch', fetchMock)
      const first = useInboxStore()
      first.setComposeOwner('auth0|a')
      await first.loadComposePreferences()
      expect(
        await first.saveComposePreferences({
          signatureHtml: '<p>Regards</p>',
          snippets: [{ id: 'one', name: 'hello', html: '<p>Hello</p>' }],
        }),
      ).toBe(true)
      setActivePinia(createPinia())
      const second = useInboxStore()
      second.setComposeOwner('auth0|a')
      await second.loadComposePreferences()
      expect(second.signatureHtml).toBe('<p>Regards</p>')
      expect(second.snippets[0].name).toBe('hello')
      expect(second.composePreferencesRevision).toBe(1)
      expect(sentRevisions).toEqual([0])
      expect(localStorage.getItem('cookie-signature-html')).toBeNull()
    })

    it('adopts the server version on conflict without persisting the stale draft', async () => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValueOnce(response(empty))
          .mockResolvedValueOnce(
            response(
              {
                error: 'Conflict',
                current: { revision: 1, signatureHtml: '<p>Other browser</p>', snippets: [] },
              },
              409,
            ),
          ),
      )
      const store = useInboxStore()
      store.setComposeOwner('auth0|a')
      await store.loadComposePreferences()
      expect(await store.saveComposePreferences({ signatureHtml: '<p>My draft</p>' })).toBe(false)
      expect(store.signatureHtml).toBe('<p>Other browser</p>')
      expect(store.composePreferencesConflict).toBe(true)
      expect(store.composePreferencesRevision).toBe(1)
    })

    it('keeps the loaded version on a failed save and clears private state on account switch', async () => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValueOnce(response({ revision: 2, signatureHtml: '<p>A</p>', snippets: [] }))
          .mockRejectedValueOnce(new Error('offline')),
      )
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const store = useInboxStore()
      store.setComposeOwner('auth0|a')
      await store.loadComposePreferences()
      expect(await store.saveComposePreferences({ signatureHtml: '<p>Unsent</p>' })).toBe(false)
      expect(store.signatureHtml).toBe('<p>A</p>')
      expect(store.composePreferencesError).toContain('Could not save')
      store.openComposer()
      store.setComposeOwner('auth0|b')
      expect(store.signatureHtml).toBe('')
      expect(store.snippets).toEqual([])
      expect(store.composerHtml).toBe('')
      expect(store.composePreferencesLoaded).toBe(false)
    })

    it('shares the startup request with the first commitment draft and signs it once', async () => {
      const prefs = Promise.withResolvers()
      const fetchMock = vi.fn(() => prefs.promise)
      vi.stubGlobal('fetch', fetchMock)
      const store = useInboxStore()
      store.setComposeOwner('auth0|a')
      vi.spyOn(store, 'loadContacts').mockResolvedValue()
      const startup = store.loadComposePreferences()
      const draft = draftCommitmentReply(store, {
        message: { id: 'm1', from_address: 'support@example.com' },
        quote: 'We will process the refund.',
      })
      expect(store.isComposerActive).toBe(false)
      prefs.resolve(response({ ...empty, signatureHtml: '<p>My signature</p>' }))
      await Promise.all([startup, draft])
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(store.composerHtml.match(/<p>My signature<\/p>/g)).toHaveLength(1)
      expect(store.composerTextArea).toMatch(/Thanks!\n\nMy signature$/)
    })

    it('drops a pending commitment draft when the account changes', async () => {
      const prefs = Promise.withResolvers()
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockReturnValueOnce(prefs.promise)
          .mockResolvedValue(response({ ...empty, signatureHtml: '<p>New account</p>' })),
      )
      const store = useInboxStore()
      store.setComposeOwner('auth0|a')
      const draft = draftCommitmentReply(store, {
        message: { id: 'private', from_address: 'support@example.com' },
        quote: 'We will process the refund.',
      })
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
      store.setComposeOwner('auth0|b')
      const fresh = store.loadComposePreferences()
      prefs.resolve(response({ ...empty, signatureHtml: '<p>Old account</p>' }))
      await Promise.all([draft, fresh])
      expect(store.signatureHtml).toBe('<p>New account</p>')
      expect(store.isComposerActive).toBe(false)
      expect(store.composerTo).toBe('')
    })

    it('ignores a late response from the previous account', async () => {
      let finish
      vi.stubGlobal(
        'fetch',
        vi.fn(
          () =>
            new Promise((resolve) => {
              finish = resolve
            }),
        ),
      )
      const store = useInboxStore()
      store.setComposeOwner('auth0|a')
      const loading = store.loadComposePreferences()
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
      store.setComposeOwner('auth0|b')
      finish(response({ revision: 4, signatureHtml: '<p>A private</p>', snippets: [] }))
      await loading
      expect(store.signatureHtml).toBe('')
      expect(store.composePreferencesLoaded).toBe(false)
    })

    it('discards an AI snippet response after its owner changes', async () => {
      let finish
      vi.stubGlobal(
        'fetch',
        vi.fn(
          () =>
            new Promise((resolve) => {
              finish = resolve
            }),
        ),
      )
      const store = useInboxStore()
      store.setComposeOwner('auth0|a')
      const pending = store.requestAiSnippet('Write a greeting')
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
      store.setComposeOwner('auth0|b')
      finish({ ok: true, json: async () => ({ snippet: { name: 'private', text: 'A only' } }) })
      expect(await pending).toBeNull()
    })
  })

  it('openComposer does not overwrite an in-progress draft with the signature', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ contacts: [] }) }),
    )
    const store = useInboxStore()
    store.signatureHtml = '<p>Sig</p>'
    store.composerHtml = '<p>existing draft</p>'

    store.openComposer()
    expect(store.composerHtml).toBe('<p>existing draft</p>')
  })

  it('openComposer loads contacts for auto-suggest', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ contacts: [] }),
    })
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()

    store.openComposer()
    expect(store.isComposerActive).toBe(true)
    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        `${MESSAGES_API_URL}/messages/contacts`,
        expect.anything(),
      ),
    )
  })

  it('loadTasks fetches once and populates tasks for the AI dashboard', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ tasks: [{ id: 't1', content: 'Ship it' }] }),
    })
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()

    await store.loadTasks()
    expect(store.tasks).toEqual([{ id: 't1', content: 'Ship it' }])
    expect(store.tasksLoaded).toBe(true)

    await store.loadTasks() // cached: no second request
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe(`${TASKS_API_URL}/tasks?date=${localToday()}`)
  })

  it('completeTask posts the completion and drops the task from the list', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) })
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()
    store.tasks = [
      { id: 't1', source: 'task', content: 'Renew insurance' },
      { id: 't2', source: 'task', content: 'Book dentist' },
    ]

    await store.completeTask('t1')

    const [url, options] = fetchMock.mock.calls[0]
    expect(url).toBe(`${TASKS_API_URL}/tasks`)
    expect(options.method).toBe('POST')
    expect(JSON.parse(options.body)).toEqual({ id: 't1', action: 'complete', today: localToday() })
    expect(store.tasks.map((t) => t.id)).toEqual(['t2'])
  })

  it('completeTask throws and keeps the task when the request fails', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 502 })
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()
    store.tasks = [{ id: 't1', source: 'task', content: 'Renew insurance' }]

    await expect(store.completeTask('t1')).rejects.toThrow('502')
    expect(store.tasks.map((t) => t.id)).toEqual(['t1'])
  })

  it('rescheduleTask posts the new due date and updates the task in place', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) })
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()
    store.tasks = [{ id: 't1', source: 'task', content: 'Renew insurance', due_date: '2026-08-18' }]

    await store.rescheduleTask('t1', '2026-08-25')

    const [url, options] = fetchMock.mock.calls[0]
    expect(url).toBe(`${TASKS_API_URL}/tasks`)
    expect(options.method).toBe('POST')
    expect(JSON.parse(options.body)).toEqual({
      id: 't1',
      action: 'reschedule',
      due_date: '2026-08-25',
    })
    expect(store.tasks[0].due_date).toBe('2026-08-25')
  })

  it('rescheduleTask throws and leaves the due date untouched when the request fails', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 502 })
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()
    store.tasks = [{ id: 't1', source: 'task', content: 'Renew insurance', due_date: '2026-08-18' }]

    await expect(store.rescheduleTask('t1', '2026-08-25')).rejects.toThrow('502')
    expect(store.tasks[0].due_date).toBe('2026-08-18')
  })

  it('allLabels lists every user label from the palette, not just ones on loaded emails', () => {
    const store = useInboxStore()
    store.traditionalEmails = [] // nothing loaded in the inbox list
    store.labels = [
      { id: 'l2', name: 'Work', color: '#0000ff', kind: 'user' },
      { id: 'l1', name: 'Home', color: '#ff0000', kind: 'user' },
      { id: 'l3', name: 'Spam', color: '#999999', kind: 'system' },
    ]

    // Sorted by name, system labels excluded, and present despite no emails.
    expect(store.allLabels.map((l) => l.name)).toEqual(['Home', 'Work'])
  })

  describe('undo send', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    function armComposer(store) {
      store.composerTo = 'someone@example.com'
      store.composerSubject = 'Hello'
      store.composerTextArea = 'Checking in.'
    }

    function stubSendOk() {
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: 'msg-1' }) })
      vi.stubGlobal('fetch', fetchMock)
      return fetchMock
    }

    it('queues a countdown instead of sending immediately', () => {
      const fetchMock = stubSendOk()
      const store = useInboxStore()
      armComposer(store)

      store.sendEmail()

      expect(fetchMock).not.toHaveBeenCalled()
      expect(store.pendingSend?.secondsLeft).toBe(5)
      expect(store.isComposerActive).toBe(false)
    })

    it('keeps an unresolved snippet in the composer instead of queuing a send', () => {
      const fetchMock = stubSendOk()
      const store = useInboxStore()
      armComposer(store)
      store.isComposerActive = true
      store.composerHtml = '<p>Hi {{recipient.first_name}}, {{fill:topic}}</p>'

      store.sendEmail()

      expect(store.pendingSend).toBeNull()
      expect(store.isComposerActive).toBe(true)
      expect(fetchMock).not.toHaveBeenCalled()
      expect(useToastStore().toasts.at(-1)?.message).toContain('Recipient first name, topic')
      store.composerHtml = '<p>Hi Ada, the launch</p>'
      store.sendEmail()
      expect(store.pendingSend).not.toBeNull()
    })

    it('cannot send or schedule while a snippet preview still owns the editor selection', async () => {
      const fetchMock = stubSendOk()
      const store = useInboxStore()
      armComposer(store)
      store.isComposerActive = true
      store.composerTextArea = 'Before /intro'
      store.composerHtml = '<p>Before /intro</p>'
      store.composerSnippetPreviewOpen = true

      await store.sendEmail()
      expect(await store.sendEmailLater('2026-10-01T09:00:00Z', 'October 1')).toBe(false)
      expect(store.pendingSend).toBeNull()
      expect(store.isComposerActive).toBe(true)
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('refuses to schedule a draft with unresolved snippet fields', async () => {
      const fetchMock = stubSendOk()
      const store = useInboxStore()
      armComposer(store)
      store.isComposerActive = true
      store.composerHtml = '<p>{{fill:deadline}}</p>'

      expect(await store.sendEmailLater('2026-10-01T09:00:00Z', 'October 1')).toBe(false)
      expect(store.isComposerActive).toBe(true)
      expect(store.composerHtml).toContain('{{fill:deadline}}')
      expect(fetchMock).not.toHaveBeenCalled()
      expect(useToastStore().toasts.at(-1)?.message).toContain('deadline')
    })

    it('sends once the countdown reaches zero', async () => {
      const fetchMock = stubSendOk()
      const store = useInboxStore()
      armComposer(store)

      store.sendEmail()
      await vi.advanceTimersByTimeAsync(5000)

      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(fetchMock.mock.calls[0][0]).toBe(`${SEND_API_URL}/send`)
      expect(store.pendingSend).toBeNull()
      expect(useToastStore().toasts.at(-1)?.message).toBe('Email sent.')
    })

    it('sends a comma-separated recipient list through to the API', async () => {
      const fetchMock = stubSendOk()
      const store = useInboxStore()
      store.composerTo = 'a@b.com, c@d.com'
      store.composerSubject = 'Hi'
      store.composerTextArea = 'Body'

      store.sendEmail()
      await vi.advanceTimersByTimeAsync(5000)

      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(JSON.parse(fetchMock.mock.calls[0][1].body).to).toBe('a@b.com, c@d.com')
    })

    it('sends the sanitized HTML body alongside the plain text', async () => {
      const fetchMock = stubSendOk()
      const store = useInboxStore()
      store.composerTo = 'a@b.com'
      store.composerSubject = 'Hi'
      store.composerTextArea = 'Hello there'
      store.composerHtml = '<p>Hello <strong>there</strong></p><script>alert(1)</script>'

      store.sendEmail()
      await vi.advanceTimersByTimeAsync(5000)

      const body = JSON.parse(fetchMock.mock.calls[0][1].body)
      expect(body.text).toBe('Hello there')
      expect(body.html).toContain('<strong>there</strong>')
      expect(body.html).not.toContain('<script') // sanitized at the send boundary
    })

    it('converts emoji in the outgoing subject and body while preserving rich HTML', () => {
      stubSendOk()
      const store = useInboxStore()
      store.composerTo = 'a@b.com'
      store.composerSubject = 'Great news 🎉'
      store.composerTextArea = 'Thanks 😊 ❤️'
      store.composerHtml = '<p>Thanks <strong>😊</strong> ❤️</p>'

      store.sendEmail()

      expect(store.pendingSend).toMatchObject({
        subject: 'Great news \\o/',
        text: 'Thanks :) <3',
        html: '<p>Thanks <strong>:)</strong> &lt;3</p>',
      })
    })

    it('preserves follow-up threading through the undo-send queue', async () => {
      const fetchMock = stubSendOk()
      const store = useInboxStore()
      armComposer(store)
      store.composerReplyToMessageId = '11111111-1111-1111-1111-111111111111'

      store.sendEmail()
      await vi.advanceTimersByTimeAsync(5000)

      // The reply first loads the original to quote it, then sends.
      const [, sendOptions] = fetchMock.mock.calls.find(([url]) => url === `${SEND_API_URL}/send`)
      expect(JSON.parse(sendOptions.body).replyToMessageId).toBe(
        '11111111-1111-1111-1111-111111111111',
      )
    })

    it('reclaims a removed upload but leaves a forwarded attachment alone', async () => {
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204 })
      vi.stubGlobal('fetch', fetchMock)
      const store = useInboxStore()
      store.composerAttachments = [
        { id: 'att-1', filename: 'forwarded.pdf' },
        { id: 'att-2', filename: 'picked.pdf', source: 'upload' },
      ]

      // A forwarded attachment still belongs to the original message, so
      // dropping it from this draft must not delete anything server-side.
      store.removeComposerAttachment('att-1')
      expect(fetchMock).not.toHaveBeenCalled()

      store.removeComposerAttachment('att-2')
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
      const [url, options] = fetchMock.mock.calls[0]
      expect(url).toBe(`${SEND_API_URL}/send/attachments/att-2`)
      expect(options.method).toBe('DELETE')
      expect(store.composerAttachments).toEqual([])
    })

    it('carries selected forwarded attachment ids through send and undo', async () => {
      const fetchMock = stubSendOk()
      const store = useInboxStore()
      armComposer(store)
      store.composerAttachments = [
        { id: 'att-1', filename: 'plan.pdf', content_type: 'application/pdf', size_bytes: 2048 },
      ]

      store.sendEmail()
      expect(store.composerAttachments).toEqual([])
      expect(store.pendingSend.attachments).toEqual([
        expect.objectContaining({ id: 'att-1', filename: 'plan.pdf' }),
      ])

      store.undoPendingSend()
      expect(fetchMock).not.toHaveBeenCalled()
      expect(store.composerAttachments).toEqual([
        expect.objectContaining({ id: 'att-1', filename: 'plan.pdf' }),
      ])

      store.sendEmail()
      await vi.advanceTimersByTimeAsync(5000)
      expect(JSON.parse(fetchMock.mock.calls[0][1].body).attachmentIds).toEqual(['att-1'])
    })

    it('preserves a follow-up reminder through send and undo', async () => {
      const fetchMock = stubSendOk()
      const store = useInboxStore()
      armComposer(store)
      store.composerFollowUpAt = '2026-08-20T09:00:00.000Z'

      store.sendEmail()
      store.undoPendingSend()

      expect(fetchMock).not.toHaveBeenCalled()
      expect(store.composerFollowUpAt).toBe('2026-08-20T09:00:00.000Z')
    })

    it('undo cancels the send and restores the message in the composer', async () => {
      const fetchMock = stubSendOk()
      const store = useInboxStore()
      armComposer(store)
      store.composerFollowUpAt = '2026-08-03T09:00:00.000Z'

      store.sendEmail()
      store.undoPendingSend()
      await vi.advanceTimersByTimeAsync(6000)

      expect(fetchMock).not.toHaveBeenCalled()
      expect(store.pendingSend).toBeNull()
      expect(store.isComposerActive).toBe(true)
      expect(store.composerTo).toBe('someone@example.com')
      expect(store.composerTextArea).toBe('Checking in.')
    })

    function stubDraftWrites(handle) {
      const fetchMock = vi.fn(async (url, options = {}) => {
        if (String(url).includes('/drafts')) {
          return (
            handle?.(url, options) ?? {
              ok: true,
              status: 200,
              json: async () => ({ draft: { id: 'draft-new' } }),
            }
          )
        }
        throw new Error('network down')
      })
      vi.stubGlobal('fetch', fetchMock)
      return fetchMock
    }

    const draftWrites = (fetchMock) =>
      fetchMock.mock.calls.filter(([url]) => String(url).includes('/drafts'))

    it('undo saves a message started during the countdown to its own row', async () => {
      const fetchMock = stubDraftWrites()
      const store = useInboxStore()
      armComposer(store)
      store.isComposerActive = true
      store.composerDraftId = 'draft-sent'

      store.sendEmail()
      // Another message, already autosaved, is open when Undo is clicked.
      store.openComposer()
      store.composerTo = 'other@example.com'
      store.composerTextArea = 'Another message.'
      store.composerDraftId = 'draft-new'
      store.undoPendingSend()

      expect(store.composerTo).toBe('someone@example.com')
      expect(store.composerDraftId).toBe('draft-sent')
      await vi.waitFor(() => expect(draftWrites(fetchMock)).toHaveLength(1))
      const [url, options] = draftWrites(fetchMock)[0]
      expect(url).toContain('/drafts/draft-new')
      expect(options.method).toBe('PATCH')
      expect(JSON.parse(options.body).text).toBe('Another message.')
      expect(store.composerDraftId).toBe('draft-sent')
    })

    it("undo keeps an in-flight first autosave's row off the restored message", async () => {
      let finishCreate
      const fetchMock = stubDraftWrites((url, options) =>
        options.method === 'POST'
          ? new Promise((resolve) => {
              finishCreate = resolve
            })
          : undefined,
      )
      const store = useInboxStore()
      armComposer(store)
      store.isComposerActive = true
      store.composerDraftId = 'draft-sent'

      store.sendEmail()
      store.openComposer()
      store.composerTo = 'other@example.com'
      store.composerTextArea = 'Another message.'
      store.saveComposerDraft()
      await vi.waitFor(() => expect(finishCreate).toBeDefined())
      store.undoPendingSend()
      finishCreate({ ok: true, status: 201, json: async () => ({ draft: { id: 'draft-new' } }) })

      // The closing save of the other message lands on the row it created.
      await vi.waitFor(() => expect(draftWrites(fetchMock)).toHaveLength(2))
      expect(draftWrites(fetchMock)[1][0]).toContain('/drafts/draft-new')
      expect(store.composerDraftId).toBe('draft-sent')
    })

    it('a failed send saves a message started during the countdown to its own row', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const fetchMock = stubDraftWrites()
      const store = useInboxStore()
      armComposer(store)
      store.isComposerActive = true
      store.composerDraftId = 'draft-sent'

      store.sendEmail()
      store.openComposer()
      store.composerTo = 'other@example.com'
      store.composerTextArea = 'Another message.'
      store.composerDraftId = 'draft-new'
      await vi.advanceTimersByTimeAsync(5000)

      expect(store.composerTo).toBe('someone@example.com')
      expect(store.composerDraftId).toBe('draft-sent')
      await vi.waitFor(() => expect(draftWrites(fetchMock)).toHaveLength(1))
      expect(draftWrites(fetchMock)[0][0]).toContain('/drafts/draft-new')
      expect(JSON.parse(draftWrites(fetchMock)[0][1].body).text).toBe('Another message.')
    })

    it('undoLatestAction prioritizes a queued send', async () => {
      const fetchMock = stubSendOk()
      const store = useInboxStore()
      armComposer(store)
      const otherUndo = vi.fn()
      useToastStore().notify('Marked done.', 'info', { label: 'Undo', run: otherUndo })

      store.sendEmail()
      await store.undoLatestAction()
      await vi.advanceTimersByTimeAsync(6000)

      expect(fetchMock).not.toHaveBeenCalled()
      expect(otherUndo).not.toHaveBeenCalled()
      expect(store.pendingSend).toBeNull()
      expect(store.isComposerActive).toBe(true)
      expect(store.composerTextArea).toBe('Checking in.')
    })

    it('pause freezes the countdown until resumed', async () => {
      const fetchMock = stubSendOk()
      const store = useInboxStore()
      armComposer(store)

      store.sendEmail()
      await vi.advanceTimersByTimeAsync(2000) // 5 -> 3
      store.pausePendingSend()
      await vi.advanceTimersByTimeAsync(10000) // frozen while paused

      expect(store.pendingSend?.secondsLeft).toBe(3)
      expect(fetchMock).not.toHaveBeenCalled()

      store.resumePendingSend()
      await vi.advanceTimersByTimeAsync(3000) // 3 -> 0

      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(store.pendingSend).toBeNull()
    })

    it('restores the message in the composer if the send fails', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
      const fetchMock = vi
        .fn()
        .mockResolvedValue({ ok: false, status: 500, json: async () => ({}) })
      vi.stubGlobal('fetch', fetchMock)
      const store = useInboxStore()
      armComposer(store)

      store.sendEmail()
      await vi.advanceTimersByTimeAsync(5000)

      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(store.pendingSend).toBeNull()
      expect(store.isComposerActive).toBe(true)
      expect(store.composerTextArea).toBe('Checking in.')
      expect(useToastStore().toasts.at(-1)?.message).toBe(
        'Sending was not confirmed. Retry this unchanged draft.',
      )
      expect(consoleError).toHaveBeenCalledWith('Failed to send email:', expect.any(Error))
    })

    it.each([
      [
        422,
        'DELIVERY_REJECTED',
        'The email was rejected. Check the recipients, then send it again.',
      ],
      [503, 'DELIVERY_NOT_SENT', 'Sending was not confirmed. Retry this unchanged draft.'],
      [503, 'DELIVERY_PENDING', 'Delivery is being confirmed. Retry this unchanged draft shortly.'],
      [
        409,
        'DELIVERY_UNCERTAIN',
        'Delivery needs confirmation. Check with the recipient before sending another copy.',
      ],
      [
        409,
        'DELIVERY_CONFLICT',
        'Delivery needs confirmation. Check with the recipient before sending another copy.',
      ],
      [
        409,
        'DELIVERY_REQUEST_ID_REQUIRED',
        'The email was not sent. Check it, then send it again.',
      ],
      [429, undefined, 'The email was not sent. Check it, then send it again.'],
      [500, undefined, 'Sending was not confirmed. Retry this unchanged draft.'],
    ])('explains a %i %s failure', async (status, code, message) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({ ok: false, status, json: async () => ({ code }) }),
      )
      const store = useInboxStore()
      armComposer(store)

      store.sendEmail()
      await vi.advanceTimersByTimeAsync(5000)

      expect(store.isComposerActive).toBe(true)
      expect(useToastStore().toasts.at(-1)?.message).toBe(message)
    })

    it('does not queue a second send while one is already pending', () => {
      stubSendOk()
      const store = useInboxStore()
      armComposer(store)

      store.sendEmail()
      // Simulate a stray second click: the composer is already closed, so
      // re-arm before calling again to prove the pendingSend guard blocks it.
      armComposer(store)
      store.sendEmail()

      expect(store.pendingSend.secondsLeft).toBe(5)
      expect(store.isComposerActive).toBe(false)
    })
  })

  describe('Send Later', () => {
    function armComposer(store) {
      store.composerTo = 'someone@example.com'
      store.composerSubject = 'Hello'
      store.composerTextArea = 'Checking in.'
    }

    it('POSTs sendAt to the send Worker and closes the composer without a countdown', async () => {
      const scheduledSend = {
        id: 'sched-1',
        toAddresses: 'someone@example.com',
        subject: 'Hello',
        scheduledFor: '2026-08-02T09:00:00.000Z',
      }
      const fetchMock = vi
        .fn()
        .mockResolvedValue({ ok: true, json: async () => ({ scheduledSend }) })
      vi.stubGlobal('fetch', fetchMock)
      const store = useInboxStore()
      armComposer(store)
      store.composerFollowUpAt = '2026-08-03T09:00:00.000Z'

      const result = await store.sendEmailLater('2026-08-02T09:00:00.000Z', 'Tomorrow')

      expect(result).toBe(true)
      expect(store.pendingSend).toBeNull()
      expect(store.isComposerActive).toBe(false)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const [url, options] = fetchMock.mock.calls[0]
      expect(url).toBe(`${SEND_API_URL}/send`)
      expect(JSON.parse(options.body)).toMatchObject({
        to: 'someone@example.com',
        subject: 'Hello',
        sendAt: '2026-08-02T09:00:00.000Z',
        followUpAt: '2026-08-03T09:00:00.000Z',
      })
      expect(useToastStore().toasts.at(-1)?.message).toBe('Email scheduled for Tomorrow.')
    })

    it('converts emoji before scheduling an email', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ scheduledSend: { id: 'sched-emoji' } }),
      })
      vi.stubGlobal('fetch', fetchMock)
      const store = useInboxStore()
      store.composerTo = 'someone@example.com'
      store.composerSubject = 'Party 🎉'
      store.composerTextArea = 'See you there 👍'
      store.composerHtml = '<p>See you <strong>there</strong> 👍</p>'

      await store.sendEmailLater('2026-08-02T09:00:00.000Z', 'Tomorrow')

      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
        subject: 'Party \\o/',
        text: 'See you there +1',
        html: '<p>See you <strong>there</strong> +1</p>',
      })
    })

    it.each([
      ['sent', 'Email was already sent.'],
      ['sending', 'The original scheduled email is being sent.'],
      ['failed', 'The original scheduled send failed. Review it in Scheduled.'],
      [
        'uncertain',
        'Delivery needs confirmation. Check with the recipient before sending another copy.',
      ],
    ])('shows the existing %s outcome when retrying a schedule', async (status, message) => {
      const fetchMock = vi
        .fn()
        .mockRejectedValueOnce(new TypeError('Connection lost'))
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ scheduledSend: { id: 'existing-send', status } }),
        })
      vi.stubGlobal('fetch', fetchMock)
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const store = useInboxStore()
      armComposer(store)
      store.isScheduledSendsLoaded = true
      store.scheduledSends = [{ id: 'existing-send', status: 'pending' }]

      expect(await store.sendEmailLater('2026-08-02T09:00:00.000Z', 'Tomorrow')).toBe(false)
      expect(await store.sendEmail()).toBe(true)

      expect(useToastStore().toasts.at(-1)?.message).toBe(message)
      expect(store.scheduledSends).toEqual(
        status === 'sent' ? [] : [{ id: 'existing-send', status }],
      )
      const requests = fetchMock.mock.calls.map(([, options]) => JSON.parse(options.body))
      expect(requests[1]).toEqual(requests[0])
      expect(store.isComposerActive).toBe(false)
    })

    it('includes carried attachment ids when scheduling a forwarded email', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ scheduledSend: { id: 'sched-forward' } }),
      })
      vi.stubGlobal('fetch', fetchMock)
      const store = useInboxStore()
      armComposer(store)
      store.composerAttachments = [{ id: 'att-1', filename: 'plan.pdf' }]

      await store.sendEmailLater('2026-08-02T09:00:00.000Z', 'Tomorrow')

      expect(JSON.parse(fetchMock.mock.calls[0][1].body).attachmentIds).toEqual(['att-1'])
    })

    it('does nothing when the composer has no valid recipient', async () => {
      const fetchMock = vi.fn()
      vi.stubGlobal('fetch', fetchMock)
      const store = useInboxStore()

      const result = await store.sendEmailLater('2026-08-02T09:00:00.000Z', 'Tomorrow')

      expect(result).toBe(false)
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('restores the draft into the composer if scheduling fails', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
      const fetchMock = vi
        .fn()
        .mockResolvedValue(new Response('Too many requests', { status: 429 }))
      vi.stubGlobal('fetch', fetchMock)
      const store = useInboxStore()
      armComposer(store)

      const result = await store.sendEmailLater('2026-08-02T09:00:00.000Z', 'Tomorrow')

      expect(result).toBe(false)
      expect(store.isComposerActive).toBe(true)
      expect(store.composerTo).toBe('someone@example.com')
      expect(useToastStore().toasts.at(-1)?.message).toBe(
        'Scheduling was not confirmed. Retry the original schedule from this draft.',
      )
      expect(consoleError).toHaveBeenCalledWith('Failed to schedule email:', expect.any(Error))
    })

    it('locks sendEmailLater with isSendingEmail for the duration of the request', async () => {
      let resolveSend
      const fetchMock = vi.fn(
        () =>
          new Promise((resolve) => {
            resolveSend = resolve
          }),
      )
      vi.stubGlobal('fetch', fetchMock)
      const store = useInboxStore()
      armComposer(store)

      const first = store.sendEmailLater('2026-08-02T09:00:00.000Z', 'Tomorrow')
      await vi.waitFor(() => expect(store.isSendingEmail).toBe(true))
      const second = await store.sendEmailLater('2026-08-02T09:00:00.000Z', 'Tomorrow')
      expect(second).toBe(false)
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))

      resolveSend({
        ok: true,
        json: async () => ({ scheduledSend: { id: 'sched-1' } }),
      })
      await expect(first).resolves.toBe(true)
      expect(store.isSendingEmail).toBe(false)
    })

    it('loads the pending scheduled-send queue once and caches it', async () => {
      const scheduledSends = [
        { id: 'sched-1', subject: 'Hello', scheduledFor: '2026-08-02T09:00:00.000Z' },
      ]
      const fetchMock = vi
        .fn()
        .mockResolvedValue({ ok: true, json: async () => ({ scheduledSends }) })
      vi.stubGlobal('fetch', fetchMock)
      const store = useInboxStore()

      await store.loadScheduledSends()
      await store.loadScheduledSends()

      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(fetchMock.mock.calls[0][0]).toBe(`${SEND_API_URL}/send/scheduled`)
      expect(store.scheduledSends).toEqual(scheduledSends)
    })

    it('cancels a scheduled send and reopens its content in the composer', async () => {
      const canceled = {
        id: 'sched-1',
        toAddresses: 'someone@example.com',
        subject: 'Hello',
        text: 'Checking in.',
        html: '<p>Checking in.</p>',
        replyToMessageId: null,
        followUpAt: '2026-08-03T09:00:00.000Z',
        attachments: [{ id: 'att-1', filename: 'plan.pdf', size_bytes: 2048 }],
      }
      const fetchMock = vi
        .fn()
        .mockResolvedValue({ ok: true, json: async () => ({ scheduledSend: canceled }) })
      vi.stubGlobal('fetch', fetchMock)
      const store = useInboxStore()
      store.scheduledSends = [{ id: 'sched-1' }, { id: 'sched-2' }]

      await store.cancelScheduledSend({ id: 'sched-1' })

      expect(fetchMock).toHaveBeenCalledWith(
        `${SEND_API_URL}/send/scheduled`,
        expect.objectContaining({ method: 'DELETE' }),
      )
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ id: 'sched-1' })
      expect(store.scheduledSends).toEqual([{ id: 'sched-2' }])
      expect(store.composerTo).toBe('someone@example.com')
      expect(store.composerTextArea).toBe('Checking in.')
      expect(store.composerFollowUpAt).toBe('2026-08-03T09:00:00.000Z')
      expect(store.composerAttachments).toEqual([
        expect.objectContaining({ id: 'att-1', filename: 'plan.pdf' }),
      ])
      expect(store.isComposerActive).toBe(true)
    })

    it('saves the open draft before a cancelled scheduled send takes the composer', async () => {
      const canceled = {
        id: 'sched-1',
        toAddresses: 'someone@example.com',
        subject: 'Hello',
        text: 'Checking in.',
        html: '<p>Checking in.</p>',
        replyToMessageId: null,
        followUpAt: null,
        attachments: [],
      }
      const fetchMock = vi.fn(async (url) =>
        String(url).includes('/drafts')
          ? { ok: true, status: 200, json: async () => ({ draft: { id: 'draft-open' } }) }
          : { ok: true, json: async () => ({ scheduledSend: canceled }) },
      )
      vi.stubGlobal('fetch', fetchMock)
      const store = useInboxStore()
      store.isComposerActive = true
      store.composerTo = 'other@example.com'
      store.composerTextArea = 'Unrelated draft.'
      store.composerDraftId = 'draft-open'
      const session = store.composerSessionId

      await store.cancelScheduledSend({ id: 'sched-1' })

      expect(store.composerTo).toBe('someone@example.com')
      expect(store.composerTextArea).toBe('Checking in.')
      // A fresh row for this message: autosave must not PATCH draft-open.
      expect(store.composerDraftId).toBeNull()
      expect(store.composerSessionId).toBeGreaterThan(session)
      const draftCalls = () => fetchMock.mock.calls.filter(([url]) => url.includes('/drafts'))
      await vi.waitFor(() => expect(draftCalls()).toHaveLength(1))
      expect(draftCalls()[0][0]).toContain('/drafts/draft-open')
      expect(JSON.parse(draftCalls()[0][1].body).text).toBe('Unrelated draft.')
      expect(store.composerDraftId).toBeNull()
    })

    it('reopens a cancelled scheduled send with its Cc and Bcc lines', async () => {
      const canceled = {
        id: 'sched-1',
        toAddresses: 'someone@example.com',
        ccAddresses: 'dana@example.com',
        bccAddresses: 'finance@example.com',
        subject: 'Hello',
        text: 'Checking in.',
        html: '<p>Checking in.</p>',
        replyToMessageId: null,
        followUpAt: null,
        attachments: [],
      }
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({ ok: true, json: async () => ({ scheduledSend: canceled }) }),
      )
      const store = useInboxStore()

      await store.cancelScheduledSend({ id: 'sched-1' })

      expect(store.composerCc).toBe('dana@example.com')
      expect(store.composerBcc).toBe('finance@example.com')
      expect(store.isComposerBlank).toBe(false)
    })

    it('saves the Cc and Bcc lines with the draft and clears them when it closes', async () => {
      const fetchMock = vi.fn(async () => ({
        ok: true,
        status: 201,
        json: async () => ({ draft: { id: 'draft-1', updatedAt: '2026-11-25T10:00:00.000Z' } }),
      }))
      vi.stubGlobal('fetch', fetchMock)
      const store = useInboxStore()
      store.isComposerActive = true
      store.composerCc = 'dana@example.com'
      store.composerBcc = 'finance@example.com'
      // Someone on a copy line is enough for the message to count as started.
      expect(store.isComposerBlank).toBe(false)

      store.closeComposer()

      const draftCalls = () =>
        fetchMock.mock.calls.filter(([url]) => String(url).includes('/drafts'))
      await vi.waitFor(() => expect(draftCalls()).toHaveLength(1))
      expect(JSON.parse(draftCalls()[0][1].body)).toMatchObject({
        to: '',
        cc: 'dana@example.com',
        bcc: 'finance@example.com',
      })
      expect(store.composerCc).toBe('')
      expect(store.composerBcc).toBe('')
      expect(store.drafts[0]).toMatchObject({ cc: 'dana@example.com', bcc: 'finance@example.com' })
    })

    it('reopens a cancelled scheduled reply without the quote it went out with', async () => {
      const canceled = {
        id: 'sched-1',
        toAddresses: 'someone@example.com',
        subject: 'Re: Hello',
        text: 'Sounds good.\n\nOn 1 Sept 2026, Alex wrote:\n> Hello',
        html: '<p>Sounds good.</p><div class="cookie-reply-quote"><p>On 1 Sept 2026, Alex wrote:</p><blockquote>Hello</blockquote></div>',
        replyToMessageId: '11111111-1111-1111-1111-111111111111',
        followUpAt: null,
        attachments: [],
      }
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({ ok: true, json: async () => ({ scheduledSend: canceled }) }),
      )
      const store = useInboxStore()

      await store.cancelScheduledSend({ id: 'sched-1' })

      expect(store.composerHtml).toBe('<p>Sounds good.</p>')
      expect(store.composerTextArea).toBe('Sounds good.')
      expect(store.composerReplyToMessageId).toBe('11111111-1111-1111-1111-111111111111')
    })

    it('throws if the scheduled send can no longer be canceled', async () => {
      const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 404 })
      vi.stubGlobal('fetch', fetchMock)
      const store = useInboxStore()

      await expect(store.cancelScheduledSend({ id: 'sched-1' })).rejects.toThrow(
        'DELETE /send/scheduled responded 404',
      )
    })
  })

  it('finds the open email in the sent list too', async () => {
    const store = useInboxStore()
    store.sentEmails = [{ id: 'sent-1', subject: 'Re: Hello', unread: false }]
    store.messageBodies.set('sent-1', { html: null, text: 'Hi' })
    store.openEmailId = 'sent-1'
    expect(store.openEmail).toEqual(store.sentEmails[0])
  })

  // The chat Worker streams its own small event vocabulary (see askAssistant).
  function chatStream(events) {
    const encoder = new TextEncoder()
    return new ReadableStream({
      start(controller) {
        for (const event of events) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
        }
        controller.close()
      },
    })
  }
  const REPLAYED = [
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 's', arguments: '{}' } }],
    },
    { role: 'tool', tool_call_id: 'c1', content: 'Email from City Construction: plan revised' },
  ]

  it('askAssistant posts the conversation to /chat and streams the answer with sources', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        body: chatStream([
          { type: 'searching', index: 'messages', q: 'renovation' },
          { type: 'message', message: REPLAYED[0] },
          {
            type: 'sources',
            sources: [
              { index: 'messages', id: 'm1', title: 'Revised Floor Plan', subtitle: 'City' },
            ],
          },
          { type: 'message', message: REPLAYED[1] },
          { type: 'token', text: '**City Construction** sent ' },
          { type: 'token', text: 'a revised plan.' },
          { type: 'done' },
        ]),
      }),
    )

    const store = useInboxStore()
    await store.askAssistant('What happened with the renovation?')

    expect(fetch).toHaveBeenCalledWith(`${SEARCH_API_URL}/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-access-token',
      },
      body: JSON.stringify({
        messages: [{ role: 'user', content: 'What happened with the renovation?' }],
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
      signal: expect.any(AbortSignal),
    })
    expect(store.isChatDrawerActive).toBe(true)
    expect(store.chatHistory).toHaveLength(2)
    expect(store.chatHistory[1]).toMatchObject({
      sender: 'ai',
      text: '**City Construction** sent a revised plan.',
      typing: false,
      sources: [{ index: 'messages', id: 'm1', title: 'Revised Floor Plan' }],
    })
    expect(store.isChatLoading).toBe(false)
    expect(store.chatStatus).toBe('')
    // The next turn replays the whole exchange, searches included.
    expect(store.chatMessages).toEqual([
      { role: 'user', content: 'What happened with the renovation?' },
      ...REPLAYED,
      { role: 'assistant', content: '**City Construction** sent a revised plan.' },
    ])

    await store.askAssistant('When?')
    expect(JSON.parse(fetch.mock.calls[1][1].body).messages).toEqual([
      ...store.chatMessages.slice(0, 4),
      { role: 'user', content: 'When?' },
    ])
  })

  it('askAssistant shows an answer that lists emails as the inbox list\u2019s results', async () => {
    const listAnswer = [
      {
        type: 'sources',
        sources: [{ index: 'messages', id: 'm1', title: 'Roof', subtitle: 'Bob' }],
      },
      {
        type: 'sources',
        sources: [
          { index: 'messages', id: 'm2', title: 'Invoice', subtitle: 'Zoom' },
          { index: 'documents', id: 'd1', title: 'Plan', subtitle: '' },
        ],
      },
      { type: 'token', text: 'Two emails:\n1. **Bob** about the roof\n2. **Zoom** invoice' },
      { type: 'done' },
    ]
    const rows = [
      { id: 'm2', from_name: 'Zoom', subject: 'Invoice', sent_at: '2026-11-07T10:00:00Z' },
      { id: 'm1', from_name: 'Bob', subject: 'Roof', sent_at: '2026-11-06T10:00:00Z' },
    ]
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce({ ok: true, body: chatStream(listAnswer) })
        .mockResolvedValueOnce({ ok: true, json: async () => ({ emails: rows }) }),
    )

    const store = useInboxStore()
    store.traditionalEmails = [{ id: 'inbox-row', subject: 'Before' }]
    const listed = await store.askAssistant('Which emails need a reply?')

    expect(listed).toBe(true)
    expect(fetch.mock.calls[1][0]).toBe(`${SEARCH_API_URL}/search?ids=m1%2Cm2`)
    expect(store.activeSearchQuery).toBe('Which emails need a reply?')
    expect(store.traditionalEmails.map((email) => email.id)).toEqual(['m2', 'm1'])
    expect(store.traditionalEmails[0].sender).toBe('Zoom')
    expect(store.isRefreshing).toBe(false)
    // The drawer introduces the inbox results without duplicating the emails.
    expect(store.chatHistory.at(-1).text).toBe('Two emails:')
    expect(store.chatHistory.at(-1).sources).toEqual([
      { index: 'documents', id: 'd1', title: 'Plan', subtitle: '' },
    ])
    expect(store.chatMessages.at(-1).content).toContain('**Zoom** invoice')
  })

  it('askAssistant leaves the inbox list alone for prose, and when the rows cannot be read', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const twoMail = [
      { index: 'messages', id: 'm1', title: 'Roof' },
      { index: 'messages', id: 'm2', title: 'Invoice' },
    ]
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          body: chatStream([
            { type: 'sources', sources: twoMail },
            { type: 'token', text: 'Bob and Zoom both wrote, nothing urgent.' },
            { type: 'done' },
          ]),
        })
        .mockResolvedValueOnce({
          ok: true,
          body: chatStream([
            { type: 'sources', sources: twoMail },
            { type: 'token', text: '1. **Bob**\n2. **Zoom**' },
            { type: 'done' },
          ]),
        })
        .mockResolvedValueOnce({ ok: false, status: 500 }),
    )

    const store = useInboxStore()
    store.traditionalEmails = [{ id: 'inbox-row', subject: 'Before' }]
    expect(await store.askAssistant('Anything from Bob or Zoom?')).toBe(false)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(await store.askAssistant('List them')).toBe(false)
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(store.activeSearchQuery).toBe('')
    expect(store.traditionalEmails.map((email) => email.id)).toEqual(['inbox-row'])
    expect(consoleError).toHaveBeenCalledWith('Assistant results failed:', expect.any(Error))
  })

  it('askAssistant records an apology message when the API fails, and keeps the turn out of the conversation', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }))

    const store = useInboxStore()
    await store.askAssistant('Anything?')

    expect(store.chatHistory[1].text).toContain("couldn't reach the assistant")
    expect(store.chatMessages).toEqual([])
    expect(store.isChatLoading).toBe(false)
    expect(consoleError).toHaveBeenCalledWith('Ask failed:', expect.any(Error))
  })

  it('askAssistant explains a rate limit and an upstream error in its own words', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce({ ok: false, status: 429 })
        .mockResolvedValueOnce({
          ok: true,
          body: chatStream([{ type: 'error' }, { type: 'done' }]),
        }),
    )

    const store = useInboxStore()
    await store.askAssistant('Anything?')
    expect(store.chatHistory.at(-1).text).toContain('faster than the assistant can answer')
    await store.askAssistant('Anything?')
    expect(store.chatHistory.at(-1).text).toContain('something went wrong')
    expect(store.chatMessages).toEqual([])
  })

  it('askAssistant aborts the previous request and ignores a stale answer', async () => {
    let resolveFirst
    const firstResponse = new Promise((resolve) => {
      resolveFirst = resolve
    })
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => firstResponse)
      .mockResolvedValueOnce({
        ok: true,
        body: chatStream([{ type: 'token', text: 'new answer' }, { type: 'done' }]),
      })
    vi.stubGlobal('fetch', fetchMock)

    const store = useInboxStore()
    const first = store.askAssistant('old question')
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    await store.askAssistant('new question')

    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true)
    resolveFirst({
      ok: true,
      body: chatStream([{ type: 'token', text: 'stale answer' }, { type: 'done' }]),
    })
    await first

    expect(
      store.chatHistory.filter((message) => message.sender === 'ai').map((message) => message.text),
    ).toEqual(['new answer'])
    expect(store.isChatLoading).toBe(false)
  })

  it('searches emails and replaces the inbox list with results', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          emails: [
            {
              id: 'zoom-1',
              from_name: 'Zoom Video',
              from_address: 'billing@zoom.us',
              subject: 'Invoice for subscription renewal',
              snippet: 'Your annual Zoom Pro subscription has renewed...',
              body_text: 'Your annual Zoom Pro subscription has renewed.',
              sent_at: new Date().toISOString(),
              is_unread: false,
              is_starred: false,
            },
          ],
        }),
      }),
    )

    const store = useInboxStore()
    await store.searchEmails('  zoom invoice ')

    expect(fetch).toHaveBeenCalledWith(`${SEARCH_API_URL}/search?q=zoom%20invoice`, {
      headers: { Authorization: 'Bearer test-access-token' },
      signal: expect.any(AbortSignal),
    })
    expect(store.activeSearchQuery).toBe('zoom invoice')
    expect(store.traditionalEmails).toHaveLength(1)
    expect(store.traditionalEmails[0].subject).toBe('Invoice for subscription renewal')
    expect(store.isRefreshing).toBe(false)
  })

  it('notifies and keeps the list when search fails', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))

    const store = useInboxStore()
    store.traditionalEmails = [{ id: 'keep-me' }]
    await store.searchEmails('anything')

    expect(store.traditionalEmails).toEqual([{ id: 'keep-me' }])
    expect(store.activeSearchQuery).toBe('')
    expect(useToastStore().toasts[0]).toMatchObject({ kind: 'error' })
    expect(consoleError).toHaveBeenCalledWith('Search failed:', expect.any(Error))
  })

  it('ignores a stale search response that resolves after a newer one', async () => {
    const emailRow = (id, subject) => ({
      id,
      from_name: 'Sender',
      from_address: 's@example.com',
      subject,
      snippet: '',
      body_text: '',
      sent_at: new Date().toISOString(),
      is_unread: false,
      is_starred: false,
    })
    let resolveFirst
    const firstResponse = new Promise((resolve) => {
      resolveFirst = resolve
    })
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockReturnValueOnce(firstResponse)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ emails: [emailRow('new-1', 'Newer result')] }),
        }),
    )

    const store = useInboxStore()
    const first = store.searchEmails('old query')
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())
    const firstSignal = fetch.mock.calls[0][1].signal
    await store.searchEmails('new query')
    expect(firstSignal.aborted).toBe(true)
    expect(store.traditionalEmails[0].subject).toBe('Newer result')

    // The stale response arrives late — it must not clobber the newer results.
    resolveFirst({ ok: true, json: async () => ({ emails: [emailRow('old-1', 'Stale result')] }) })
    await first

    expect(store.traditionalEmails[0].subject).toBe('Newer result')
    expect(store.activeSearchQuery).toBe('new query')
  })

  it('uses keyword-only mode when semantic search is disabled', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ emails: [] }) }),
    )

    const store = useInboxStore()
    await store.searchEmails('quick result', { semantic: false })

    expect(fetch).toHaveBeenCalledWith(`${SEARCH_API_URL}/search?q=quick%20result&mode=keyword`, {
      headers: { Authorization: 'Bearer test-access-token' },
      signal: expect.any(AbortSignal),
    })
  })

  it('clearSearch reloads the full inbox only when a search is active', async () => {
    const store = useInboxStore()

    // No active search: no fetch happens.
    vi.stubGlobal('fetch', vi.fn())
    store.clearSearch()
    expect(fetch).not.toHaveBeenCalled()

    // Active search: clearing reloads /api/emails.
    store.activeSearchQuery = 'zoom'
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ emails: [] }) }),
    )
    await store.clearSearch()
    expect(store.activeSearchQuery).toBe('')
    expect(fetch).toHaveBeenCalledWith(`${EMAILS_API_URL}/emails?limit=50`, {
      headers: { Authorization: 'Bearer test-access-token' },
      signal: expect.any(AbortSignal),
    })
  })

  it('clearSearch invalidates a search that is still in flight', async () => {
    let resolveSearch
    vi.stubGlobal(
      'fetch',
      vi.fn().mockReturnValue(
        new Promise((resolve) => {
          resolveSearch = resolve
        }),
      ),
    )

    const store = useInboxStore()
    store.traditionalEmails = [{ id: 'existing-email' }]
    const searchRequest = store.searchEmails('zoom')
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())

    store.clearSearch()
    resolveSearch({
      ok: true,
      json: async () => ({ emails: [{ id: 'stale-search-result' }] }),
    })
    await searchRequest

    expect(store.activeSearchQuery).toBe('')
    expect(store.traditionalEmails).toEqual([{ id: 'existing-email' }])
    expect(store.isRefreshing).toBe(false)
  })

  it('renames a label and updates labels on loaded emails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          label: {
            id: 'label-1',
            name: 'Money',
            color: '#2f9e44',
            kind: 'user',
            description: 'Bills',
            auto_apply: true,
          },
        }),
      }),
    )

    const store = useInboxStore()
    const label = {
      id: 'label-1',
      name: 'Finance',
      color: '#2f9e44',
      kind: 'user',
      description: 'Bills',
      auto_apply: true,
      message_count: 2,
    }
    store.labels = [label]
    store.traditionalEmails = [{ id: 'mail-1', labels: [{ name: 'Finance', color: '#2f9e44' }] }]
    store.sentEmails = [{ id: 'mail-2', labels: [{ name: 'Finance', color: '#2f9e44' }] }]

    await expect(store.renameLabel(label, '  Money  ')).resolves.toBe(true)

    expect(fetch).toHaveBeenCalledWith(`${LABELS_API_URL}/labels`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-access-token',
      },
      body: JSON.stringify({ id: 'label-1', name: 'Money' }),
      signal: expect.any(AbortSignal),
    })
    expect(store.labels.find((item) => item.id === 'label-1')).toMatchObject({
      name: 'Money',
      message_count: 2,
    })
    expect(store.traditionalEmails[0].labels[0].name).toBe('Money')
    expect(store.sentEmails[0].labels[0].name).toBe('Money')
    expect(useToastStore().toasts.at(-1)?.message).toBe('Label renamed.')
  })

  it('loads tag rules from the API', async () => {
    const rule = {
      id: 'rule-1',
      name: 'Bills',
      label_id: 'label-1',
      match_type: 'all',
      enabled: true,
      conditions: [{ id: 'c1', field: 'subject', operator: 'contains', value: 'invoice' }],
    }
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ rules: [rule] }) }),
    )

    const store = useInboxStore()
    await store.loadRules()

    expect(fetch).toHaveBeenCalledWith(`${LABELS_API_URL}/labels/rules`, {
      headers: { Authorization: 'Bearer test-access-token' },
      signal: expect.any(AbortSignal),
    })
    expect(store.rules).toEqual([rule])
  })

  it('creates a tag rule', async () => {
    const rule = {
      id: 'rule-1',
      name: 'Bills',
      label_id: 'label-1',
      match_type: 'all',
      enabled: true,
      conditions: [{ field: 'subject', operator: 'contains', value: 'invoice', position: 0 }],
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ rule }) }))

    const store = useInboxStore()
    const payload = {
      name: 'Bills',
      label_id: 'label-1',
      match_type: 'all',
      conditions: [{ field: 'subject', operator: 'contains', value: 'invoice' }],
    }
    await expect(store.createRule(payload)).resolves.toEqual(rule)

    expect(fetch).toHaveBeenCalledWith(`${LABELS_API_URL}/labels/rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-access-token' },
      body: JSON.stringify({
        ...payload,
        time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
      signal: expect.any(AbortSignal),
    })
    expect(store.rules).toEqual([rule])
    expect(useToastStore().toasts.at(-1)?.message).toBe('Rule created.')
  })

  it('createRule sends actions and time_zone', async () => {
    const rule = { id: 'rule-1', actions: [{ type: 'star' }] }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ rule }) }))

    const store = useInboxStore()
    const payload = {
      name: 'Starred',
      match_type: 'all',
      actions: [{ type: 'star' }, { type: 'snooze', days: 2 }],
      conditions: [{ field: 'subject', operator: 'contains', value: 'invoice' }],
    }
    await store.createRule(payload)

    expect(fetch).toHaveBeenCalledWith(`${LABELS_API_URL}/labels/rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-access-token' },
      body: JSON.stringify({
        ...payload,
        time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
      signal: expect.any(AbortSignal),
    })
  })

  it('updateRule sends actions and time_zone, but a toggle stays plain', async () => {
    const rule = { id: 'rule-1', enabled: true, actions: [{ type: 'mark_done' }] }
    const store = useInboxStore()
    store.rules = [rule]
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ rule: { ...rule } }) }),
    )

    const actions = [{ type: 'star' }]
    await store.updateRule(rule, { actions })
    expect(fetch).toHaveBeenLastCalledWith(`${LABELS_API_URL}/labels/rules`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-access-token' },
      body: JSON.stringify({
        id: 'rule-1',
        actions,
        time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
      signal: expect.any(AbortSignal),
    })

    await store.updateRule(rule, { enabled: false })
    expect(fetch).toHaveBeenLastCalledWith(`${LABELS_API_URL}/labels/rules`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-access-token' },
      body: JSON.stringify({ id: 'rule-1', enabled: false }),
      signal: expect.any(AbortSignal),
    })
  })

  it.each(['Etc/Unknown', '+05:30', '-03:00'])(
    'rule saves send UTC when the browser zone is %s, which the API refuses',
    async (zone) => {
      const resolved = Intl.DateTimeFormat.prototype.resolvedOptions
      vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function () {
        return { ...resolved.call(this), timeZone: zone }
      })
      const rule = { id: 'rule-1', enabled: true, actions: [{ type: 'star' }] }
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({ ok: true, json: async () => ({ rule: { ...rule } }) }),
      )
      const store = useInboxStore()

      await store.createRule({ name: 'Starred', match_type: 'all', actions: rule.actions })
      expect(JSON.parse(fetch.mock.lastCall[1].body).time_zone).toBe('UTC')

      store.rules = [rule]
      await store.updateRule(rule, { actions: [{ type: 'mark_done' }] })
      expect(JSON.parse(fetch.mock.lastCall[1].body).time_zone).toBe('UTC')
    },
  )

  it('previewRule sends actions to the labels and AI previews', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ total: 0, matches: [] }) }),
    )
    const store = useInboxStore()
    const draft = {
      kind: 'conditions',
      match_type: 'all',
      conditions: [],
      actions: [{ type: 'star' }],
    }
    await store.previewRule(draft, 20)
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ ...draft, after: 20 })
  })

  it('returns null and notifies when creating a rule fails', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))

    const store = useInboxStore()
    await expect(store.createRule({ label_id: 'label-1', conditions: [] })).resolves.toBeNull()
    expect(useToastStore().toasts.at(-1)?.message).toBe('Failed to create rule.')
    expect(consoleError).toHaveBeenCalledWith('Failed to create rule:', expect.any(Error))
  })

  it('updates a rule and rolls back on failure', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const rule = { id: 'rule-1', name: 'Bills', enabled: true }
    const store = useInboxStore()
    store.rules = [rule]

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))
    await expect(store.updateRule(rule, { enabled: false })).resolves.toBe(false)
    expect(rule.enabled).toBe(true)
    expect(useToastStore().toasts.at(-1)?.message).toBe('Failed to update rule.')
    expect(consoleError).toHaveBeenCalledWith('Failed to update rule:', expect.any(Error))

    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue({ ok: true, json: async () => ({ rule: { ...rule, enabled: false } }) }),
    )
    await expect(store.updateRule(rule, { enabled: false })).resolves.toBe(true)
    expect(rule.enabled).toBe(false)
    expect(fetch).toHaveBeenCalledWith(`${LABELS_API_URL}/labels/rules`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-access-token' },
      body: JSON.stringify({ id: 'rule-1', enabled: false }),
      signal: expect.any(AbortSignal),
    })
  })

  it('deletes a rule', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }))

    const store = useInboxStore()
    store.rules = [{ id: 'rule-1' }, { id: 'rule-2' }]
    await store.deleteRule('rule-1')

    expect(fetch).toHaveBeenCalledWith(`${LABELS_API_URL}/labels/rules`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-access-token' },
      body: JSON.stringify({ id: 'rule-1' }),
      signal: expect.any(AbortSignal),
    })
    expect(store.rules).toEqual([{ id: 'rule-2' }])
    expect(useToastStore().toasts.at(-1)?.message).toBe('Rule deleted.')
  })

  it('undoLatestAction runs the newest actionable toast', async () => {
    const store = useInboxStore()
    const olderUndo = vi.fn()
    const newerUndo = vi.fn()
    useToastStore().notify('Informational only.')
    useToastStore().notify('Marked done.', 'info', { label: 'Undo', run: olderUndo })
    useToastStore().notify('Deleted.', 'info', { label: 'Undo', run: newerUndo })

    await expect(store.undoLatestAction()).resolves.toBe(true)

    expect(newerUndo).toHaveBeenCalledTimes(1)
    expect(olderUndo).not.toHaveBeenCalled()
    expect(useToastStore().toasts.some((toast) => toast.message === 'Deleted.')).toBe(false)
  })

  it('undoLatestAction passes over a toast whose action undoes nothing', async () => {
    const store = useInboxStore()
    const undo = vi.fn()
    const open = vi.fn()
    useToastStore().notify('Marked done.', 'info', { label: 'Undo', run: undo })
    useToastStore().notify('Saved to Documents', 'info', { label: 'Open', run: open, undo: false })

    await expect(store.undoLatestAction()).resolves.toBe(true)

    expect(undo).toHaveBeenCalledTimes(1)
    expect(open).not.toHaveBeenCalled()
    expect(useToastStore().toasts.map((toast) => toast.message)).toEqual(['Saved to Documents'])
    await expect(store.undoLatestAction()).resolves.toBe(false)
  })

  it('sends mail through the API with the access token', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: 'msg-1' }) }),
    )

    const store = useInboxStore()
    const result = await store.sendMail({
      to: 'someone@example.com',
      subject: 'Re: Hello',
      text: 'Hi there',
      followUpAt: '2026-08-20T09:00:00.000Z',
    })

    expect(fetch).toHaveBeenCalledWith(`${SEND_API_URL}/send`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-access-token',
      },
      body: expect.any(String),
      redirect: 'error',
      signal: expect.any(AbortSignal),
    })
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      to: 'someone@example.com',
      subject: 'Re: Hello',
      text: 'Hi there',
      followUpAt: '2026-08-20T09:00:00.000Z',
      requestId: expect.any(String),
    })
    expect(result).toEqual({ id: 'msg-1' })
  })

  it('sets and clears a follow-up reminder across loaded mailboxes', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          message: { id: 'sent-1', followUpAt: '2026-08-20T09:00:00.000Z' },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ message: { id: 'sent-1', followUpAt: null } }),
      })
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()
    const inboxEmail = { id: 'sent-1', isSent: true, followUpAt: null }
    const sentEmail = { id: 'sent-1', isSent: true, followUpAt: null }
    store.traditionalEmails = [inboxEmail]
    store.sentEmails = [sentEmail]

    await store.setMessageFollowUp(inboxEmail, '2026-08-20T09:00:00.000Z')

    expect(inboxEmail.followUpAt).toBe('2026-08-20T09:00:00.000Z')
    expect(sentEmail.followUpAt).toBe('2026-08-20T09:00:00.000Z')
    expect(fetchMock).toHaveBeenLastCalledWith(`${SEND_API_URL}/send/follow-up`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-access-token',
      },
      body: JSON.stringify({
        messageId: 'sent-1',
        followUpAt: '2026-08-20T09:00:00.000Z',
      }),
      signal: expect.any(AbortSignal),
    })

    await store.setMessageFollowUp(inboxEmail, null)

    expect(store.traditionalEmails).toEqual([])
    expect(sentEmail.followUpAt).toBeNull()
  })

  it('throws when sending mail fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('Bad gateway', { status: 502 })))

    const store = useInboxStore()
    await expect(
      store.sendMail({ to: 'someone@example.com', subject: 'S', text: 'T' }),
    ).rejects.toThrow('POST /send responded 502')
  })

  it('reports delivery as pending when the send Worker cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))

    const store = useInboxStore()
    const draft = { to: 'someone@example.com', subject: 'S', text: 'T' }
    await expect(store.sendMail(draft)).rejects.toMatchObject({ code: 'DELIVERY_PENDING' })
    // The identity is kept, so the retry is the same request.
    expect(draft.sendIdentity?.requestId).toBeTruthy()
  })

  it('persists read state and updates the unread count', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )

    const store = useInboxStore()
    const email = { id: 'abc-123', unread: true }
    store.traditionalEmails = [email, { id: 'def-456', unread: true }]
    store.unreadInboxCount = 2

    store.setUnread(email, false)
    expect(email.unread).toBe(false)
    expect(store.unreadInboxCount).toBe(1)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled())

    expect(fetch).toHaveBeenCalledWith(`${MESSAGES_API_URL}/messages`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-access-token',
      },
      body: JSON.stringify({ id: 'abc-123', is_unread: false }),
      signal: expect.any(AbortSignal),
    })
  })

  it('reverts read state when persistence fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const store = useInboxStore()
    const email = { id: 'abc-123', unread: true }
    store.traditionalEmails = [email]
    store.unreadInboxCount = 1

    store.setUnread(email, false)
    await vi.waitFor(() => expect(email.unread).toBe(true))
    expect(store.unreadInboxCount).toBe(1)
    expect(useToastStore().toasts.some((t) => t.kind === 'error')).toBe(true)
  })

  it('waits for a pending read PATCH when the state is already set', async () => {
    let finishPatch
    vi.stubGlobal(
      'fetch',
      vi.fn().mockReturnValue(
        new Promise((resolve) => {
          finishPatch = () => resolve({ ok: true, json: async () => ({ message: {} }) })
        }),
      ),
    )

    const store = useInboxStore()
    const email = { id: 'abc-123', unread: true }
    store.traditionalEmails = [email]

    const first = store.setUnread(email, false)
    // A caller that reloads afterwards must not outrun the write in flight.
    const second = store.setUnread(email, false)
    let settled = false
    second.then(() => (settled = true))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(settled).toBe(false)

    finishPatch()
    await first
    await second
    expect(settled).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  describe('markRead', () => {
    const makeUnread = (count) =>
      Array.from({ length: count }, (_, index) => ({ id: `m${index}`, unread: true }))
    const reply = ({ body }) => {
      const { ids } = JSON.parse(body)
      return { ok: true, json: async () => ({ updated: ids.length, ids }) }
    }

    it('marks every copy of each email read in batches of 100', async () => {
      const store = useInboxStore()
      store.traditionalEmails = makeUnread(101)
      store.starredEmails = [{ id: 'm0', unread: true }]
      store.unreadInboxCount = 150
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url, init) => reply(init)),
      )

      await expect(markRead(store, store.traditionalEmails)).resolves.toBe(true)
      expect(fetch.mock.calls.map(([, { body }]) => JSON.parse(body).ids.length)).toEqual([100, 1])
      expect(store.traditionalEmails.some((email) => email.unread)).toBe(false)
      expect(store.starredEmails[0].unread).toBe(false)
      expect(store.unreadInboxCount).toBe(49)
    })

    it('leaves the badge alone for emails outside the loaded inbox', async () => {
      const store = useInboxStore()
      store.starredEmails = makeUnread(1)
      store.unreadInboxCount = 5
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url, init) => reply(init)),
      )
      await markRead(store, store.starredEmails)
      expect(store.starredEmails[0].unread).toBe(false)
      expect(store.unreadInboxCount).toBe(5)
    })

    it('reverts only the batch that failed', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const store = useInboxStore()
      store.traditionalEmails = makeUnread(102)
      store.starredEmails = [{ id: 'm101', unread: true }]
      store.unreadInboxCount = 102
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url, init) =>
          JSON.parse(init.body).ids.includes('m101') ? { ok: false, status: 500 } : reply(init),
        ),
      )

      await expect(markRead(store, store.traditionalEmails)).resolves.toBe(false)
      expect(store.traditionalEmails.filter((email) => email.unread).map(({ id }) => id)).toEqual([
        'm100',
        'm101',
      ])
      expect(store.starredEmails[0].unread).toBe(true)
      expect(store.unreadInboxCount).toBe(2)
      expect(useToastStore().toasts.filter((toast) => toast.kind === 'error')).toHaveLength(1)
    })

    it('keeps every batch read when a refresh lands before any has settled', async () => {
      const store = useInboxStore()
      const rows = Array.from({ length: 101 }, (_, index) => ({ id: `m${index}`, is_unread: true }))
      store.traditionalEmails = rows.map(mapEmailRow)
      store.unreadInboxCount = 101
      const gate = Promise.withResolvers()
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url, init) => {
          await gate.promise
          return reply(init)
        }),
      )
      vi.spyOn(store, 'fetchEmailPage').mockResolvedValue({
        emails: rows,
        nextCursor: null,
        unreadCount: 101,
      })

      const marking = markRead(store, store.traditionalEmails)
      await store.refreshInboxEmails()
      expect(store.traditionalEmails.some((email) => email.unread)).toBe(false)
      expect(store.unreadInboxCount).toBe(0)
      gate.resolve()
      await marking
    })

    it('does not revert an email toggled again while its batch was in flight', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const store = useInboxStore()
      store.traditionalEmails = makeUnread(2)
      store.unreadInboxCount = 2
      const gate = Promise.withResolvers()
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url, { body }) => {
          if (!JSON.parse(body).ids) return { ok: true, json: async () => ({ message: {} }) }
          await gate.promise
          return { ok: false, status: 500 }
        }),
      )

      const marking = markRead(store, store.traditionalEmails)
      store.setUnread(store.traditionalEmails[0], true)
      const toggled = store.setUnread(store.traditionalEmails[0], false)
      gate.resolve()
      await marking
      await toggled
      expect(store.traditionalEmails.map((email) => email.unread)).toEqual([false, true])
      expect(store.unreadInboxCount).toBe(1)
    })

    it('leaves the next account alone when an earlier request fails', async () => {
      const store = useInboxStore()
      store.traditionalEmails = makeUnread(1)
      store.unreadInboxCount = 1
      const gate = Promise.withResolvers()
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          await gate.promise
          return { ok: false, status: 500 }
        }),
      )
      const marking = markRead(store, store.traditionalEmails)
      store.composeGeneration++
      store.unreadInboxCount = 7
      gate.resolve()
      await expect(marking).resolves.toBe(false)
      expect(store.unreadInboxCount).toBe(7)
      expect(useToastStore().toasts).toEqual([])
    })
  })

  it('leaves the inbox badge alone for search results outside the inbox', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
    const store = useInboxStore()
    const done = { id: 'done-1', unread: false, isArchived: true }
    const sent = { id: 'sent-1', unread: true, isSent: true }
    const inbox = { id: 'inbox-1', unread: false }
    store.activeSearchQuery = 'invoice'
    store.traditionalEmails = [done, sent, inbox]
    store.unreadInboxCount = 4

    store.setUnread(done, true)
    store.archiveEmail(sent, false)
    expect(store.unreadInboxCount).toBe(4)

    // A result that is an inbox row still moves the badge.
    store.setUnread(inbox, true)
    expect(store.unreadInboxCount).toBe(5)
  })

  it('openReader marks the email read and exposes it via the openEmail getter', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )

    const store = useInboxStore()
    const email = { id: 'abc-123', unread: true }
    store.traditionalEmails = [email]
    store.unreadInboxCount = 1

    store.openReader(email)
    expect(store.openEmailId).toBe('abc-123')
    expect(store.openEmail).toStrictEqual(email)
    expect(email.unread).toBe(false)

    store.closeReader()
    expect(store.openEmailId).toBe(null)
    expect(store.openEmail).toBe(null)
  })

  it('openEmailFromSearch maps and splices a /search row into traditionalEmails, then opens it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )

    const store = useInboxStore()
    store.traditionalEmails = []
    const row = {
      id: 'search-1',
      subject: 'From search',
      from_name: 'Ada',
      from_address: 'ada@example.com',
      sent_at: '2026-01-01T00:00:00Z',
      is_unread: true,
    }

    store.openEmailFromSearch(row)

    expect(store.openEmailId).toBe('search-1')
    expect(store.openEmail.subject).toBe('From search')
    expect(store.openEmail.unread).toBe(false)
    expect(store.traditionalEmails).toHaveLength(1)
  })

  it('openEmailFromSearch reuses the already-loaded row instead of duplicating it', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )

    const store = useInboxStore()
    const existing = { id: 'e-1', subject: 'Loaded', unread: true }
    store.traditionalEmails = [existing]

    store.openEmailFromSearch({ id: 'e-1', subject: 'Stale copy from the index' })

    expect(store.traditionalEmails).toHaveLength(1)
    expect(store.openEmail).toStrictEqual(existing)
    expect(store.openEmail.subject).toBe('Loaded')
  })

  it('openEmail getter returns null once the email leaves the list', () => {
    const store = useInboxStore()
    const email = { id: 'abc-123', unread: false }
    store.traditionalEmails = [email]
    store.openEmailId = email.id

    store.traditionalEmails = []
    expect(store.openEmail).toBe(null)
  })

  it('archiveEmail leaves the row in a label list that keeps done mail', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )

    const store = useInboxStore()
    const email = { id: 'abc-123', unread: true }
    store.labelFolderKeepsDone = true
    store.traditionalEmails = [email]
    store.labelEmails = [email]

    store.archiveEmail(email, false)
    expect(store.traditionalEmails).toEqual([])
    expect(store.labelEmails.map((e) => e.id)).toEqual(['abc-123'])
    expect(store.labelEmails[0].isArchived).toBe(true)

    // Any other label folder drops the row again.
    store.labelFolderKeepsDone = false
    const other = { id: 'def-456', unread: false }
    store.labelEmails = [other]
    store.archiveEmail(other, false)
    expect(store.labelEmails).toEqual([])
  })

  it('archiveEmail offers Undo that restores the row and unread state', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )

    const store = useInboxStore()
    const email = { id: 'abc-123', unread: true }
    store.traditionalEmails = [email, { id: 'def-456', unread: false }]
    store.unreadInboxCount = 1
    store.openEmailId = email.id

    store.archiveEmail(email)
    expect(store.traditionalEmails.map((e) => e.id)).toEqual(['def-456'])
    expect(store.openEmailId).toBe(null)
    expect(store.unreadInboxCount).toBe(0)

    await vi.waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(`${MESSAGES_API_URL}/messages`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer test-access-token',
        },
        body: JSON.stringify({ id: 'abc-123', is_archived: true, is_unread: false }),
        signal: expect.any(AbortSignal),
      }),
    )

    const toast = useToastStore().toasts.find((item) => item.message === 'Marked done.')
    expect(toast.action.label).toBe('Undo')
    await useToastStore().runToastAction(toast.id)

    expect(store.traditionalEmails.map((e) => e.id)).toEqual(['abc-123', 'def-456'])
    expect(email.unread).toBe(true)
    expect(store.unreadInboxCount).toBe(1)
    expect(fetch).toHaveBeenLastCalledWith(`${MESSAGES_API_URL}/messages`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-access-token',
      },
      body: JSON.stringify({ id: 'abc-123', is_archived: false, is_unread: true }),
      signal: expect.any(AbortSignal),
    })
  })

  describe('setSpam', () => {
    const headers = {
      'Content-Type': 'application/json',
      Authorization: 'Bearer test-access-token',
    }

    beforeEach(() => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
      )
    })

    it('reporting spam moves the email from the inbox to Spam, keeps it unread, and offers Undo', async () => {
      const store = useInboxStore()
      const email = { id: 'abc-123', unread: true, isSpam: false, scheduledFor: null }
      store.traditionalEmails = [email, { id: 'def-456', unread: false, isSpam: false }]
      store.isInboxLoaded = true
      store.isSpamLoaded = true
      store.spamEmails = [{ id: 'old-spam', unread: false, isSpam: true }]
      store.unreadInboxCount = 1
      store.openEmailId = email.id

      store.setSpam(email, true)

      expect(store.traditionalEmails.map((e) => e.id)).toEqual(['def-456'])
      expect(store.spamEmails.map((e) => e.id)).toEqual(['abc-123', 'old-spam'])
      expect(email.isSpam).toBe(true)
      expect(email.unread).toBe(true)
      expect(store.unreadInboxCount).toBe(0)
      expect(store.openEmailId).toBe(null)

      await vi.waitFor(() =>
        expect(fetch).toHaveBeenCalledWith(`${MESSAGES_API_URL}/messages`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ id: 'abc-123', is_spam: true }),
          signal: expect.any(AbortSignal),
        }),
      )

      const toast = useToastStore().toasts.find((item) => item.message === 'Reported as spam.')
      expect(toast.action.label).toBe('Undo')
      await useToastStore().runToastAction(toast.id)

      expect(store.traditionalEmails.map((e) => e.id)).toEqual(['abc-123', 'def-456'])
      expect(store.spamEmails.map((e) => e.id)).toEqual(['old-spam'])
      expect(email.isSpam).toBe(false)
      expect(store.unreadInboxCount).toBe(1)
      expect(fetch).toHaveBeenLastCalledWith(`${MESSAGES_API_URL}/messages`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ id: 'abc-123', is_spam: false }),
        signal: expect.any(AbortSignal),
      })
    })

    it('marking not spam returns the email to the loaded inbox and counts it unread again', async () => {
      const store = useInboxStore()
      const email = { id: 'abc-123', unread: true, isSpam: true, scheduledFor: null }
      store.spamEmails = [email]
      store.isSpamLoaded = true
      store.traditionalEmails = [{ id: 'def-456', unread: false, isSpam: false }]
      store.isInboxLoaded = true
      store.unreadInboxCount = 0

      store.setSpam(email, false)

      expect(store.spamEmails).toEqual([])
      expect(store.traditionalEmails.map((e) => e.id)).toEqual(['abc-123', 'def-456'])
      expect(email.isSpam).toBe(false)
      expect(store.unreadInboxCount).toBe(1)
      await vi.waitFor(() =>
        expect(fetch).toHaveBeenCalledWith(`${MESSAGES_API_URL}/messages`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ id: 'abc-123', is_spam: false }),
          signal: expect.any(AbortSignal),
        }),
      )
      expect(useToastStore().toasts.some((item) => item.message === 'Marked not spam.')).toBe(true)
    })

    it('marking not spam sends a still-snoozed email to Snoozed rather than the inbox', async () => {
      const store = useInboxStore()
      const soon = new Date(Date.now() + 60 * 60 * 1000).toISOString()
      const email = { id: 'snoozed-1', unread: true, isSpam: true, scheduledFor: soon }
      store.spamEmails = [email]
      store.isSpamLoaded = true
      store.traditionalEmails = []
      store.isInboxLoaded = true
      store.snoozedEmails = []
      store.isSnoozedLoaded = true
      store.unreadInboxCount = 0

      store.setSpam(email, false)

      expect(store.traditionalEmails).toEqual([])
      expect(store.snoozedEmails.map((e) => e.id)).toEqual(['snoozed-1'])
      expect(store.unreadInboxCount).toBe(0)
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    })

    it('leaves Starred and label lists alone: they show spam too', async () => {
      const store = useInboxStore()
      const email = { id: 'starred-1', unread: false, isSpam: false, scheduledFor: null }
      store.traditionalEmails = [email]
      store.starredEmails = [email]
      store.isStarredLoaded = true
      store.labelEmails = [email]
      store.isLabelLoaded = true

      store.setSpam(email, true)

      expect(store.traditionalEmails).toEqual([])
      expect(store.starredEmails).toEqual([email])
      expect(store.labelEmails).toEqual([email])
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    })

    it('reporting from Starred also drops the inbox copy of the same message', async () => {
      const store = useInboxStore()
      const inboxCopy = { id: 'copy-1', unread: true, isSpam: false, scheduledFor: null }
      const starredCopy = { id: 'copy-1', unread: true, isSpam: false, scheduledFor: null }
      store.traditionalEmails = [inboxCopy]
      store.isInboxLoaded = true
      store.starredEmails = [starredCopy]
      store.isStarredLoaded = true
      store.unreadInboxCount = 1

      store.setSpam(starredCopy, true)

      expect(store.traditionalEmails).toEqual([])
      expect(store.starredEmails).toEqual([starredCopy])
      expect(inboxCopy.isSpam).toBe(true)
      expect(store.unreadInboxCount).toBe(0)

      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
      const toast = useToastStore().toasts.find((item) => item.message === 'Reported as spam.')
      await useToastStore().runToastAction(toast.id)

      expect(store.traditionalEmails).toEqual([inboxCopy])
      expect(inboxCopy.isSpam).toBe(false)
      expect(store.unreadInboxCount).toBe(1)
    })

    it('a failed earlier request does not roll back a newer toggle', async () => {
      let failFirst
      const first = new Promise((resolve) => {
        failFirst = resolve
      })
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockImplementationOnce(() => first)
          .mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
      )
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const store = useInboxStore()
      const email = { id: 'toggle-1', unread: false, isSpam: false, scheduledFor: null }
      store.starredEmails = [email]
      store.isStarredLoaded = true
      store.spamCount = 0

      store.setSpam(email, true, false)
      store.setSpam(email, false, false)
      store.setSpam(email, true, false)
      expect(email.isSpam).toBe(true)
      expect(store.spamCount).toBe(1)

      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
      failFirst({ ok: false, status: 500 })
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))

      expect(email.isSpam).toBe(true)
      expect(store.spamCount).toBe(1)
    })

    it('reverts the move and reports when the PATCH fails', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const store = useInboxStore()
      const email = { id: 'abc-123', unread: true, isSpam: false, scheduledFor: null }
      store.traditionalEmails = [email]
      store.isInboxLoaded = true
      store.unreadInboxCount = 1

      store.setSpam(email, true)
      expect(store.traditionalEmails).toEqual([])

      await vi.waitFor(() => expect(store.traditionalEmails).toEqual([email]))
      expect(email.isSpam).toBe(false)
      expect(store.unreadInboxCount).toBe(1)
      expect(useToastStore().toasts.some((item) => item.message === 'Failed to report spam.')).toBe(
        true,
      )
    })

    it('keeps the Spam folder count in step with the verdict, and with Undo', async () => {
      const store = useInboxStore()
      const email = { id: 'count-1', unread: false, isSpam: false, scheduledFor: null }
      store.traditionalEmails = [email]
      store.isInboxLoaded = true
      store.spamCount = 0

      store.setSpam(email, true)
      expect(store.spamCount).toBe(1)

      await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
      const toast = useToastStore().toasts.find((item) => item.message === 'Reported as spam.')
      await useToastStore().runToastAction(toast.id)
      expect(store.spamCount).toBe(0)

      store.setSpam(email, true)
      store.setSpam(email, false)
      expect(store.spamCount).toBe(0)
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(4))
    })

    it('sends rapid opposite verdicts in click order, one at a time', async () => {
      let releaseFirst
      const first = new Promise((resolve) => {
        releaseFirst = resolve
      })
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockImplementationOnce(() => first)
          .mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
      )
      const store = useInboxStore()
      const email = { id: 'order-1', unread: false, isSpam: false, scheduledFor: null }
      store.starredEmails = [email]
      store.isStarredLoaded = true

      store.setSpam(email, true, false)
      store.setSpam(email, false, false)

      // The second PATCH waits for the first, however long it takes.
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ id: 'order-1', is_spam: true })

      releaseFirst({ ok: true, json: async () => ({ message: {} }) })
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
      expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ id: 'order-1', is_spam: false })
      expect(email.isSpam).toBe(false)
    })

    it('during a search leaves the result in place but moves the inbox badge', async () => {
      const store = useInboxStore()
      const email = { id: 'search-1', unread: true, isSpam: false, scheduledFor: null }
      store.activeSearchQuery = 'invoice'
      store.traditionalEmails = [email]
      store.isInboxLoaded = true
      store.unreadInboxCount = 3
      store.spamCount = 0

      store.setSpam(email, true)

      expect(store.traditionalEmails).toEqual([email])
      expect(store.unreadInboxCount).toBe(2)
      expect(email.isSpam).toBe(true)
      expect(store.spamCount).toBe(1)
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))

      // Not spam again: the unread, unsnoozed result counts toward the inbox.
      store.setSpam(email, false)

      expect(store.traditionalEmails).toEqual([email])
      expect(store.unreadInboxCount).toBe(3)
      expect(store.spamCount).toBe(0)
    })

    it('during a search leaves the badge alone for results that are not inbox rows', () => {
      const store = useInboxStore()
      const future = new Date(Date.now() + 60 * 60 * 1000).toISOString()
      const snoozed = { id: 's-1', unread: true, isSpam: true, scheduledFor: future }
      const done = { id: 'd-1', unread: true, isSpam: false, isArchived: true }
      store.activeSearchQuery = 'invoice'
      store.traditionalEmails = [snoozed, done]
      store.unreadInboxCount = 3

      store.setSpam(snoozed, false)
      store.setSpam(done, true)

      expect(store.unreadInboxCount).toBe(3)
    })

    it('changes no folder count for archived mail, which neither folder lists', async () => {
      const store = useInboxStore()
      const future = new Date(Date.now() + 60 * 60 * 1000).toISOString()
      const email = {
        id: 'archived-1',
        unread: false,
        isSpam: false,
        isPriority: false,
        isArchived: true,
        scheduledFor: future,
      }
      store.starredEmails = [email]
      store.isStarredLoaded = true
      store.isSpamLoaded = true
      store.spamEmails = []
      store.spamCount = 2
      store.snoozedCount = 2

      store.setSpam(email, true)

      expect(store.spamCount).toBe(2)
      expect(store.snoozedCount).toBe(2)
      expect(store.spamEmails).toEqual([])
      expect(email.isSpam).toBe(true)
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    })

    it('is a no-op when the email already carries that verdict', () => {
      const store = useInboxStore()
      const email = { id: 'abc-123', unread: false, isSpam: true }
      store.spamEmails = [email]

      expect(store.setSpam(email, true)).toBe(null)
      expect(store.spamEmails).toEqual([email])
      expect(fetch).not.toHaveBeenCalled()
    })
  })

  describe('spamCount', () => {
    beforeEach(() => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
      )
    })

    it('is taken from the inbox state bootstrap', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ unreadCount: 2, spamCount: 5, userId: 'user-1' }),
        }),
      )
      const store = useInboxStore()
      await store.loadInboxState()
      expect(store.spamCount).toBe(5)
    })

    it('is refreshed with every first inbox page so new spam surfaces the folder', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ emails: [], nextCursor: null, unreadCount: 0, spamCount: 3 }),
        }),
      )
      const store = useInboxStore()
      await store.loadEmails()
      expect(store.spamCount).toBe(3)

      fetch.mockResolvedValue({
        ok: true,
        json: async () => ({ emails: [], nextCursor: null, unreadCount: 0, spamCount: 0 }),
      })
      await store.refreshInboxEmails()
      expect(store.spamCount).toBe(0)
    })

    it('is left alone by a payload without the field', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ unreadCount: 2, userId: 'user-1' }),
        }),
      )
      const store = useInboxStore()
      store.spamCount = 4
      await store.loadInboxState()
      expect(store.spamCount).toBe(4)
    })

    it('trusts a fully loaded Spam folder over the cached count', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            emails: [{ id: 'a', sent_at: '2026-07-13T12:00:00.000Z', spam_verdict: 'spam' }],
            nextCursor: null,
          }),
        }),
      )
      const store = useInboxStore()
      store.spamCount = 9
      await store.loadSpamEmails()
      expect(store.spamCount).toBe(1)
      expect(store.isSpamLoaded).toBe(true)
    })

    it('drops when a spam email is marked Done or deleted, and returns on Undo', async () => {
      const store = useInboxStore()
      const done = { id: 'abc-123', unread: false, isSpam: true }
      const trashed = { id: 'def-456', unread: false, isSpam: true }
      store.spamEmails = [done, trashed]
      store.spamCount = 2

      store.archiveEmail(done)
      expect(store.spamCount).toBe(1)
      store.deleteEmail(trashed)
      expect(store.spamCount).toBe(0)

      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
      for (const message of ['Marked done.', 'Deleted.']) {
        const toast = useToastStore().toasts.find((item) => item.message === message)
        await useToastStore().runToastAction(toast.id)
      }
      expect(store.spamCount).toBe(2)
    })

    it('does not drop when already-archived spam is marked Done again from Starred', async () => {
      const store = useInboxStore()
      const done = { id: 'abc-123', unread: false, isSpam: true, isArchived: true }
      const trashed = { id: 'def-456', unread: false, isSpam: true, isArchived: true }
      store.starredEmails = [done, trashed]
      store.isStarredLoaded = true
      store.spamCount = 1

      store.archiveEmail(done)
      store.deleteEmail(trashed)
      expect(store.spamCount).toBe(1)
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    })

    it('does not drop when a non-spam email is marked Done', async () => {
      const store = useInboxStore()
      const email = { id: 'abc-123', unread: false, isSpam: false }
      store.traditionalEmails = [email]
      store.spamCount = 1

      store.archiveEmail(email)
      expect(store.spamCount).toBe(1)
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    })
  })

  it('leaves mail in place when the snooze target has already closed', async () => {
    const store = useInboxStore()
    store.traditionalEmails = [{ id: 'mail', unread: false }]
    vi.spyOn(store, 'sendMessagePatch').mockRejectedValue(new Error('completed'))
    const notify = vi.spyOn(store, 'notify').mockImplementation(() => {})
    expect(
      await smartSnoozeEmail(store, store.traditionalEmails[0], { kind: 'task', target: 'task' }),
    ).toBe(false)
    expect(store.traditionalEmails).toHaveLength(1)
    expect(store.snoozedCount).toBe(0)
    expect(notify).toHaveBeenCalledWith(expect.any(String), 'error')
  })

  describe('snoozedCount', () => {
    const future = () => new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()

    beforeEach(() => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
      )
    })

    it('is taken from the inbox state bootstrap and left alone when absent', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ unreadCount: 0, snoozedCount: 4, userId: 'user-1' }),
        }),
      )
      const store = useInboxStore()
      await store.loadInboxState()
      expect(store.snoozedCount).toBe(4)

      fetch.mockResolvedValue({ ok: true, json: async () => ({ unreadCount: 0 }) })
      await store.loadInboxState({ force: true })
      expect(store.snoozedCount).toBe(4)
    })

    it('rises when an email is snoozed and falls again on Undo', async () => {
      const store = useInboxStore()
      const email = { id: 'abc-123', unread: false, scheduledFor: null }
      store.traditionalEmails = [email]
      store.snoozedCount = 0

      await scheduleEmail(store, email, future(), 'Tomorrow')
      expect(store.snoozedCount).toBe(1)

      const toast = useToastStore().toasts.find(
        (item) => item.message === 'Scheduled for Tomorrow.',
      )
      await useToastStore().runToastAction(toast.id)
      expect(store.snoozedCount).toBe(0)
    })

    it('keeps confirmed digest, replay and bulk schedules in the offline pages', async () => {
      setOfflineDb(createOfflineDb({ indexedDB: new IDBFactory() }))
      try {
        const store = useInboxStore()
        const date = future()
        const emails = [{ id: 'digest' }, { id: 'queued' }, { id: 'bulk', scheduledFor: null }]
        await writeOfflineCache('inbox:page', { emails, snoozedCount: 0 })
        await writeOfflineCache('folder:snoozed:', { emails: [] })
        fetch.mockImplementation(async (_, options) => ({
          ok: true,
          json: async () => ({ message: JSON.parse(options.body) }),
        }))
        await store.rescheduleDigestItem({ message_id: 'digest' }, date)
        await store.replayMessagePatch({ id: 'queued', scheduled_for: date })
        const undo = []
        await scheduleEmail(store, emails[2], date, 'Later', false, undo, async () => ({
          ids: ['bulk'],
        }))
        expect((await readOfflineCache('inbox:page')).value.snoozedCount).toBe(3)
        await undo[0]()
        expect((await readOfflineCache('inbox:page')).value.snoozedCount).toBe(2)
        expect(
          (await readOfflineCache('folder:snoozed:')).value.emails.map((row) => row.id),
        ).toEqual(['queued', 'digest'])
      } finally {
        setOfflineDb(null)
      }
    })

    it('keeps mail excluded from Snoozed out of the offline count', async () => {
      setOfflineDb(createOfflineDb({ indexedDB: new IDBFactory() }))
      try {
        const store = useInboxStore()
        const date = future()
        await writeOfflineCache('inbox:page', { emails: [], snoozedCount: 0 })
        fetch.mockResolvedValue({
          ok: true,
          json: async () => ({ message: { scheduled_for: date } }),
        })
        for (const flags of [
          { isSpam: true },
          { isArchived: true },
          { screeningStatus: 'held' },
          { screeningStatus: 'blocked' },
        ]) {
          expect(
            await scheduleEmail(
              store,
              { id: 'excluded', scheduledFor: null, ...flags },
              date,
              'Tomorrow',
            ),
          ).toBe(true)
        }
        expect(store.snoozedCount).toBe(0)
        expect((await readOfflineCache('inbox:page')).value.snoozedCount).toBe(0)
      } finally {
        setOfflineDb(null)
      }
    })

    it('reverses the cached count on Undo outside both cached mail pages', async () => {
      setOfflineDb(createOfflineDb({ indexedDB: new IDBFactory() }))
      try {
        const store = useInboxStore()
        const email = { id: 'outside', scheduledFor: null, unread: false }
        const condition = { kind: 'reply', target: 'ada@example.org' }
        await writeOfflineCache('inbox:page', { emails: [], snoozedCount: 2 })
        fetch
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ message: { scheduled_for: future(), smart_snooze: condition } }),
          })
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ message: { scheduled_for: null } }),
          })
        expect(await smartSnoozeEmail(store, email, condition)).toBe(true)
        expect((await readOfflineCache('inbox:page')).value.snoozedCount).toBe(3)
        await useToastStore().runToastAction(useToastStore().toasts.at(-1).id)
        expect((await readOfflineCache('inbox:page')).value.snoozedCount).toBe(2)
      } finally {
        setOfflineDb(null)
      }
    })

    it('writes the original date on Undo even when it matches the new meeting end', async () => {
      const store = useInboxStore()
      const end = '2099-04-02T10:00:00Z'
      const email = { id: 'mail', scheduledFor: end }
      store.snoozedEmails = [email]
      store.nextMeetingWake = '2099-04-02T10:00:00.500Z'
      const condition = { kind: 'event', target: 'meeting', title: 'Design', timeZone: 'UTC' }
      const patch = vi
        .spyOn(store, 'sendMessagePatch')
        .mockResolvedValue({ message: { scheduled_for: end, smart_snooze: condition } })
      expect(await smartSnoozeEmail(store, email, condition)).toBe(true)
      expect(store.nextMeetingWake).toBe(end)
      expect(patch).toHaveBeenCalledTimes(1)
      await useToastStore().runToastAction(useToastStore().toasts.at(-1).id)
      expect(patch).toHaveBeenLastCalledWith(
        email.id,
        { scheduled_for: end },
        expect.any(String),
        true,
      )
      expect(email.smartSnooze).toBeUndefined()
    })

    it('restores the condition when a dated snooze is undone', async () => {
      const store = useInboxStore()
      const condition = { kind: 'reply', target: 'alex@example.org' }
      const email = {
        id: 'abc-123',
        unread: false,
        scheduledFor: '9999-01-01T00:00:00.000Z',
        smartSnooze: condition,
      }
      store.snoozedEmails = [email]
      store.snoozedCount = 1
      const patch = vi.spyOn(store, 'sendMessagePatch').mockResolvedValue({ message: {} })
      await scheduleEmail(store, email, future(), 'Tomorrow')
      expect(email.smartSnooze).toBeNull()
      await useToastStore().runToastAction(useToastStore().toasts.at(-1).id)
      expect(email.smartSnooze).toEqual(condition)
      expect(patch).toHaveBeenLastCalledWith(
        email.id,
        { smart_snooze: condition },
        expect.any(String),
        true,
      )
      expect(store.snoozedCount).toBe(1)
    })

    it('does not double-count a re-snooze of an already snoozed email', async () => {
      const store = useInboxStore()
      const email = { id: 'abc-123', unread: false, scheduledFor: future() }
      store.snoozedEmails = [email]
      store.snoozedCount = 1

      await scheduleEmail(store, email, future(), 'Next week')
      expect(store.snoozedCount).toBe(1)
    })

    it('drops when a snoozed email is marked Done or deleted, and returns on Undo', async () => {
      const store = useInboxStore()
      const done = { id: 'abc-123', unread: false, scheduledFor: future() }
      const trashed = { id: 'def-456', unread: false, scheduledFor: future() }
      store.snoozedEmails = [done, trashed]
      store.snoozedCount = 2

      store.archiveEmail(done)
      expect(store.snoozedCount).toBe(1)
      store.deleteEmail(trashed)
      expect(store.snoozedCount).toBe(0)

      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
      for (const message of ['Marked done.', 'Deleted.']) {
        const toast = useToastStore().toasts.find((item) => item.message === message)
        await useToastStore().runToastAction(toast.id)
      }
      expect(store.snoozedCount).toBe(2)
    })

    it('ignores a due-in-the-past scheduled time: that email is back in the inbox', async () => {
      const store = useInboxStore()
      const past = new Date(Date.now() - 60_000).toISOString()
      const email = { id: 'abc-123', unread: false, scheduledFor: past }
      store.traditionalEmails = [email]
      store.snoozedCount = 0

      store.archiveEmail(email)
      expect(store.snoozedCount).toBe(0)
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    })

    it('moves with the spam verdict, since Snoozed never lists spam', async () => {
      const store = useInboxStore()
      const email = { id: 'snooze-spam-1', unread: false, isSpam: false, scheduledFor: future() }
      store.snoozedEmails = [email]
      store.isSnoozedLoaded = true
      store.snoozedCount = 1

      store.setSpam(email, true)
      expect(store.snoozedCount).toBe(0)

      store.setSpam(email, false)
      expect(store.snoozedCount).toBe(1)
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    })

    it('trusts a fully loaded Snoozed folder over the cached count', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            emails: [{ id: 'a', sent_at: '2026-07-13T12:00:00.000Z' }],
            nextCursor: null,
          }),
        }),
      )
      const store = useInboxStore()
      store.snoozedCount = 9
      await store.loadSnoozedEmails()
      expect(store.snoozedCount).toBe(1)
    })
  })

  describe('scheduledSendCount', () => {
    it('counts the pending Send Later queue', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ scheduledSends: [{ id: 'a' }, { id: 'b' }] }),
        }),
      )
      const store = useInboxStore()
      expect(store.scheduledSendCount).toBe(0)

      await store.loadScheduledSends()
      expect(store.scheduledSendCount).toBe(2)
    })
  })

  describe('spam retention', () => {
    const headers = {
      'Content-Type': 'application/json',
      Authorization: 'Bearer test-access-token',
    }

    it('loads the stored retention and its bounds once', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ spamRetentionDays: 14, defaultDays: 30, minDays: 1, maxDays: 365 }),
        }),
      )
      const store = useInboxStore()
      await store.loadSpamRetention()
      await store.loadSpamRetention()

      expect(store.spamRetentionDays).toBe(14)
      expect(store.spamRetentionBounds).toEqual({ defaultDays: 30, minDays: 1, maxDays: 365 })
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(fetch).toHaveBeenCalledWith(`${EMAILS_API_URL}/emails/spam-retention`, {
        headers: { Authorization: 'Bearer test-access-token' },
        signal: expect.any(AbortSignal),
      })
    })

    it('keeps the default and stays quiet when the load fails', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const store = useInboxStore()
      await store.loadSpamRetention()

      expect(store.spamRetentionDays).toBe(30)
      expect(store.spamRetentionLoaded).toBe(false)
      expect(useToastStore().toasts).toEqual([])
    })

    it('saves through PUT and adopts the server-normalized value', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ spamRetentionDays: 7, defaultDays: 30, minDays: 1, maxDays: 365 }),
        }),
      )
      const store = useInboxStore()
      await expect(store.saveSpamRetention(7.9)).resolves.toBe(7)

      expect(store.spamRetentionDays).toBe(7)
      expect(fetch).toHaveBeenCalledWith(`${EMAILS_API_URL}/emails/spam-retention`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ spamRetentionDays: 7.9 }),
        signal: expect.any(AbortSignal),
      })
    })

    it('lets a save that finishes first win over a slow initial load', async () => {
      let releaseLoad
      const load = new Promise((resolve) => {
        releaseLoad = resolve
      })
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockImplementationOnce(() => load)
          .mockResolvedValue({
            ok: true,
            json: async () => ({
              spamRetentionDays: 14,
              defaultDays: 30,
              minDays: 1,
              maxDays: 365,
            }),
          }),
      )
      const store = useInboxStore()
      const loading = store.loadSpamRetention()
      await store.saveSpamRetention(14)
      expect(store.spamRetentionDays).toBe(14)

      releaseLoad({
        ok: true,
        json: async () => ({ spamRetentionDays: 30, defaultDays: 30, minDays: 1, maxDays: 365 }),
      })
      await loading
      expect(store.spamRetentionDays).toBe(14)
    })

    it('throws on a rejected save and leaves the stored value alone', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 400 }))
      const store = useInboxStore()
      store.spamRetentionDays = 30

      await expect(store.saveSpamRetention(0)).rejects.toThrow('400')
      expect(store.spamRetentionDays).toBe(30)
    })
  })

  it('mapEmailRow previews a row with the AI line, or the snippet without one', () => {
    const sentAt = new Date().toISOString()
    const base = { id: 'a', sent_at: sentAt, snippet: 'Hi, following up on our call.' }
    expect(mapEmailRow({ ...base, ai_preview: ' Framing starts Monday. ' }).preview).toBe(
      'Framing starts Monday.',
    )
    expect(mapEmailRow({ ...base, ai_preview: null }).preview).toBe('Hi, following up on our call.')
    expect(mapEmailRow({ id: 'a', sent_at: sentAt }).preview).toBe('')
  })

  // Email Expiry's delete date for the list marker. A Worker from before
  // the marker sends none.
  it('mapEmailRow carries the delete date as expiresAt', () => {
    const sentAt = '2026-07-13T12:00:00.000Z'
    const expiresAt = '2026-07-16T12:00:00.000Z'
    expect(mapEmailRow({ id: 'a', sent_at: sentAt, expires_at: expiresAt }).expiresAt).toBe(
      expiresAt,
    )
    expect(mapEmailRow({ id: 'b', sent_at: sentAt, expires_at: null }).expiresAt).toBeNull()
    expect(mapEmailRow({ id: 'c', sent_at: sentAt }).expiresAt).toBeNull()
  })

  it('mapEmailRow exposes the spam verdict as isSpam', () => {
    const sentAt = '2026-07-13T12:00:00.000Z'
    expect(mapEmailRow({ id: 'a', sent_at: sentAt, spam_verdict: 'spam' }).isSpam).toBe(true)
    expect(mapEmailRow({ id: 'b', sent_at: sentAt, spam_verdict: 'review' }).isSpam).toBe(false)
    expect(mapEmailRow({ id: 'c', sent_at: sentAt }).isSpam).toBe(false)
  })

  it('deleteEmail offers Undo that restores every list position', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
    const store = useInboxStore()
    const email = { id: 'abc-123', unread: true }
    store.traditionalEmails = [{ id: 'before' }, email, { id: 'after' }]
    store.sentEmails = [email]
    store.unreadInboxCount = 1

    store.deleteEmail(email)

    expect(store.traditionalEmails.map((item) => item.id)).toEqual(['before', 'after'])
    expect(store.sentEmails).toEqual([])
    expect(store.unreadInboxCount).toBe(0)
    const toast = useToastStore().toasts.find((item) => item.message === 'Deleted.')
    expect(toast.action.label).toBe('Undo')

    await useToastStore().runToastAction(toast.id)

    expect(store.traditionalEmails.map((item) => item.id)).toEqual(['before', 'abc-123', 'after'])
    expect(store.sentEmails).toEqual([email])
    expect(store.unreadInboxCount).toBe(1)
    expect(fetch).toHaveBeenLastCalledWith(`${MESSAGES_API_URL}/messages`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-access-token',
      },
      body: JSON.stringify({ id: 'abc-123', is_deleted: false }),
      signal: expect.any(AbortSignal),
    })
  })

  it('toggleStar flips optimistically and reverts on failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const store = useInboxStore()
    const email = { id: 'abc-123', starred: false }
    store.traditionalEmails = [email]

    store.toggleStar(email)
    expect(email.starred).toBe(true)

    await vi.waitFor(() => expect(email.starred).toBe(false))
    expect(useToastStore().toasts.some((t) => t.kind === 'error')).toBe(true)
  })

  it('serializes rapid toggleStar calls so PATCHes reach the server in click order', async () => {
    let resolveFirst
    const first = new Promise((resolve) => {
      resolveFirst = resolve
    })
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => first)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ message: {} }) })
    vi.stubGlobal('fetch', fetchMock)

    const store = useInboxStore()
    const email = { id: 'abc-123', starred: false }
    store.traditionalEmails = [email]

    store.toggleStar(email)
    expect(email.starred).toBe(true)
    store.toggleStar(email)
    expect(email.starred).toBe(false)

    // The second PATCH must not be sent until the first one settles - two
    // in-flight requests could reach the server in either order.
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fetch).toHaveBeenCalledTimes(1)

    resolveFirst({ ok: true, json: async () => ({ message: {} }) })
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))

    expect(fetch.mock.calls[0][1].body).toBe(JSON.stringify({ id: 'abc-123', is_starred: true }))
    expect(fetch.mock.calls[1][1].body).toBe(JSON.stringify({ id: 'abc-123', is_starred: false }))
  })

  it('adds and removes a starred-folder row as soon as star state changes', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: {} }) }),
    )
    const store = useInboxStore()
    const email = { id: 'abc-123', starred: false }
    store.traditionalEmails = [email]
    store.isStarredLoaded = true

    store.toggleStar(email)
    expect(store.starredEmails).toEqual([email])

    store.toggleStar(email)
    expect(store.starredEmails).toEqual([])
  })

  it('notifies when the inbox fails to load', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const store = useInboxStore()
    await store.loadEmails()

    expect(store.traditionalEmails).toEqual([])
    expect(useToastStore().toasts.some((t) => t.kind === 'error')).toBe(true)
    expect(store.isRefreshing).toBe(false)
  })

  it('fetchMessageBody loads the body on demand and caches it by id', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        id: '11111111-1111-1111-1111-111111111111',
        body_html: '<p>Hello</p>',
        body_text: 'Hello',
        thread_id: 'thread-1',
        thread_latest_message_id: '11111111-1111-1111-1111-111111111111',
        thread_summary: 'The saved project update.',
      }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const store = useInboxStore()
    const body = await store.fetchMessageBody('11111111-1111-1111-1111-111111111111')

    expect(body).toEqual({
      html: '<p>Hello</p>',
      text: 'Hello',
      unsubscribe: null,
      thread: [],
      attachments: [],
      threadId: 'thread-1',
      threadLatestMessageId: '11111111-1111-1111-1111-111111111111',
    })
    store.traditionalEmails = [{ id: '11111111-1111-1111-1111-111111111111' }]
    store.openEmailId = '11111111-1111-1111-1111-111111111111'
    expect(store.openEmailSummary).toBe('The saved project update.')
    expect(fetchMock).toHaveBeenCalledWith(
      `${MESSAGES_API_URL}/messages?id=11111111-1111-1111-1111-111111111111&calendar=deferred`,
      { headers: { Authorization: 'Bearer test-access-token' }, signal: expect.any(AbortSignal) },
    )

    // Second call for the same id is served from cache — no second request.
    const again = await store.fetchMessageBody('11111111-1111-1111-1111-111111111111')
    expect(again).toEqual({
      html: '<p>Hello</p>',
      text: 'Hello',
      unsubscribe: null,
      thread: [],
      attachments: [],
      threadId: 'thread-1',
      threadLatestMessageId: '11111111-1111-1111-1111-111111111111',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('fetchMessageBody shares one request between concurrent calls for the same id', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'msg-1', body_html: '<p>Hi</p>', body_text: 'Hi' }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const store = useInboxStore()
    // openReader and the view's openEmailId watcher both call this in the same
    // tick, before the cache has filled — only one request may go out.
    const [first, second] = await Promise.all([
      store.fetchMessageBody('msg-1'),
      store.fetchMessageBody('msg-1'),
    ])

    expect(first).toEqual({
      html: '<p>Hi</p>',
      text: 'Hi',
      unsubscribe: null,
      thread: [],
      attachments: [],
    })
    expect(second).toBe(first)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // A different id after settle still fetches normally.
    await store.fetchMessageBody('msg-2')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('fetchMessageBody retries after a failed fetch instead of caching the in-flight rejection', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 500 })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ id: 'msg-1', body_html: '<p>Hi</p>', body_text: 'Hi' }),
      })
    vi.stubGlobal('fetch', fetchMock)

    const store = useInboxStore()
    expect(await store.fetchMessageBody('msg-1')).toBeNull()
    // The settled in-flight entry must not pin the failure — a later open retries.
    const body = await store.fetchMessageBody('msg-1')
    expect(body).toEqual({
      html: '<p>Hi</p>',
      text: 'Hi',
      unsubscribe: null,
      thread: [],
      attachments: [],
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(consoleError).toHaveBeenCalledWith('Failed to load message body:', expect.any(Error))
  })

  it('fetchMessageBody normalizes a null HTML body and exposes it via openEmailHtml', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ id: 'abc', body_html: null, body_text: 'plain only' }),
      }),
    )

    const store = useInboxStore()
    store.traditionalEmails = [{ id: 'abc', body: 'plain only' }]
    store.openEmailId = 'abc'
    await store.fetchMessageBody('abc')

    expect(store.messageBodies.get('abc')).toEqual({
      html: null,
      text: 'plain only',
      unsubscribe: null,
      thread: [],
      attachments: [],
    })
    expect(store.openEmailHtml).toBe(null)
    expect(store.openEmailText).toBe('plain only')
  })

  it('caches a structured calendar invite and exposes it for the open message', async () => {
    const calendarInvite = {
      title: 'Whitburn Recycling Centre',
      description: 'Booking 1292383',
      location: 'Whitburn Recycling Centre',
      start_at: '2026-09-02T14:00:00Z',
      end_at: '2026-09-02T14:30:00Z',
    }
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          id: 'invite-1',
          body_text: 'Booking',
          calendar_invite: calendarInvite,
        }),
      }),
    )

    const store = useInboxStore()
    store.traditionalEmails = [{ id: 'invite-1', body: 'Booking' }]
    store.openEmailId = 'invite-1'
    await store.fetchMessageBody('invite-1')

    expect(store.messageBodies.get('invite-1').calendarInvite).toEqual(calendarInvite)
    expect(store.openEmailCalendarInvite).toEqual(calendarInvite)
  })

  it('openEmailConversation exposes the whole thread, latest first, once the body fetch lands', async () => {
    const thread = [
      {
        id: 'msg-1',
        from_name: 'Alice',
        snippet: 'First message',
        sent_at: '2026-01-01T00:00:00Z',
      },
      { id: 'msg-2', from_name: 'Bob', snippet: 'Latest reply', sent_at: '2026-01-02T00:00:00Z' },
      { id: 'msg-3', from_name: 'Alice', snippet: 'Newer reply', sent_at: '2026-01-03T00:00:00Z' },
    ]
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ id: 'msg-2', body_html: null, body_text: 'Latest reply', thread }),
      }),
    )

    const store = useInboxStore()
    store.traditionalEmails = [{ id: 'msg-2', body: 'Latest reply' }]
    store.openEmailId = 'msg-2'
    expect(store.openEmailConversation).toEqual([])

    await store.fetchMessageBody('msg-2')

    expect(store.openEmailConversation).toEqual([thread[2], thread[1], thread[0]])
    expect(store.messageBodies.get('msg-2').thread).toEqual(thread)
  })

  it('openEmailConversation is empty when the open message is alone in its thread', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          id: 'msg-1',
          body_html: null,
          body_text: 'Only message',
          thread: [{ id: 'msg-1', from_name: 'Alice', snippet: 'Only message' }],
        }),
      }),
    )

    const store = useInboxStore()
    store.traditionalEmails = [{ id: 'msg-1', body: 'Only message' }]
    store.openEmailId = 'msg-1'
    await store.fetchMessageBody('msg-1')

    expect(store.openEmailConversation).toEqual([])
  })

  it('messageBodyById reads any cached body, not only the open message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ id: 'msg-1', body_html: '<p>Hi</p>', body_text: 'Hi' }),
      }),
    )

    const store = useInboxStore()
    store.openEmailId = 'msg-2'
    expect(store.messageBodyById('msg-1')).toBeNull()

    await store.fetchMessageBody('msg-1')

    expect(store.messageBodyById('msg-1')).toMatchObject({ html: '<p>Hi</p>', text: 'Hi' })
    expect(store.openEmailHtml).toBeNull()
  })

  it("openEmailAttachments exposes the open message's attachments once the body fetch lands", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          id: 'msg-1',
          body_html: null,
          body_text: 'See attached',
          attachments: [
            {
              id: 'att-1',
              filename: 'plan.pdf',
              content_type: 'application/pdf',
              size_bytes: 1024,
              downloadable: true,
            },
          ],
        }),
      }),
    )

    const store = useInboxStore()
    store.traditionalEmails = [{ id: 'msg-1', body: 'See attached' }]
    store.openEmailId = 'msg-1'
    expect(store.openEmailAttachments).toEqual([])

    await store.fetchMessageBody('msg-1')

    expect(store.openEmailAttachments).toEqual([
      {
        id: 'att-1',
        filename: 'plan.pdf',
        content_type: 'application/pdf',
        size_bytes: 1024,
        downloadable: true,
      },
    ])
  })

  it('reads the attachment bytes and saves them under the original filename', async () => {
    const bytes = new Blob(['%PDF'], { type: 'application/pdf' })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, blob: async () => bytes }))
    // jsdom has neither method; they are set on the real URL so that code
    // building URLs with `new URL` keeps working.
    URL.createObjectURL = vi.fn(() => 'blob:attachment')
    URL.revokeObjectURL = vi.fn()
    // The object URL is released on a timer, after the globals are restored.
    vi.useFakeTimers()
    const downloads = []
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
      downloads.push({ href: this.href, name: this.download })
    })
    const store = useInboxStore()

    await expect(
      store.downloadAttachment({
        id: 'att-1',
        filename: 'Information_Form and Benefits.docx',
        downloadable: true,
      }),
    ).resolves.toBe(true)

    expect(fetch).toHaveBeenCalledWith(`${MESSAGES_API_URL}/messages/attachment-content?id=att-1`, {
      headers: { Authorization: 'Bearer test-access-token' },
      signal: expect.any(AbortSignal),
    })
    expect(URL.createObjectURL).toHaveBeenCalledWith(bytes)
    expect(click).toHaveBeenCalledOnce()
    expect(downloads).toEqual([
      { href: 'blob:attachment', name: 'Information_Form and Benefits.docx' },
    ])
    vi.runAllTimers()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:attachment')
    vi.useRealTimers()
    delete URL.createObjectURL
    delete URL.revokeObjectURL
  })

  describe('unsubscribe', () => {
    const EMAIL = { id: 'news-1', sender: 'Daily Bites' }

    function stubUnsubscribeResponse(result) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => result }))
    }

    it('records a one-click unsubscribe against the cached body and marks it done', async () => {
      stubUnsubscribeResponse({ status: 'unsubscribed', method: 'one-click' })
      const store = useInboxStore()
      store.archiveEmail = vi.fn()
      store.messageBodies.set('news-1', { html: null, text: 'hi' })

      await store.unsubscribeEmail(EMAIL)

      expect(store.messageBodies.get('news-1').unsubscribed).toBe(true)
      expect(useToastStore().toasts.at(-1).message).toBe('Unsubscribed from Daily Bites.')
      expect(store.archiveEmail).toHaveBeenCalledWith(EMAIL)
      expect(store.unsubscribingId).toBe(null)
    })

    it('sends allow_ai so the server may drive link-only unsubscribe pages', async () => {
      stubUnsubscribeResponse({ status: 'unsubscribed', method: 'ai' })
      const store = useInboxStore()
      store.archiveEmail = vi.fn()

      await store.unsubscribeEmail(EMAIL)

      const [, options] = vi.mocked(fetch).mock.calls[0]
      expect(JSON.parse(options.body)).toEqual({
        id: 'news-1',
        action: 'unsubscribe',
        allow_ai: true,
      })
      expect(store.archiveEmail).toHaveBeenCalledWith(EMAIL)
    })

    it('flags the cached body and does not mark done when the AI attempt fails', async () => {
      stubUnsubscribeResponse({ status: 'ai_failed', method: 'ai', url: 'https://x.example/u' })
      const store = useInboxStore()
      store.archiveEmail = vi.fn()
      store.messageBodies.set('news-1', { html: null, text: 'hi' })

      await store.unsubscribeEmail(EMAIL)

      expect(store.messageBodies.get('news-1').unsubscribeFailed).toBe(true)
      expect(useToastStore().toasts.at(-1).message).toBe(
        'AI could not unsubscribe from Daily Bites.',
      )
      expect(useToastStore().toasts.at(-1).kind).toBe('error')
      expect(store.archiveEmail).not.toHaveBeenCalled()
      expect(store.unsubscribingId).toBe(null)
    })

    it('opens a safe manual unsubscribe link in a disowned new tab', async () => {
      stubUnsubscribeResponse({ status: 'manual', method: 'link', url: 'https://x.example/u?t=1' })
      const open = vi.fn()
      vi.stubGlobal('open', open)
      const store = useInboxStore()

      await store.unsubscribeEmail(EMAIL)

      expect(open).toHaveBeenCalledWith('https://x.example/u?t=1', '_blank', 'noopener')
    })

    // Defence in depth: the URL ultimately comes from a sender-controlled
    // List-Unsubscribe header, so the client re-applies the same policy the
    // API uses rather than navigating to whatever it is handed.
    it.each([
      ['javascript:', 'javascript:alert(1)'],
      ['plain http', 'http://x.example/u'],
      ['credentials in the authority', 'https://user:pw@x.example/u'],
      ['a private host', 'https://intranet.internal/u'],
    ])('refuses to open a manual link with %s', async (_label, url) => {
      stubUnsubscribeResponse({ status: 'manual', method: 'link', url })
      const open = vi.fn()
      vi.stubGlobal('open', open)
      const store = useInboxStore()

      await store.unsubscribeEmail(EMAIL)

      expect(open).not.toHaveBeenCalled()
      expect(useToastStore().toasts.at(-1).message).toBe(
        'This sender offers no automated unsubscribe.',
      )
    })

    it('opens a manual mailto fallback in the composer', async () => {
      stubUnsubscribeResponse({
        status: 'manual',
        method: 'mailto',
        mailto: 'mailto:leave@example.com?subject=Remove%20me',
      })
      const store = useInboxStore()
      const openMailto = vi.spyOn(store, 'openMailto')

      await store.unsubscribeEmail(EMAIL)

      expect(openMailto).toHaveBeenCalledWith('mailto:leave@example.com?subject=Remove%20me')
    })

    it('ignores a manual fallback whose mailto is not actually a mailto URI', async () => {
      stubUnsubscribeResponse({ status: 'manual', method: 'mailto', mailto: 'javascript:alert(1)' })
      const store = useInboxStore()

      await store.unsubscribeEmail(EMAIL)

      expect(useToastStore().toasts.at(-1).message).toBe(
        'This sender offers no automated unsubscribe.',
      )
    })

    it('notifies and clears the in-flight id when the request fails', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const store = useInboxStore()

      await store.unsubscribeEmail(EMAIL)

      expect(useToastStore().toasts.at(-1).message).toBe('Failed to unsubscribe. Please try again.')
      expect(store.unsubscribingId).toBe(null)
    })

    it('ignores a second request while one is already in flight', async () => {
      stubUnsubscribeResponse({ status: 'unsubscribed' })
      const store = useInboxStore()
      store.unsubscribingId = 'news-1'

      await store.unsubscribeEmail(EMAIL)

      expect(fetch).not.toHaveBeenCalled()
    })

    it('sends only one unsubscribe when clicked twice immediately', async () => {
      stubUnsubscribeResponse({ status: 'unsubscribed' })
      const store = useInboxStore()
      store.archiveEmail = vi.fn()

      const first = store.unsubscribeEmail(EMAIL)
      expect(store.unsubscribingId).toBe(EMAIL.id)
      const second = store.unsubscribeEmail(EMAIL)
      await Promise.all([first, second])

      expect(fetch).toHaveBeenCalledOnce()
      expect(store.archiveEmail).toHaveBeenCalledOnce()
      expect(store.unsubscribingId).toBe(null)
    })
  })

  it('fetchMessageBody returns null and does not cache on failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const store = useInboxStore()
    const body = await store.fetchMessageBody('deadbeef-0000-0000-0000-000000000000')

    expect(body).toBe(null)
    expect(store.messageBodies.has('deadbeef-0000-0000-0000-000000000000')).toBe(false)
  })

  it('fetchMessageBody flags the open body as loading during the fetch and clears it after', async () => {
    let resolveFetch
    const pending = new Promise((resolve) => {
      resolveFetch = resolve
    })
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(pending))

    const store = useInboxStore()
    store.traditionalEmails = [{ id: 'msg-1' }]
    store.openEmailId = 'msg-1'

    const promise = store.fetchMessageBody('msg-1')
    // In flight: the getter reports the open email's body as loading.
    expect(store.bodyLoadingId).toBe('msg-1')
    expect(store.isOpenBodyLoading).toBe(true)

    resolveFetch({ ok: true, json: async () => ({ body_html: '<p>hi</p>', body_text: 'hi' }) })
    await promise

    // Settled: loading cleared whether it resolved or rejected.
    expect(store.bodyLoadingId).toBe(null)
    expect(store.isOpenBodyLoading).toBe(false)
  })

  it('fetchMessageBody clears the loading flag when the fetch fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const store = useInboxStore()
    store.openEmailId = 'boom'
    await store.fetchMessageBody('boom')

    expect(store.bodyLoadingId).toBe(null)
    expect(store.isOpenBodyLoading).toBe(false)
  })

  it('fetchMessageBody does not flag loading on a cache hit', async () => {
    const store = useInboxStore()
    store.messageBodies.set('cached', { html: '<p>x</p>', text: 'x' })
    store.openEmailId = 'cached'

    const spy = vi.fn()
    vi.stubGlobal('fetch', spy)

    const body = await store.fetchMessageBody('cached')
    expect(body).toEqual({ html: '<p>x</p>', text: 'x' })
    expect(spy).not.toHaveBeenCalled()
    // A cache hit must never spin — bodyLoadingId stays null throughout.
    expect(store.bodyLoadingId).toBe(null)
    expect(store.isOpenBodyLoading).toBe(false)
  })

  it('reveals an HTML body as soon as the fetch completes', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ body_html: '<p>hi</p>', body_text: 'hi' }),
        }),
      )
      const store = useInboxStore()
      store.traditionalEmails = [{ id: 'msg-1', hasHtml: true }]
      store.openEmailId = 'msg-1'

      const promise = store.fetchMessageBody('msg-1')
      await vi.advanceTimersByTimeAsync(0)
      expect(store.messageBodies.has('msg-1')).toBe(true)
      await promise

      expect(store.messageBodies.get('msg-1')).toMatchObject({ html: '<p>hi</p>' })
      expect(store.isOpenBodyLoading).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not delay revealing a text-only body, since it never shows a spinner', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ body_html: null, body_text: 'plain only' }),
        }),
      )
      const store = useInboxStore()
      store.traditionalEmails = [{ id: 'msg-2', hasHtml: false }]
      store.openEmailId = 'msg-2'

      const promise = store.fetchMessageBody('msg-2')
      await vi.advanceTimersByTimeAsync(0)

      expect(store.messageBodies.has('msg-2')).toBe(true)
      await promise
    } finally {
      vi.useRealTimers()
    }
  })

  it('openReader triggers an on-demand body fetch for the opened email', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'msg-9', body_html: '<b>hi</b>', body_text: 'hi' }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const store = useInboxStore()
    const email = { id: 'msg-9', unread: false }
    store.traditionalEmails = [email]

    store.openReader(email)
    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        `${MESSAGES_API_URL}/messages?id=msg-9&calendar=deferred`,
        {
          headers: { Authorization: 'Bearer test-access-token' },
          signal: expect.any(AbortSignal),
        },
      ),
    )
    await vi.waitFor(() => expect(store.openEmailHtml).toBe('<b>hi</b>'))
  })

  it('scheduleEmail offers Undo that restores the inbox message and due time', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ message: { scheduled_for: '2026-07-15T07:00:00.000Z' } }),
    })
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()
    const email = { id: 'msg-1', unread: true, scheduledFor: null }
    store.traditionalEmails = [email]
    store.unreadInboxCount = 1
    store.openEmailId = email.id

    const success = await scheduleEmail(store, email, '2026-07-15T07:00:00.000Z', 'Tomorrow')

    expect(success).toBe(true)
    expect(store.traditionalEmails).toEqual([])
    expect(store.unreadInboxCount).toBe(0)
    expect(store.openEmailId).toBe(null)
    expect(fetchMock).toHaveBeenCalledWith(`${MESSAGES_API_URL}/messages`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-access-token',
      },
      body: JSON.stringify({ id: 'msg-1', scheduled_for: '2026-07-15T07:00:00.000Z' }),
      signal: expect.any(AbortSignal),
    })
    expect(useToastStore().toasts.at(-1).message).toBe('Scheduled for Tomorrow.')
    expect(useToastStore().toasts.at(-1).action.label).toBe('Undo')

    await useToastStore().runToastAction(useToastStore().toasts.at(-1).id)

    expect(store.traditionalEmails).toEqual([email])
    expect(store.unreadInboxCount).toBe(1)
    expect(email.scheduledFor).toBe(null)
    expect(fetchMock).toHaveBeenLastCalledWith(`${MESSAGES_API_URL}/messages`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-access-token',
      },
      body: JSON.stringify({ id: 'msg-1', scheduled_for: null }),
      signal: expect.any(AbortSignal),
    })
  })

  it('scheduleEmail restores the message and unread count when persistence fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const store = useInboxStore()
    const email = { id: 'msg-1', unread: true, scheduledFor: null }
    store.traditionalEmails = [email]
    store.unreadInboxCount = 1

    const success = await scheduleEmail(store, email, '2026-07-15T07:00:00.000Z', 'Tomorrow')

    expect(success).toBe(false)
    expect(store.traditionalEmails).toEqual([email])
    expect(email.scheduledFor).toBe(null)
    expect(store.unreadInboxCount).toBe(1)
    expect(useToastStore().toasts.at(-1)).toMatchObject({
      message: 'Failed to schedule email.',
      kind: 'error',
    })
  })

  describe('markTopicDone', () => {
    const topic = () => ({
      title: 'Kitchen',
      items: [
        { message_id: 'msg-1', unread: true },
        { message_id: 'msg-2', unread: false },
        { message_id: 'msg-3', unread: true },
      ],
    })

    it('completes read and unread messages, removing rows and updating the badge', async () => {
      const store = useInboxStore()
      store.traditionalEmails = [{ id: 'msg-1', unread: true }]
      store.unreadInboxCount = 5
      const updateMessage = vi.spyOn(store, 'updateMessage').mockResolvedValue({ ok: true })

      const subject = topic()
      await expect(store.markTopicDone(subject)).resolves.toBe(3)

      // Read emails also need to be completed.
      expect(updateMessage.mock.calls.map(([id]) => id)).toEqual(['msg-1', 'msg-2', 'msg-3'])
      expect(updateMessage).toHaveBeenCalledWith('msg-1', { is_archived: true, is_unread: false })
      expect(subject.items.map((i) => i.unread)).toEqual([false, false, false])
      expect(store.traditionalEmails).toEqual([])
      expect(subject.items.every((item) => item.done)).toBe(true)
      expect(store.unreadInboxCount).toBe(3)
    })

    it('keeps the dot and the count for a message that failed to update', async () => {
      const store = useInboxStore()
      store.unreadInboxCount = 5
      vi.spyOn(store, 'updateMessage').mockImplementation(async (id) => {
        if (id === 'msg-3') throw new Error('boom')
        return { ok: true }
      })

      const subject = topic()
      await expect(store.markTopicDone(subject)).resolves.toBe(2)

      expect(subject.items.map((i) => i.unread)).toEqual([false, false, true])
      expect(store.unreadInboxCount).toBe(4)
    })

    it('does nothing when the topic has nothing unfinished', async () => {
      const store = useInboxStore()
      const updateMessage = vi.spyOn(store, 'updateMessage')
      await expect(
        store.markTopicDone({ items: [{ message_id: 'msg-1', unread: false, done: true }] }),
      ).resolves.toBe(0)
      expect(updateMessage).not.toHaveBeenCalled()
    })
  })

  describe('read state across inbox and reader copies', () => {
    it('keeps a reader update newer than a mark-unread overlapping an inbox load', async () => {
      const store = useInboxStore()
      const row = { id: 'm1', sent_at: new Date().toISOString(), is_unread: false }
      store.traditionalEmails = [mapEmailRow(row)]
      const page = Promise.withResolvers()
      vi.spyOn(store, 'fetchEmailPage').mockReturnValue(page.promise)
      const write = vi.spyOn(store, 'updateMessage').mockResolvedValue({})
      const loading = store.loadEmails()
      const unread = store.setUnread(store.traditionalEmails[0], true)
      const item = { id: row.id, unread: true }
      await Promise.all([unread, store.setUnread(item, false)])
      page.resolve({ emails: [row], unreadCount: 5 })
      await loading
      expect(write).toHaveBeenLastCalledWith('m1', { is_unread: false })
      expect(item.unread).toBe(false)
      expect(store.traditionalEmails[0].unread).toBe(false)
      expect(store.unreadInboxCount).toBe(5)
    })

    it('marks an unread item read, clearing its dot, row and the badge', async () => {
      const store = useInboxStore()
      store.traditionalEmails = [{ id: 'msg-1', unread: true }]
      store.unreadInboxCount = 5
      const updateMessage = vi.spyOn(store, 'updateMessage').mockResolvedValue({ ok: true })

      const item = { id: 'msg-1', unread: true }
      await store.setUnread(item, false)

      expect(updateMessage).toHaveBeenCalledWith('msg-1', { is_unread: false })
      expect(item.unread).toBe(false)
      expect(store.traditionalEmails[0].unread).toBe(false)
      expect(store.unreadInboxCount).toBe(4)
    })

    it('does nothing for an item that is already read', async () => {
      const store = useInboxStore()
      const updateMessage = vi.spyOn(store, 'updateMessage')
      await store.setUnread({ id: 'msg-1', unread: false }, false)
      expect(updateMessage).not.toHaveBeenCalled()
    })

    it('restores the reader, inbox row and count and reports a failed update', async () => {
      const store = useInboxStore()
      store.unreadInboxCount = 5
      vi.spyOn(store, 'updateMessage').mockRejectedValue(new Error('boom'))

      const item = { id: 'msg-1', unread: true }
      store.traditionalEmails = [{ ...item }]
      vi.spyOn(console, 'error').mockImplementation(() => {})
      await store.setUnread(item, false)

      expect(useToastStore().toasts.at(-1)).toMatchObject({
        kind: 'error',
        message: 'Failed to update read state.',
      })
      expect(store.traditionalEmails[0].unread).toBe(true)

      expect(item.unread).toBe(true)
      expect(store.unreadInboxCount).toBe(5)
    })
  })

  describe('completeTopicItem', () => {
    it('marks an unread referenced email done and updates its cached state', async () => {
      const store = useInboxStore()
      store.traditionalEmails = [{ id: 'msg-1', unread: true, isArchived: false }]
      store.isDoneLoaded = true
      store.unreadInboxCount = 5
      const updateMessage = vi.spyOn(store, 'updateMessage').mockResolvedValue({ ok: true })

      const item = { message_id: 'msg-1', unread: true }
      await store.completeTopicItem(item)

      expect(updateMessage).toHaveBeenCalledWith('msg-1', {
        is_archived: true,
        is_unread: false,
      })
      expect(item.unread).toBe(false)
      expect(item.done).toBe(true)
      expect(store.traditionalEmails).toEqual([])
      expect(store.doneEmails).toHaveLength(1)
      expect(store.doneEmails[0]).toMatchObject({ id: 'msg-1', unread: false, isArchived: true })
      expect(store.unreadInboxCount).toBe(4)
    })

    it('persists done for an already-read item without changing the unread count', async () => {
      const store = useInboxStore()
      store.traditionalEmails = [{ id: 'msg-1', unread: false, isArchived: false }]
      store.unreadInboxCount = 5
      const updateMessage = vi.spyOn(store, 'updateMessage').mockResolvedValue({ ok: true })

      const item = { message_id: 'msg-1', unread: false }
      await store.completeTopicItem(item)

      expect(updateMessage).toHaveBeenCalledWith('msg-1', {
        is_archived: true,
        is_unread: false,
      })
      expect(store.traditionalEmails).toEqual([])
      expect(store.unreadInboxCount).toBe(5)
    })

    it('does not decrement the unread count from a stale digest flag after the email was read', async () => {
      const store = useInboxStore()
      store.traditionalEmails = [{ id: 'msg-1', unread: false, isArchived: false }]
      store.unreadInboxCount = 5
      vi.spyOn(store, 'updateMessage').mockResolvedValue({ ok: true })

      await store.completeTopicItem({ message_id: 'msg-1', unread: true })

      expect(store.unreadInboxCount).toBe(5)
    })

    it('leaves digest and cached email state unchanged when persistence fails', async () => {
      const store = useInboxStore()
      store.traditionalEmails = [{ id: 'msg-1', unread: true, isArchived: false }]
      store.unreadInboxCount = 5
      vi.spyOn(store, 'updateMessage').mockRejectedValue(new Error('boom'))

      const item = { message_id: 'msg-1', unread: true }
      await expect(store.completeTopicItem(item)).rejects.toThrow('boom')

      expect(item.unread).toBe(true)
      expect(item.done).toBeUndefined()
      expect(store.traditionalEmails[0]).toMatchObject({ unread: true, isArchived: false })
      expect(store.unreadInboxCount).toBe(5)
    })
  })

  describe('rescheduleDigestItem', () => {
    it('delegates to updateMessage with the new scheduled_for', async () => {
      const store = useInboxStore()
      const updateMessage = vi.spyOn(store, 'updateMessage').mockResolvedValue({ ok: true })

      const item = { message_id: 'msg-1' }
      await store.rescheduleDigestItem(item, '2026-08-25T08:00:00.000Z')

      expect(updateMessage).toHaveBeenCalledWith('msg-1', {
        scheduled_for: '2026-08-25T08:00:00.000Z',
      })
    })

    it('rejects when the update fails', async () => {
      const store = useInboxStore()
      vi.spyOn(store, 'updateMessage').mockRejectedValue(new Error('boom'))

      await expect(
        store.rescheduleDigestItem({ message_id: 'msg-1' }, '2026-08-25T08:00:00.000Z'),
      ).rejects.toThrow('boom')
    })
  })
})

describe('finding an email by id', () => {
  it('looks across every list the reader can open from', () => {
    const store = useInboxStore()
    store.traditionalEmails = [{ id: 'a', subject: 'Inbox one' }]
    store.doneEmails = [{ id: 'b', subject: 'Archived one' }]
    store.sentEmails = [{ id: 'c', subject: 'Sent one' }]

    expect(store.emailById('a')).toMatchObject({ subject: 'Inbox one' })
    expect(store.emailById('b')).toMatchObject({ subject: 'Archived one' })
    expect(store.emailById('c')).toMatchObject({ subject: 'Sent one' })
    expect(store.emailById('missing')).toBeNull()
  })

  it('returns null for an empty id rather than the first email', () => {
    const store = useInboxStore()
    store.traditionalEmails = [{ id: 'a', subject: 'Inbox one' }]

    expect(store.emailById('')).toBeNull()
    expect(store.emailById(null)).toBeNull()
  })

  it('still resolves the open email through the same lookup', () => {
    const store = useInboxStore()
    store.traditionalEmails = [{ id: 'a', subject: 'Inbox one' }]
    store.openEmailId = 'a'

    expect(store.openEmail).toMatchObject({ subject: 'Inbox one' })
  })
})

describe('sidebar folder counts', () => {
  it('ignores worker-only processing counts', () => {
    const store = useInboxStore()
    store.applyFolderCounts({ processingCount: 2, starredCount: 1 })
    expect(store.$state).not.toHaveProperty('processingCount')
    expect(store.$state).not.toHaveProperty('processingEmails')
    expect(store.starredCount).toBe(1)
  })
  it('takes Starred, New senders and Blocked counts from the inbox state', async () => {
    const store = useInboxStore()
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          unreadCount: 1,
          starredCount: 2,
          screeningCount: 3,
          blockedCount: 4,
          userId: 'u1',
        }),
      }),
    )
    await store.loadInboxState({ force: true })
    expect(store).toMatchObject({ starredCount: 2, screeningCount: 3, blockedCount: 4 })
  })

  it('keeps the Starred count in step when an email is starred or the star fails', async () => {
    const store = useInboxStore()
    store.starredCount = 0
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const updateMessage = vi.spyOn(store, 'updateMessage').mockRejectedValue(new Error('down'))
    const email = { id: 'm1', starred: false }

    store.toggleStar(email)
    expect(store.starredCount).toBe(1)
    await vi.waitFor(() => expect(updateMessage).toHaveBeenCalled())
    await vi.waitFor(() => expect(store.starredCount).toBe(0))
  })
})

describe('email Categories', () => {
  it('maps the one category returned by list and search endpoints', () => {
    const category = { id: 'c1', name: 'Projects', color: '#1a73e8' }
    const mapped = mapEmailRow({ id: 'm1', sent_at: '2026-09-08T09:00:00Z', category })
    expect(mapped.category).toEqual(category)
  })

  it('replaces the category on every loaded copy of a message', async () => {
    const store = useInboxStore()
    const category = { id: 'c2', name: 'Clients', color: '#7048e8' }
    store.traditionalEmails = [{ id: 'm1', category: null }]
    store.starredEmails = [{ id: 'm1', category: null }]
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ category }),
    })
    vi.stubGlobal('fetch', fetchMock)

    expect(await store.setMessageCategory(store.traditionalEmails[0], category)).toBe(true)
    expect(fetchMock).toHaveBeenCalledWith(`${MESSAGES_API_URL}/messages`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer test-access-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ id: 'm1', action: 'set_category', category_id: 'c2' }),
      signal: expect.any(AbortSignal),
    })
    expect(store.traditionalEmails[0].category).toEqual(category)
    expect(store.starredEmails[0].category).toEqual(category)
  })

  it('marks an email not important everywhere and offers Undo', async () => {
    const store = useInboxStore()
    const important = { id: 'c1', name: 'Important', color: '#d93025' }
    const previous = { priority: 'high', category_id: 'c1' }
    store.traditionalEmails = [{ id: 'm1', isPriority: true, category: important }]
    store.starredEmails = [{ id: 'm1', isPriority: true, category: important }]
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ sender: 'news@shop.example', priority: 'normal', previous }),
      })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ restored: true }) })
    vi.stubGlobal('fetch', fetchMock)

    expect(await store.markNotImportant(store.traditionalEmails[0])).toBe(true)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      id: 'm1',
      action: 'mark_not_important',
    })
    for (const row of [store.traditionalEmails[0], store.starredEmails[0]]) {
      expect(row).toMatchObject({ isPriority: false, category: null })
    }
    const toast = useToastStore().toasts.at(-1)
    expect(toast.message).toContain('news@shop.example')

    expect(await toast.action.run()).toBe(true)
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
      id: 'm1',
      action: 'undo_not_important',
      previous,
    })
    expect(store.starredEmails[0]).toMatchObject({ isPriority: true, category: important })
  })

  it('keeps an ordinary category and restores everything when the request fails', async () => {
    const store = useInboxStore()
    const projects = { id: 'c2', name: 'Projects' }
    store.traditionalEmails = [{ id: 'm1', isPriority: true, category: projects }]
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let resolve
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise((done) => (resolve = done))),
    )

    const pending = store.markNotImportant(store.traditionalEmails[0])
    await vi.waitFor(() => expect(resolve).toBeTypeOf('function'))
    expect(store.traditionalEmails[0]).toMatchObject({ isPriority: false, category: projects })

    resolve({ ok: false, status: 500 })
    expect(await pending).toBe(false)
    expect(store.traditionalEmails[0]).toMatchObject({ isPriority: true, category: projects })
    expect(useToastStore().toasts.at(-1).kind).toBe('error')
  })

  it('clears loaded message assignments when a Category is deleted', async () => {
    const store = useInboxStore()
    const category = { id: 'c1', name: 'Projects', color: '#1a73e8' }
    store.categories = [category]
    store.traditionalEmails = [{ id: 'm1', category }]
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) }),
    )

    expect(await store.deleteCategory('c1')).toBe(true)
    expect(store.categories).toEqual([])
    expect(store.traditionalEmails[0].category).toBeNull()
  })

  it('persists a category notification preference', async () => {
    const store = useInboxStore()
    const category = { id: 'c1', name: 'Projects', notifications_enabled: true }
    store.categories = [category]
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ category: { ...category, notifications_enabled: false } }),
    })
    vi.stubGlobal('fetch', fetchMock)

    expect(await store.setCategoryNotifications(category, false)).toBe(true)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      id: 'c1',
      notifications_enabled: false,
    })
    expect(category.notifications_enabled).toBe(false)
  })

  it('keeps the category notification preference unchanged when saving fails', async () => {
    const store = useInboxStore()
    const category = { id: 'c1', name: 'Projects', notifications_enabled: true }
    store.categories = [category]
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))
    vi.spyOn(console, 'error').mockImplementation(() => {})

    expect(await store.setCategoryNotifications(category, false)).toBe(false)
    expect(category.notifications_enabled).toBe(true)
    expect(store.categoryNotificationSavingIds.size).toBe(0)
  })
})

describe('draft summaries and retry recovery', () => {
  it('fetches the complete draft before opening a summary', async () => {
    const store = useInboxStore()
    const full = {
      id: 'draft-1',
      to: 'a@example.com',
      text: 'Full body '.repeat(100),
      html: '<p>Full</p>',
      attachments: [{ id: 'attachment-1' }],
    }
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ draft: full }) })
    vi.stubGlobal('fetch', fetchMock)
    await store.openDraft({ id: 'draft-1', isSummary: true, preview: 'Full body' })
    expect(fetchMock.mock.calls[0][0]).toContain('/drafts/draft-1')
    expect(store.composerTextArea).toBe(full.text)
    expect(store.composerHtml).toBe(full.html)
    expect(store.composerAttachments).toEqual(full.attachments)
  })

  it('keeps the current composer when the full draft cannot be loaded', async () => {
    const store = useInboxStore()
    store.isComposerActive = true
    store.composerTextArea = 'Unsaved edits'
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }))
    expect(await store.openDraft({ id: 'draft-1', isSummary: true })).toBe(false)
    expect(store.composerTextArea).toBe('Unsaved edits')
  })

  it('requests summaries when loading the drafts list', async () => {
    const store = useInboxStore()
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ drafts: [] }) })
    vi.stubGlobal('fetch', fetchMock)
    await store.loadDrafts()
    expect(fetchMock.mock.calls[0][0]).toContain('/drafts?view=summary')
  })

  it('retries the original scheduled time and request id after an uncertain response', async () => {
    const store = useInboxStore()
    store.composerTo = 'a@example.com'
    store.composerTextArea = 'Body'
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Connection lost'))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ scheduledSend: { id: 'scheduled-1' } }),
      })
    vi.stubGlobal('fetch', fetchMock)
    expect(await store.sendEmailLater('2099-01-01T09:00:00Z', 'later')).toBe(false)
    expect(await store.sendEmailLater('2099-01-01T09:05:00Z', 'five minutes later')).toBe(true)
    const bodies = fetchMock.mock.calls.map(([, options]) => JSON.parse(options.body))
    expect(bodies[0].requestId).toBeTruthy()
    expect(bodies[1].requestId).toBe(bodies[0].requestId)
    expect(bodies[1].sendAt).toBe('2099-01-01T09:00:00Z')
    expect(useToastStore().toasts.at(-1)?.message).toBe(
      `Email scheduled for ${new Date('2099-01-01T09:00:00Z').toLocaleString()}.`,
    )
  })
})

describe('ntfy subscription toggle', () => {
  const subscription = {
    topic: 'cookie-user-topic',
    subscribeUrl: 'https://ntfy.example.com/cookie-user-topic',
  }

  it('keeps a paused subscription so its topic stays available while off', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue({ ok: true, json: async () => ({ ...subscription, enabled: false }) }),
    )
    const store = useInboxStore()

    await store.loadNtfySubscription()

    expect(store.ntfySubscription).toEqual({ ...subscription, enabled: false })
    expect(store.isNtfyEnabled).toBe(false)
  })

  it('keeps the deployment defaults for a user who has not set ntfy up', async () => {
    const defaults = {
      enabled: false,
      defaultServerUrl: 'https://ntfy.example.com',
      tokensSupported: true,
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => defaults }))
    const store = useInboxStore()

    await store.loadNtfySubscription()

    expect(store.ntfySubscription).toEqual(defaults)
    expect(store.isNtfyEnabled).toBe(false)
  })

  it('turning ntfy off keeps the topic and only flips the switch', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204 })
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()
    store.ntfySubscription = { ...subscription, enabled: true }

    await store.disableNtfySubscription()

    expect(fetchMock).toHaveBeenCalledWith(
      `${NOTIFICATIONS_API_URL}/ntfy`,
      expect.objectContaining({ method: 'DELETE' }),
    )
    expect(store.ntfySubscription).toEqual({ ...subscription, enabled: false })
    expect(store.isNtfyEnabled).toBe(false)
  })

  it('saving the server and topic stores the Worker reply and turns ntfy on', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ ...subscription, enabled: true }) })
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()
    store.ntfySubscription = { ...subscription, enabled: false }

    await store.saveNtfySubscription({
      serverUrl: 'https://ntfy.example.com',
      topic: 'cookie-user-topic',
    })

    expect(fetchMock).toHaveBeenCalledWith(
      `${NOTIFICATIONS_API_URL}/ntfy`,
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ serverUrl: 'https://ntfy.example.com', topic: 'cookie-user-topic' }),
      }),
    )
    expect(store.ntfySubscription).toEqual({ ...subscription, enabled: true })
    expect(store.isNtfyEnabled).toBe(true)
  })

  it('surfaces the Worker error code when a save is rejected', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 409,
        json: async () => ({ error: 'topic_taken', message: 'Taken.' }),
      }),
    )
    const store = useInboxStore()
    store.ntfySubscription = { ...subscription, enabled: false }

    await expect(
      store.saveNtfySubscription({ serverUrl: 'https://ntfy.example.com', topic: 'shared' }),
    ).rejects.toMatchObject({ code: 'topic_taken', detail: 'Taken.' })
    expect(store.ntfySubscription).toEqual({ ...subscription, enabled: false })
  })
})

describe('draft optimistic concurrency', () => {
  const DRAFT_ID = 'draft-occ'
  const V1 = '2026-10-02T10:00:00.000Z'
  const V2 = '2026-10-02T10:00:05.000Z'

  function armComposer(store) {
    store.isComposerActive = true
    store.composerTo = 'someone@example.com'
    store.composerSubject = 'Hello'
    store.composerTextArea = 'Checking in.'
  }

  it('sends back the updatedAt each save received', async () => {
    let version = 0
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ draft: { id: DRAFT_ID, updatedAt: `v${++version}` } }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()
    armComposer(store)

    await store.saveComposerDraft()
    await store.saveComposerDraft()
    await store.saveComposerDraft()

    const bodies = fetchMock.mock.calls.map(([, options]) => JSON.parse(options.body))
    expect(bodies[0].expectedUpdatedAt).toBeUndefined()
    expect(bodies[1].expectedUpdatedAt).toBe('v1')
    expect(bodies[2].expectedUpdatedAt).toBe('v2')
  })

  it('sends the version of a draft it opened', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ draft: { id: DRAFT_ID, updatedAt: V2 } }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()
    await store.openDraft({ id: DRAFT_ID, to: 'a@b.com', text: 'Body', updatedAt: V1 })
    store.composerTextArea = 'Body, edited'

    await store.saveComposerDraft()

    expect(JSON.parse(fetchMock.mock.calls[0][1].body).expectedUpdatedAt).toBe(V1)
  })

  it('does not save a draft it opened until something in it changes', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ draft: { id: DRAFT_ID, updatedAt: V2 } }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()
    await store.openDraft({ id: DRAFT_ID, to: 'a@b.com', text: 'Body', updatedAt: V1 })

    store.scheduleComposerDraftSave()
    await store.flushComposerDraft()
    expect(fetchMock).not.toHaveBeenCalled()

    store.composerSubject = 'Now with a subject'
    await store.flushComposerDraft()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Changed back to what was opened, it still differs from the saved row.
    store.composerSubject = ''
    await store.flushComposerDraft()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not save a draft it opened when it is closed unchanged', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()
    await store.openDraft({ id: DRAFT_ID, to: 'a@b.com', text: 'Body', updatedAt: V1 })

    store.closeComposer()
    await store.flushComposerDraft()

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('adopts the server draft and says so when another tab changed it', async () => {
    const current = {
      id: DRAFT_ID,
      to: 'other@example.com',
      subject: 'Edited elsewhere',
      text: 'Newer words',
      html: '<p>Newer words</p>',
      attachments: [],
      updatedAt: V2,
    }
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 409,
      json: async () => ({ error: 'Draft changed elsewhere', draft: current }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()
    const notify = vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})
    await store.openDraft({ id: DRAFT_ID, to: 'a@b.com', text: 'Old words', updatedAt: V1 })
    store.composerTextArea = 'Old words, edited here'

    await store.saveComposerDraft()

    expect(store.composerTextArea).toBe('Newer words')
    expect(store.composerSubject).toBe('Edited elsewhere')
    expect(store.composerDraftId).toBe(DRAFT_ID)
    expect(store.drafts[0]).toMatchObject({ id: DRAFT_ID, text: 'Newer words', updatedAt: V2 })
    expect(notify).toHaveBeenCalledWith(
      'This draft changed in another tab. Showing the latest version; your local edits are kept in Drafts.',
    )

    // The next save is based on the adopted version.
    fetchMock.mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ draft: { id: DRAFT_ID, updatedAt: '2026-10-02T10:00:09.000Z' } }),
    }))
    await store.saveComposerDraft()
    expect(JSON.parse(fetchMock.mock.calls.at(-1)[1].body).expectedUpdatedAt).toBe(V2)
  })

  it('writes only the newest of the saves queued behind one in flight', async () => {
    const store = useInboxStore()
    armComposer(store)
    store.composerDraftId = DRAFT_ID
    const written = []
    let finishFirst
    vi.spyOn(store, 'persistDraft').mockImplementation((draftId, draft) => {
      written.push(draft.text)
      if (written.length === 1) {
        return new Promise((resolve) => {
          finishFirst = () => resolve(DRAFT_ID)
        })
      }
      return Promise.resolve(DRAFT_ID)
    })

    const first = store.saveComposerDraft()
    await vi.waitFor(() => expect(written).toHaveLength(1))
    store.composerTextArea = 'Second pause'
    const second = store.saveComposerDraft()
    store.composerTextArea = 'Third pause'
    const third = store.saveComposerDraft()
    finishFirst()
    await Promise.all([first, second, third])

    expect(written).toEqual(['Checking in.', 'Third pause'])
  })

  it('runs writes to one draft one at a time across surfaces', async () => {
    const resolvers = []
    const fetchMock = vi.fn(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve)
        }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()

    const one = store.persistDraft(DRAFT_ID, { text: 'one' })
    const two = store.persistDraft(DRAFT_ID, { text: 'two' })
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    resolvers[0]({
      ok: true,
      status: 200,
      json: async () => ({ draft: { id: DRAFT_ID, updatedAt: V1 } }),
    })
    await one
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).expectedUpdatedAt).toBe(V1)
    resolvers[1]({
      ok: true,
      status: 200,
      json: async () => ({ draft: { id: DRAFT_ID, updatedAt: V2 } }),
    })
    await expect(two).resolves.toBe(DRAFT_ID)
  })
})

describe('unread count during a refresh', () => {
  const listRow = (id, unread) => ({
    id,
    from_name: 'Sender',
    from_address: 's@example.com',
    subject: `Subject ${id}`,
    snippet: '',
    body_text: '',
    sent_at: new Date().toISOString(),
    is_unread: unread,
    is_starred: false,
  })

  it('keeps the optimistic count while a mark-read is in flight, then takes the server’s', async () => {
    let finishPatch
    const fetchMock = vi.fn((url, options = {}) => {
      if (options.method === 'PATCH') {
        return new Promise((resolve) => {
          finishPatch = () => resolve({ ok: true, status: 200, json: async () => ({}) })
        })
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({ emails: [listRow('a', true)], nextCursor: null, unreadCount: 1 }),
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const store = useInboxStore()
    const email = { id: 'a', unread: true, labels: [] }
    store.traditionalEmails = [email]
    store.unreadInboxCount = 1
    store.isInboxLoaded = true

    store.setUnread(store.traditionalEmails[0], false)
    expect(store.unreadInboxCount).toBe(0)
    await vi.waitFor(() => expect(finishPatch).toBeDefined())

    // The server's count predates the mark-read.
    await store.refreshInboxEmails()
    expect(store.unreadInboxCount).toBe(0)
    expect(store.traditionalEmails[0].unread).toBe(false)

    finishPatch()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await store.refreshInboxEmails()
    expect(store.unreadInboxCount).toBe(1)
  })
})

describe('composer attachment uploads', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('uploads a few files at once and keeps the picked order', async () => {
    const store = useInboxStore()
    const notify = vi.spyOn(useToastStore(), 'notify').mockImplementation(() => {})
    const finish = new Map()
    let running = 0
    let peak = 0
    vi.spyOn(store, 'uploadAttachmentFile').mockImplementation(
      (file) =>
        new Promise((resolve, reject) => {
          running += 1
          peak = Math.max(peak, running)
          finish.set(file.name, (ok) => {
            running -= 1
            if (ok) resolve({ id: `att-${file.name}`, filename: file.name })
            else reject(new Error('upload failed'))
          })
        }),
    )
    const files = ['a', 'b', 'c', 'd', 'e'].map((name) => ({ name, size: 10 }))

    const uploading = store.uploadAttachmentFiles(files)
    await vi.waitFor(() => expect(finish.size).toBe(3))
    expect(store.pendingAttachmentUploads).toBe(3)
    // Finish out of order; one fails.
    finish.get('c')(true)
    finish.get('b')(false)
    await vi.waitFor(() => expect(finish.size).toBe(5))
    finish.get('e')(true)
    finish.get('a')(true)
    finish.get('d')(true)
    const uploaded = await uploading

    expect(peak).toBe(3)
    expect(uploaded.map((attachment) => attachment.id)).toEqual([
      'att-a',
      'att-c',
      'att-d',
      'att-e',
    ])
    expect(uploaded.every((attachment) => attachment.source === 'upload')).toBe(true)
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith('Could not attach b.', 'error')
    expect(store.pendingAttachmentUploads).toBe(0)
  })
})

it('deduplicates folder pages against rows inserted optimistically', async () => {
  const store = useInboxStore()
  store.starredEmails = [{ id: 'already', subject: 'local' }]
  store.starredCursor = 'page-2'
  vi.spyOn(store, 'fetchEmailPage').mockResolvedValue({
    emails: [
      { id: 'already', subject: 'server', sent_at: '2026-10-21T10:00:00Z' },
      { id: 'new', sent_at: '2026-10-21T09:00:00Z' },
    ],
    nextCursor: null,
  })
  await store.loadMoreStarredEmails()
  expect(store.starredEmails.map((row) => row.id)).toEqual(['already', 'new'])
  expect(store.starredEmails[0].subject).toBe('local')
})
