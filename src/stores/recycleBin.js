import { defineStore, getActivePinia } from 'pinia'

import { TASKS_API_URL } from '../lib/apiWorkers'
import { authHeaders } from '../lib/authHeaders'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { onOfflineOwnerChange } from '../lib/offlineCache'

const EMPTY_COUNTS = () => ({
  all: 0,
  email: 0,
  document: 0,
  file: 0,
  task: 0,
  event: 0,
  project: 0,
})

export const useRecycleBinStore = defineStore('recycleBin', {
  state: () => ({
    items: [],
    counts: EMPTY_COUNTS(),
    filter: 'all',
    retentionDays: 30,
    loading: false,
    emptying: false,
    busyIds: {},
    error: '',
    seq: 0,
  }),

  actions: {
    reset() {
      this.seq += 1
      this.items = []
      this.counts = EMPTY_COUNTS()
      this.filter = 'all'
      this.loading = false
      this.emptying = false
      this.busyIds = {}
      this.error = ''
    },

    async load(type = this.filter) {
      const seq = ++this.seq
      this.filter = type
      this.loading = true
      this.error = ''
      try {
        const headers = await authHeaders()
        const params = new URLSearchParams({ type })
        const data = await jsonRequest(`${TASKS_API_URL}/recycle-bin?${params}`, {
          ...UNTRACKED,
          headers,
          cache: 'no-store',
        })
        if (seq !== this.seq) return false
        this.items = Array.isArray(data.items) ? data.items : []
        this.counts = { ...EMPTY_COUNTS(), ...data.counts }
        if (Number.isInteger(data.retentionDays)) this.retentionDays = data.retentionDays
        return true
      } catch (error) {
        if (seq !== this.seq) return false
        this.error = error.body?.error || 'Could not load the recycle bin. Try again.'
        console.error('Failed to load recycle bin:', error)
        return false
      } finally {
        if (seq === this.seq) this.loading = false
      }
    },

    removeItemFromState(item) {
      const next = this.items.filter((entry) => !(entry.id === item.id && entry.type === item.type))
      if (next.length === this.items.length) return
      this.items = next
      if (this.counts[item.type] > 0) this.counts[item.type] -= 1
      if (this.counts.all > 0) this.counts.all -= 1
    },

    async restore(item) {
      const key = `${item.type}:${item.id}`
      if (this.busyIds[key]) return null
      this.busyIds = { ...this.busyIds, [key]: 'restore' }
      this.error = ''
      try {
        const headers = await authHeaders({ 'Content-Type': 'application/json' })
        const data = await jsonRequest(`${TASKS_API_URL}/recycle-bin/restore`, {
          ...UNTRACKED,
          method: 'POST',
          headers,
          body: { type: item.type, id: item.id },
        })
        this.removeItemFromState(item)
        return data.restored ?? null
      } catch (error) {
        this.error = error.body?.error || 'Could not restore this item. Please try again.'
        console.error('Failed to restore recycle bin item:', error)
        return null
      } finally {
        const { [key]: _done, ...rest } = this.busyIds
        this.busyIds = rest
      }
    },

    async deletePermanently(item) {
      const key = `${item.type}:${item.id}`
      if (this.busyIds[key]) return false
      this.busyIds = { ...this.busyIds, [key]: 'delete' }
      this.error = ''
      try {
        const headers = await authHeaders({ 'Content-Type': 'application/json' })
        await jsonRequest(`${TASKS_API_URL}/recycle-bin`, {
          ...UNTRACKED,
          method: 'DELETE',
          headers,
          body: { type: item.type, id: item.id },
        })
        this.removeItemFromState(item)
        return true
      } catch (error) {
        this.error = error.body?.error || 'Could not delete this item permanently.'
        console.error('Failed to permanently delete recycle bin item:', error)
        return false
      } finally {
        const { [key]: _done, ...rest } = this.busyIds
        this.busyIds = rest
      }
    },

    async empty(type = this.filter) {
      if (this.emptying) return null
      this.emptying = true
      this.error = ''
      try {
        const headers = await authHeaders({ 'Content-Type': 'application/json' })
        const data = await jsonRequest(`${TASKS_API_URL}/recycle-bin`, {
          ...UNTRACKED,
          method: 'DELETE',
          headers,
          body: { empty: true, type },
        })
        await this.load(this.filter)
        return Number(data.deleted ?? 0)
      } catch (error) {
        this.error = error.body?.error || 'Could not empty the recycle bin. Please try again.'
        console.error('Failed to empty recycle bin:', error)
        return null
      } finally {
        this.emptying = false
      }
    },
  },
})

onOfflineOwnerChange(() => {
  const pinia = getActivePinia()
  if (pinia?.state.value.recycleBin) useRecycleBinStore(pinia).reset()
})
