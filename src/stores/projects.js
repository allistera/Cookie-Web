import { toRaw } from 'vue'
import { defineStore, getActivePinia } from 'pinia'
import { jsonRequest } from '../lib/jsonRequest'

import { authHeaders as buildAuthHeaders } from '../lib/authHeaders'
import { TASKS_API_URL } from '../lib/apiWorkers'
import { isNetworkError } from '../lib/connectivity'
import {
  offlineOwner,
  onOfflineOwnerChange,
  readOfflineCache,
  writeOfflineCache,
} from '../lib/offlineCache'
import { createOwnerKeyedQueue } from '../lib/keyedQueue'
import { createSharedLoad } from '../lib/sharedLoad'
import { useToastStore } from './toasts'
import { useTaskCommentsStore } from './taskComments'
import { useTaskItemsStore } from './taskItems'
import { useTaskLabelsStore } from './taskLabels'

const projectLoads = createSharedLoad()
const serializeProject = createOwnerKeyedQueue()

// Cookie-owned projects for the Tasks sidebar. Shaped after stores/documents.js:
// the same auth headers, the same request helper, and local state updated
// optimistically with a rollback when the server refuses.
export const useProjectsStore = defineStore('projects', {
  state: () => ({
    projects: [],
    isLoaded: false,
    isLoading: false,
  }),

  getters: {
    projectsById: (state) => new Map(state.projects.map((project) => [project.id, project])),

    projectsByParent: (state) => {
      const byParent = new Map()
      for (const project of state.projects) {
        const key = project.parentId ?? null
        let list = byParent.get(key)
        if (!list) {
          list = []
          byParent.set(key, list)
        }
        list.push(project)
      }
      return byParent
    },

    // Every descendant of a project, direct and transitive (not including
    // the project itself). Deleting a project cascades to this whole set,
    // both locally and server-side, so this is the single definition of
    // "the subtree a delete destroys" that both the store and the sidebar's
    // confirmation prompt read from.
    descendantIds() {
      return (id) => {
        const ids = []
        const seen = new Set([id])
        const queue = [id]
        for (let head = 0; head < queue.length; head += 1) {
          const children = this.projectsByParent.get(queue[head]) ?? []
          for (const child of children) {
            if (seen.has(child.id)) continue
            seen.add(child.id)
            ids.push(child.id)
            queue.push(child.id)
          }
        }
        return ids
      }
    },

    // The chain from the root down to (and including) this project, for the
    // view's breadcrumb. A parentId that no longer resolves simply stops the
    // walk rather than looping.
    ancestorsOf() {
      return (id) => {
        const byId = this.projectsById
        const chain = []
        let current = byId.get(id)
        const seen = new Set()
        while (current && !seen.has(current.id)) {
          seen.add(current.id)
          chain.unshift(current)
          current = current.parentId ? byId.get(current.parentId) : null
        }
        return chain
      }
    },
  },

  actions: {
    // Delegates so a dead session is recognised in one place: it sends the
    // person to sign in rather than letting each store report a generic
    // failure against a session that will never work again.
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
      return jsonRequest(`${TASKS_API_URL}/projects${path}`, { method, headers, body })
    },

    // Resolves true once projects are loaded, false when the load failed.
    loadProjects({ force = false } = {}) {
      if (this.isLoaded && !force) return Promise.resolve(true)
      return projectLoads(
        toRaw(this),
        async () => {
          const owner = offlineOwner()
          this.isLoading = true
          try {
            const { projects } = await this.request('GET')
            if (offlineOwner() !== owner) return false
            this.projects = projects
            this.isLoaded = true
            writeOfflineCache('projects', projects, owner)
            return true
          } catch (error) {
            if (isNetworkError(error)) {
              const cached = await readOfflineCache('projects')
              if (cached) {
                this.projects = cached.value
                this.isLoaded = true
                return true
              }
            }
            console.error('Failed to load projects:', error)
            this.notify('Failed to load projects.', 'error')
            return false
          } finally {
            this.isLoading = false
          }
        },
        { force },
      )
    },

    // Created rows come back from the server rather than being guessed at
    // locally, so the id in state is the one that was stored.
    async createProject({ name, parentId = null }) {
      await projectLoads.current(toRaw(this))
      try {
        const { project } = await this.request('POST', { name, parentId })
        this.projects.push(project)
        return project
      } catch (error) {
        console.error('Failed to create project:', error)
        this.notify(error.userMessage || 'Failed to create the project.', 'error')
        return null
      }
    },

    async patchProject(id, changes, failureMessage) {
      await projectLoads.current(toRaw(this))
      let project = this.projects.find((row) => row.id === id)
      if (!project) {
        // The sidebar only ever calls this with an id from a row it is
        // currently rendering, so this should be unreachable in practice.
        // Notify anyway so the contract ("every failed mutation notifies")
        // holds even if a stale id ever slips through.
        this.notify(failureMessage, 'error')
        return null
      }
      const perform = async () => {
        project = this.projects.find((row) => row.id === id) ?? project
        const previous = Object.fromEntries(Object.keys(changes).map((key) => [key, project[key]]))
        Object.assign(project, changes)
        try {
          const { project: updated } = await this.request('PATCH', { id, ...changes })
          project = this.projects.find((row) => row.id === id) ?? project
          Object.assign(project, updated)
          return project
        } catch (error) {
          console.error('Failed to update project:', error)
          for (const [key, value] of Object.entries(previous)) {
            if (project[key] === changes[key]) project[key] = value
          }
          this.notify(error.userMessage || failureMessage, 'error')
          return null
        }
      }
      return serializeProject(toRaw(this), id, perform)
    },

    setFavorite(id, isFavorite) {
      return this.patchProject(id, { isFavorite }, 'Failed to update project favorites.')
    },

    renameProject(id, name) {
      return this.patchProject(id, { name }, 'Failed to rename the project.')
    },

    moveProject(id, parentId) {
      return this.patchProject(id, { parentId }, 'Failed to move the project.')
    },

    describeProject(id, description) {
      return this.patchProject(id, { description }, 'Failed to save the description.')
    },

    async reorderProjects(ids) {
      await projectLoads.current(toRaw(this))
      if (!Array.isArray(ids) || !ids.length) return false
      const previous = new Map(this.projects.map((row) => [row.id, row.position]))
      const rows = ids.map((id) => this.projects.find((row) => row.id === id)).filter(Boolean)
      const slots = rows
        .map((row, idx) => Number(row.position ?? (idx + 1) * 1000))
        .sort((a, b) => a - b)
      for (let i = 1; i < slots.length; i += 1) {
        if (slots[i] <= slots[i - 1]) slots[i] = slots[i - 1] + 0.001
      }
      rows.forEach((row, i) => {
        row.position = slots[i]
      })
      this.projects.sort(
        (a, b) => (a.position ?? 0) - (b.position ?? 0) || a.name.localeCompare(b.name),
      )
      try {
        const { projects: updated } = await this.request('POST', { ids }, '/reorder')
        if (Array.isArray(updated)) {
          for (const entry of updated) {
            const match = this.projects.find((row) => row.id === entry.id)
            if (match) match.position = entry.position
          }
          this.projects.sort(
            (a, b) => (a.position ?? 0) - (b.position ?? 0) || a.name.localeCompare(b.name),
          )
        }
        return true
      } catch (error) {
        console.error('Failed to reorder projects:', error)
        for (const row of this.projects) {
          if (previous.has(row.id)) row.position = previous.get(row.id)
        }
        this.projects.sort(
          (a, b) => (a.position ?? 0) - (b.position ?? 0) || a.name.localeCompare(b.name),
        )
        this.notify(error.userMessage || 'Failed to reorder projects.', 'error')
        return false
      }
    },

    // The server cascades to sub-projects, so local state has to drop the
    // whole subtree or the sidebar would keep rendering rows that are gone.
    async deleteProject(id) {
      await projectLoads.current(toRaw(this))
      const doomed = new Set([id, ...this.descendantIds(id)])
      const removed = []
      this.projects.forEach((project, index) => {
        if (doomed.has(project.id)) removed.push({ project, index })
      })
      this.projects = this.projects.filter((project) => !doomed.has(project.id))
      try {
        await this.request('DELETE', { id })
        const items = useTaskItemsStore()
        const comments = useTaskCommentsStore()
        const removedTaskIds = items.items
          .filter((row) => doomed.has(row.projectId))
          .map((row) => row.id)
        if (removedTaskIds.length) {
          const removedSet = new Set(removedTaskIds)
          items.items = items.items.filter(
            (row) => !removedSet.has(row.id) && !removedSet.has(row.parentId),
          )
          items.selectedIds = items.selectedIds.filter((selected) => !removedSet.has(selected))
          for (const taskId of removedTaskIds) comments.forgetThread(taskId)
        }
        const labels = useTaskLabelsStore()
        if (labels.isLoaded || labels.isLoading) void labels.loadLabels({ force: true })
        return true
      } catch (error) {
        console.error('Failed to delete project:', error)
        // Put back only the removed rows, at their old positions, so a create
        // or rename that landed meanwhile survives the rollback.
        const projects = [...this.projects]
        for (const { project, index } of removed) {
          if (projects.some((row) => row.id === project.id)) continue
          projects.splice(Math.min(index, projects.length), 0, project)
        }
        this.projects = projects
        this.notify(error.userMessage || 'Failed to delete the project.', 'error')
        return false
      }
    },

    resetForAccount() {
      projectLoads.reset(toRaw(this))
      this.$reset()
    },
  },
})

onOfflineOwnerChange(() => {
  const pinia = getActivePinia()
  if (pinia?.state.value.projects) useProjectsStore(pinia).resetForAccount()
})
