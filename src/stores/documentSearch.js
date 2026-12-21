import { defineStore, getActivePinia } from 'pinia'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { TASKS_API_URL } from '../lib/apiWorkers'
import { onOfflineOwnerChange } from '../lib/offlineCache'
import { useDocumentsStore } from './documents'
import { useToastStore } from './toasts'

// Search: mirrors inbox.js's searchAbortController, kept at module scope for
// the same reason (an AbortController isn't reactive state).
let documentSearchAbortController = null

// Search within the Documents dashboard. Unlike email's searchEmails (which
// overwrites the flat inbox list), search results live in their own array —
// DocumentsSidebar builds its persistent folder tree from the documents
// store's `documents` continuously while the Documents app is open, and
// overwriting it during a search would collapse that tree to just the
// matched rows.
export const useDocumentSearchStore = defineStore('documentSearch', {
  state: () => ({
    activeSearchQuery: '',
    searchResults: [],
    // Out-of-order guard for searchDocuments, mirroring inbox.js's listSeq.
    searchSeq: 0,
  }),

  actions: {
    // Mirrors inbox.js's searchEmails: AbortController cancellation plus
    // searchSeq as an ordering backstop for the runtime that doesn't honor
    // cancellation.
    async searchDocuments(query, { semantic = true } = {}) {
      const q = query.trim()
      if (!q) return
      documentSearchAbortController?.abort()
      const controller = new AbortController()
      documentSearchAbortController = controller
      const seq = ++this.searchSeq
      try {
        const headers = await useDocumentsStore().authHeaders()
        const mode = semantic ? '' : '&mode=keyword'
        const { documents } = await jsonRequest(
          `${TASKS_API_URL}/documents?q=${encodeURIComponent(q)}${mode}`,
          { ...UNTRACKED, headers, signal: controller.signal },
        )
        if (seq !== this.searchSeq) return
        this.activeSearchQuery = q
        this.searchResults = documents
      } catch (error) {
        if (seq !== this.searchSeq) return
        if (error?.name === 'AbortError') return
        console.error('Document search failed:', error)
        useToastStore().notify('Search failed. Please try again.', 'error')
      } finally {
        if (documentSearchAbortController === controller) documentSearchAbortController = null
      }
    },

    // Leaves search mode. Cheaper than email's clearSearch: the documents
    // store's `documents` was never touched by the search, so there's
    // nothing to reload.
    clearSearch() {
      documentSearchAbortController?.abort()
      documentSearchAbortController = null
      this.searchSeq++
      this.activeSearchQuery = ''
      this.searchResults = []
    },
  },
})

// Another account signed in: drop the previous one's results, and the
// sequence bump makes a search still in flight land nowhere.
onOfflineOwnerChange(() => {
  const pinia = getActivePinia()
  if (pinia?.state.value.documentSearch) useDocumentSearchStore(pinia).clearSearch()
})
