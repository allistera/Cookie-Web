import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { nextTick } from 'vue'
import SearchOverlay from '../SearchOverlay.vue'
import { useDocumentTemplatesStore } from '../../stores/documentTemplates'
import { useOverlaySearchStore } from '../../stores/search'
import { useInboxStore } from '../../stores/inbox'

let wrapper, router, search

beforeEach(async () => {
  setActivePinia(createPinia())
  search = useOverlaySearchStore()
  vi.spyOn(search, 'search').mockResolvedValue()
  router = createRouter({
    history: createMemoryHistory(),
    routes: ['search', 'settings', 'commitments', 'timeline', 'people', 'spaces', 'today'].map(
      (name) => ({
        name,
        path: '/' + name + (name === 'settings' ? '/:section?' : ''),
        component: { template: '<div/>' },
      }),
    ),
  })
  await router.push('/today')
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value() {
      this.open = true
    },
  })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value() {
      this.open = false
    },
  })
})

afterEach(() => {
  wrapper?.unmount()
  delete HTMLDialogElement.prototype.showModal
  delete HTMLDialogElement.prototype.close
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function open(initialQuery = '') {
  wrapper = mount(SearchOverlay, {
    props: { initialQuery },
    attachTo: document.body,
    global: { plugins: [router] },
  })
  await nextTick()
  return wrapper.get('input')
}

describe('Find or create anything', () => {
  it('filters commands at once and waits for a stable query before searching, preserving scope', async () => {
    await router.push('/search?q=old&scope=mail')
    vi.useFakeTimers()
    const field = await open('old')
    expect(document.activeElement).toBe(field.element)
    await field.setValue('s')
    expect(wrapper.get('.choices').text()).toContain('Sent')
    await vi.advanceTimersByTimeAsync(400)
    expect(search.search).not.toHaveBeenCalled()
    await field.setValue('invo')
    await vi.advanceTimersByTimeAsync(250)
    await field.setValue('invoice')
    await vi.advanceTimersByTimeAsync(299)
    expect(search.search).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(search.search).toHaveBeenCalledExactlyOnceWith('invoice', { scope: 'mail', limit: 8 })
    expect(wrapper.get('[role=status]').text()).toBe('No results found.')
    expect(router.currentRoute.value.query.q).toBe('old')
    const replace = vi.spyOn(router, 'replace').mockResolvedValue()
    await field.trigger('keydown', { key: 'Enter' })
    expect(replace).toHaveBeenCalledWith({ name: 'search', query: { q: 'invoice', scope: 'mail' } })
  })

  it('offers a retry, clears stale matches when the query changes and cancels timers on close', async () => {
    vi.useFakeTimers()
    const field = await open()
    await field.setValue('project')
    expect(wrapper.get('[role=status]').text()).toBe('Searching…')
    await vi.advanceTimersByTimeAsync(300)
    search.error = 'unavailable'
    await nextTick()
    await wrapper.get('[role=alert] button').trigger('click')
    expect(search.search).toHaveBeenCalledTimes(2)
    search.error = null
    search.results = [{ type: 'document', id: 'one', title: 'Project brief' }]
    await nextTick()
    expect(wrapper.get('.result').text()).toContain('Project brief')
    await field.setValue('another')
    expect(wrapper.find('.result').exists()).toBe(false)
    wrapper.unmount()
    wrapper = null
    await vi.advanceTimersByTimeAsync(500)
    expect(search.search).toHaveBeenCalledTimes(2)
  })

  it('keeps a short search open and opens a named shortcut on Enter', async () => {
    const field = await open()
    const push = vi.spyOn(router, 'push').mockResolvedValue()
    await field.setValue('a')
    await field.trigger('keydown', { key: 'Enter' })
    expect(push).not.toHaveBeenCalled()
    await field.setValue('labels')
    await field.trigger('keydown', { key: 'Enter' })
    expect(push).toHaveBeenCalledWith({ name: 'settings', params: { section: 'labels' } })
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('does not execute a matching inbox action without explicit selection', async () => {
    const inbox = useInboxStore()
    inbox.userId = 'overlay-pause'
    const field = await open()
    const push = vi.spyOn(router, 'push').mockResolvedValue()
    await field.setValue('Pause inbox')
    await field.trigger('keydown', { key: 'Enter' })
    expect(inbox.inboxPause).toBeNull()
    expect(push).toHaveBeenCalledWith({ name: 'search', query: { q: 'Pause inbox' } })
  })

  it.each([
    ['Documents', false],
    ['Go to Documents', false],
    ['Create Documents', true],
    ['Create document', true],
    ['New document', true],
  ])('opens the correct document action on Enter for "%s"', async (query, create) => {
    const field = await open()
    const push = vi.spyOn(router, 'push').mockResolvedValue()
    const start = vi
      .spyOn(useDocumentTemplatesStore(), 'openNewDocumentDialog')
      .mockImplementation(() => {})
    await field.setValue(query)
    await field.trigger('keydown', { key: 'Enter' })
    expect(push).toHaveBeenCalledExactlyOnceWith({ name: 'documents' })
    expect(start).toHaveBeenCalledTimes(create ? 1 : 0)
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('returns focus on dismissal and exposes all destinations in order', async () => {
    const opener = document.createElement('button')
    document.body.append(opener)
    opener.focus()
    const field = await open()
    expect(
      wrapper
        .get('[aria-label="Go to"]')
        .findAll('button')
        .map((item) => item.text()),
    ).toEqual([
      'Starred',
      'Commitments',
      'People',
      'Spaces',
      'Timeline',
      'Labels',
      'Sent',
      'All mail',
      'Documents',
      'Projects',
    ])
    await field.trigger('keydown', { key: 'ArrowDown' })
    expect(document.activeElement.textContent).toBe('Email')
    await wrapper.get('.choices button').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
    wrapper = null
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })
})
