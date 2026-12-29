import { searchQueryError } from '../lib/searchQueryError'
import { startTiming } from '../lib/performance'
import { defineStore, getActivePinia } from 'pinia'

import { authHeaders as buildAuthHeaders } from '../lib/authHeaders'
import { SEARCH_API_URL } from '../lib/apiWorkers'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { onOfflineOwnerChange } from '../lib/offlineCache'

export const DEFAULT_SEARCH_LIMIT = 20

// Each surface owns its own request. Dismissing an overlay must not abort
// the results page underneath or change its query, page or saved-view cursor.
const requests = new WeakMap()
const searchOptions = {
  state: () => ({
    query: '',
    scope: 'all',
    results: [],
    estimatedTotalHits: 0,
    nextOffset: null,
    scanLimitReached: false,
    verifiedPagination: false,
    limit: DEFAULT_SEARCH_LIMIT,
    offset: 0,
    loading: false,
    // null | 'unavailable' (503) | 'invalid' (400) | 'query' (a query the
    // Worker can't read; queryError says why) | 'failed' (anything else)
    error: null,
    queryError: '',
    // Guards every async search() response the same way inbox.js's listSeq
    // guards loadEmails: only the response whose seq still matches this one
    // when it resolves is allowed to touch state.
    seq: 0,
  }),

  getters: {
    hasMore(state) {
      if (state.verifiedPagination) return state.nextOffset !== null
      return state.offset + state.results.length < state.estimatedTotalHits
    },
  },

  actions: {
    // Bearer-token headers for the search Worker, delegating like the other
    // stores so a dead session is recognised in one place.
    authHeaders(extra = {}) {
      return buildAuthHeaders(extra)
    },

    // Fetches one page of combined mail + document results. Always trusts its
    // arguments over any pre-existing state — the view calls this whenever
    // the route's q/scope/mode/page change, so the route stays the single
    // source of truth (shareable, back-button friendly).
    async search(
      query,
      {
        scope = 'all',
        mode,
        limit = DEFAULT_SEARCH_LIMIT,
        offset = 0,
        verifiedPagination = false,
      } = {},
    ) {
      const q = query.trim()
      if (!q) {
        this.clear()
        return
      }

      requests.get(this)?.abort()
      const controller = new AbortController()
      requests.set(this, controller)
      const seq = ++this.seq
      this.loading = true
      this.error = null
      this.nextOffset = null
      this.scanLimitReached = false
      this.verifiedPagination = verifiedPagination
      const completeTiming = startTiming('search')
      try {
        const headers = await this.authHeaders()
        const params = new URLSearchParams({
          q,
          scope,
          limit: String(limit),
          offset: String(offset),
        })
        if (scope === 'all' || scope === 'events')
          params.set('timeZone', Intl.DateTimeFormat().resolvedOptions().timeZone)
        if (mode) params.set('mode', mode)
        if (verifiedPagination) params.set('pagination', 'verified')
        let data
        try {
          data = await jsonRequest(`${SEARCH_API_URL}/search?${params}`, {
            ...UNTRACKED,
            headers,
            signal: controller.signal,
          })
        } catch (error) {
          if (!error.status) throw error
          if (seq !== this.seq) return
          this.queryError = searchQueryError(error) ?? ''
          this.error = this.queryError
            ? 'query'
            : error.status === 503
              ? 'unavailable'
              : error.status === 400
                ? 'invalid'
                : 'failed'
          this.results = []
          this.estimatedTotalHits = 0
          return
        }
        if (seq !== this.seq) return
        if (
          verifiedPagination &&
          !(
            (data.nextOffset === null ||
              (Number.isSafeInteger(data.nextOffset) &&
                data.nextOffset > offset &&
                data.nextOffset < 1000)) &&
            (data.scanLimitReached === true || data.scanLimitReached === false) &&
            !(data.nextOffset !== null && data.scanLimitReached)
          )
        ) {
          this.error = 'failed'
          this.results = []
          this.estimatedTotalHits = 0
          return
        }
        this.query = data.query ?? q
        this.scope = scope
        this.results = data.results ?? []
        this.estimatedTotalHits = data.estimatedTotalHits ?? 0
        this.nextOffset = verifiedPagination ? (data.nextOffset ?? null) : null
        this.scanLimitReached = verifiedPagination && data.scanLimitReached === true
        this.limit = data.limit ?? limit
        this.offset = data.offset ?? offset
      } catch (error) {
        if (seq !== this.seq) return
        if (error?.name === 'AbortError') return
        console.error('Combined search failed:', error)
        this.error = 'failed'
        this.results = []
        this.estimatedTotalHits = 0
      } finally {
        completeTiming()
        if (requests.get(this) === controller) requests.delete(this)
        if (seq === this.seq) this.loading = false
      }
    },

    // Invalidates any in-flight request and resets to empty state — called
    // for a blank query and when the /search view unmounts.
    clear() {
      requests.get(this)?.abort()
      requests.delete(this)
      this.seq++
      this.query = ''
      this.results = []
      this.estimatedTotalHits = 0
      this.nextOffset = null
      this.scanLimitReached = false
      this.verifiedPagination = false
      this.error = null
      this.loading = false
    },
  },
}

export const useSearchStore = defineStore('search', searchOptions)
export const useOverlaySearchStore = defineStore('overlaySearch', searchOptions)

// Signing out, or another account signing in: the results on screen belong
// to the account that searched. Registered here rather than cleared by the
// app shell, so the entry does not load this store.
onOfflineOwnerChange(() => {
  const pinia = getActivePinia()
  if (pinia?.state.value.search) useSearchStore(pinia).clear()
  if (pinia?.state.value.overlaySearch) useOverlaySearchStore(pinia).clear()
})
