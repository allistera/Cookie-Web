import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import DocumentVersionHistory from '../DocumentVersionHistory.vue'
import { TASKS_API_URL } from '../../lib/apiWorkers'
import { useDocumentsStore } from '../../stores/documents'

const DOC = '11111111-1111-4111-8111-111111111111'
const V1 = '22222222-2222-4222-8222-222222222222'
const V2 = '33333333-3333-4333-8333-333333333333'
const NEWER = {
  id: V2,
  document_id: DOC,
  title: 'Plan',
  emoji: '',
  color: null,
  source: 'ai',
  name: null,
  edited_at: '2026-12-20T11:00:00.000Z',
}
const OLDER = {
  ...NEWER,
  id: V1,
  source: 'you',
  name: 'Before rewrite',
  edited_at: '2026-12-19T09:00:00.000Z',
}
const CURRENT = {
  title: 'Plan',
  emoji: '',
  color: null,
  blocks: [{ id: 'b1', type: 'paragraph', data: { text: 'Now' } }],
  updated_at: '2026-12-20T12:00:00.000Z',
}
const BLOCKS = {
  [V1]: [{ id: 'b1', type: 'paragraph', data: { text: 'Then' } }],
  [V2]: [{ id: 'b1', type: 'paragraph', data: { text: 'Later' } }],
}

let versions
let fetchMock

beforeEach(() => {
  setActivePinia(createPinia())
  const store = useDocumentsStore()
  vi.spyOn(store, 'authHeaders').mockImplementation(async (extra = {}) => extra)
  versions = [NEWER, OLDER]
  fetchMock = vi.fn(async (url, options = {}) => {
    const { searchParams } = new URL(url)
    const body = options.body ? JSON.parse(options.body) : undefined
    if ((options.method ?? 'GET') === 'GET' && searchParams.get('document'))
      return Response.json({ versions })
    if ((options.method ?? 'GET') === 'GET' && searchParams.get('id')) {
      const id = searchParams.get('id')
      const row = versions.find((version) => version.id === id)
      return Response.json({ version: { ...row, blocks: BLOCKS[id] } })
    }
    if (options.method === 'PATCH') {
      const row = versions.find((version) => version.id === body.id)
      return Response.json({ version: { ...row, name: body.name } })
    }
    throw new Error(`Unexpected ${options.method} ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function mountPanel(props = {}) {
  const wrapper = mount(DocumentVersionHistory, {
    props: { documentId: DOC, current: CURRENT, ...props },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}

const button = (wrapper, name) =>
  wrapper.findAll('button').find((candidate) => candidate.text().trim() === name)

describe('DocumentVersionHistory', () => {
  it('lists Current version first, then versions newest first with source labels and names', async () => {
    const wrapper = await mountPanel()
    expect(wrapper.get('aside').attributes('aria-label')).toBe('Version history')
    expect(wrapper.get('h2').text()).toBe('Version history')
    expect(fetchMock.mock.calls[0][0]).toBe(`${TASKS_API_URL}/documents/versions?document=${DOC}`)
    const rows = wrapper.findAll('.version-row')
    expect(rows.map((row) => row.text())).toEqual([
      expect.stringContaining('Current version'),
      expect.stringMatching(/AI suggestion/),
      expect.stringMatching(/Before rewrite.*You|You.*Before rewrite/),
    ])
    expect(
      wrapper.findAll('[data-version-id]').map((row) => row.attributes('data-version-id')),
    ).toEqual([V2, V1])
    const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
    expect(rows[1].text()).toContain(date.format(new Date(NEWER.edited_at)))
    wrapper.unmount()
  })

  it('selecting a version emits view with it as older and the current document as newer', async () => {
    const wrapper = await mountPanel()
    await wrapper.get(`[data-version-id="${V1}"]`).trigger('click')
    await flushPromises()
    const [view] = wrapper.emitted('view').at(-1)
    expect(view.older).toMatchObject({ id: V1, blocks: BLOCKS[V1] })
    expect(view.newer).toMatchObject({ title: 'Plan', blocks: CURRENT.blocks })
    expect(view.olderLabel).toBe('Before rewrite')
    expect(view.newerLabel).toBe('Current version')
    expect(wrapper.get(`[data-version-id="${V1}"]`).attributes('aria-current')).toBe('true')

    // Reselecting uses the cached version; Current version goes back to the editor.
    await wrapper.get(`[data-version-id="${V2}"]`).trigger('click')
    await flushPromises()
    await wrapper.get(`[data-version-id="${V1}"]`).trigger('click')
    await flushPromises()
    expect(fetchMock.mock.calls.filter(([url]) => url.includes(`?id=${V1}`))).toHaveLength(1)
    await wrapper.get('.version-row-current').trigger('click')
    expect(wrapper.emitted('view').at(-1)).toEqual([null])
    wrapper.unmount()
  })

  it('a slow version fetch never replaces a later selection', async () => {
    const wrapper = await mountPanel()
    const real = fetchMock.getMockImplementation()
    let release
    fetchMock.mockImplementationOnce(
      (...args) => new Promise((resolve) => (release = () => resolve(real(...args)))),
    )
    await wrapper.get(`[data-version-id="${V1}"]`).trigger('click')
    // Back to the editor before V1 arrives.
    await wrapper.get('.version-row-current').trigger('click')
    release()
    await flushPromises()
    expect(wrapper.emitted('view').at(-1)).toEqual([null])

    // And a later selection (V1, cached now) wins over a slower earlier one.
    fetchMock.mockImplementationOnce(
      (...args) => new Promise((resolve) => (release = () => resolve(real(...args)))),
    )
    await wrapper.get(`[data-version-id="${V2}"]`).trigger('click')
    await wrapper.get(`[data-version-id="${V1}"]`).trigger('click')
    await flushPromises()
    expect(wrapper.emitted('view').at(-1)[0].older.id).toBe(V1)
    release()
    await flushPromises()
    expect(wrapper.emitted('view').at(-1)[0].older.id).toBe(V1)
    wrapper.unmount()
  })

  it('Compare with orders the pair by edited_at', async () => {
    const wrapper = await mountPanel()
    await wrapper.get(`[data-version-id="${V2}"]`).trigger('click')
    await flushPromises()
    const select = wrapper.get('select')
    expect(select.findAll('option').map((option) => option.text())).toEqual([
      'Compare with…',
      'Current version',
      expect.stringContaining('Before rewrite'),
    ])
    await select.setValue(V1)
    await flushPromises()
    const [view] = wrapper.emitted('view').at(-1)
    expect(view.older.id).toBe(OLDER.id)
    expect(view.newer.id).toBe(NEWER.id)
    expect(view.olderLabel).toBe('Before rewrite')

    await select.setValue('current')
    await flushPromises()
    expect(wrapper.emitted('view').at(-1)[0]).toMatchObject({
      older: { id: V2 },
      newerLabel: 'Current version',
    })
    wrapper.unmount()
  })

  it('Restore this version emits restore; Name this version renames on Enter', async () => {
    const wrapper = await mountPanel()
    await wrapper.get(`[data-version-id="${V1}"]`).trigger('click')
    await flushPromises()
    await button(wrapper, 'Restore this version').trigger('click')
    expect(wrapper.emitted('restore')[0][0]).toMatchObject({ id: V1 })

    await button(wrapper, 'Name this version').trigger('click')
    const input = wrapper.get('input[aria-label="Version name"]')
    expect(input.element.value).toBe('Before rewrite')
    await input.setValue('  Draft 2 ')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    const patch = fetchMock.mock.calls.find(([, options]) => options.method === 'PATCH')
    expect(JSON.parse(patch[1].body)).toEqual({ id: V1, name: 'Draft 2' })
    expect(wrapper.get(`[data-version-id="${V1}"]`).text()).toContain('Draft 2')
    expect(wrapper.find('input[aria-label="Version name"]').exists()).toBe(false)

    // An empty name clears it.
    await button(wrapper, 'Name this version').trigger('click')
    await wrapper.get('input[aria-label="Version name"]').setValue('')
    await wrapper.get('input[aria-label="Version name"]').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    const cleared = fetchMock.mock.calls.filter(([, options]) => options.method === 'PATCH').at(-1)
    expect(JSON.parse(cleared[1].body)).toEqual({ id: V1, name: null })
    wrapper.unmount()
  })

  it('names the current version through the parent, and closes', async () => {
    const wrapper = await mountPanel()
    await button(wrapper, 'Name current version').trigger('click')
    const input = wrapper.get('input[aria-label="Version name"]')
    await input.setValue('Before rewrite')
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('name')[0]).toEqual(['Before rewrite'])

    // Escape in the name input cancels naming, not the panel.
    await button(wrapper, 'Name current version').trigger('click')
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    wrapper.get('input[aria-label="Version name"]').element.dispatchEvent(escape)
    await flushPromises()
    expect(escape.defaultPrevented).toBe(true)
    expect(wrapper.find('input[aria-label="Version name"]').exists()).toBe(false)

    await wrapper.get('[aria-label="Close version history"]').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })

  it('shows the empty state', async () => {
    versions = []
    const wrapper = await mountPanel()
    expect(wrapper.text()).toContain('No earlier versions yet.')
    wrapper.unmount()
  })

  it('shows a failed load inline, and the parent’s errors too', async () => {
    fetchMock.mockImplementationOnce(async () => Response.json({ error: 'Nope' }, { status: 500 }))
    const wrapper = await mountPanel({ error: 'Could not restore this version.' })
    const alerts = wrapper.findAll('[role="alert"]').map((alert) => alert.text())
    expect(alerts).toEqual([
      'Could not restore this version.',
      'Could not load the version history.',
    ])
    wrapper.unmount()
  })

  it('reload fetches the list again', async () => {
    const wrapper = await mountPanel()
    versions = [
      { ...NEWER, id: '44444444-4444-4444-8444-444444444444', source: 'restore' },
      ...versions,
    ]
    await wrapper.vm.reload()
    await flushPromises()
    expect(wrapper.findAll('[data-version-id]')).toHaveLength(3)
    expect(wrapper.findAll('.version-row')[1].text()).toContain('Restored')
    wrapper.unmount()
  })

  it("compares with the current document's tabs, not only its first", async () => {
    const tabs = [{ id: 'n', parentId: null, title: 'Notes', blocks: [] }]
    const wrapper = await mountPanel({ current: { ...CURRENT, tabs } })
    await wrapper.get(`[data-version-id="${V1}"]`).trigger('click')
    await flushPromises()
    expect(wrapper.emitted('view').at(-1)[0].newer.tabs).toEqual(tabs)
  })
})
