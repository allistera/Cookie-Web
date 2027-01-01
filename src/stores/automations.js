import { defineStore, getActivePinia } from 'pinia'

import { AUTOMATIONS_API_URL } from '../lib/apiWorkers'
import { authHeaders as buildAuthHeaders } from '../lib/authHeaders'
import { jsonRequest } from '../lib/jsonRequest'
import { onOfflineOwnerChange } from '../lib/offlineCache'
import { useToastStore } from './toasts'
import { useProjectsStore } from './projects'
import { useTaskItemsStore } from './taskItems'
import { useTaskLabelsStore } from './taskLabels'

const RUN_TIMEOUT_MS = 300_000

// The person's automations and what they did, served by the
// cookie-web-automations Worker. Shaped after stores/todoist.js: the same
// auth headers and request helper. The lists are small, so every change is
// sent first and applied from the Worker's answer rather than optimistically.
export const useAutomationsStore = defineStore('automations', {
  state: () => ({
    automations: [],
    runs: [],
    isLoaded: false,
    loadFailed: false,
    // Ids with a request under way, so their controls can be held.
    busy: [],
    loadingSeq: 0,
    // Bumped by every write that lands (create, change, delete, run). A read
    // that started before such a write holds the lists as they were before
    // it and must not put them back.
    writeSeq: 0,
  }),

  getters: {
    personalAutomations: (state) => state.automations.filter((row) => !row.system),
    // Of the automations Cookie sets up itself, only News Picks is shown: it
    // starts switched off, and its owner decides whether and when it runs.
    listedAutomations: (state) =>
      state.automations.filter((row) => !row.system || row.handler === 'news_picks'),
    listedRuns() {
      const ids = new Set(this.listedAutomations.map((row) => row.id))
      return this.runs.filter((run) => ids.has(run.automationId))
    },
  },

  actions: {
    authHeaders(extra = {}) {
      return buildAuthHeaders(extra)
    },

    notify(message, kind = 'info') {
      useToastStore().notify(message, kind)
    },

    async request(method, path, body, options = {}) {
      const headers = await this.authHeaders(
        body !== undefined ? { 'Content-Type': 'application/json' } : {},
      )
      return jsonRequest(`${AUTOMATIONS_API_URL}${path}`, { method, headers, body, ...options })
    },

    // Both lists, read together: the Dashboard shows them side by side.
    // Resolves false when the read failed, leaving what was shown in place.
    async load() {
      const seq = ++this.loadingSeq
      const writes = this.writeSeq
      try {
        const [{ automations }, { runs }] = await Promise.all([
          this.request('GET', '/automations'),
          this.request('GET', '/automation-runs'),
        ])
        // A slower, older read must not replace what a newer one brought.
        if (seq !== this.loadingSeq) return true
        // The rows stay usable while this read is under way. A change made
        // meanwhile is newer than what the read holds (a deleted row would
        // come back), so the read is dropped and made again.
        if (writes !== this.writeSeq) return this.load()
        this.automations = automations ?? []
        this.runs = runs ?? []
        this.isLoaded = true
        this.loadFailed = false
        return true
      } catch (error) {
        console.error('Failed to load automations:', error)
        if (seq === this.loadingSeq) this.loadFailed = true
        return false
      }
    },

    async getRun(id) {
      const { run } = await this.request('GET', `/automation-runs?${new URLSearchParams({ id })}`)
      return run
    },

    async loadAutomationRuns(automationId) {
      const { runs } = await this.request(
        'GET',
        `/automation-runs?${new URLSearchParams({ automationId })}`,
      )
      return runs ?? []
    },

    // Resolves the new automation, or null when it could not be created.
    // `mcpServers` names the MCP connections it may use; left out, it has none.
    async create({ name, instruction, trigger, mcpServers = [], useCookieMcp }) {
      try {
        const { automation } = await this.request('POST', '/automations', {
          name,
          instruction,
          trigger,
          mcpServers,
          useCookieMcp,
        })
        this.writeSeq += 1
        this.automations = [...this.automations, automation]
        this.notify(`“${automation.name}” is switched on`, 'success')
        return automation
      } catch (error) {
        console.error('Failed to create the automation:', error)
        this.notify(error.userMessage || 'Could not create the automation', 'error')
        return null
      }
    },

    async change(id, work, failure) {
      if (this.busy.includes(id)) return false
      this.busy = [...this.busy, id]
      try {
        await work()
        return true
      } catch (error) {
        console.error(`${failure}:`, error)
        this.notify(error.userMessage || failure, 'error')
        return false
      } finally {
        this.busy = this.busy.filter((busyId) => busyId !== id)
      }
    },

    // Sends the fields named in `changes` (name, instruction, enabled,
    // trigger, mcpServers) and keeps the row the Worker answers with. Resolves false when
    // the change was refused, after saying why.
    update(id, changes) {
      return this.change(
        id,
        async () => {
          const { automation } = await this.request('PATCH', '/automations', { id, ...changes })
          this.writeSeq += 1
          this.automations = this.automations.map((row) => (row.id === id ? automation : row))
        },
        'Could not change the automation',
      )
    },

    setEnabled(id, enabled) {
      return this.update(id, { enabled })
    },

    remove(id) {
      return this.change(
        id,
        async () => {
          await this.request('DELETE', '/automations', { id })
          this.writeSeq += 1
          this.automations = this.automations.filter((row) => row.id !== id)
          // Its runs go with it on the server.
          this.runs = this.runs.filter((run) => run.automationId !== id)
        },
        'Could not delete the automation',
      )
    },

    // Runs it now and waits for the outcome, which goes to the top of the
    // activity list and into a toast.
    runNow(id) {
      return this.change(
        id,
        async () => {
          try {
            const { run } = await this.request(
              'POST',
              '/automations/run',
              { id },
              // Answered once the run ends, which can take minutes: slow, not offline.
              { timeoutMs: RUN_TIMEOUT_MS, trackConnectivity: false },
            )
            this.writeSeq += 1
            this.runs = [run, ...this.runs]
            this.notify(run.summary, run.status === 'failed' ? 'error' : 'success')
          } finally {
            // Whatever the outcome: a run that failed, or whose answer never
            // arrived, may already have moved some tasks.
            await this.refreshTasks()
          }
        },
        'Could not run the automation',
      )
    },

    // Previews what a saved automation would do without changing anything or
    // writing a run row. Resolves the preview object, or null on failure.
    async dryRun(id) {
      if (this.busy.includes(id)) return null
      this.busy = [...this.busy, id]
      try {
        const { run } = await this.request('POST', '/automations/dry-run', { id })
        return run
      } catch (error) {
        console.error('Could not preview the automation:', error)
        this.notify(error.userMessage || 'Could not preview the automation', 'error')
        return null
      } finally {
        this.busy = this.busy.filter((busyId) => busyId !== id)
      }
    },

    // Previews an unsaved draft from Create Automation or Settings without
    // saving or mutating anything. Resolves the preview object, or null on failure.
    async dryRunDraft({ name, instruction, trigger, mcpServers = [], useCookieMcp }) {
      try {
        const { run } = await this.request('POST', '/automations/dry-run', {
          name,
          instruction,
          trigger,
          mcpServers,
          useCookieMcp,
        })
        return run
      } catch (error) {
        console.error('Could not preview the automation:', error)
        this.notify(error.userMessage || 'Could not preview the automation', 'error')
        return null
      }
    },

    // A run changes tasks on the server, behind the tasks stores: an overdue
    // run moves dates, a Todoist sync also brings projects and labels. What
    // those stores have loaded is read again, so going back to Tasks shows
    // the result rather than the cached rows, and whatever else shows tasks
    // is told (features/tasks/taskMutationRefresh.js), as after a sync from Settings.
    async refreshTasks() {
      const items = useTaskItemsStore()
      const projects = useProjectsStore()
      const labels = useTaskLabelsStore()
      const reloads = []
      if (projects.isLoaded) reloads.push(projects.loadProjects({ force: true }))
      if (labels.isLoaded) reloads.push(labels.loadLabels({ force: true }))
      if (items.loadedProject) reloads.push(items.loadItems(items.loadedProject, { force: true }))
      try {
        await Promise.all(reloads)
      } catch (error) {
        console.error('Failed to reload tasks after an automation run:', error)
      }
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
  if (pinia?.state.value.automations) useAutomationsStore(pinia).resetForAccount()
})
