import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import SuggestedConnections from '../SuggestedConnections.vue'
import { setAuth0Client } from '../../auth0-client'
import { setOfflineOwner } from '../../lib/offlineCache'
import { isOnline, resetConnectivityForTests } from '../../lib/connectivity'
import { TASKS_API_URL } from '../../lib/apiWorkers'

const get = vi.fn()
const id = '11111111-2222-4333-8444-555555555555'
const target = '22222222-2222-4333-8444-555555555555'
const third = '33333333-2222-4333-8444-555555555555'
const note = {
  documentId: target,
  title: 'Field guide',
  emoji: '🌿',
  sharedTags: [],
  sharedTerms: [],
  sharedTarget: null,
}

let wrapper
function show(holder = document.createElement('div')) {
  wrapper = mount(SuggestedConnections, {
    props: { id, updatedAt: 'first', holder },
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
}

beforeEach(() => {
  get.mockReset()
  setAuth0Client(null)
  vi.stubGlobal('fetch', async (...args) => Response.json(await get(...args)))
  setOfflineOwner('alice')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  wrapper?.unmount()
  setOfflineOwner(null)
  localStorage.clear()
  vi.unstubAllGlobals()
  resetConnectivityForTests()
  vi.useRealTimers()
})

describe('Suggested connections', () => {
  it('filters duplicates, malformed links, the current note and links already in the editor', async () => {
    const holder = document.createElement('div')
    holder.innerHTML = `<a href="/documents/${third}">Manual link</a>`
    get.mockResolvedValue({
      suggestions: [
        note,
        note,
        { ...note, documentId: id },
        { ...note, documentId: third },
        { ...note, documentId: 'bad"/>' },
      ],
    })
    show(holder)
    await flushPromises()
    expect(wrapper.findAll('li')).toHaveLength(1)
    expect(wrapper.getComponent(RouterLinkStub).props('to')).toBe('/documents/' + target)
    expect(wrapper.text()).toContain('Similar content')
    // A link inserted using [[ since the suggestions arrived wins.
    holder.innerHTML = `<a href="/documents/${target}">Same doc</a>`
    await wrapper.get('.connect').trigger('click')
    expect(wrapper.emitted('append')).toBeUndefined()
    expect(wrapper.find('section').exists()).toBe(false)
  })

  it('keeps dismissals local to the account and opens no save', async () => {
    get.mockResolvedValue({ suggestions: [{ ...note, sharedTarget: 'task' }] })
    show()
    await flushPromises()
    expect(wrapper.text()).toContain('Both link to the same task')
    await wrapper.get('.dismiss').trigger('click')
    expect(wrapper.find('li').exists()).toBe(false)
    expect(wrapper.emitted('append')).toBeUndefined()
    wrapper.unmount()
    setOfflineOwner('bob')
    show()
    await flushPromises()
    expect(wrapper.text()).toContain(note.title)
  })

  it('debounces saved revisions and discards late results, including after unmount', async () => {
    const first = Promise.withResolvers()
    get.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ suggestions: [note] })
    show()
    await flushPromises()
    const { signal } = get.mock.calls[0][1]
    await wrapper.setProps({ updatedAt: 'second' })
    expect(signal.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(800)
    await wrapper.setProps({ updatedAt: 'third' })
    await vi.advanceTimersByTimeAsync(800)
    expect(get).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(400)
    expect(get).toHaveBeenCalledTimes(2)
    first.resolve({ suggestions: [] })
    await flushPromises()
    expect(wrapper.text()).toContain(note.title)
    wrapper.unmount()
    expect(get.mock.calls[1][1].signal.aborted).toBe(true)
  })

  it('renders nothing on a failed request and keeps it out of connectivity tracking', async () => {
    get.mockRejectedValue(new TypeError('Failed to fetch'))
    show()
    await flushPromises()
    expect(get).toHaveBeenCalledWith(
      `${TASKS_API_URL}/documents/related?document=${id}`,
      expect.anything(),
    )
    expect(isOnline.value).toBe(true)
    expect(wrapper.find('section').exists()).toBe(false)
  })
})
