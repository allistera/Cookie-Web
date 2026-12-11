import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'

import TaskFilterEditor from '../TaskFilterEditor.vue'
import { useProjectsStore } from '../../stores/projects'
import { useTaskFiltersStore } from '../../stores/taskFilters'
import { useTaskItemsStore } from '../../stores/taskItems'
import { useTaskLabelsStore } from '../../stores/taskLabels'

const FILTER = {
  id: 'f1',
  name: 'Urgent',
  match: 'all',
  rules: [{ field: 'priority', value: 1, negate: false }],
}
const QUERY_FILTER = { id: 'f2', name: 'Urgent work', query: '(p1 | overdue) & ##Work' }
// A new filter starts as a query; these tests are about the rule builder.
const RULES = { draft: { kind: 'rules' } }

let router
let store

function mountEditor() {
  return mount(TaskFilterEditor, { global: { plugins: [router] } })
}

beforeEach(async () => {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/tasks', name: 'tasks', component: { template: '<div />' } }],
  })
  await router.push('/tasks?project=inbox')
  await router.isReady()
  setActivePinia(createPinia())
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => ({ projects: [], labels: [] }) })),
  )
  const projects = useProjectsStore()
  projects.projects = [
    { id: 'p1', parentId: null, name: 'Work' },
    { id: 'p2', parentId: 'p1', name: 'API' },
  ]
  projects.isLoaded = true
  const labels = useTaskLabelsStore()
  labels.labels = [{ id: 'l1', name: 'home', color: '#1a73e8' }]
  labels.isLoaded = true
  store = useTaskFiltersStore()
  store.isLoaded = true
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('TaskFilterEditor', () => {
  it('starts a new filter with one due rule and keeps Save off until it is named', async () => {
    store.openEditor(RULES)
    const wrapper = mountEditor()
    await flushPromises()

    expect(wrapper.get('dialog').attributes('aria-label')).toBe('New filter')
    expect(wrapper.get('[aria-label="Rule 1 field"]').element.value).toBe('due')
    expect(wrapper.get('[aria-label="Rule 1 due"]').element.value).toBe('today')
    expect(wrapper.get('[aria-label="Remove rule 1"]').attributes('disabled')).toBeDefined()
    const submit = wrapper.get('button[type="submit"]')
    expect(submit.text()).toBe('Save filter')
    expect(submit.attributes('disabled')).toBeDefined()
    expect(wrapper.get('.task-filter-editor-hint').text()).toBe('Give the filter a name.')

    await wrapper.get('[aria-label="Filter name"]').setValue('Today')
    expect(submit.attributes('disabled')).toBeUndefined()
    expect(wrapper.get('.task-filter-editor-hint').text()).toBe('')
  })

  it('adds a rule, gives a changed field a legal value, and removes it again', async () => {
    store.openEditor(RULES)
    const wrapper = mountEditor()
    await flushPromises()

    await wrapper.get('.task-filter-add-rule').trigger('click')
    expect(wrapper.findAll('.task-filter-rule')).toHaveLength(2)

    await wrapper.get('[aria-label="Rule 2 field"]').setValue('project')
    expect(store.editor.rules[1]).toEqual({ field: 'project', value: 'inbox', negate: false })
    const projectOptions = wrapper.get('[aria-label="Rule 2 project"]').findAll('option')
    expect(projectOptions.map((option) => option.text())).toEqual(['Inbox', 'Work', 'API'])
    // A nested project is indented under its parent, as in the sidebar.
    expect(projectOptions[2].element.textContent).toContain('\u2003API')

    await wrapper.get('[aria-label="Rule 2 field"]').setValue('label')
    expect(store.editor.rules[1]).toEqual({ field: 'label', value: 'home', negate: false })
    await wrapper.get('[aria-label="Rule 2 includes or excludes"]').setValue('true')
    expect(store.editor.rules[1].negate).toBe(true)

    await wrapper.get('[aria-label="Remove rule 2"]').trigger('click')
    expect(wrapper.findAll('.task-filter-rule')).toHaveLength(1)
  })

  it('fills a label rule chosen before the labels arrived', async () => {
    const labels = useTaskLabelsStore()
    labels.labels = []
    store.openEditor(RULES)
    const wrapper = mountEditor()
    await flushPromises()

    await wrapper.get('[aria-label="Filter name"]').setValue('Home')
    await wrapper.get('[aria-label="Rule 1 field"]').setValue('label')
    expect(store.editor.rules[0].value).toBe('')
    expect(wrapper.get('button[type="submit"]').attributes('disabled')).toBeDefined()

    labels.labels = [{ id: 'l1', name: 'home', color: '#1a73e8' }]
    await flushPromises()

    expect(store.editor.rules[0].value).toBe('home')
    expect(wrapper.get('button[type="submit"]').attributes('disabled')).toBeUndefined()
  })

  it('saves a new filter and opens it', async () => {
    store.openEditor(RULES)
    const create = vi.spyOn(store, 'createFilter').mockResolvedValue(FILTER)
    const wrapper = mountEditor()
    await flushPromises()

    await wrapper.get('[aria-label="Filter name"]').setValue('Urgent')
    await wrapper.get('[aria-label="Rule 1 field"]').setValue('priority')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Urgent',
        match: 'all',
        rules: [{ field: 'priority', value: 1, negate: false }],
      }),
    )
    expect(store.editor).toBeNull()
    expect(router.currentRoute.value.query.project).toBe('filter:f1')
  })

  it('saves an edited filter and refetches its list when it is on screen', async () => {
    await router.push('/tasks?project=filter:f1')
    store.filters = [FILTER]
    store.openEditor({ filter: FILTER })
    const update = vi.spyOn(store, 'updateFilter').mockResolvedValue({ ...FILTER, match: 'any' })
    const load = vi.spyOn(useTaskItemsStore(), 'loadItems').mockResolvedValue(undefined)
    const wrapper = mountEditor()
    await flushPromises()

    expect(wrapper.get('dialog').attributes('aria-label')).toBe('Edit filter')
    expect(wrapper.get('[aria-label="Filter name"]').element.value).toBe('Urgent')
    await wrapper.get('[aria-label="Match"]').setValue('any')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(update).toHaveBeenCalledWith('f1', expect.objectContaining({ match: 'any' }), {
      name: 'Urgent',
      match: 'all',
      rules: FILTER.rules,
    })
    expect(load).toHaveBeenCalledWith('filter:f1', { force: true })
    expect(store.editor).toBeNull()
  })

  it('stays open and shows why when the save is refused', async () => {
    store.openEditor({ filter: FILTER })
    vi.spyOn(store, 'updateFilter').mockImplementation(async () => {
      store.error = 'Saved-filter names must be unique.'
      return null
    })
    const wrapper = mountEditor()
    await flushPromises()

    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(store.editor).not.toBeNull()
    expect(wrapper.get('[role="alert"]').text()).toBe('Saved-filter names must be unique.')
  })

  it('starts a new filter as a query, with the language beside the field', async () => {
    store.openEditor()
    const wrapper = mountEditor()
    await flushPromises()

    expect(wrapper.get('[role="radio"][aria-checked="true"]').text()).toBe('Query')
    expect(wrapper.find('.task-filter-rule').exists()).toBe(false)
    const query = wrapper.get('[aria-label="Filter query"]')
    expect(query.attributes('aria-invalid')).toBe('false')
    expect(wrapper.get('.task-filter-syntax').text()).toContain('##Work')
    const submit = wrapper.get('button[type="submit"]')
    expect(wrapper.get('.task-filter-editor-hint').text()).toBe('Give the filter a name.')

    await wrapper.get('[aria-label="Filter name"]').setValue('Urgent work')
    expect(wrapper.get('.task-filter-editor-hint').text()).toBe('Write a filter query.')
    expect(submit.attributes('disabled')).toBeDefined()

    await query.setValue('(p1 | overdue')
    expect(query.attributes('aria-invalid')).toBe('true')
    expect(wrapper.get('.task-filter-query-error').text()).toBe('A “(” is never closed.')
    expect(wrapper.get('.task-filter-editor-hint').text()).toBe('')
    expect(submit.attributes('disabled')).toBeDefined()

    await query.setValue('(p1 | overdue) & ##Work')
    expect(query.attributes('aria-invalid')).toBe('false')
    expect(wrapper.find('.task-filter-query-error').exists()).toBe(false)
    expect(submit.attributes('disabled')).toBeUndefined()
  })

  it('points out a project or label the query names that does not exist', async () => {
    store.openEditor()
    const wrapper = mountEditor()
    await flushPromises()

    await wrapper.get('[aria-label="Filter query"]').setValue('##api & %home')
    expect(wrapper.find('.task-filter-query-hint').exists()).toBe(false)

    await wrapper.get('[aria-label="Filter query"]').setValue('#Wrok | %hoem | #Inbox')
    expect(wrapper.findAll('.task-filter-query-hint').map((hint) => hint.text())).toEqual([
      'No project is called “Wrok”.',
      'No label is called “hoem”.',
    ])
  })

  it('saves a query filter with its query alone', async () => {
    store.openEditor()
    const create = vi.spyOn(store, 'createFilter').mockResolvedValue(QUERY_FILTER)
    const wrapper = mountEditor()
    await flushPromises()

    await wrapper.get('[aria-label="Filter name"]').setValue('Urgent work')
    await wrapper.get('[aria-label="Filter query"]').setValue(QUERY_FILTER.query)
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'query', name: 'Urgent work', query: QUERY_FILTER.query }),
    )
    expect(router.currentRoute.value.query.project).toBe('filter:f2')
  })

  it('opens a filter as what it is, and keeps both drafts when switching', async () => {
    store.openEditor({ filter: QUERY_FILTER })
    const wrapper = mountEditor()
    await flushPromises()

    expect(wrapper.get('[aria-label="Filter query"]').element.value).toBe(QUERY_FILTER.query)

    await wrapper.findAll('[role="radio"]')[1].trigger('click')
    expect(wrapper.find('[aria-label="Filter query"]').exists()).toBe(false)
    await wrapper.get('[aria-label="Rule 1 field"]').setValue('priority')

    await wrapper.findAll('[role="radio"]')[0].trigger('click')
    expect(wrapper.get('[aria-label="Filter query"]').element.value).toBe(QUERY_FILTER.query)
    expect(store.editor.rules).toEqual([{ field: 'priority', value: 1, negate: false }])

    store.openEditor({ filter: FILTER })
    await flushPromises()
    expect(wrapper.get('[role="radio"][aria-checked="true"]').text()).toBe('Rules')
    expect(wrapper.get('[aria-label="Rule 1 priority"]').element.value).toBe('1')
  })

  it('closes on Cancel and on Escape without saving', async () => {
    store.openEditor()
    const wrapper = mountEditor()
    await flushPromises()

    await wrapper.get('.task-filter-cancel').trigger('click')
    expect(store.editor).toBeNull()

    store.openEditor()
    await flushPromises()
    await wrapper.get('dialog').trigger('cancel')
    expect(store.editor).toBeNull()
  })
})
