import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'

import { setAuth0Client } from '../../auth0-client'
import DocumentMentions from '../DocumentMentions.vue'

setAuth0Client(null)

const rows = [
  { documentId: 'd1', title: 'Plan', emoji: '📄', updatedAt: '2026-12-02' },
  { documentId: 'd2', title: 'Notes', emoji: '📝', updatedAt: '2026-12-01' },
]

const respond = (mentions) => ({ ok: true, json: async () => ({ mentions }) })

let router
const mountPanel = (props) => mount(DocumentMentions, { props, global: { plugins: [router] } })

describe('DocumentMentions', () => {
  beforeEach(() => {
    router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:rest(.*)*', component: { template: '<div />' } }],
    })
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => vi.unstubAllGlobals())

  it('renders nothing when there are no mentions', async () => {
    fetch.mockResolvedValue(respond([]))
    const wrapper = mountPanel({ type: 'email', id: 'm1' })
    await flushPromises()
    expect(wrapper.html()).toBe('<!--v-if-->')
  })

  it('renders the default heading and a row per document', async () => {
    fetch.mockResolvedValue(respond(rows))
    const wrapper = mountPanel({ type: 'task', id: 't1' })
    await flushPromises()
    expect(fetch.mock.calls[0][0]).toMatch(/\/documents\/links\?type=task&id=t1$/)
    expect(wrapper.find('h3').text()).toBe('Mentioned in')
    const buttons = wrapper.findAll('button')
    expect(buttons.map((b) => b.text())).toEqual(['📄Plan', '📝Notes'])
  })

  it('uses a custom heading', async () => {
    fetch.mockResolvedValue(respond(rows))
    const wrapper = mountPanel({ type: 'document', id: 'x', heading: 'Linked from' })
    await flushPromises()
    expect(wrapper.find('h3').text()).toBe('Linked from')
  })

  it('opens the document on click', async () => {
    fetch.mockResolvedValue(respond(rows))
    const wrapper = mountPanel({ type: 'email', id: 'm1' })
    await flushPromises()
    await wrapper.findAll('button')[1].trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/documents/d2')
  })

  it('refetches when the id changes and ignores the older response', async () => {
    let resolveFirst
    fetch.mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)))
    fetch.mockResolvedValueOnce(respond([rows[1]]))
    const wrapper = mountPanel({ type: 'email', id: 'm1' })
    await flushPromises()
    await wrapper.setProps({ id: 'm2' })
    await flushPromises()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch.mock.calls[1][0]).toMatch(/id=m2$/)
    resolveFirst(respond([rows[0]]))
    await flushPromises()
    expect(wrapper.findAll('button').map((b) => b.text())).toEqual(['📝Notes'])
  })

  it('aborts the request on unmount', async () => {
    fetch.mockImplementation(() => new Promise(() => {}))
    const wrapper = mountPanel({ type: 'email', id: 'm1' })
    await flushPromises()
    const { signal } = fetch.mock.calls[0][1]
    wrapper.unmount()
    expect(signal.aborted).toBe(true)
  })
})
