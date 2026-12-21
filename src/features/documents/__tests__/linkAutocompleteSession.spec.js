import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import { setAuth0Client } from '../../../auth0-client'
import { createLinkAutocompleteSession } from '../linkAutocompleteSession'
import { attachDocumentHistory } from '../documentHistory'

setAuth0Client({ getAccessTokenSilently: async () => 't' })

const DOC = '11111111-1111-4111-8111-111111111111'
const ok = (body) => ({ ok: true, json: async () => body })

function paragraph(text) {
  document.body.innerHTML = `<div class="ce-block"><div class="ce-block__content"><div class="ce-paragraph" contenteditable="true">${text}</div></div></div>`
  return document.querySelector('.ce-paragraph')
}

// Types `text` into the paragraph and leaves the caret at its end.
function typeInto(element, text) {
  element.textContent = text
  const range = document.createRange()
  range.setStart(element.firstChild, text.length)
  const selection = document.getSelection()
  selection.removeAllRanges()
  selection.addRange(range)
}

describe('createLinkAutocompleteSession', () => {
  let searches
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.useFakeTimers()
    searches = []
    vi.stubGlobal(
      'fetch',
      vi.fn((url) => {
        if (String(url).includes('/calendar-events')) return Promise.resolve(ok({ events: [] }))
        if (String(url).includes('/search')) {
          return new Promise((resolve) => searches.push(resolve))
        }
        return Promise.resolve(ok({ projects: [] }))
      }),
    )
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  function start() {
    const states = []
    const popup = {
      set value(state) {
        states.push(state)
      },
    }
    const popupEl = { value: { handleKey: (event) => event.key === 'Escape' } }
    const onInsert = vi.fn()
    const session = createLinkAutocompleteSession({
      excludeDocumentId: 'self',
      popup,
      popupEl,
      onInsert,
    })
    const update = () => session.handleEvent(new Event('input'))
    return { session, states, onInsert, update }
  }

  it('shows loading, then the results for the current query', async () => {
    const { session, states, update } = start()
    const element = paragraph('')
    typeInto(element, 'see [[pl')
    update()
    expect(states.at(-1)).toMatchObject({ items: [], loading: true })
    await vi.advanceTimersByTimeAsync(150)
    searches[0](ok({ results: [{ type: 'document', id: DOC, title: 'Plan' }] }))
    await vi.advanceTimersByTimeAsync(0)
    expect(states.at(-1)).toMatchObject({ loading: false, items: [{ id: DOC, title: 'Plan' }] })
    session.dispose()
  })

  it('stays closed after Escape mid-request, even as typing goes on', async () => {
    const { session, states, update } = start()
    const element = paragraph('')
    typeInto(element, '[[pl')
    update()
    await vi.advanceTimersByTimeAsync(150)
    session.dismiss()
    expect(states.at(-1)).toBeNull()
    searches[0](ok({ results: [{ type: 'document', id: DOC, title: 'Plan' }] }))
    typeInto(element, '[[pla')
    update()
    await vi.advanceTimersByTimeAsync(300)
    expect(states.at(-1)).toBeNull()
    expect(searches).toHaveLength(1)

    // A new trigger opens again.
    typeInto(element, '[[pla x [[ne')
    update()
    expect(states.at(-1)).toMatchObject({ loading: true })
    session.dispose()
  })

  it('closes when ]] is typed', () => {
    const { session, states, update } = start()
    const element = paragraph('')
    typeInto(element, '[[pl')
    update()
    typeInto(element, '[[pl]]')
    update()
    expect(states.at(-1)).toBeNull()
    session.dispose()
  })

  it('inserts the picked link and reports the change', () => {
    const { session, states, onInsert, update } = start()
    const element = paragraph('')
    typeInto(element, 'see [[pl')
    update()
    session.pick({ type: 'task', id: 't 1', date: null, title: 'Plan trip' })
    expect(element.innerHTML).toBe('see <a href="/tasks?task=t%201">Plan trip</a>&nbsp;')
    expect(onInsert).toHaveBeenCalledOnce()
    expect(states.at(-1)).toBeNull()
    session.dispose()
  })

  it('takes the popup keys away from the editor only while open', () => {
    const { session, states, update } = start()
    const element = paragraph('')
    const escape = () => new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
    const closed = escape()
    session.handleEvent(closed)
    expect(closed.defaultPrevented).toBe(false)

    typeInto(element, '[[pl')
    update()
    const open = escape()
    const stop = vi.spyOn(open, 'stopPropagation')
    session.handleEvent(open)
    expect(open.defaultPrevented).toBe(true)
    expect(stop).toHaveBeenCalled()

    session.handleEvent(new FocusEvent('focusout'))
    expect(states.at(-1)).toBeNull()
    session.dispose()
  })
})

describe('the popup follows the page', () => {
  let rect
  let paneRect
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {})),
    )
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  // The paragraph sits in a scrolling pane; its rect stands in for the
  // caret's (jsdom lays nothing out).
  function open() {
    const pane = document.createElement('div')
    pane.style.overflowY = 'auto'
    const element = paragraph('')
    pane.append(document.querySelector('.ce-block'))
    document.body.append(pane)
    rect = { left: 40, top: 100, bottom: 120, right: 41, width: 1, height: 20 }
    paneRect = { left: 0, top: 50, bottom: 600, right: 800, width: 800, height: 550 }
    vi.spyOn(element, 'getBoundingClientRect').mockImplementation(() => rect)
    vi.spyOn(pane, 'getBoundingClientRect').mockImplementation(() => paneRect)
    const states = []
    const session = createLinkAutocompleteSession({
      excludeDocumentId: 'self',
      popup: {
        set value(state) {
          states.push(state)
        },
      },
      popupEl: { value: { handleKey: () => false } },
      onInsert: () => {},
    })
    typeInto(element, 'see [[pl')
    session.handleEvent(new Event('input'))
    expect(states.at(-1)).toMatchObject({ loading: true, anchorRect: { left: 40, bottom: 120 } })
    return { session, states, pane }
  }

  it('moves to the caret on a scroll in any container, once per frame', async () => {
    const { session, states, pane } = open()
    const before = states.length
    rect = { ...rect, top: 60, bottom: 80 }
    pane.dispatchEvent(new Event('scroll'))
    pane.dispatchEvent(new Event('scroll'))
    expect(states).toHaveLength(before)
    vi.advanceTimersToNextFrame()
    expect(states).toHaveLength(before + 1)
    expect(states.at(-1)).toMatchObject({ loading: true, anchorRect: { top: 60, bottom: 80 } })
    session.dispose()
  })

  it('moves on a window resize', () => {
    const { session, states } = open()
    rect = { ...rect, left: 300 }
    window.dispatchEvent(new Event('resize'))
    vi.advanceTimersToNextFrame()
    expect(states.at(-1)).toMatchObject({ anchorRect: { left: 300 } })
    session.dispose()
  })

  it('closes when the caret scrolls out of its pane or the viewport', () => {
    const first = open()
    rect = { ...rect, top: 10, bottom: 30 }
    first.pane.dispatchEvent(new Event('scroll'))
    vi.advanceTimersToNextFrame()
    expect(first.states.at(-1)).toBeNull()
    first.session.dispose()

    document.body.innerHTML = ''
    const second = open()
    paneRect = { ...paneRect, bottom: 5000 }
    rect = { ...rect, top: window.innerHeight + 10, bottom: window.innerHeight + 30 }
    document.dispatchEvent(new Event('scroll'))
    vi.advanceTimersToNextFrame()
    expect(second.states.at(-1)).toBeNull()
    second.session.dispose()
  })

  it('stops listening once closed', () => {
    const { session, states, pane } = open()
    session.dismiss()
    const after = states.length
    rect = { ...rect, top: 300, bottom: 320 }
    pane.dispatchEvent(new Event('scroll'))
    window.dispatchEvent(new Event('resize'))
    vi.advanceTimersToNextFrame()
    expect(states).toHaveLength(after)
    session.dispose()
  })

  it('drops a scheduled move on dispose', () => {
    const { session, states, pane } = open()
    pane.dispatchEvent(new Event('scroll'))
    session.dispose()
    const after = states.length
    vi.advanceTimersToNextFrame()
    expect(states).toHaveLength(after)
  })
})

// The editor's real undo history around the session, wired in the order
// DocumentEditor uses: the session's capture keydown first, history's after.
describe('undo after picking a link', () => {
  const pick = { type: 'document', id: DOC, date: null, title: 'Meeting' }
  let element
  let holder
  let session
  let history

  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {})),
    )
    element = paragraph('')
    holder = document.querySelector('.ce-block')
    // Just enough Editor.js for documentHistory: one paragraph block whose
    // save() reads the DOM now, and an insert that replaces its text.
    const editor = {
      blocks: {
        getCurrentBlockIndex: () => 0,
        getBlocksCount: () => 1,
        getBlockByIndex: () => ({
          save: () =>
            Promise.resolve({ id: 'b1', tool: 'paragraph', data: { text: element.innerHTML } }),
        }),
        insert: (_type, data) => {
          element.innerHTML = data.text
        },
        delete: () => {},
      },
      caret: { setToBlock: () => {} },
    }
    const popupEl = {
      value: {
        handleKey(event) {
          if (event.key !== 'Enter') return false
          session.pick(pick)
          return true
        },
      },
    }
    session = createLinkAutocompleteSession({
      excludeDocumentId: 'self',
      popup: { value: null },
      popupEl,
      onBeforeInsert: () => history.checkpoint(),
      onInsert: () => {},
    })
    holder.addEventListener('keydown', (event) => session.handleEvent(event), true)
    history = attachDocumentHistory({ editor, holder, onRestore: () => {} })
    // One typing run: history checkpoints at its start, then the text lands.
    element.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, inputType: 'insertText' }))
    typeInto(element, 'hello [[me')
    session.handleEvent(new Event('input'))
  })
  afterEach(() => {
    session.dispose()
    history.detach()
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  async function undo() {
    element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }),
    )
    await vi.waitFor(() => expect(element.querySelector('a')).toBeNull())
  }

  it('brings back the typed [[query after an Enter pick', async () => {
    element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )
    expect(element.querySelector('a').textContent).toBe('Meeting')
    await undo()
    expect(element.textContent).toBe('hello [[me')
  })

  it('brings back the typed [[query after a mouse pick', async () => {
    session.pick(pick)
    expect(element.querySelector('a').textContent).toBe('Meeting')
    await undo()
    expect(element.textContent).toBe('hello [[me')
  })
})
