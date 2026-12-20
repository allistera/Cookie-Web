import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import { setAuth0Client } from '../../auth0-client'
import { createLinkAutocompleteSession } from '../linkAutocompleteSession'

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
