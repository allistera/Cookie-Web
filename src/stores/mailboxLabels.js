import { createSharedLoad } from '../lib/sharedLoad'
import { offlineOwner, writeOfflineCache, readOfflineCache } from '../lib/offlineCache'
import { LABELS_API_URL, MESSAGES_API_URL } from '../lib/apiWorkers'
import { noteNetworkSuccess, isNetworkError, noteNetworkFailure } from '../lib/connectivity'
import { invokeMailSettings } from '../lib/lazyMailSettings'
import { setImportanceFields, isImportantCategory, matchingEmailCopies } from './mailboxModel'
import {
  serializePerMessage,
  pendingLabelUpdates,
  isWithheld,
  syncFolderMembership,
} from './messageUpdates'

// The shell asks for both palettes at boot and Settings asks again when it
// mounts, usually before the first answers arrive; callers share the request.
const sharedLabelsLoad = createSharedLoad()
const sharedCategoriesLoad = createSharedLoad()

export const mailboxLabels = {
  // Both palettes load at app boot; Settings and the pickers call these
  // again on open and get the loaded copy unless they ask for a refetch.
  // Concurrent callers share one request; a forced reload made while one is
  // in flight runs after it, so it never settles for an older answer.
  async loadLabels({ force = false } = {}) {
    if (this.isLabelsLoaded && !force) return
    return sharedLabelsLoad(this, () => this.loadLabelsUncached(), { force })
  },

  async loadLabelsUncached() {
    const generation = this.composeGeneration
    const owner = offlineOwner()
    try {
      const headers = await this.authHeaders()
      if (generation !== this.composeGeneration) return
      const response = await fetch(`${LABELS_API_URL}/labels?include_counts=false`, { headers })
      if (!response.ok) {
        throw new Error(`GET /api/labels responded ${response.status}`)
      }
      const { labels } = await response.json()
      if (generation !== this.composeGeneration) return
      noteNetworkSuccess()
      this.labels = labels
      this.isLabelsLoaded = true
      writeOfflineCache('labels', labels, owner)
    } catch (error) {
      if (generation !== this.composeGeneration) return
      if (isNetworkError(error)) {
        noteNetworkFailure()
        const cached = await readOfflineCache('labels', owner)
        if (generation !== this.composeGeneration) return
        if (cached) {
          this.labels = cached.value
          this.isLabelsLoaded = true
          return
        }
      }
      console.error('Failed to load labels:', error)
      this.notify('Failed to load labels.', 'error')
    }
  },

  // Shared and forced the same way as loadLabels.
  async loadCategories({ force = false } = {}) {
    if (this.isCategoriesLoaded && !force) return
    return sharedCategoriesLoad(this, () => this.loadCategoriesUncached(), { force })
  },

  async loadCategoriesUncached() {
    const generation = this.composeGeneration
    const owner = offlineOwner()
    try {
      const headers = await this.authHeaders()
      if (generation !== this.composeGeneration) return
      const response = await fetch(`${LABELS_API_URL}/categories?include_counts=false`, {
        headers,
      })
      if (!response.ok) {
        throw new Error(`GET /categories responded ${response.status}`)
      }
      const { categories } = await response.json()
      if (generation !== this.composeGeneration) return
      noteNetworkSuccess()
      this.categories = categories
      this.isCategoriesLoaded = true
      writeOfflineCache('categories', categories, owner)
    } catch (error) {
      if (generation !== this.composeGeneration) return
      if (isNetworkError(error)) {
        noteNetworkFailure()
        const cached = await readOfflineCache('categories', owner)
        if (generation !== this.composeGeneration) return
        if (cached) {
          this.categories = cached.value
          this.isCategoriesLoaded = true
          return
        }
      }
      console.error('Failed to load categories:', error)
      this.notify('Failed to load categories.', 'error')
    }
  },

  loadNtfySubscription(...args) {
    return invokeMailSettings(this, 'loadNtfySubscription', args)
  },

  saveNtfySubscription(...args) {
    return invokeMailSettings(this, 'saveNtfySubscription', args)
  },

  disableNtfySubscription(...args) {
    return invokeMailSettings(this, 'disableNtfySubscription', args)
  },

  sendNtfyTest(...args) {
    return invokeMailSettings(this, 'sendNtfyTest', args)
  },

  // "Not important" from the reader's More menu. The Worker remembers the
  // sender, so ingest classification never rates their mail high priority
  // or files it under a category named Important, and takes this email
  // out of Important now. Applied optimistically; the toast offers Undo.
  async markNotImportant(email) {
    if (!email) return false
    const generation = this.composeGeneration
    const before = { isPriority: email.isPriority, category: email.category ?? null }
    setImportanceFields(
      this,
      email,
      false,
      isImportantCategory(before.category) ? null : before.category,
    )
    try {
      const result = await this.postImportance(email, { action: 'mark_not_important' })
      if (generation !== this.composeGeneration) return false
      const sender = result.sender || 'this sender'
      this.notify(`Mail from ${sender} won't be marked important.`, 'info', {
        label: 'Undo',
        run: () => this.undoNotImportant(email, before, result.previous),
      })
      return true
    } catch (error) {
      if (generation !== this.composeGeneration) return false
      console.error('Failed to mark email not important:', error)
      setImportanceFields(this, email, before.isPriority, before.category)
      this.notify('Failed to mark the email not important.', 'error')
      return false
    }
  },

  async undoNotImportant(email, before, previous) {
    const generation = this.composeGeneration
    const after = { isPriority: email.isPriority, category: email.category ?? null }
    setImportanceFields(this, email, before.isPriority, before.category)
    try {
      await this.postImportance(email, { action: 'undo_not_important', previous })
      return true
    } catch (error) {
      if (generation !== this.composeGeneration) return false
      console.error('Failed to undo not important:', error)
      setImportanceFields(this, email, after.isPriority, after.category)
      this.notify('Failed to undo. The sender is still marked not important.', 'error')
      return false
    }
  },

  postImportance(...args) {
    return invokeMailSettings(this, 'postImportance', args)
  },

  setMessageCategory(...args) {
    return invokeMailSettings(this, 'setMessageCategory', args)
  },

  createCategory(...args) {
    return invokeMailSettings(this, 'createCategory', args)
  },

  deleteCategory(...args) {
    return invokeMailSettings(this, 'deleteCategory', args)
  },

  updateCategory(...args) {
    return invokeMailSettings(this, 'updateCategory', args)
  },

  setCategoryNotifications(...args) {
    return invokeMailSettings(this, 'setCategoryNotifications', args)
  },

  // Apply or remove a palette label on a message from the reader's tag menu.
  // The applied state is derived from the message's own labels (which carry
  // name/color/kind, not id), so the toggle direction is decided by name. The
  // server returns the message's full label set; we write it back onto the
  // email object so the reader pills and any label-filtered view stay in sync.
  async toggleMessageLabel(email, label) {
    if (!email || !label) return
    const generation = this.composeGeneration
    return serializePerMessage(pendingLabelUpdates, email.id, async () => {
      if (generation !== this.composeGeneration) return
      const applied = (email.labels || []).some((l) => l.name === label.name)
      const action = applied ? 'remove_label' : 'add_label'
      try {
        const headers = await this.authHeaders({ 'Content-Type': 'application/json' })
        if (generation !== this.composeGeneration) return
        const response = await fetch(`${MESSAGES_API_URL}/messages`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ id: email.id, action, label_id: label.id }),
        })
        if (!response.ok) throw new Error(`POST /api/messages responded ${response.status}`)
        const { labels } = await response.json()
        if (generation !== this.composeGeneration) return
        for (const copy of matchingEmailCopies(this, email)) {
          copy.labels = labels
        }
        if (!isWithheld(email) && this.isLabelLoaded && this.labelFolderName === label.name) {
          syncFolderMembership(
            this.labelEmails,
            email,
            (labels || []).some((item) => item.name === label.name),
          )
        }
      } catch (error) {
        if (generation !== this.composeGeneration) return
        console.error('Failed to update message labels:', error)
        this.notify('Failed to update tags.', 'error')
      }
    })
  },

  // Returns true on success so the settings form knows to reset.
  createLabel(...args) {
    return invokeMailSettings(this, 'createLabel', args)
  },

  deleteLabel(...args) {
    return invokeMailSettings(this, 'deleteLabel', args)
  },

  renameLabel(...args) {
    return invokeMailSettings(this, 'renameLabel', args)
  },

  setLabelAutoApply(...args) {
    return invokeMailSettings(this, 'setLabelAutoApply', args)
  },

  loadRules(...args) {
    return invokeMailSettings(this, 'loadRules', args)
  },

  // Returns the created rule on success (so the settings form knows to reset), or null.
  // `newRule` uses API shape directly: { name, action, label_id, match_type, conditions }.
  createRule(...args) {
    return invokeMailSettings(this, 'createRule', args)
  },

  // `changes` uses API shape directly, e.g. { enabled: false } or { conditions: [...] }.
  updateRule(...args) {
    return invokeMailSettings(this, 'updateRule', args)
  },

  deleteRule(...args) {
    return invokeMailSettings(this, 'deleteRule', args)
  },
}
export { sharedLabelsLoad, sharedCategoriesLoad }
