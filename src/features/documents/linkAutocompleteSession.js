// Drives the `[[` popup for one editor: follows the caret, asks the suggester,
// and inserts the picked link. Lives in the lazy chunk loaded on the first
// `[[`, so DocumentEditor only forwards events to it.
import { insertCookieLink, linkTriggerAt } from './linkAutocomplete'
import { createLinkSuggester } from './linkSuggestions'
import { useProjectsStore } from '../../stores/projects'

const SCROLLS = new Set(['auto', 'scroll', 'overlay'])

// The caret's vertical span is inside both the viewport and the nearest
// scrolling box around the text.
function caretVisible(rect, root) {
  let top = 0
  let bottom = window.innerHeight
  for (let element = root.parentElement; element; element = element.parentElement) {
    if (!SCROLLS.has(getComputedStyle(element).overflowY)) continue
    const box = element.getBoundingClientRect()
    top = Math.max(top, box.top)
    bottom = Math.min(bottom, box.bottom)
    break
  }
  return rect.bottom >= top && rect.top <= bottom
}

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
  // What the popup shows, kept to move it without a new query.
  let shown = null
  let frame = 0
  let following = false

  function show(state) {
    shown = state
    popup.value = state
  }

  // While open, a scroll anywhere (capture: scroll doesn't bubble) or a
  // resize moves the popup to the caret on the next frame.
  function follow(on) {
    if (on === following) return
    following = on
    const method = on ? 'addEventListener' : 'removeEventListener'
    window[method]('scroll', schedule, { capture: true, passive: true })
    window[method]('resize', schedule)
    if (!on) {
      cancelAnimationFrame(frame)
      frame = 0
    }
  }

  function schedule(event) {
    // The popup's own list scrolling moves nothing.
    if (event?.target?.closest?.('.link-autocomplete')) return
    frame ||= requestAnimationFrame(reposition)
  }

  function reposition() {
    frame = 0
    if (!current) return
    const context = linkTriggerAt(document.getSelection())
    if (!sameTrigger(current, context) || !caretVisible(context.rect, context.root)) return close()
    current.rect = context.rect
    show({ ...shown, anchorRect: context.rect })
  }

  const sameTrigger = (left, right) =>
    left && right && left.root === right.root && left.trigger.start === right.trigger.start

  function close() {
    generation += 1
    suggester.cancel()
    current = null
    follow(false)
    show(null)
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
    show({ items: [], loading: true, anchorRect: context.rect })
    follow(true)
    void suggester.query(context.trigger.query).then((items) => {
      if (items && mine === generation && current === context) {
        show({ items, loading: false, anchorRect: context.rect })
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
