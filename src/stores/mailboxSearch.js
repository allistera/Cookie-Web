import { searchQueryError } from '../lib/searchQueryError'
import { SEARCH_API_URL } from '../lib/apiWorkers'
import { jsonRequest, UNTRACKED } from '../lib/jsonRequest'
import { mapEmailRow } from './mailboxModel'

let searchAbortController = null
let askAbortController = null
let askSeq = 0
const MAX_CHAT_HISTORY = 200

function pushCapped(array, item, maxSize) {
  array.push(item)
  if (array.length > maxSize) array.splice(0, array.length - maxSize)
}

export function resetMailboxSearch() {
  searchAbortController?.abort()
  askAbortController?.abort()
  searchAbortController = askAbortController = null
  askSeq++
}

export const mailboxSearch = {
  // Search results replace the inbox list until clearSearch() restores it.
  // Abort superseded requests to stop their database/embedding work where
  // the runtime supports request cancellation; listSeq remains the response
  // ordering backstop.
  async searchEmails(query, { semantic = true } = {}) {
    const q = query.trim()
    if (!q) return
    searchAbortController?.abort()
    const controller = new AbortController()
    searchAbortController = controller
    const seq = ++this.listSeq
    this.isRefreshing = true
    try {
      const headers = await this.authHeaders()
      if (seq !== this.listSeq) return
      const mode = semantic ? '' : '&mode=keyword'
      const { emails } = await jsonRequest(
        `${SEARCH_API_URL}/search?q=${encodeURIComponent(q)}${mode}`,
        { ...UNTRACKED, headers, signal: controller.signal },
      )
      if (seq !== this.listSeq) return
      this.showSearchResults(q, emails)
    } catch (error) {
      if (seq !== this.listSeq) return
      if (error?.name === 'AbortError') return
      const queryError = searchQueryError(error)
      if (queryError) {
        this.notify(queryError, 'error')
        return
      }
      console.error('Search failed:', error)
      this.notify('Search failed. Please try again.', 'error')
    } finally {
      if (searchAbortController === controller) searchAbortController = null
      if (seq === this.listSeq) {
        this.isRefreshing = false
      }
    }
  },

  showSearchResults(query, emails) {
    if (!this.activeSearchQuery) {
      this.importantUnreadBeforeSearch = this.importantUnreadCount
    }
    this.activeSearchQuery = query
    this.traditionalEmails = emails.map(mapEmailRow)
  },

  // Leaves search mode and reloads the full inbox. Bumping listSeq also
  // invalidates any search or load still in flight.
  clearSearch() {
    const hadActiveSearch = Boolean(this.activeSearchQuery)
    const hadPendingSearch = Boolean(searchAbortController)
    searchAbortController?.abort()
    searchAbortController = null
    this.activeSearchQuery = ''
    if (hadActiveSearch || hadPendingSearch) {
      this.listSeq++
      this.isRefreshing = false
    }
    if (hadActiveSearch) return this.loadEmails()
  },

  // Asks the assistant (POST /chat on the search Worker, which searches
  // the person's mail, documents, tasks and calendar events) and
  // streams the answer into the drawer. The turn itself lives in
  // features/mail/assistantChat.js, loaded with the drawer's chunk; this action owns
  // what has to be synchronous and shared: the transcript entry, the abort
  // of the previous question and the loading flags. Resolves true when the
  // answer listed emails and the inbox list now shows them.
  async askAssistant(query) {
    this.isChatDrawerActive = true
    pushCapped(this.chatHistory, { text: query, sender: 'user' }, MAX_CHAT_HISTORY)
    askAbortController?.abort()
    const controller = new AbortController()
    askAbortController = controller
    const seq = ++askSeq
    this.isChatLoading = true
    this.chatStatus = ''
    try {
      const { runAssistantTurn } = await import('../features/mail/assistantChat')
      return await runAssistantTurn(this, query, {
        signal: controller.signal,
        isCurrent: () => seq === askSeq,
        push: (message) => pushCapped(this.chatHistory, message, MAX_CHAT_HISTORY),
      })
    } finally {
      if (askAbortController === controller) askAbortController = null
      if (seq === askSeq) {
        this.isChatLoading = false
        this.chatStatus = ''
      }
    }
  },

  // Shows the emails an assistant answer listed as the inbox list's results
  // (search mode, with the question as the label; clearSearch restores the
  // inbox). Resolves true once the list shows.
  async showAssistantEmails(question, ids) {
    if (ids.length === 0) return false
    searchAbortController?.abort()
    const controller = new AbortController()
    searchAbortController = controller
    const seq = ++this.listSeq
    this.isRefreshing = true
    try {
      const [chat, headers] = await Promise.all([
        import('../features/mail/assistantChat'),
        this.authHeaders(),
      ])
      if (seq !== this.listSeq) return false
      const emails = await chat.loadListedEmails(ids, headers, controller.signal)
      if (seq !== this.listSeq || emails.length === 0) return false
      this.showSearchResults(question, emails)
      return true
    } catch (error) {
      if (seq !== this.listSeq || error?.name === 'AbortError') return false
      console.error('Assistant results failed:', error)
      return false
    } finally {
      if (searchAbortController === controller) searchAbortController = null
      if (seq === this.listSeq) this.isRefreshing = false
    }
  },
}
