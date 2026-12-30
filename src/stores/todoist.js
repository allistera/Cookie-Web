import { defineStore, getActivePinia } from 'pinia'
import { jsonRequest } from '../lib/jsonRequest'

import { authHeaders as buildAuthHeaders } from '../lib/authHeaders'
import { TASKS_API_URL } from '../lib/apiWorkers'
import { onOfflineOwnerChange } from '../lib/offlineCache'
import { useToastStore } from './toasts'
import { useProjectsStore } from './projects'
import { useTaskItemsStore } from './taskItems'
import { useTaskLabelsStore } from './taskLabels'

const ENDPOINT = `${TASKS_API_URL}/tasks/todoist`

const emptyTodoistSettings = () => ({
  configured: false,
  connected: false,
  enabled: false,
  syncProjects: true,
  syncTasks: true,
  email: null,
  tokenHint: '',
  timeZone: null,
  lastSyncedAt: null,
  lastSyncStatus: null,
  lastSyncError: null,
  lastSyncSummary: null,
})

// The Todoist connection behind Settings > Tasks > Todoist, served by
// cookie-web-tasks's /tasks/todoist routes. Shaped after stores/projects.js:
// the same auth headers and request helper. A sync changes projects, tasks
// and labels server-side, so a successful run reloads the three stores that
// hold them; the Tasks view then shows what Todoist has.
export const useTodoistStore = defineStore('todoist', {
  state: () => ({
    settings: emptyTodoistSettings(),
    isLoaded: false,
    isLoading: false,
    isSaving: false,
    isSyncing: false,
    loadingOps: 0,
    savingOps: 0,
    loadingSeq: 0,
    // Bumped by every write that lands (save, sync, disconnect). A read that
    // started before such a write must not overwrite its result when it
    // finally resolves.
    writeSeq: 0,
  }),

  actions: {
    applySettings(todoist) {
      this.settings = { ...emptyTodoistSettings(), ...todoist }
      this.isLoaded = true
      this.writeSeq += 1
    },

    authHeaders(extra = {}) {
      return buildAuthHeaders(extra)
    },

    notify(message, kind = 'info') {
      useToastStore().notify(message, kind)
    },

    async request(method, body, path = '') {
      const headers = await this.authHeaders(
        body !== undefined ? { 'Content-Type': 'application/json' } : {},
      )
      return jsonRequest(`${ENDPOINT}${path}`, { method, headers, body })
    },

    // Resolves true once the settings are loaded, false when the load failed.
    // Re-read on every call unless told otherwise: the hourly sync and other
    // sessions change the status behind this store's back, and the document
    // is small.
    async loadSettings({ force = true } = {}) {
      if (this.isLoaded && !force) return true
      this.loadingOps += 1
      this.isLoading = true
      const seq = this.writeSeq
      const reqSeq = ++this.loadingSeq
      try {
        const { todoist } = await this.request('GET')
        // A save, sync, or newer read that landed meanwhile already holds newer state.
        if (seq === this.writeSeq && reqSeq === this.loadingSeq) {
          this.settings = { ...emptyTodoistSettings(), ...todoist }
          this.isLoaded = true
        }
        return true
      } catch (error) {
        console.error('Failed to load Todoist settings:', error)
        return false
      } finally {
        this.loadingOps = Math.max(0, this.loadingOps - 1)
        this.isLoading = this.loadingOps > 0
      }
    },

    // Saves a new token (checked against Todoist by the Worker) and, when
    // given, the schedule flag. Resolves the settings, or null with the
    // reason notified.
    async connect(token, { enabled } = {}) {
      return this.save(enabled === undefined ? { token } : { token, enabled }, 'Todoist connected.')
    },

    // What a run mirrors: `syncProjects` or `syncTasks`.
    async setSyncOption(option, value) {
      const what = option === 'syncProjects' ? 'projects' : 'tasks'
      return this.save(
        { [option]: value },
        value ? `Todoist ${what} will be synced.` : `Todoist ${what} will no longer be synced.`,
      )
    },

    async save(body, successMessage) {
      this.savingOps += 1
      this.isSaving = true
      try {
        const { todoist } = await this.request('PUT', body)
        this.applySettings(todoist)
        if (successMessage) this.notify(successMessage)
        return this.settings
      } catch (error) {
        console.error('Failed to save Todoist settings:', error)
        this.notify(error.userMessage || 'Failed to save Todoist settings.', 'error')
        return null
      } finally {
        this.savingOps = Math.max(0, this.savingOps - 1)
        this.isSaving = this.savingOps > 0
      }
    },

    // Forgets the token. Mirrored projects and tasks stay in Cookie.
    async disconnect() {
      this.savingOps += 1
      this.isSaving = true
      try {
        await this.request('DELETE')
        this.applySettings({ configured: this.settings.configured })
        this.notify('Todoist disconnected.')
        return true
      } catch (error) {
        console.error('Failed to disconnect Todoist:', error)
        this.notify(error.userMessage || 'Failed to disconnect Todoist.', 'error')
        return false
      } finally {
        this.savingOps = Math.max(0, this.savingOps - 1)
        this.isSaving = this.savingOps > 0
      }
    },

    // Runs a sync now. Resolves the settings (whose summary describes the
    // run), or null with the reason notified. The Worker records a failed
    // run on the connection too, so the settings are re-read either way.
    async syncNow() {
      this.isSyncing = true
      try {
        const { todoist } = await this.request('POST', undefined, '/sync')
        this.applySettings(todoist)
        this.notify('Todoist synced.')
        await this.refreshTaskStores()
        return this.settings
      } catch (error) {
        console.error('Todoist sync failed:', error)
        this.notify(error.userMessage || 'Todoist sync failed.', 'error')
        await this.loadSettings({ force: true })
        return null
      } finally {
        this.isSyncing = false
      }
    },

    // Everything a sync may have changed, re-read so an open Tasks view (or
    // the next visit to it) shows the mirrors. A reload that fails leaves its
    // store marked unloaded, so the next Tasks visit fetches again rather
    // than reusing what was there before the sync.
    async refreshTaskStores() {
      const projects = useProjectsStore()
      const labels = useTaskLabelsStore()
      const items = useTaskItemsStore()
      const reloads = [
        projects.loadProjects({ force: true }).then((ok) => {
          if (!ok) projects.isLoaded = false
        }),
        labels.loadLabels({ force: true }).then((ok) => {
          if (!ok) labels.isLoaded = false
        }),
      ]
      if (items.loadedProject) reloads.push(items.loadItems(items.loadedProject, { force: true }))
      await Promise.all(reloads)
      items.invalidateHistory()
    },

    resetForAccount() {
      const nextLoadingSeq = this.loadingSeq + 1
      const nextWriteSeq = this.writeSeq + 1
      this.$reset()
      this.loadingSeq = nextLoadingSeq
      this.writeSeq = nextWriteSeq
    },
  },
})

onOfflineOwnerChange(() => {
  const pinia = getActivePinia()
  if (pinia?.state.value.todoist) useTodoistStore(pinia).resetForAccount()
})
