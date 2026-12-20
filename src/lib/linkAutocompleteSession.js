// Drives the `[[` popup for one editor: follows the caret, asks the suggester,
// and inserts the picked link. Lives in the lazy chunk loaded on the first
// `[[`, so DocumentEditor only forwards events to it.
import { insertCookieLink, linkTriggerAt } from './linkAutocomplete'
import { createLinkSuggester } from './linkSuggestions'
import { useProjectsStore } from '../stores/projects'

// `popup` is the ref DocumentEditor renders the popup from, `popupEl` the
// mounted popup (for its handleKey), `onBeforeInsert` the undo checkpoint
// (taken while the typed `[[query` is still there, so undo brings it back)
// and `onInsert` the editor's change path.
export function createLinkAutocompleteSession({
  excludeDocumentId,
  popup,
  popupEl,
  onBeforeInsert,
  onInsert,
}) {
  // Task rows name their project; the list is shared with Tasks and cached.
  const projects = useProjectsStore()
  void projects.loadProjects()
  const suggester = createLinkSuggester({
    excludeDocumentId,
    projectName: (id) => projects.projectsById.get(id)?.name,
  })
  let current = null
  // The trigger Esc closed. It stays closed while the caret is still in that
  // same `[[…`, however much more is typed, until the trigger goes away.
  let dismissed = null
  let generation = 0

  const sameTrigger = (left, right) =>
    left && right && left.root === right.root && left.trigger.start === right.trigger.start

  function close() {
    generation += 1
    suggester.cancel()
    current = null
    popup.value = null
  }

  function update() {
    const context = linkTriggerAt(document.getSelection())
    if (!context) {
      dismissed = null
      if (current) close()
      return
    }
    if (sameTrigger(dismissed, context)) return
    dismissed = null
    if (sameTrigger(current, context) && current.trigger.query === context.trigger.query) return
    current = context
    const mine = ++generation
    // Nothing from the previous query stays on screen while this one loads.
    popup.value = { items: [], loading: true, anchorRect: context.rect }
    void suggester.query(context.trigger.query).then((items) => {
      if (items && mine === generation && current === context) {
        popup.value = { items, loading: false, anchorRect: context.rect }
      }
    })
  }

  function dismiss() {
    dismissed = current
    close()
  }

  function pick(suggestion) {
    const selection = document.getSelection()
    const context = linkTriggerAt(selection)
    if (!context || !sameTrigger(current, context)) return close()
    onBeforeInsert?.()
    insertCookieLink(selection.getRangeAt(0), context.trigger, suggestion)
    close()
    onInsert()
  }

  // Keys go to the open popup first; the editor never sees the ones it takes.
  function keydown(event) {
    if (!current || !popupEl.value?.handleKey(event)) return
    event.preventDefault()
    event.stopPropagation()
  }

  function handleEvent(event) {
    if (event.type === 'keydown') keydown(event)
    else if (event.type === 'focusout') close()
    // keyup follows the caret through arrows, Home and End.
    else if (event.type !== 'keyup' || current) update()
  }

  function dispose() {
    close()
    suggester.dispose()
  }

  return { handleEvent, dismiss, pick, dispose }
}
