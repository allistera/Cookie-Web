let askAbortController = null
let askSeq = 0
const MAX_CHAT_HISTORY = 200

function pushCapped(array, item, maxSize) {
  array.push(item)
  if (array.length > maxSize) array.splice(0, array.length - maxSize)
}

export function resetAssistantDrawer() {
  askAbortController?.abort()
  askAbortController = null
  askSeq++
}

export function assistantDrawerState() {
  return {
    // Assistant drawer. chatHistory is what the drawer shows; chatMessages is
    // the conversation the model sees, kept separately because it also holds
    // the search tool calls and results the chat Worker hands back to be
    // replayed next turn (features/mail/assistantChat.js). chatStatus is what the
    // assistant is doing while an answer is on its way ("Searching mail…").
    chatHistory: [],
    chatMessages: [],
    chatStatus: '',
    isChatDrawerActive: false,
    isChatLoading: false,

    // Command palette (Cmd+K)
    isCommandPaletteOpen: false,
    // Keyboard shortcuts help, opened with '?' or from the command palette.
    isShortcutsHelpOpen: false,
  }
}

export const assistantDrawerActions = {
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
}
