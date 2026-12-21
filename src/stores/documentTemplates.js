import { toRaw } from 'vue'
import { defineStore, getActivePinia } from 'pinia'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { TASKS_API_URL } from '../lib/apiWorkers'
import { offlineOwner, onOfflineOwnerChange } from '../lib/offlineCache'
import {
  formatDailyMonthFolder,
  formatDailyNoteTitle,
  formatDailyYearFolder,
} from '../features/documents/documentDates'
import { createSharedLoad } from '../lib/sharedLoad'
import { useDocumentsStore } from './documents'
import { useToastStore } from './toasts'

const dailyNoteSeedLoads = createSharedLoad()
// The in-flight openTodayNote per store: the palette and the sidebar can both
// ask at once, and two runs would each create the Daily folders and the note.
const todayNoteOpens = new WeakMap()

// The built-in seed for a brand-new daily note, used whenever the user
// hasn't customized one (Settings > Documents > Time Management). Exported
// so the settings pane can show/reset to the same content the store falls
// back to in openTodayNote().
export const DEFAULT_DAILY_NOTE_SEED_BLOCKS = [
  { type: 'header', data: { text: 'Tasks', level: 2 } },
]

// What a new document starts from: the document templates, the New document
// dialog that offers them, the daily note default and today's note itself.
// The documents themselves (and the requests to the tasks Worker) belong to
// the documents store; this one builds on it.
export const useDocumentTemplatesStore = defineStore('documentTemplates', {
  state: () => ({
    templates: [],
    templatesLoaded: false,
    templatesLoading: false,
    newDocumentDialogOpen: false,
    newDocumentFolderId: null,
    // The user's customized daily-note seed, [] when not customized (use
    // DEFAULT_DAILY_NOTE_SEED_BLOCKS instead — see openTodayNote).
    dailyNoteSeed: [],
    dailyNoteSeedLoaded: false,
    dailyNoteSeedLoading: false,
  }),

  actions: {
    notify(message, kind = 'info') {
      useToastStore().notify(message, kind)
    },

    // Another account signed in: its templates and daily note default are
    // its own, and a load or a Today run begun for the previous account must
    // not be joined by this one.
    resetForAccount() {
      const store = toRaw(this)
      dailyNoteSeedLoads.reset(store)
      todayNoteOpens.delete(store)
      Object.assign(this, {
        templates: [],
        templatesLoaded: false,
        templatesLoading: false,
        newDocumentDialogOpen: false,
        newDocumentFolderId: null,
        dailyNoteSeed: [],
        dailyNoteSeedLoaded: false,
        dailyNoteSeedLoading: false,
      })
    },

    async loadTemplates({ force = false } = {}) {
      if ((this.templatesLoaded && !force) || this.templatesLoading) return
      this.templatesLoading = true
      const owner = offlineOwner()
      try {
        const { templates } = await useDocumentsStore().request('GET', {
          params: '?templates',
          owner,
        })
        this.templates = templates ?? []
        this.templatesLoaded = true
      } catch (error) {
        if (owner !== offlineOwner()) return
        console.error('Failed to load document templates:', error)
        this.notify('Failed to load document templates.', 'error')
      } finally {
        if (owner === offlineOwner()) this.templatesLoading = false
      }
    },

    async loadTemplate(id) {
      try {
        const { template } = await useDocumentsStore().request('GET', {
          params: `?templateId=${encodeURIComponent(id)}`,
        })
        return template
      } catch (error) {
        console.error('Failed to load document template:', error)
        this.notify('Failed to load the document template.', 'error')
        return null
      }
    },

    async createTemplate({ title, blocks }) {
      try {
        const { template } = await useDocumentsStore().request('POST', {
          body: { kind: 'template', title, blocks },
        })
        const { blocks: _blocks, ...row } = template
        this.templates.unshift(row)
        this.templatesLoaded = true
        return template
      } catch (error) {
        console.error('Failed to create document template:', error)
        this.notify('Failed to create the document template.', 'error')
        return null
      }
    },

    async updateTemplate(id, { title, blocks }) {
      try {
        const { template } = await useDocumentsStore().request('PATCH', {
          body: { kind: 'template', id, title, blocks },
        })
        const index = this.templates.findIndex((item) => item.id === id)
        if (index !== -1) {
          const { blocks: _blocks, ...row } = template
          this.templates[index] = row
        }
        return template
      } catch (error) {
        console.error('Failed to update document template:', error)
        this.notify('Failed to update the document template.', 'error')
        return null
      }
    },

    async deleteTemplate(id) {
      try {
        await useDocumentsStore().request('DELETE', { body: { kind: 'template', id } })
        this.templates = this.templates.filter((template) => template.id !== id)
        return true
      } catch (error) {
        console.error('Failed to delete document template:', error)
        this.notify('Failed to delete the document template.', 'error')
        return false
      }
    },

    openNewDocumentDialog(folderId = null) {
      this.newDocumentFolderId = folderId
      this.newDocumentDialogOpen = true
      this.loadTemplates()
    },

    closeNewDocumentDialog() {
      this.newDocumentDialogOpen = false
      this.newDocumentFolderId = null
    },

    // The user's customized default content for new daily notes (Settings >
    // Documents > Time Management). [] means "not customized" — callers fall
    // back to DEFAULT_DAILY_NOTE_SEED_BLOCKS themselves.
    // Resolves true once the seed is known, false when the load failed (it
    // has already told the person). Concurrent calls share one request, so
    // openTodayNote never reads the seed while the settings pane loads it.
    loadDailyNoteSeed({ force = false } = {}) {
      if (this.dailyNoteSeedLoaded && !force) return Promise.resolve(true)
      return dailyNoteSeedLoads(
        toRaw(this),
        async () => {
          this.dailyNoteSeedLoading = true
          const owner = offlineOwner()
          try {
            const headers = await useDocumentsStore().authHeaders()
            if (owner !== offlineOwner()) return false
            const { blocks } = await jsonRequest(`${TASKS_API_URL}/tasks/daily-note-seed`, {
              ...UNTRACKED,
              headers,
            })
            if (owner !== offlineOwner()) return false
            this.dailyNoteSeed = blocks
            this.dailyNoteSeedLoaded = true
            return true
          } catch (error) {
            console.error('Failed to load the daily note default:', error)
            this.notify('Failed to load the daily note default.', 'error')
            return false
          } finally {
            if (owner === offlineOwner()) this.dailyNoteSeedLoading = false
          }
        },
        { force },
      )
    },

    async saveDailyNoteSeed(blocks) {
      const owner = offlineOwner()
      try {
        const headers = await useDocumentsStore().authHeaders({
          'Content-Type': 'application/json',
        })
        const { blocks: saved } = await jsonRequest(`${TASKS_API_URL}/tasks/daily-note-seed`, {
          ...UNTRACKED,
          method: 'PUT',
          headers,
          body: { blocks },
        })
        if (owner !== offlineOwner()) return false
        this.dailyNoteSeed = saved
        this.dailyNoteSeedLoaded = true
        return true
      } catch (error) {
        if (owner !== offlineOwner()) return false
        console.error('Failed to save the daily note default:', error)
        this.notify('Failed to save the daily note default.', 'error')
        return false
      }
    },

    // The "Today" sidebar shortcut: finds (or creates) today's note inside
    // Daily/<year>/<month> (e.g. Daily/2026/Aug), seeding a fresh note with
    // the user's customized daily-note default (or DEFAULT_DAILY_NOTE_SEED_BLOCKS
    // if they haven't customized one) so it isn't blank the first time it's
    // opened. Concurrent calls share one run.
    openTodayNote() {
      const store = toRaw(this)
      const inFlight = todayNoteOpens.get(store)
      if (inFlight) return inFlight
      const open = this.findOrCreateTodayNote().finally(() => {
        if (todayNoteOpens.get(store) === open) todayNoteOpens.delete(store)
      })
      todayNoteOpens.set(store, open)
      return open
    },

    async findOrCreateTodayNote() {
      const documents = useDocumentsStore()
      // A run begun for one account stops once another signs in, rather
      // than building Daily folders or a note in the new account.
      const owner = offlineOwner()
      const switched = () => owner !== offlineOwner()
      // loadWorkspace and loadDailyNoteSeed are independent — run them
      // concurrently instead of sequentially to halve the waterfall depth.
      // Either failing stops here (each has already said so): without the
      // folders every Daily folder looks missing and gets created again, and
      // without the seed the note would be filled with the wrong content.
      const [workspaceLoaded, seedLoaded] = await Promise.all([
        documents.loadWorkspace(),
        this.loadDailyNoteSeed(),
      ])
      if (!workspaceLoaded || !seedLoaded || switched()) return null
      const now = new Date()
      const title = formatDailyNoteTitle(now)

      const daily = await documents.findOrCreateFolder('Daily', null)
      if (!daily || switched()) return null
      const year = await documents.findOrCreateFolder(formatDailyYearFolder(now), daily.id)
      if (!year || switched()) return null
      const month = await documents.findOrCreateFolder(formatDailyMonthFolder(now), year.id)
      if (!month || switched()) return null
      // Likewise today's note only counts as missing once the month's page
      // has really loaded.
      if (!(await documents.loadDocumentPage({ folder: month.id })) || switched()) return null

      const existing = documents.documents.find(
        (d) => d.folder_id === month.id && d.title === title,
      )
      if (existing) return existing

      const document = await documents.createDocument({ folderId: month.id, title, owner })
      if (!document || switched()) return null
      const seedBlocks = this.dailyNoteSeed.length
        ? this.dailyNoteSeed
        : DEFAULT_DAILY_NOTE_SEED_BLOCKS
      try {
        await documents.request('PATCH', {
          body: { id: document.id, blocks: seedBlocks },
          owner,
        })
      } catch (error) {
        console.error('Failed to seed the daily note:', error)
        this.notify(
          'The daily note was created but its default content could not be saved.',
          'error',
        )
      }
      return document
    },
  },
})

onOfflineOwnerChange(() => {
  const pinia = getActivePinia()
  if (pinia?.state.value.documentTemplates) useDocumentTemplatesStore(pinia).resetForAccount()
})
