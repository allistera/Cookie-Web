import { defineStore } from 'pinia'
import { EMAILS_API_URL } from '../lib/apiWorkers'
import { authHeaders } from '../lib/authHeaders'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { outOfOfficeDefaults } from '../features/mail/outOfOffice'

const conflictMessage =
  'Settings changed in another browser. Your edits are still here. Load the latest settings before saving.'

export const useOutOfOfficeStore = defineStore('outOfOffice', {
  state: () => ({
    ownerSub: null,
    generation: 0,
    document: outOfOfficeDefaults(),
    loaded: false,
    loading: false,
    saving: false,
    lastLoadedAt: 0,
    error: '',
    conflict: false,
  }),
  actions: {
    setOwner(sub) {
      const owner = sub || null
      if (owner === this.ownerSub) return
      this.generation++
      this.ownerSub = owner
      this.document = outOfOfficeDefaults()
      this.loaded = this.loading = this.saving = false
      this.lastLoadedAt = 0
      this.error = ''
      this.conflict = false
    },
    async load({ force = false, maxAgeMs = 0 } = {}) {
      if (!this.ownerSub || this.loading || this.saving) return false
      if (this.loaded && !force) return true
      if (this.loaded && maxAgeMs > 0 && Date.now() - this.lastLoadedAt < maxAgeMs) return true
      const generation = this.generation
      this.loading = true
      try {
        const headers = await authHeaders()
        if (generation !== this.generation) return
        const document = await jsonRequest(`${EMAILS_API_URL}/emails/out-of-office`, {
          ...UNTRACKED,
          headers,
          cache: 'no-store',
        })
        if (generation !== this.generation || document.revision < this.document.revision) return
        this.document = document
        this.loaded = true
        this.lastLoadedAt = Date.now()
        if (!this.conflict) this.error = ''
        return true
      } catch {
        if (generation === this.generation)
          this.error =
            'Could not refresh out-of-office settings. The displayed state may be outdated; retry to continue.'
        return false
      } finally {
        if (generation === this.generation) this.loading = false
      }
    },
    async update(body) {
      if (!this.ownerSub || this.saving) return false
      const owner = this.ownerSub
      const generation = this.generation
      this.saving = true
      this.error = ''
      this.conflict = false
      try {
        const headers = await authHeaders({ 'Content-Type': 'application/json' })
        if (generation !== this.generation) return false
        let document
        try {
          document = await jsonRequest(`${EMAILS_API_URL}/emails/out-of-office`, {
            ...UNTRACKED,
            method: 'PUT',
            headers,
            body,
          })
        } catch (error) {
          if (!error.status) throw error
          if (generation !== this.generation) return false
          this.generation++
          this.loading = false
          if (error.status === 409) {
            this.conflict = true
            this.error = conflictMessage
          } else {
            this.error = error.body?.error || 'Could not save. Your changes have not been applied.'
          }
          return false
        }
        if (generation !== this.generation) return false
        this.document = document
        this.loaded = true
        this.lastLoadedAt = Date.now()
        this.generation++
        this.loading = false
        return true
      } catch {
        if (generation === this.generation) {
          this.generation++
          this.loading = false
          this.error =
            'Could not confirm the change. Reload the current settings before trying again.'
        }
        return false
      } finally {
        if (
          owner === this.ownerSub &&
          (generation === this.generation || generation + 1 === this.generation)
        ) {
          this.saving = false
        }
      }
    },
    save(draft) {
      if (!this.loaded || this.conflict) return false
      // A poll may refresh the banner while the owner is editing. The draft
      // must still compare against the revision that the owner actually saw.
      if (draft.revision !== this.document.revision) {
        this.conflict = true
        this.error = conflictMessage
        return false
      }
      return this.update({ ...draft })
    },
    stop() {
      return this.update({ action: 'stop' })
    },
    resolve(deliveryId, outcome) {
      return this.update({ action: 'resolve', deliveryId, outcome })
    },
  },
})
