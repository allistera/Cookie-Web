import { defineStore } from 'pinia'

import { MESSAGES_API_URL } from '../lib/apiWorkers'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { addDays, localToday } from '../lib/localDate'
import { calendarEventsUrl } from '../composables/useCalendars'
import { useInboxStore } from './inbox'
import { useToastStore } from './toasts'

function cleanAddress(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
}

function matchesPerson(text, address, fullName) {
  const lower = String(text ?? '').toLowerCase()
  if (!lower) return false
  if (lower.includes(address)) return true
  if (fullName && fullName.length >= 5 && fullName.includes(' ')) {
    return lower.includes(fullName.toLowerCase())
  }
  return false
}

const PEOPLE_CALENDAR_TTL_MS = 5 * 60 * 1000

export const usePeopleStore = defineStore('people', {
  state: () => ({
    ownerSub: null,
    generation: 0,
    calendarCache: null,

    // Directory state
    today: localToday(),
    people: [],
    suggestions: [],
    dueReminders: [],
    upcomingDates: [],
    isLoadingList: false,
    listLoaded: false,
    listError: '',
    listRequestId: 0,

    // Detail state
    activeAddress: '',
    detail: null,
    isLoadingDetail: false,
    detailError: '',
    detailRequestId: 0,
    profileSaveState: 'idle',
    profileSaveSeq: 0,
    // Profile edits that could not be saved, by address, until they are.
    profileDrafts: {},
    mutatingKey: '',
  }),

  actions: {
    setOwner(sub) {
      const owner = sub || null
      if (owner === this.ownerSub) return
      const generation = this.generation + 1
      this.$reset()
      this.ownerSub = owner
      this.generation = generation
    },

    async loadDirectory({ q = '' } = {}) {
      const inbox = useInboxStore()
      this.setOwner(inbox.composeOwnerSub)
      const generation = this.generation
      const inboxGeneration = inbox.composeGeneration
      const requestId = ++this.listRequestId
      const isCurrent = () =>
        generation === this.generation &&
        inboxGeneration === inbox.composeGeneration &&
        requestId === this.listRequestId

      this.isLoadingList = true
      this.listError = ''
      try {
        const headers = await inbox.authHeaders()
        if (!isCurrent()) return
        const today = localToday()
        const params = new URLSearchParams({ today })
        if (q.trim()) params.set('q', q.trim())
        const data = await jsonRequest(`${MESSAGES_API_URL}/messages/people?${params}`, { headers })
        if (!isCurrent()) return
        this.today = data.today || today
        this.people = Array.isArray(data.people) ? data.people : []
        this.suggestions = Array.isArray(data.suggestions) ? data.suggestions : []
        this.dueReminders = Array.isArray(data.dueReminders) ? data.dueReminders : []
        this.upcomingDates = Array.isArray(data.upcomingDates) ? data.upcomingDates : []
        this.listLoaded = true
      } catch (error) {
        if (!isCurrent()) return
        console.error('Failed to load people directory:', error)
        this.listError = error.userMessage || 'Could not load people.'
      } finally {
        if (isCurrent()) this.isLoadingList = false
      }
    },

    async loadPerson(address, { embedded = false } = {}) {
      const normalized = cleanAddress(address)
      if (!normalized) {
        this.activeAddress = ''
        this.detail = null
        return
      }
      const inbox = useInboxStore()
      this.setOwner(inbox.composeOwnerSub)
      const generation = this.generation
      const inboxGeneration = inbox.composeGeneration
      const requestId = ++this.detailRequestId
      const isCurrent = () =>
        generation === this.generation &&
        inboxGeneration === inbox.composeGeneration &&
        requestId === this.detailRequestId

      this.activeAddress = normalized
      if (this.detail?.person?.address !== normalized) {
        this.detail = null
      }
      this.isLoadingDetail = true
      this.detailError = ''
      this.profileSaveState = 'idle'

      try {
        const headers = await inbox.authHeaders()
        if (!isCurrent()) return
        const today = localToday()
        const params = new URLSearchParams({ address: normalized, today })
        if (embedded) params.set('embedded', '1')

        // Also query Google Calendar events (best-effort) in parallel so meetings
        // from connected Google calendars that mention this person appear alongside
        // Cookie events and email invitations. Cache the 360-day range briefly so
        // clicking through contacts doesn't refetch a full year on every click.
        const from = addDays(today, -180)
        const to = addDays(today, 180)
        const cachedCalendar =
          this.calendarCache &&
          this.calendarCache.generation === generation &&
          this.calendarCache.today === today &&
          Date.now() - this.calendarCache.fetchedAt < PEOPLE_CALENDAR_TTL_MS
            ? this.calendarCache.data
            : null
        const [data, calendarData] = await Promise.all([
          jsonRequest(`${MESSAGES_API_URL}/messages/people/detail?${params}`, { headers }),
          cachedCalendar
            ? Promise.resolve(cachedCalendar)
            : jsonRequest(calendarEventsUrl(from, to), { ...UNTRACKED, headers })
                .then((result) => {
                  if (generation === this.generation && result) {
                    this.calendarCache = {
                      generation,
                      today,
                      fetchedAt: Date.now(),
                      data: result,
                    }
                  }
                  return result
                })
                .catch(() => null),
        ])
        if (!isCurrent()) return

        const fullName = String(data?.person?.name ?? '').trim()
        const upcoming = [...(data?.events?.upcoming ?? [])]
        const past = [...(data?.events?.past ?? [])]
        const seenIds = new Set([...upcoming, ...past].map((e) => e.id))

        if (Array.isArray(calendarData?.events)) {
          for (const event of calendarData.events) {
            if (event.source !== 'google' || seenIds.has(event.id)) continue
            if (
              !matchesPerson(event.title, normalized, fullName) &&
              !matchesPerson(event.description, normalized, fullName)
            ) {
              continue
            }
            seenIds.add(event.id)
            const mapped = {
              id: event.id,
              title: event.title,
              description: event.description ?? null,
              location: event.location ?? null,
              date: event.date,
              start: event.start,
              duration: Number(event.duration) || 30,
              allDay: Boolean(event.allDay),
              calendar: event.calendar ?? null,
              calendarName: 'Google Calendar',
              calendarColor: null,
              response: null,
              messageId: null,
              source: 'google',
              htmlLink: event.htmlLink ?? null,
            }
            if (mapped.date >= today) upcoming.push(mapped)
            else past.push(mapped)
          }
          upcoming.sort((a, b) =>
            a.date !== b.date ? a.date.localeCompare(b.date) : a.start.localeCompare(b.start),
          )
          past.sort((a, b) =>
            a.date !== b.date ? b.date.localeCompare(a.date) : b.start.localeCompare(a.start),
          )
        }

        this.today = data.today || today
        this.detail = {
          ...data,
          events: { upcoming, past },
        }
      } catch (error) {
        if (!isCurrent()) return
        console.error('Failed to load person details:', error)
        this.detailError = error.userMessage || 'Could not load this person.'
      } finally {
        if (isCurrent()) this.isLoadingDetail = false
      }
    },

    async saveProfile(address, fields) {
      const normalized = cleanAddress(address)
      const inbox = useInboxStore()
      this.setOwner(inbox.composeOwnerSub)
      const generation = this.generation
      const inboxGeneration = inbox.composeGeneration
      const seq = ++this.profileSaveSeq
      const isCurrentAccount = () =>
        generation === this.generation && inboxGeneration === inbox.composeGeneration
      if (this.detail?.person?.address === normalized) this.profileSaveState = 'saving'
      try {
        const headers = await inbox.authHeaders({ 'Content-Type': 'application/json' })
        if (!isCurrentAccount()) return false
        const data = await jsonRequest(`${MESSAGES_API_URL}/messages/contact-insights`, {
          method: 'PATCH',
          headers,
          body: { address: normalized, ...fields },
        })
        if (!isCurrentAccount()) return false
        delete this.profileDrafts[normalized]
        if (this.detail?.person?.address === normalized && seq === this.profileSaveSeq) {
          this.detail = {
            ...this.detail,
            person: {
              ...this.detail.person,
              ...data.contact,
              name: data.contact.name || this.detail.person.name,
            },
          }
          this.profileSaveState = 'saved'
        }
        const entry = this.people.find((p) => p.address === normalized)
        if (entry) {
          entry.company = data.contact.company ?? null
          entry.role = data.contact.role ?? null
          entry.linkedinUrl = data.contact.linkedinUrl ?? null
        }
        return true
      } catch (error) {
        console.error('Failed to save person profile:', error)
        if (!isCurrentAccount()) return false
        if (this.detail?.person?.address === normalized && seq === this.profileSaveSeq) {
          this.profileSaveState = 'error'
        }
        this.profileDrafts[normalized] = fields
        const reason = error.userMessage ? ` ${error.userMessage}` : ''
        useToastStore().notify(`Could not save your changes to ${normalized}.${reason}`, 'error', {
          label: 'Retry',
          undo: false,
          timeout: 8000,
          run: () => {
            const draft = this.profileDrafts[normalized]
            return draft && this.saveProfile(normalized, draft)
          },
        })
        return false
      }
    },

    async updateKeepInTouch(address, payload) {
      const normalized = cleanAddress(address)
      const inbox = useInboxStore()
      const generation = this.generation
      const isCurrentAccount = () =>
        this.generation === generation && inbox.composeOwnerSub === this.ownerSub
      const key = `kit:${normalized}`
      this.mutatingKey = key
      try {
        const headers = await inbox.authHeaders({ 'Content-Type': 'application/json' })
        if (!isCurrentAccount()) return null
        const today = localToday()
        const data = await jsonRequest(`${MESSAGES_API_URL}/messages/people/keep-in-touch`, {
          method: 'PATCH',
          headers,
          body: { address: normalized, today, ...payload },
        })
        if (!isCurrentAccount()) return null
        const nextKit = data.keepInTouch

        if (this.detail?.person?.address === normalized) {
          this.detail = {
            ...this.detail,
            person: {
              ...this.detail.person,
              keepInTouch: {
                ...this.detail.person.keepInTouch,
                ...nextKit,
              },
            },
          }
        }
        // Keep directory state synchronized without forcing a full flicker.
        const entry = this.people.find((p) => p.address === normalized)
        if (entry) {
          entry.keepInTouch = { ...entry.keepInTouch, ...nextKit }
        }
        this.suggestions = this.suggestions.filter((s) => s.address !== normalized)
        if (nextKit.due) {
          const existing = this.dueReminders.find((r) => r.address === normalized)
          if (existing) existing.keepInTouch = nextKit
        } else {
          this.dueReminders = this.dueReminders.filter((r) => r.address !== normalized)
        }
        return nextKit
      } catch (error) {
        console.error('Failed to update keep in touch reminder:', error)
        if (!isCurrentAccount()) return null
        inbox.notify(error.userMessage || 'Could not update Keep in touch reminder.', 'error')
        return null
      } finally {
        if (isCurrentAccount() && this.mutatingKey === key) this.mutatingKey = ''
      }
    },

    async addDate(address, payload) {
      const normalized = cleanAddress(address)
      const inbox = useInboxStore()
      const generation = this.generation
      const isCurrentAccount = () =>
        this.generation === generation && inbox.composeOwnerSub === this.ownerSub
      const key = `date-add:${normalized}`
      this.mutatingKey = key
      try {
        const headers = await inbox.authHeaders({ 'Content-Type': 'application/json' })
        if (!isCurrentAccount()) return null
        const data = await jsonRequest(`${MESSAGES_API_URL}/messages/people/dates`, {
          method: 'POST',
          headers,
          body: { address: normalized, today: localToday(), ...payload },
        })
        if (!isCurrentAccount()) return null
        if (this.detail?.person?.address === normalized) {
          const nextDates = [...this.detail.dates, data.date].sort(
            (a, b) =>
              (a.daysUntil >= 0 ? a.daysUntil : 1_000_000 - a.daysUntil) -
              (b.daysUntil >= 0 ? b.daysUntil : 1_000_000 - b.daysUntil),
          )
          this.detail = { ...this.detail, dates: nextDates }
        }
        return data.date
      } catch (error) {
        console.error('Failed to add contact date:', error)
        if (!isCurrentAccount()) return null
        inbox.notify(error.userMessage || 'Could not add date.', 'error')
        return null
      } finally {
        if (isCurrentAccount() && this.mutatingKey === key) this.mutatingKey = ''
      }
    },

    async updateDate(id, payload) {
      const inbox = useInboxStore()
      const generation = this.generation
      const isCurrentAccount = () =>
        this.generation === generation && inbox.composeOwnerSub === this.ownerSub
      const key = `date-edit:${id}`
      this.mutatingKey = key
      try {
        const headers = await inbox.authHeaders({ 'Content-Type': 'application/json' })
        if (!isCurrentAccount()) return null
        const data = await jsonRequest(`${MESSAGES_API_URL}/messages/people/dates`, {
          method: 'PATCH',
          headers,
          body: { id, today: localToday(), ...payload },
        })
        if (!isCurrentAccount()) return null
        if (this.detail) {
          const nextDates = this.detail.dates
            .map((item) => (item.id === id ? data.date : item))
            .sort(
              (a, b) =>
                (a.daysUntil >= 0 ? a.daysUntil : 1_000_000 - a.daysUntil) -
                (b.daysUntil >= 0 ? b.daysUntil : 1_000_000 - b.daysUntil),
            )
          this.detail = { ...this.detail, dates: nextDates }
        }
        return data.date
      } catch (error) {
        console.error('Failed to update contact date:', error)
        if (!isCurrentAccount()) return null
        inbox.notify(error.userMessage || 'Could not update date.', 'error')
        return null
      } finally {
        if (isCurrentAccount() && this.mutatingKey === key) this.mutatingKey = ''
      }
    },

    async deleteDate(id) {
      const inbox = useInboxStore()
      const generation = this.generation
      const isCurrentAccount = () =>
        this.generation === generation && inbox.composeOwnerSub === this.ownerSub
      const key = `date-del:${id}`
      this.mutatingKey = key
      try {
        const headers = await inbox.authHeaders()
        if (!isCurrentAccount()) return false
        await jsonRequest(
          `${MESSAGES_API_URL}/messages/people/dates?id=${encodeURIComponent(id)}`,
          {
            method: 'DELETE',
            headers,
          },
        )
        if (!isCurrentAccount()) return false
        if (this.detail) {
          this.detail = {
            ...this.detail,
            dates: this.detail.dates.filter((item) => item.id !== id),
          }
        }
        this.upcomingDates = this.upcomingDates.filter((item) => item.id !== id)
        return true
      } catch (error) {
        console.error('Failed to delete contact date:', error)
        if (!isCurrentAccount()) return false
        inbox.notify(error.userMessage || 'Could not remove date.', 'error')
        return false
      } finally {
        if (isCurrentAccount() && this.mutatingKey === key) this.mutatingKey = ''
      }
    },

    async updateCommitmentStatus(commitmentId, status) {
      const inbox = useInboxStore()
      const generation = this.generation
      const isCurrentAccount = () =>
        this.generation === generation && inbox.composeOwnerSub === this.ownerSub
      const key = `commitment:${commitmentId}`
      this.mutatingKey = key
      try {
        const headers = await inbox.authHeaders({ 'Content-Type': 'application/json' })
        if (!isCurrentAccount()) return false
        await jsonRequest(`${MESSAGES_API_URL}/messages/commitments`, {
          method: 'PATCH',
          headers,
          body: { id: commitmentId, status },
        })
        if (!isCurrentAccount()) return false
        if (this.detail) {
          this.detail = {
            ...this.detail,
            commitments: this.detail.commitments.filter((c) => c.id !== commitmentId),
          }
        }
        return true
      } catch (error) {
        console.error('Failed to update commitment:', error)
        if (!isCurrentAccount()) return false
        inbox.notify(error.userMessage || 'Could not update commitment.', 'error')
        return false
      } finally {
        if (isCurrentAccount() && this.mutatingKey === key) this.mutatingKey = ''
      }
    },
  },
})
